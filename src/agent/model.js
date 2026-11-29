/**
 * @fileoverview 模型调用
 * @description 通过 OpenAI 兼容接口从浏览器直连模型服务，解析流式响应
 * @module model
 */

import { TOOL_SCHEMAS } from './tools.js';

/** 模型列表里不能用于对话的模型 */
const NON_CHAT_MODEL = /embed|tts|whisper|audio|image|dall-e|moderation|realtime|transcribe|rerank|sora/i;

/** 这些状态码可以稍后重试 */
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504, 529]);
const RETRY_DELAYS = [1500, 4000];
/** 服务商要求等待超过这么久时不自动重试，交给用户手动重试 */
const RETRY_AFTER_LIMIT = 30000;
/** 不认识 stream_options 的服务，这次打开页面期间不再带这个参数 */
const WITHOUT_USAGE_OPTION = new Set();

/**
 * 判断错误是否因为上下文超出了模型上限
 * @param {{status?: number, message?: string}} error - 错误
 * @returns {boolean}
 */
export function isContextError({ status, message }) {
    return status === 413 || (status === 400 && /context|token|length|too long/i.test(message));
}

function endpoint(url, path) {
    return `${url.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')}${path}`;
}

function headers(key) {
    return {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: `Bearer ${key}` } : {})
    };
}

async function responseError(response) {
    const body = await response.text();
    let message = body;
    try {
        const parsed = JSON.parse(body);
        message = parsed.error?.message || parsed.message || body;
    } catch {
        // 响应不是 JSON，保留原文
    }
    return Object.assign(new Error(String(message).slice(0, 300)), { status: response.status });
}

/**
 * 下次重试前的等待时间：按退避时间，服务商用 Retry-After 要求更久时按它的。
 * 跨域时只有服务商公开了这个响应头才能读到，读不到就按退避时间
 * @param {string|null} header - Retry-After 的值，秒数或 HTTP 日期
 * @param {number} fallback - 退避时间（毫秒）
 * @param {number} now - 当前时间
 * @returns {number|null} 等待的毫秒数；要求等待太久时返回 null，不再自动重试
 */
export function retryDelay(header, fallback, now = Date.now()) {
    const value = header?.trim();
    if (!value) return fallback;
    const requested = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
    if (!Number.isFinite(requested)) return fallback;
    const delay = Math.max(requested, fallback);
    return delay <= RETRY_AFTER_LIMIT ? delay : null;
}

function wait(ms, signal) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
        }, { once: true });
    });
}

/**
 * 读取 SSE 响应流
 * @param {ReadableStream} body - 响应体
 * @yields {Object} 解析后的数据块
 */
export async function* readEvents(body) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, index).trim();
            buffer = buffer.slice(index + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '[DONE]') return;
            try {
                yield JSON.parse(data);
            } catch {
                // 跳过不完整的数据块
            }
        }
    }
}

/**
 * 读取服务商返回的用量。命中缓存的输入各家放的位置不一样：OpenAI、Qwen 和 OpenRouter 在
 * prompt_tokens_details 里，DeepSeek 是 prompt_cache_hit_tokens，Kimi 直接放在 usage 里
 * @param {Object} usage - 响应里的 usage
 * @returns {{input: number, output: number, cached: number}|null} 没有用量时返回 null
 */
export function readUsage(usage) {
    if (!Number.isFinite(usage?.prompt_tokens) && !Number.isFinite(usage?.completion_tokens)) return null;
    const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? usage.cached_tokens;
    return {
        input: usage.prompt_tokens || 0,
        output: usage.completion_tokens || 0,
        cached: Number.isFinite(cached) ? cached : 0
    };
}

/**
 * 合并一轮流式响应，得到完整的 assistant 消息
 * @param {AsyncIterable<Object>} events - 数据块
 * @param {Object} handlers - 进度回调：onText(fullText)、onThinking()、onToolCall()
 * @returns {Promise<{message: Object, finishReason: string, usage: Object|null}>} assistant 消息、模型结束回复的原因和这次请求的用量
 */
