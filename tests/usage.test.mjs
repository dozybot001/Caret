import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatTokens, usageNote } from '../src/chat/usage.js';
import { en } from '../src/i18n/en.js';
import { zh } from '../src/i18n/zh.js';

test('token 数不到一千写原数，往上写成 k 和 M', () => {
    assert.equal(formatTokens(0), '0');
    assert.equal(formatTokens(999), '999');
    assert.equal(formatTokens(1000), '1.0k');
    assert.equal(formatTokens(45213), '45.2k');
    assert.equal(formatTokens(999949), '999.9k');
    assert.equal(formatTokens(999950), '1.00M');
    assert.equal(formatTokens(1234567), '1.23M');
});

test('用量说明：有缓存时写出缓存，有请求没返回用量时说明实际更多', () => {
    const plain = usageNote({ input: 45213, output: 1204, cached: 0, partial: false });
    assert.deepEqual(plain, { input: '45.2k', output: '1.2k', cached: '', partial: false });
    assert.equal(zh['chat.usage'](plain), '输入 45.2k，输出 1.2k token');
    assert.equal(en['chat.usage'](plain), 'Tokens: 45.2k in, 1.2k out');

    const cached = usageNote({ input: 45213, output: 1204, cached: 38016, partial: true });
    assert.equal(zh['chat.usage'](cached), '输入 45.2k（缓存 38.0k），输出 1.2k token。有请求没有返回用量，实际更多');
    assert.equal(en['chat.usage'](cached), 'Tokens: 45.2k in (38.0k cached), 1.2k out. Some requests reported no usage, so the real total is higher');
});
