import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    completeMention, findReferences, formatReference, insertReference, mentionAt, rankPaths, resolveReference, selectedLines,
    withDirectories
} from '../src/chat/mentions.js';

test('光标前的 @ 才算引用，邮箱和已经打完的引用不算', () => {
    assert.deepEqual(mentionAt('@', 1), { start: 0, query: '' });
    assert.deepEqual(mentionAt('看看 @src/ma', 10), { start: 3, query: 'src/ma' });
    assert.deepEqual(mentionAt('把@site', 6), { start: 1, query: 'site' });
    assert.deepEqual(mentionAt('第一行\n@a', 6), { start: 4, query: 'a' });
    // 光标在引用中间时，只看光标前面的部分
    assert.deepEqual(mentionAt('@src/main.js 里', 4), { start: 0, query: 'src' });

    assert.equal(mentionAt('发给 someone@example.com', 21), null);
    assert.equal(mentionAt('@src/main.js 里', 13), null);
    assert.equal(mentionAt('没有引用', 4), null);
});

test('文件所在的文件夹也能引用', () => {
    assert.deepEqual(
        withDirectories(['src/app/site.js', 'src/main.js', 'README.md']),
        ['src/app/', 'src/', 'src/app/site.js', 'src/main.js', 'README.md']
    );
});

test('没输入内容时先列打开的文件，再列浅层的路径', () => {
    const paths = withDirectories(['src/app/site.js', 'src/main.js', 'README.md', 'index.html']);
    assert.deepEqual(
        rankPaths(paths, '', { limit: 4, preferred: ['src/app/site.js', '已经关掉.js'] }),
        ['src/app/site.js', 'README.md', 'index.html', 'src/']
    );
});

test('按文件名开头、文件名包含、路径、跳着匹配的顺序排', () => {
    const paths = withDirectories([
        'src/chat/composer.js', 'src/app/app-controller.js', 'src/app/constants.js', 'tests/composer.test.mjs', 'docs/compose.md'
    ]);
    assert.deepEqual(rankPaths(paths, 'comp'), [
        'docs/compose.md', 'src/chat/composer.js', 'tests/composer.test.mjs'
    ]);
    // 文件名包含在路径匹配之前
    assert.deepEqual(rankPaths(paths, 'app'), ['src/app/', 'src/app/app-controller.js', 'src/app/constants.js']);
    // 不区分大小写，跳着匹配排最后
    assert.deepEqual(rankPaths(paths, 'CONST'), ['src/app/constants.js']);
    assert.deepEqual(rankPaths(paths, 'actl'), ['src/app/app-controller.js']);
    assert.deepEqual(rankPaths(paths, '没有这个'), []);
});

test('同一档里打开的文件在前，文件夹打完整后列出里面的内容', () => {
    const paths = withDirectories(['src/a/index.js', 'src/b/index.js', 'src/main.js']);
    assert.deepEqual(rankPaths(paths, 'index', { preferred: ['src/b/index.js'] }), ['src/b/index.js', 'src/a/index.js']);
    assert.deepEqual(rankPaths(paths, 'src/'), ['src/a/', 'src/b/', 'src/main.js', 'src/a/index.js', 'src/b/index.js']);
});

test('选区结束在下一行行首时，不算选中了下一行', () => {
    assert.deepEqual(selectedLines({ startLineNumber: 3, endLineNumber: 3, endColumn: 1 }), { startLine: 3, endLine: 3 });
    assert.deepEqual(selectedLines({ startLineNumber: 3, endLineNumber: 6, endColumn: 1 }), { startLine: 3, endLine: 5 });
    assert.deepEqual(selectedLines({ startLineNumber: 3, endLineNumber: 6, endColumn: 4 }), { startLine: 3, endLine: 6 });
});

test('引用写成 @路径:行号，只有一行时不写范围', () => {
    assert.equal(formatReference('src/app/site.js', { startLine: 12, endLine: 18 }), '@src/app/site.js:12-18');
    assert.equal(formatReference('src/app/site.js', { startLine: 12, endLine: 12 }), '@src/app/site.js:12');
});

