/**
 * @fileoverview 编辑器视图
 * @description 创建普通编辑器和 Diff 编辑器，统一管理字号和设置里的显示选项
 * @module editor-views
 */

import { t } from '../i18n/index.js';

/** 折叠未改动的代码时，改动前后保留的行数 */
const FOLD_OPTIONS = { contextLineCount: 3, minimumLineCount: 3, revealLineCount: 20 };
/** 编辑器比这个宽度窄时，并排 Diff 显示为行内 */
const SIDE_BY_SIDE_MIN_WIDTH = 600;

const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 72;
const RESET_FONT_SIZE = 14;

export class EditorViews {
    /**
     * @param {HTMLElement} container - 编辑器区域
     * @param {Function} onSave - 按下保存快捷键时调用
     */
    constructor(container, onSave) {
        this.container = container;
        this.onSave = onSave;
        /** 普通编辑器和 Diff 编辑器，Monaco 加载失败时为 null */
        this.standard = null;
        this.diff = null;
        this.standardWrapper = null;
        this.diffWrapper = null;
        this.fontSize = RESET_FONT_SIZE;
        this.defaultFontFamily = '';

        this.onFontSizeChange = null; // 快捷键改变字号时调用
        this.onRevert = null; // 撤回一处改动时调用，参数是这处改动和全部改动（Monaco 的行级改动）
        this.onReference = null; // 引用选中的位置时调用，参数是 Monaco 的选区
        /** Agent 运行时不能撤回，和放弃文件一样 */
        this.revertEnabled = true;
        this._revertMarks = null;
    }

    /** 创建编辑器，随容器大小调整布局 */
    create() {
        this.standardWrapper = this._createWrapper('std-editor-wrapper');
        this.diffWrapper = this._createWrapper('diff-editor-wrapper');

        // 从 CSS 变量获取字体
        this.defaultFontFamily = getComputedStyle(document.documentElement).getPropertyValue('--font-family').trim();
        const sharedOptions = {
            fontFamily: this.defaultFontFamily,
            fontSize: this.fontSize,
            automaticLayout: true,
            wordWrap: 'on',
            minimap: { enabled: false },
            scrollBeyondLastLine: false
        };

        this.standard = monaco.editor.create(this.standardWrapper, { ...sharedOptions, model: null });

        // 审阅改动默认用行内 diff；右侧内容可以直接编辑，只折叠没有变化的部分
        this.diff = monaco.editor.createDiffEditor(this.diffWrapper, {
            ...sharedOptions,
            diffWordWrap: 'on',
            renderSideBySide: false,
            renderSideBySideInlineBreakpoint: SIDE_BY_SIDE_MIN_WIDTH,
            originalEditable: false,
            ignoreTrimWhitespace: false,
            renderMarginRevertIcon: false,
            renderGutterMenu: false,
            renderOverviewRuler: false,
            hideUnchangedRegions: { enabled: true, ...FOLD_OPTIONS }
        });

        this._bindCommands(this.standard);
        this._bindCommands(this.diff.getModifiedEditor());
        this._bindReference(this.standard);
        this._bindReference(this.diff.getModifiedEditor());
        this._bindRevert(this.diff.getModifiedEditor());

        new ResizeObserver(() => {
            this.standard.layout();
            this.diff.layout();
        }).observe(this.container);
    }

    _createWrapper(id) {
        const wrapper = document.createElement('div');
        wrapper.id = id;
        wrapper.className = 'editor-instance-wrapper hidden';
        this.container.appendChild(wrapper);
        return wrapper;
    }

    /**
     * 绑定保存和字号快捷键
     * @private
     * @param {Object} editor - Monaco 编辑器
     */
    _bindCommands(editor) {
        const { KeyMod, KeyCode } = monaco;
        const shortcut = (key, run) => editor.addCommand(KeyMod.CtrlCmd | key, run);

        shortcut(KeyCode.KeyS, () => this.onSave());
        shortcut(KeyCode.Equal, () => this._changeFontSize(this.fontSize + 1));
        shortcut(KeyCode.NumpadAdd, () => this._changeFontSize(this.fontSize + 1));
        shortcut(KeyCode.Minus, () => this._changeFontSize(this.fontSize - 1));
        shortcut(KeyCode.NumpadSubtract, () => this._changeFontSize(this.fontSize - 1));
        shortcut(KeyCode.Digit0, () => this._changeFontSize(RESET_FONT_SIZE));
        shortcut(KeyCode.Numpad0, () => this._changeFontSize(RESET_FONT_SIZE));
    }

