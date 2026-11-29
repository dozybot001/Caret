/**
 * @fileoverview 文件引用
 * @description 用「@路径:行号」把文件和代码位置指给 Agent：识别输入框里正在打的 @、给路径排序、生成引用并放进输入框。
 * 引用就是消息里的一段文字，不附带文件内容，Agent 需要时自己读取
 * @module mentions
 */

/** 光标前正在输入的引用。@ 前面是字母、数字这类字符时多半是邮箱，不算 */
const TYPING = /(?:^|[^\w.+-])@([^\s@"]*)$/;
/** 路径里有空格时写在引号里，引号还没合上就是还在输入 */
const TYPING_QUOTED = /(?:^|[^\w.+-])@"([^"\n]*)$/;

/** 路径里有空白时要加引号，否则分不清路径到哪里结束 */
const quote = path => (/\s/.test(path) ? `"${path}"` : path);

/**
 * 光标前是否正在输入引用
 * @param {string} value - 输入框内容
 * @param {number} caret - 光标位置
 * @returns {{start: number, query: string}|null} @ 的位置和它后面已经输入的内容，不含引号
 */
export function mentionAt(value, caret) {
    const before = value.slice(0, caret);
    const quoted = before.match(TYPING_QUOTED);
    if (quoted) return { start: caret - quoted[1].length - 2, query: quoted[1] };
    const match = before.match(TYPING);
    return match ? { start: caret - match[1].length - 1, query: match[1] } : null;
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
 * @param {string} path - 文件或文件夹的路径，文件夹以 / 结尾
 * @param {{startLine: number, endLine: number}|null} lines - 行号，引用整个文件或文件夹时不给
 * @returns {string} 例如 @src/app/site.js:12-18，路径里有空格时是 @"docs/my notes.md":12-18
 */
export function formatReference(path, lines = null) {
    if (!lines) return `@${quote(path)}`;
    const { startLine, endLine } = lines;
    return `@${quote(path)}:${endLine > startLine ? `${startLine}-${endLine}` : startLine}`;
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
 * 用选中的路径替换正在输入的引用。选的是文件夹时不加空格，可以接着往下选；
 * 文件夹的路径带引号时光标停在后引号前面，接着输入的内容还算在这个引用里
 * @param {string} value - 输入框内容
 * @param {number} start - @ 的位置
 * @param {number} caret - 光标位置
 * @param {string} path - 选中的路径
 * @returns {{value: string, caret: number}} 新内容和光标位置
 */
export function completeMention(value, start, caret, path) {
    let after = value.slice(caret);
    // 正在输入的引用带引号时，光标后面那个引号是它的，一起换掉
    if (value[start + 1] === '"' && after.startsWith('"')) after = after.slice(1);
    const isDirectory = path.endsWith('/');
    const reference = formatReference(path);
    const text = `${reference}${isDirectory || /^\s/.test(after) ? '' : ' '}`;
    const inside = isDirectory && reference.endsWith('"') ? 1 : 0;
    return { value: value.slice(0, start) + text + after, caret: start + text.length - inside };
}

/** 消息里的引用：@ 后面是引号里的路径，或者一串没有空白的字符 */
const REFERENCE = /(^|[^\w.+-])@(?:"([^"\n]+)"|([^\s@"]+))/g;
/** 没写 @ 的路径：从字母、数字、下划线或点开始，前面不是能出现在路径里的字符 */
const BARE = /(^|[^\w@./+-])([\w.][^\s@"]*)/g;
const LINES = /:(\d+)(?:-(\d+))?/y;
/** 整段是一个文件：src/a.js、./src/a.js:12-18，或者 Markdown 链接里的 src/a.js#L12-L18 */
const WHOLE = /^(?:\.\/)?(.+?)(?:(?:#L|:)(\d+)(?:-L?(\d+))?)?$/;

/**
 * 行号从 1 开始，范围写反了按一行算
 * @returns {{startLine: number, endLine: number}|null}
 */
function lineRange(first, last) {
    const startLine = Number(first);
    return startLine > 0 ? { startLine, endLine: Math.max(startLine, Number(last || first)) } : null;
}

/**
 * 找出文字里指向已知文件的引用
 * @param {string} text - 消息内容
 * @param {Set<string>} files - 已知的文件路径
 * @param {Object} options - 选项
 * @param {boolean} options.bare - 没写 @ 的路径也算。只认带目录或扩展名的，单独一个词多半只是碰巧和文件同名
 * @returns {Array<{start: number, end: number, path: string, startLine?: number, endLine?: number}>} 引用在文字里的位置、路径和行号
 */
export function findReferences(text, files, { bare = false } = {}) {
    let longest = -1;
    // 中文里路径后面常常直接跟着别的字或标点，取能对上文件的最长一段
    const knownPrefix = (run) => {
        if (longest < 0) for (const file of files) longest = Math.max(longest, file.length);
        let length = Math.min(run.length, longest);
        while (length > 0 && !files.has(run.slice(0, length))) length--;
        return run.slice(0, length);
    };
    const withLines = (reference) => {
        LINES.lastIndex = reference.end;
        const lines = LINES.exec(text);
        const range = lines && lineRange(lines[1], lines[2]);
        return range ? { ...reference, ...range, end: LINES.lastIndex } : reference;
    };

    const references = [];
    let match;
    REFERENCE.lastIndex = 0;
    while ((match = REFERENCE.exec(text))) {
        const [, lead, quoted, run] = match;
        const start = match.index + lead.length;
        // 下一个引用可能紧跟在后面，从 @ 之后接着找，认出引用后再跳到它的结尾
        REFERENCE.lastIndex = start + 1;
        const path = quoted ?? knownPrefix(run);
        if (!path || !files.has(path)) continue;
        const reference = withLines({ start, end: start + 1 + path.length + (quoted ? 2 : 0), path });
        references.push(reference);
        REFERENCE.lastIndex = reference.end;
    }
    if (!bare) return references;

    const marked = [...references];
    BARE.lastIndex = 0;
    while ((match = BARE.exec(text))) {
        const [, lead, run] = match;
        const start = match.index + lead.length + (run.startsWith('./') ? 2 : 0);
        BARE.lastIndex = match.index + lead.length + 1;
        if (!/[/.]/.test(run)) continue;
        const path = knownPrefix(text.slice(start, match.index + match[0].length));
        if (!/[/.]/.test(path)) continue;
        const end = start + path.length;
        // 后面还接着路径的字符，说的是另一个文件：只认识 a.js 时，a.jsx 和 a.js.map 都不算
        if (/^(?:[\w/-]|\.\w)/.test(text.slice(end, end + 2))) continue;
        if (marked.some(reference => start < reference.end && end > reference.start)) continue;
        const reference = withLines({ start, end, path });
        references.push(reference);
        BARE.lastIndex = reference.end;
    }
    return references.sort((a, b) => a.start - b.start);
}

/**
 * 整段文字是不是一个指向已知文件的引用，用在回复的行内代码和 Markdown 链接的地址上
 * @param {string} text - 文字
 * @param {Set<string>} files - 已知的文件路径
 * @returns {{path: string, startLine?: number, endLine?: number}|null}
 */
export function resolveReference(text, files) {
    if (files.has(text)) return { path: text };
    const [, path, first, last] = text.match(WHOLE) || [];
    if (path && files.has(path)) return { path, ...(first && lineRange(first, last)) };
    const [reference] = findReferences(text, files);
    if (reference?.start !== 0 || reference.end !== text.length) return null;
    const { start, end, ...target } = reference;
    return target;
}
