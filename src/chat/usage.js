/**
 * @fileoverview 运行用量
 * @description 把一次运行用掉的 token 写成界面上的说明。数字来自模型服务，Caret 不自己估算
 * @module usage
 */

/**
 * 把 token 数写短：不到一千写原数，往上写成 12.3k、1.25M
 * @param {number} count - token 数
 * @returns {string}
 */
export function formatTokens(count) {
    if (count < 1000) return String(count);
    if (count < 999950) return `${(count / 1000).toFixed(1)}k`;
    return `${(count / 1e6).toFixed(2)}M`;
}

/**
 * 用量说明的参数。存进对话记录的是写短后的数字，换语言时不用重算
 * @param {{input: number, output: number, cached: number, partial: boolean}} usage - Agent 的 runUsage
 * @returns {{input: string, output: string, cached: string, partial: boolean}} cached 为空表示没有命中缓存
 */
export function usageNote({ input, output, cached, partial }) {
    return { input: formatTokens(input), output: formatTokens(output), cached: cached > 0 ? formatTokens(cached) : '', partial };
}