export async function collectMessage(events, { onText, onThinking, onToolCall } = {}) {
    const message = { role: 'assistant', content: '' };
    const calls = [];
    let reasoning = '';
    let finishReason = '';
    let usage = null;

    for await (const event of events) {
        if (event.error) throw new Error(event.error.message || 'Model error');
        const choice = event.choices?.[0];
        // 用量在最后一个数据块里，这个数据块通常没有 choices；其他数据块的 usage 是 null
        usage = readUsage(event.usage ?? choice?.usage) ?? usage;
        finishReason = choice?.finish_reason || finishReason;
        const delta = choice?.delta;
        if (!delta) continue;
        if (delta.reasoning_content) {
            reasoning += delta.reasoning_content;
            onThinking?.();
        }
        if (delta.content) {
            message.content += delta.content;
            onText?.(message.content);
        }
        for (const part of delta.tool_calls || []) {
            const index = part.index ?? calls.length;
            const call = calls[index] ||= { id: '', type: 'function', function: { name: '', arguments: '' } };
            if (part.id) call.id = part.id;
            if (part.function?.name) call.function.name += part.function.name;
            if (part.function?.arguments) call.function.arguments += part.function.arguments;
            onToolCall?.();
        }
    }

    const toolCalls = calls.filter(Boolean);
    if (toolCalls.length > 0) message.tool_calls = toolCalls;
    // DeepSeek 要求在后续请求里带回 reasoning_content
    if (reasoning) message.reasoning_content = reasoning;
    return { message, finishReason, usage };
}

/**
 * 请求模型生成下一条消息，临时错误时自动重试
 * @param {{url: string, key: string, model: string}} connection - 模型连接
 * @param {Array<Object>} messages - 消息列表
 * @param {AbortSignal} signal - 取消信号
 * @param {Object} handlers - 进度回调
 * @returns {Promise<{message: Object, finishReason: string, usage: Object|null}>} assistant 消息、模型结束回复的原因和这次请求的用量
 */
export async function requestCompletion(connection, messages, signal, handlers) {
    // 流式响应默认不带用量，要用 stream_options 请求
    let asksUsage = !WITHOUT_USAGE_OPTION.has(connection.url);
    for (let attempt = 0; ;) {
        const response = await fetch(endpoint(connection.url, '/chat/completions'), {
            method: 'POST',
            headers: headers(connection.key),
            body: JSON.stringify({
                model: connection.model,
                messages,
                tools: TOOL_SCHEMAS,
                stream: true,
                ...(asksUsage ? { stream_options: { include_usage: true } } : {}),
                ...(connection.effort ? { reasoning_effort: connection.effort } : {})
            }),
            signal
        });
        if (response.ok) {
            if (!asksUsage) WITHOUT_USAGE_OPTION.add(connection.url);
            return collectMessage(readEvents(response.body), handlers);
        }

        const error = await responseError(response);
        // 有的兼容服务不认识这个参数，整个请求都拒绝，报错里也不一定提到它。去掉后马上再试一次：
        // 成功了就是这个参数的问题，之后不再带，只是看不到用量；还是失败就照常报错
        if (asksUsage && [400, 422].includes(response.status) && !isContextError(error)) {
            asksUsage = false;
            continue;
        }
        if (!RETRYABLE_STATUS.has(response.status) || attempt >= RETRY_DELAYS.length) throw error;
        const delay = retryDelay(response.headers.get('retry-after'), RETRY_DELAYS[attempt++]);
        if (delay === null) throw error;
        await wait(delay, signal);
    }
}

/**
 * 读取模型支持的推理档位。DeepSeek 放在 effort 里，OpenRouter 放在 reasoning 里，其他接口不返回
 * @param {Object} model - 模型列表里的一项
 * @returns {{levels: string[], defaultLevel: string}}
 */
function readEfforts({ effort, reasoning }) {
    return {
        levels: effort?.supported_levels || reasoning?.supported_efforts || [],
        defaultLevel: effort?.default_level || reasoning?.default_effort || ''
    };
}

/**
 * 获取可用模型和它们的推理档位，同时用来验证连接
 * @param {{url: string, key: string}} connection - 模型连接
 * @param {AbortSignal} signal - 取消信号
 * @returns {Promise<Array<{id: string, levels: string[], defaultLevel: string}>>} 按名称排序的模型
 */
export async function listModels(connection, signal) {
    const response = await fetch(endpoint(connection.url, '/models'), { headers: headers(connection.key), signal });
    if (!response.ok) throw await responseError(response);
    const payload = await response.json();
    return (payload.data || payload.models || [])
        .map(model => ({ id: model.id || model.name, ...readEfforts(model) }))
        .filter(({ id }) => id && !NON_CHAT_MODEL.test(id))
        .sort((a, b) => (a.id < b.id ? -1 : 1));
}
