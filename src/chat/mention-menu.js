/**
 * @fileoverview 引用文件的补全列表
 * @description 在输入框里打 @ 时列出项目里的文件和文件夹。焦点一直留在输入框，用上下键选择，回车或 Tab 填入
 * @module mention-menu
 */

import { completeMention, mentionAt, rankPaths, withDirectories } from './mentions.js';

/** 这些键会移动光标，松开后重新判断光标是否还在引用上 */
const CARET_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);

export class MentionMenu {
    /**
     * @param {HTMLTextAreaElement} input - 输入框
     * @param {HTMLElement} element - 列表
     * @param {Object} source - 数据来源
     * @param {Function} source.paths - 返回已知的文件路径
     * @param {Function} source.refresh - 重新扫描项目文件，返回 Promise
     * @param {Function} source.preferred - 返回优先显示的路径
     * @param {Function} source.onPick - 填入路径后调用
     */
    constructor(input, element, source) {
        this.input = input;
        this.element = element;
        this.source = source;

        /** 正在输入的引用，没有时为 null */
        this.mention = null;
        this.items = [];
        this.active = 0;
        this._scan = 0;

        // 点选时焦点留在输入框
        element.addEventListener('mousedown', event => event.preventDefault());
        element.addEventListener('click', (event) => {
            const option = event.target.closest('[role="option"]');
            if (option) this._pick(Number(option.dataset.index));
        });
        input.addEventListener('input', (event) => {
            // 输入法组字时等组完再看
            if (!event.isComposing) this.update();
        });
        input.addEventListener('compositionend', () => this.update());
        input.addEventListener('click', () => this.update());
        input.addEventListener('keyup', (event) => {
            if (CARET_KEYS.has(event.key)) this.update();
        });
        input.addEventListener('blur', () => this.close());
    }

    get isOpen() {
        return !this.element.hidden;
    }

    /** 输入内容或光标位置变化后调用 */
    update() {
        const { input } = this;
        const mention = input.selectionStart === input.selectionEnd ? mentionAt(input.value, input.selectionStart) : null;
        if (!mention) {
            this.close();
            return;
        }
        const starting = !this.mention;
        this.mention = mention;
        this.active = 0;
        this._render();
        // 每次开始输入 @ 时重新扫描，新建和删除的文件才对得上
        if (starting) this._rescan();
    }

    async _rescan() {
        const scan = ++this._scan;
        await this.source.refresh().catch(() => {});
        if (scan === this._scan && this.mention) this._render();
    }

    /**
     * 处理输入框的按键
     * @param {KeyboardEvent} event - 按键事件
     * @returns {boolean} 列表是否处理了这个按键
     */
    handleKey(event) {
        if (!this.isOpen) return false;
        switch (event.key) {
            case 'ArrowDown':
                this._move(1);
                break;
            case 'ArrowUp':
                this._move(-1);
                break;
            case 'Enter':
            case 'Tab':
                this._pick(this.active);
                break;
            case 'Escape':
                this.close();
                // 运行中按 Esc 会停止 Agent，这一下只关列表
                event.stopPropagation();
                break;
            default:
                return false;
        }
        event.preventDefault();
        return true;
    }

    close() {
        this.mention = null;
        this._scan++;
        this._hide();
    }

    _hide() {
        this.items = [];
        this.element.hidden = true;
        this.element.replaceChildren();
        this.input.removeAttribute('aria-activedescendant');
    }

    _move(step) {
        this.active = (this.active + step + this.items.length) % this.items.length;
        this._draw();
    }

    _pick(index) {
        const path = this.items[index];
        if (!path || !this.mention) return;
        const { input } = this;
        const { value, caret } = completeMention(input.value, this.mention.start, input.selectionStart, path);
        input.value = value;
        input.setSelectionRange(caret, caret);
        this.source.onPick?.();
        // 选了文件夹时接着列出它里面的内容
        this.update();
    }

    _render() {
        const paths = withDirectories(this.source.paths());
        const items = rankPaths(paths, this.mention.query, { preferred: this.source.preferred() });
        if (items.length === 0) {
            this._hide();
            return;
        }
        // 扫描完成后列表可能变了，尽量留在原来选中的那一项上
        const kept = items.indexOf(this.items[this.active]);
        this.items = items;
        this.active = Math.max(0, kept);
        this.element.hidden = false;
        this._draw();
    }

    _draw() {
        const options = this.items.map((path, index) => {
            const option = document.createElement('button');
            option.type = 'button';
            option.tabIndex = -1;
            option.id = `mention-option-${index}`;
            option.className = 'select-option';
            option.role = 'option';
            option.dataset.index = index;
            option.setAttribute('aria-selected', String(index === this.active));

            const split = path.lastIndexOf('/', path.length - 2) + 1;
            const directory = document.createElement('span');
            directory.className = 'mention-directory';
            directory.textContent = path.slice(0, split);
            option.append(directory, path.slice(split));
            return option;
        });
        this.element.replaceChildren(...options);
        options[this.active].scrollIntoView({ block: 'nearest' });
        this.input.setAttribute('aria-activedescendant', `mention-option-${this.active}`);
    }
}
