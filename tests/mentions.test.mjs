import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    completeMention, formatReference, insertReference, mentionAt, rankPaths, selectedLines, withDirectories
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
