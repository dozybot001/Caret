import assert from 'node:assert/strict';
import { test } from 'node:test';

import { collectMessage, isContextError, listModels, readEvents, readUsage, requestCompletion, retryDelay } from '../src/agent/model.js';

test('流式响应合并文本、分片的工具调用和 reasoning_content', async () => {
    const lines = [
        { choices: [{ delta: { reasoning_content: '想' } }] },
        { choices: [{ delta: { reasoning_content: '一想' } }] },
        { choices: [{ delta: { content: '好' } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read', arguments: '{"pa' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a"}' } }] } }] }
    ];
    const raw = `${lines.map(line => `data: ${JSON.stringify(line)}\n\n`).join('')}data: [DONE]\n\n`;
    // 按任意位置切开，模拟网络分片
    const bytes = new TextEncoder().encode(raw);
    const stream = new ReadableStream({
        start(controller) {
            for (let index = 0; index < bytes.length; index += 7) controller.enqueue(bytes.slice(index, index + 7));
            controller.close();
        }
    });

    const seen = [];
    const { message } = await collectMessage(readEvents(stream), { onText: text => seen.push(text) });
    assert.deepEqual(seen, ['好']);
    assert.equal(message.content, '好');
    assert.equal(message.reasoning_content, '想一想');
    assert.deepEqual(message.tool_calls, [{ id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"path":"a"}' } }]);
});

test('用量在最后一个没有 choices 的数据块里，其他数据块的 null 不会把它冲掉', async () => {
    async function* events() {
        yield { choices: [{ delta: { content: '好' } }], usage: null };
        yield { choices: [], usage: { prompt_tokens: 1200, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 1000 } } };
        yield { choices: [{ delta: {} }], usage: null };
    }
    assert.deepEqual((await collectMessage(events())).usage, { input: 1200, output: 30, cached: 1000 });

    async function* silent() {
        yield { choices: [{ delta: { content: '好' } }] };
    }
    assert.equal((await collectMessage(silent())).usage, null);
});

test('命中缓存的输入按各家的写法读取', () => {
    assert.deepEqual(readUsage({ prompt_tokens: 10, completion_tokens: 2 }), { input: 10, output: 2, cached: 0 });
    assert.deepEqual(readUsage({ prompt_tokens: 10, completion_tokens: 2, prompt_cache_hit_tokens: 8, prompt_cache_miss_tokens: 2 }), { input: 10, output: 2, cached: 8 });
    assert.deepEqual(readUsage({ prompt_tokens: 10, completion_tokens: 2, cached_tokens: 6 }), { input: 10, output: 2, cached: 6 });
    assert.deepEqual(readUsage({ prompt_tokens: 10, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 4 }, cached_tokens: 6 }), { input: 10, output: 2, cached: 4 });
    assert.equal(readUsage(null), null);
    assert.equal(readUsage({}), null);
});

test('请求流式响应带上用量；服务不认识这个参数时去掉再试，之后不再带', async () => {
    const bodies = [];
    const reply = () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: '好' } }] })}\n\ndata: [DONE]\n\n`);
    const connect = url => ({ url, key: 'test', model: 'm' });
    const { signal } = new AbortController();

    globalThis.fetch = async (url, options) => {
        bodies.push(JSON.parse(options.body));
        return reply();
    };
    await requestCompletion(connect('https://known.test/v1'), [], signal);
    assert.deepEqual(bodies[0].stream_options, { include_usage: true });

    bodies.length = 0;
    globalThis.fetch = async (url, options) => {
        const body = JSON.parse(options.body);
        bodies.push(body);
        if (!body.stream_options) return reply();
        return new Response(JSON.stringify({ detail: [{ loc: ['body', 'stream_options'], msg: 'Extra inputs are not permitted' }] }), { status: 422 });
    };
    const strict = connect('https://strict.test/v1');
    assert.equal((await requestCompletion(strict, [], signal)).message.content, '好');
    await requestCompletion(strict, [], signal);
    assert.deepEqual(bodies.map(body => 'stream_options' in body), [true, false, false]);

    // 报错里没有提到这个参数的服务也一样
    bodies.length = 0;
    globalThis.fetch = async (url, options) => {
        const body = JSON.parse(options.body);
        bodies.push(body);
        return body.stream_options ? new Response('Bad Request', { status: 400 }) : reply();
    };
    const vague = connect('https://vague.test/v1');
    await requestCompletion(vague, [], signal);
    await requestCompletion(vague, [], signal);
    assert.deepEqual(bodies.map(body => 'stream_options' in body), [true, false, false]);

    // 去掉后还是失败的，照常报错，下次仍然带这个参数
    bodies.length = 0;
    globalThis.fetch = async (url, options) => {
        bodies.push(JSON.parse(options.body));
        return new Response(JSON.stringify({ error: { message: 'Invalid model' } }), { status: 400 });
    };
    const known = connect('https://known.test/v1');
    await assert.rejects(requestCompletion(known, [], signal), error => error.status === 400 && error.message === 'Invalid model');
    await assert.rejects(requestCompletion(known, [], signal));
    assert.deepEqual(bodies.map(body => 'stream_options' in body), [true, false, true, false]);

    // 上下文超限不是这个参数的问题，不多请求一次
    bodies.length = 0;
    globalThis.fetch = async (url, options) => {
        bodies.push(JSON.parse(options.body));
        return new Response(JSON.stringify({ error: { message: 'maximum context length is 8192 tokens' } }), { status: 400 });
    };
    await assert.rejects(requestCompletion(known, [], signal), error => error.status === 400);
    assert.equal(bodies.length, 1);
});

test('识别上下文超限错误', () => {
    assert.ok(isContextError({ status: 400, message: "This model's maximum context length is 8192 tokens" }));
    assert.ok(isContextError({ status: 400, message: 'Your request exceeded model token limit' }));
    assert.ok(isContextError({ status: 413, message: 'Payload Too Large' }));
    assert.ok(!isContextError({ status: 400, message: 'Invalid model' }));
    assert.ok(!isContextError({ status: 429, message: 'token rate limit' }));
    assert.ok(!isContextError(new Error('network')));
});

test('模型列表和推理档位都来自接口', async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({ data: [
        { id: 'plain' },
        { id: 'deepseek-flash', effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' } },
        { id: 'openai/gpt-5.4', reasoning: { supported_efforts: ['xhigh', 'high', 'none'], default_effort: 'medium' } },
        { id: 'moonshotai/kimi-k2.6', reasoning: { mandatory: false } },
        { id: 'text-embedding-3' }
    ] }));

    const models = await listModels({ url: 'https://model.test/v1', key: 'test' });
    assert.deepEqual(models, [
        { id: 'deepseek-flash', levels: ['low', 'high', 'max'], defaultLevel: 'high' },
        { id: 'moonshotai/kimi-k2.6', levels: [], defaultLevel: '' },
        { id: 'openai/gpt-5.4', levels: ['xhigh', 'high', 'none'], defaultLevel: 'medium' },
        { id: 'plain', levels: [], defaultLevel: '' }
    ]);
});

test('重试按退避时间等待，服务商要求更久时按 Retry-After，太久时不再自动重试', () => {
    assert.equal(retryDelay(null, 1500), 1500);
    assert.equal(retryDelay('1', 1500), 1500);
    assert.equal(retryDelay('10', 1500), 10000);
    assert.equal(retryDelay('120', 1500), null);
    assert.equal(retryDelay('Tue, 03 Nov 2026 08:00:05 GMT', 1500, Date.parse('2026-11-03T08:00:00Z')), 5000);
    assert.equal(retryDelay('soon', 4000), 4000);
});