test('引用放在光标处，和前后的文字用空格隔开', () => {
    assert.deepEqual(insertReference('', 0, 0, '@a.js:1'), { value: '@a.js:1 ', caret: 8 });
    assert.deepEqual(insertReference('看看这里', 4, 4, '@a.js:1'), { value: '看看这里 @a.js:1 ', caret: 13 });
    assert.deepEqual(insertReference('把  改掉', 2, 2, '@a.js:1'), { value: '把 @a.js:1 改掉', caret: 9 });
    // 选中的文字被引用替换
    assert.deepEqual(insertReference('把这里改掉', 1, 3, '@a.js:1'), { value: '把 @a.js:1 改掉', caret: 10 });
});

test('选中文件后补上空格，选中文件夹后可以接着选', () => {
    assert.deepEqual(completeMention('看看 @ma', 3, 6, 'src/main.js'), { value: '看看 @src/main.js ', caret: 16 });
    assert.deepEqual(completeMention('看看 @sr 里的', 3, 6, 'src/'), { value: '看看 @src/ 里的', caret: 8 });
    assert.deepEqual(completeMention('@ma 的入口', 0, 3, 'src/main.js'), { value: '@src/main.js 的入口', caret: 12 });
});

test('路径里有空格时引用带引号，引号里可以接着输入', () => {
    assert.equal(formatReference('docs/my notes.md'), '@"docs/my notes.md"');
    assert.equal(formatReference('docs/my notes.md', { startLine: 3, endLine: 5 }), '@"docs/my notes.md":3-5');
    assert.equal(formatReference('src/chat/'), '@src/chat/');

    assert.deepEqual(mentionAt('看看 @"my docs/no', 15), { start: 3, query: 'my docs/no' });
    assert.deepEqual(mentionAt('@"', 2), { start: 0, query: '' });
    // 引号合上后就打完了
    assert.equal(mentionAt('@"my docs/my notes.md" 里', 22), null);
    assert.equal(mentionAt('@"my docs/my notes.md" 里', 23), null);

    // 选中带空格的文件夹：光标停在后引号前面，还在这个引用里
    const folder = completeMention('看看 @my', 3, 6, 'my docs/');
    assert.deepEqual(folder, { value: '看看 @"my docs/"', caret: 13 });
    assert.deepEqual(mentionAt(folder.value, folder.caret), { start: 3, query: 'my docs/' });
    // 再选里面的文件，后引号一起换掉
    assert.deepEqual(
        completeMention('看看 @"my docs/no"', 3, 15, 'my docs/my notes.md'),
        { value: '看看 @"my docs/my notes.md" ', caret: 26 }
    );
    assert.deepEqual(completeMention('@"sr" 里', 0, 4, 'src/'), { value: '@src/ 里', caret: 5 });
    assert.deepEqual(completeMention('@my', 0, 3, 'my notes.md'), { value: '@"my notes.md" ', caret: 15 });
});

test('消息里指向已知文件的引用能找出来，后面直接跟着别的字也行', () => {
    const files = new Set(['src/app/site.js', 'src/app/site.json', 'docs/my notes.md', 'README.md']);
    const find = text => findReferences(text, files).map(({ start, end, ...rest }) => ({ text: text.slice(start, end), ...rest }));

    assert.deepEqual(find('看看 @src/app/site.js:12-18 这里'), [
        { text: '@src/app/site.js:12-18', path: 'src/app/site.js', startLine: 12, endLine: 18 }
    ]);
    assert.deepEqual(find('把@src/app/site.js:3的写法改成和@README.md一样。'), [
        { text: '@src/app/site.js:3', path: 'src/app/site.js', startLine: 3, endLine: 3 },
        { text: '@README.md', path: 'README.md' }
    ]);
    // 取最长的那个文件
    assert.deepEqual(find('@src/app/site.json.'), [{ text: '@src/app/site.json', path: 'src/app/site.json' }]);
    assert.deepEqual(find('见 @"docs/my notes.md":2，还有'), [
        { text: '@"docs/my notes.md":2', path: 'docs/my notes.md', startLine: 2, endLine: 2 }
    ]);
    // 行号从 1 开始，范围写反了按一行算
    assert.deepEqual(find('@README.md:0'), [{ text: '@README.md', path: 'README.md' }]);
    assert.deepEqual(find('@README.md:9-2'), [{ text: '@README.md:9-2', path: 'README.md', startLine: 9, endLine: 9 }]);

    // 不认识的路径、文件夹和邮箱不算
    assert.deepEqual(find('@src/missing.js 和 @src/app/ 和 a@README.md 和 @"docs/other.md"'), []);
    assert.deepEqual(findReferences('@README.md', new Set()), []);
});

