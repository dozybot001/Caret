/**
 * @fileoverview 文件引用
 * @description 用「@路径:行号」把文件和代码位置指给 Agent：识别输入框里正在打的 @、给路径排序、生成引用并放进输入框。
 * 引用就是消息里的一段文字，不附带文件内容，Agent 需要时自己读取
 * @module mentions
 */

/** 光标前正在输入的引用。@ 前面是字母、数字这类字符时多半是邮箱，不算 */
const TYPING = /(?:^|[^\w.+-])@([^\s@]*)$/;

/**
 * 光标前是否正在输入引用
 * @param {string} value - 输入框内容
 * @param {number} caret - 光标位置
 * @returns {{start: number, query: string}|null} @ 的位置和它后面已经输入的内容
 */
export function mentionAt(value, caret) {
    const match = value.slice(0, caret).match(TYPING);
    if (!match) return null;
    const query = match[1];
    return { start: caret - query.length - 1, query };
}

/**
 * 在文件路径前面补上它们所在的文件夹，文件夹以 / 结尾
 * @param {string[]} files - 文件路径
 * @returns {string[]}
 */
export function withDirectories(files) {
    const directories = new Set();
    for (const file of files) {
        for (let end = file.lastIndexOf('/'); end > 0; end = file.lastIndexOf('/', end - 1)) {
            const directory = file.slice(0, end + 1);
            if (directories.has(directory)) break;
            directories.add(directory);
        }
    }
    return [...directories, ...files];
}

/** 路径的最后一段，文件夹不算结尾的 / */
const nameOf = path => path.slice(path.lastIndexOf('/', path.length - 2) + 1);

/** 路径有几层 */
const depthOf = path => path.split('/').length - (path.endsWith('/') ? 1 : 0);

const byPath = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function isSubsequence(query, text) {
    let matched = 0;
    for (const char of text) {
        if (char === query[matched]) matched++;
        if (matched === query.length) return true;
    }
    return false;
}

/**
 * 按输入的内容挑出最相关的路径：文件名开头匹配的在前，其次是文件名包含、路径开头、路径包含，最后是跳着匹配
 * @param {string[]} paths - 候选路径
 * @param {string} query - @ 后面输入的内容
 * @param {Object} options - 选项
 * @param {number} options.limit - 最多返回几条
 * @param {string[]} options.preferred - 优先的路径，例如打开的标签页
 * @returns {string[]}
 */
export function rankPaths(paths, query, { limit = 8, preferred = [] } = {}) {
    const favorites = new Set(preferred);
    const text = query.toLowerCase();
    if (!text) {
        const known = new Set(paths);
        const rest = paths.filter(path => !favorites.has(path)).sort((a, b) => depthOf(a) - depthOf(b) || byPath(a, b));
        return [...preferred.filter(path => known.has(path)), ...rest].slice(0, limit);
    }

    const matches = [];
    for (const path of paths) {
        // 文件夹已经打完整时，要看的是它里面的内容
        if (path === query) continue;
        const lower = path.toLowerCase();
        const name = nameOf(lower);
        const tier = name.startsWith(text) ? 0
            : name.includes(text) ? 1
            : lower.startsWith(text) ? 2
            : lower.includes(text) ? 3
            : isSubsequence(text, lower) ? 4 : -1;
        if (tier >= 0) matches.push({ path, tier });
    }
    matches.sort((a, b) => a.tier - b.tier
        || favorites.has(b.path) - favorites.has(a.path)
        || a.path.length - b.path.length
        || byPath(a.path, b.path));
    return matches.slice(0, limit).map(match => match.path);
}

/**
 * 编辑器里选中的行。选区结束在下一行行首时，下一行没有被选中
 * @param {Object} selection - Monaco 的选区
 * @returns {{startLine: number, endLine: number}}
 */
export function selectedLines({ startLineNumber, endLineNumber, endColumn }) {
    const endLine = endColumn === 1 && endLineNumber > startLineNumber ? endLineNumber - 1 : endLineNumber;
    return { startLine: startLineNumber, endLine };
}

/**
 * 生成引用
 * @param {string} path - 文件路径
 * @param {{startLine: number, endLine: number}} lines - 行号
 * @returns {string} 例如 @src/app/site.js:12-18
 */
export function formatReference(path, { startLine, endLine }) {
    return endLine > startLine ? `@${path}:${startLine}-${endLine}` : `@${path}:${startLine}`;
}

/**
 * 把引用放到输入框的光标处，前后和其他文字用空格隔开
 * @param {string} value - 输入框内容
 * @param {number} start - 选区开始
 * @param {number} end - 选区结束
 * @param {string} reference - 引用
 * @returns {{value: string, caret: number}} 新内容和光标位置
 */
export function insertReference(value, start, end, reference) {
    const before = value.slice(0, start);
    const after = value.slice(end);
    const text = `${before && !/\s$/.test(before) ? ' ' : ''}${reference}${/^\s/.test(after) ? '' : ' '}`;
    return { value: before + text + after, caret: before.length + text.length };
}

/**
 * 用选中的路径替换正在输入的引用。选的是文件夹时不加空格，可以接着往下选
 * @param {string} value - 输入框内容
 * @param {number} start - @ 的位置
 * @param {number} caret - 光标位置
 * @param {string} path - 选中的路径
 * @returns {{value: string, caret: number}} 新内容和光标位置
 */
export function completeMention(value, start, caret, path) {
    const after = value.slice(caret);
    const text = `@${path}${path.endsWith('/') || /^\s/.test(after) ? '' : ' '}`;
    return { value: value.slice(0, start) + text + after, caret: start + text.length };
}
