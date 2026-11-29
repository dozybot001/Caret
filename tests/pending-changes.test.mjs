import assert from 'node:assert/strict';
import { test } from 'node:test';

const bytes = text => new TextEncoder().encode(text).buffer;

/** 编辑器管理器和内存磁盘。这里只替换撤销用到的浏览器对象，不创建 Monaco */
async function undoFixture(files) {
    Object.assign(globalThis, {
        window: { matchMedia: () => ({ matches: false, addEventListener() {} }) },
        location: { search: '' },
        document: { documentElement: { dataset: {} } },
        monaco: { editor: { EndOfLinePreference: { LF: 1 } } }
    });
    const { EditorManager } = await import('../src/editor/editor-manager.js');

    const disk = new Map(Object.entries(files));
    const editor = new EditorManager(null, { addEventListener() {} });
    Object.assign(editor, { renderTabs() {}, notifyChanges() {}, present() {} });
    editor.tabState.save = async () => {};
    editor.fileManager = {
        readBytes: async path => (disk.has(path) ? bytes(disk.get(path)) : null),
        writeFile: async (path, content) => void disk.set(path, new TextDecoder().decode(content)),
        deleteFile: async path => void disk.delete(path)
    };
    const open = (path, text, original = text) => {
        const tab = {
            id: path, name: path, original, savedVersion: 1, isDirty: text !== original, isNew: false, showDiff: false, handle: {},
            model: { getValue: () => text, getAlternativeVersionId: () => 2 }
        };
        editor.tabs.push(tab);
        return tab;
    };
    return { editor, disk, open };
}

test('撤销前核对磁盘，同一文件之后又写入过时不动文件', async () => {
    const { editor, disk, open } = await undoFixture({ 'a.txt': 'three\n' });
    open('a.txt', 'three\n');
    const applied = [{ path: 'a.txt', before: bytes('one\n'), after: 'two\n' }];

    assert.deepEqual(await editor.changes.undo(applied), { conflicts: ['a.txt'] });
    assert.equal(disk.get('a.txt'), 'three\n');
    assert.deepEqual(editor.changes.list(), []);
});

test('确认撤销后恢复磁盘，后来的内容留在待写入的改动里', async () => {
    const { editor, disk, open } = await undoFixture({ 'a.txt': 'three\n' });
    open('a.txt', 'three\n');
    await editor.changes.undo([{ path: 'a.txt', before: bytes('one\n'), after: 'two\n' }], { force: true });

    assert.equal(disk.get('a.txt'), 'one\n');
    const [change] = editor.changes.list();
    assert.deepEqual([change.base, change.text], ['one\n', 'three\n']);
});

test('撤销不替换标签页里没写入的修改', async () => {
    const { editor, disk, open } = await undoFixture({ 'a.txt': 'two\r\n' });
    open('a.txt', 'two\nmine\n', 'two\n');
    assert.deepEqual(await editor.changes.undo([{ path: 'a.txt', before: bytes('one\n'), after: 'two\n' }]), {});

    assert.equal(disk.get('a.txt'), 'one\n');
    const [change] = editor.changes.list();
    assert.deepEqual([change.base, change.text], ['one\n', 'two\nmine\n']);
});

test('撤销新建的文件时删除它，内容回到待写入，文件已经不在时也不报错', async () => {
    const { editor, disk, open } = await undoFixture({ 'new.txt': 'new\n' });
    const tab = open('new.txt', 'new\n');
    const applied = [{ path: 'new.txt', before: null, after: 'new\n' }];

    assert.deepEqual(await editor.changes.undo(applied), {});
    assert.equal(disk.has('new.txt'), false);
    assert.deepEqual(editor.changes.list().map(change => [change.path, change.isNew]), [['new.txt', true]]);

    assert.deepEqual(await editor.changes.undo(applied), { conflicts: ['new.txt'] });
    assert.deepEqual(await editor.changes.undo(applied, { force: true }), {});
    assert.equal(tab.isNew, true);
});

test('保存前核对磁盘：文件被其他程序改过时先问，取消就不写；磁盘没变时直接保存', async () => {
    const { editor, disk, open } = await undoFixture({ 'a.txt': 'other\n' });
    const tab = open('a.txt', 'mine\n', 'old\n');
    editor.fileManager.writeFile = async (path, content) => void disk.set(path, content);
    Object.assign(editor, { currentTabId: 'a.txt', tabBar: { flashSaved() {} } });
    const asked = [];
    let answer = false;
    globalThis.window.notify = { confirm: async message => (asked.push(message), answer), alert() {} };

    await editor.saveCurrentTab();
    assert.equal(asked.length, 1);
    assert.equal(disk.get('a.txt'), 'other\n');

    answer = true;
    await editor.saveCurrentTab();
    assert.equal(disk.get('a.txt'), 'mine\n');
    assert.equal(tab.original, 'mine\n');

    await editor.saveCurrentTab();
    assert.equal(asked.length, 2);
});

test('撤回一处改动：改过、新增、删掉的行各自恢复，其他改动不动', async () => {
    const { revertLines } = await import('../src/editor/pending-changes.js');
    const base = 'a\nb\nc\nd\n';
    const change = (os, oe, ms, me) => ({
        originalStartLineNumber: os, originalEndLineNumber: oe, modifiedStartLineNumber: ms, modifiedEndLineNumber: me
    });

    // 第 2 行改成 B，第 4 行改成 D：只撤回第 2 行
    assert.equal(revertLines(base, 'a\nB\nc\nD\n', change(2, 2, 2, 2)), 'a\nb\nc\nD\n');
    // 在第 1 行后加了两行
    assert.equal(revertLines(base, 'a\nx\ny\nb\nc\nd\n', change(1, 0, 2, 3)), base);
    // 删掉第 2、3 行，Monaco 给出删除位置的前一行
    assert.equal(revertLines(base, 'a\nd\n', change(2, 3, 1, 0)), base);
    // 删掉第 1 行，前面没有行
    assert.equal(revertLines(base, 'b\nc\nd\n', change(1, 1, 0, 0)), base);
    // 删掉最后一行
    assert.equal(revertLines(base, 'a\nb\nc\n', change(4, 4, 3, 0)), base);
});

test('撤回前确认行号没有过期：diff 还没跟上内容时不撤回', async () => {
    const { changesMatch, revertLines } = await import('../src/editor/pending-changes.js');
    const base = 'a\nb\nc\nd\n';
    const change = (os, oe, ms, me) => ({
        originalStartLineNumber: os, originalEndLineNumber: oe, modifiedStartLineNumber: ms, modifiedEndLineNumber: me
    });

    // 改了第 2 行，在第 3 行后加了一行，删了第 4 行
    const text = 'a\nB\nc\nx\n';
    const changes = [change(2, 2, 2, 2), change(3, 0, 4, 4), change(4, 4, 4, 0)];
    assert.equal(changesMatch(base, text, changes), true);
    assert.equal(changesMatch(base, base, []), true);
    assert.equal(changesMatch(base, text, []), false);

    // 撤回加的那一行以后，同一份改动已经对不上新内容：再照它撤回会删掉没改过的行
    const inserted = [change(1, 0, 2, 3)];
    const once = revertLines(base, 'a\nx\ny\nb\nc\nd\n', inserted[0]);
    assert.equal(once, base);
    assert.equal(changesMatch(base, once, inserted), false);
    // 行数刚好对得上、内容对不上的也不算
    assert.equal(changesMatch(base, 'a\nB\nC\nd\n', [change(2, 2, 2, 2)]), false);
    // 行号超出内容
    assert.equal(changesMatch(base, base, [change(9, 9, 9, 9)]), false);
});