test('回复里没写 @ 的路径也能找出来，只认带目录或扩展名的', () => {
    const files = new Set(['src/app/site.js', 'src/a.js', 'README.md', 'LICENSE', '.gitignore', 'docs/my notes.md']);
    const find = text => findReferences(text, files, { bare: true })
        .map(({ start, end, ...rest }) => ({ text: text.slice(start, end), ...rest }));

    assert.deepEqual(find('改了src/app/site.js:12-18和 README.md。'), [
        { text: 'src/app/site.js:12-18', path: 'src/app/site.js', startLine: 12, endLine: 18 },
        { text: 'README.md', path: 'README.md' }
    ]);
    assert.deepEqual(find('（./src/a.js）、.gitignore, and src/a.js.'), [
        { text: 'src/a.js', path: 'src/a.js' },
        { text: '.gitignore', path: '.gitignore' },
        { text: 'src/a.js', path: 'src/a.js' }
    ]);
    // 写了 @ 的照旧，两种写法按出现的顺序排
    assert.deepEqual(find('src/a.js 和 @README.md:3 和 @"docs/my notes.md"').map(reference => reference.text), [
        'src/a.js', '@README.md:3', '@"docs/my notes.md"'
    ]);

    // 单独一个词、另一个文件的一部分、网址和邮箱里的不算
    assert.deepEqual(find('LICENSE 和 lib/src/a.js 和 src/a.jsx 和 src/a.js.map 和 src/a.js/x'), []);
    assert.deepEqual(find('https://example.com/src/a.js 和 me@README.md 和 ../src/a.js'), []);
    // 没有 bare 时只认写了 @ 的
    assert.deepEqual(findReferences('src/a.js', files), []);
});

test('整段文字是不是一个文件', () => {
    const files = new Set(['src/app/site.js', 'LICENSE', 'docs/my notes.md']);

    assert.deepEqual(resolveReference('LICENSE', files), { path: 'LICENSE' });
    assert.deepEqual(resolveReference('docs/my notes.md', files), { path: 'docs/my notes.md' });
    assert.deepEqual(resolveReference('./src/app/site.js', files), { path: 'src/app/site.js' });
    assert.deepEqual(resolveReference('src/app/site.js:12', files), { path: 'src/app/site.js', startLine: 12, endLine: 12 });
    assert.deepEqual(resolveReference('src/app/site.js:12-18', files), { path: 'src/app/site.js', startLine: 12, endLine: 18 });
    assert.deepEqual(resolveReference('src/app/site.js#L12-L18', files), { path: 'src/app/site.js', startLine: 12, endLine: 18 });
    assert.deepEqual(resolveReference('docs/my notes.md#L4', files), { path: 'docs/my notes.md', startLine: 4, endLine: 4 });
    assert.deepEqual(resolveReference('@src/app/site.js:3', files), { path: 'src/app/site.js', startLine: 3, endLine: 3 });
    assert.deepEqual(resolveReference('@"docs/my notes.md":2-5', files), { path: 'docs/my notes.md', startLine: 2, endLine: 5 });
    assert.deepEqual(resolveReference('src/app/site.js:0', files), { path: 'src/app/site.js' });

    for (const text of ['', 'src/app', 'src/app/site.js 里', 'npm test src/app/site.js', 'javascript:alert(1)', 'a\nLICENSE']) {
        assert.equal(resolveReference(text, files), null, text);
    }
});