    /**
     * 把选中的位置引用到输入框，在右键菜单的最前面。快捷键原本是 Monaco 的「选中整行」
     * @private
     * @param {Object} editor - Monaco 编辑器
     */
    _bindReference(editor) {
        editor.addAction({
            id: 'caret.reference',
            label: t('editor.reference'),
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyL],
            contextMenuGroupId: 'navigation',
            contextMenuOrder: 0,
            run: () => {
                const selection = editor.getSelection();
                if (selection) this.onReference?.(selection);
            }
        });
    }

    /**
     * 每处改动的行号旁放一个撤回按钮，右键菜单里也能撤回光标所在的改动
     * @private
     * @param {Object} editor - Diff 编辑器右侧的编辑器
     */
    _bindRevert(editor) {
        editor.updateOptions({ glyphMargin: true });
        this._revertMarks = editor.createDecorationsCollection();
        this.diff.onDidUpdateDiff(() => this._renderRevertMarks());

        editor.onMouseDown(event => {
            if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
            this._revertAt(event.target.position?.lineNumber);
        });
        editor.addAction({
            id: 'caret.revertChange',
            label: t('changes.revert'),
            contextMenuGroupId: 'navigation',
            precondition: null,
            run: () => {
                if (!this.revertEnabled) {
                    window.notify?.alert(t('folder.releaseBusy'), { type: 'warning' });
                    return;
                }
                this._revertAt(editor.getPosition()?.lineNumber);
            }
        });
    }

    /**
     * 打开或关闭撤回
     * @param {boolean} enabled - 能否撤回
     */
    setRevertEnabled(enabled) {
        this.revertEnabled = enabled;
        if (this.diff) this._renderRevertMarks();
    }

    /** 撤回按钮放在改动的第一行；只删了行时放在删除位置的前一行 */
    _changes() {
        if (!this.revertEnabled) return [];
        return (this.diff.getLineChanges() || []).map(change => ({
            change,
            line: Math.max(1, change.modifiedStartLineNumber),
            last: Math.max(1, change.modifiedEndLineNumber || change.modifiedStartLineNumber)
        }));
    }

    _revertAt(lineNumber) {
        if (!lineNumber) return;
        const change = this._changes().find(({ line, last }) => lineNumber >= line && lineNumber <= last)?.change;
        if (change) this.onRevert?.(change, this.diff.getLineChanges());
    }

    _renderRevertMarks() {
        const options = {
            glyphMarginClassName: 'codicon codicon-discard diff-revert',
            glyphMarginHoverMessage: { value: t('changes.revert') }
        };
        this._revertMarks.set(this._changes().map(({ line }) => ({
            range: new monaco.Range(line, 1, line, 1),
            options
        })));
    }

    /**
     * 设置字体大小
     * @param {number} size - 字体大小
     * @returns {boolean} 字号是否变化
     */
    setFontSize(size) {
        const clamped = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, size));
        if (clamped === this.fontSize) return false;
        this.fontSize = clamped;
        this.standard?.updateOptions({ fontSize: clamped });
        this.diff?.updateOptions({ fontSize: clamped });
        return true;
    }

    _changeFontSize(size) {
        if (this.setFontSize(size)) this.onFontSizeChange?.(this.fontSize);
    }

    /**
     * 应用设置里的编辑器选项，审阅改动时同样生效
     * @param {Object} preferences - 设置，字段见 DEFAULT_PREFERENCES
     */
    setPreferences({ fontFamily, tabSize, cursorStyle, wordWrap, lineNumbers, minimap, showWhitespace, diffView, foldUnchanged }) {
        const family = fontFamily.trim();
        const options = {
            fontFamily: family ? `${family}, ${this.defaultFontFamily}` : this.defaultFontFamily,
            detectIndentation: tabSize === 0,
            ...(tabSize === 0 ? {} : { tabSize }),
            cursorStyle,
            lineNumbers: lineNumbers ? 'on' : 'off',
            minimap: { enabled: minimap },
            renderWhitespace: showWhitespace ? 'all' : 'selection'
        };
        const wrap = wordWrap ? 'on' : 'off';
        this.standard?.updateOptions({ ...options, wordWrap: wrap });
        this.diff?.updateOptions({
            ...options,
            diffWordWrap: wrap,
            renderSideBySide: diffView === 'sideBySide',
            hideUnchangedRegions: { enabled: foldUnchanged, ...FOLD_OPTIONS }
        });
    }
}
