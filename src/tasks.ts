import { TaskList } from '@lezer/markdown';
import type { MarkdownConfig } from '@lezer/markdown';
import { EditorView, WidgetType } from '@codemirror/view';
import { dismissBackdrop } from './dismiss-backdrop';

// Marker conventions shared by Obsidian's Minimal and Things themes. Case is
// significant (for example i = information, I = idea), except for GFM's X.
const statuses = {
  ' ': { label: 'To do', tone: 'box', path: 'M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z' },
  x: { label: 'Done', tone: 'box', path: 'm6 12 4 4 8-8' },
  '/': { label: 'In progress', tone: 'blue', path: 'M12 3a9 9 0 1 0 0 18V3Zm0 0a9 9 0 0 1 0 18' },
  '-': { label: 'Canceled', tone: 'muted', path: 'M6 12h12' },
  '>': { label: 'Forwarded', tone: 'blue', path: 'M4 12h15m-6-6 6 6-6 6' },
  '<': { label: 'Scheduled', tone: 'violet', path: 'M4 6h16v15H4zM8 3v6m8-6v6M4 11h16m-11 5h.01m3 0h.01m3 0h.01' },
  '?': { label: 'Question', tone: 'accent', path: 'M9 8a3 3 0 1 1 5 2.2c-1.6 1-2 1.8-2 3.8m0 4h.01' },
  '!': { label: 'Important', tone: 'danger', path: 'M12 5v9m0 4h.01' },
  '*': { label: 'Star', tone: 'accent', path: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z' },
  '"': { label: 'Quote', tone: 'muted', path: 'M7 17h3v-6H5c0-3 2-4 4-5m8 11h3v-6h-5c0-3 2-4 4-5' },
  l: { label: 'Location', tone: 'blue', path: 'M20 10c0 5-8 11-8 11s-8-6-8-11a8 8 0 0 1 16 0Zm-5.5 0a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0Z' },
  b: { label: 'Bookmark', tone: 'violet', path: 'M6 4h12v17l-6-4-6 4z' },
  i: { label: 'Information', tone: 'blue', path: 'M12 11v6m0-10h.01m9 5a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z' },
  S: { label: 'Savings', tone: 'blue', path: 'M12 3v18m5-14h-7a2.5 2.5 0 0 0 0 5h4a2.5 2.5 0 0 1 0 5H7' },
  I: { label: 'Idea', tone: 'accent', path: 'M9 18h6m-5 3h4M9 15c0-1.7-3-3-3-6a6 6 0 0 1 12 0c0 3-3 4.3-3 6' },
  p: { label: 'Pro', tone: 'blue', path: 'M12 5v14M5 12h14' },
  c: { label: 'Con', tone: 'danger', path: 'm7 7 10 10M17 7 7 17' },
  f: { label: 'Fire', tone: 'accent', path: 'M12 3c1 5-4 6-4 9-1 0-2-2-2-4-5 7-1 13 6 13 7 0 9-7 6-11-.3 2-1 3-2 3 1-5-3-7-4-10Z' },
  k: { label: 'Key', tone: 'violet', path: 'M14 13a5 5 0 1 0-3-3L4 17v3h3l2-2v-2h2zM16 8h.01' },
  w: { label: 'Win', tone: 'accent', path: 'M8 4h8v6a4 4 0 0 1-8 0zM8 6H4v2a4 4 0 0 0 4 4m8-6h4v2a4 4 0 0 1-4 4m-4 2v5m-4 1h8' },
  u: { label: 'Up', tone: 'blue', path: 'M12 20V4m-6 6 6-6 6 6' },
  d: { label: 'Down', tone: 'muted', path: 'M12 4v16m-6-6 6 6 6-6' },
} as const;

export type TaskStatus = keyof typeof statuses;
const choices = Object.keys(statuses) as TaskStatus[];
export function taskStatus(marker: string): TaskStatus | undefined {
  if (marker === 'X') return 'x';
  return Object.hasOwn(statuses, marker) ? marker as TaskStatus : undefined;
}

export function taskAppearance(status: TaskStatus) {
  return { ...statuses[status], filled: status !== ' ' };
}

// Keep Lezer's Task/TaskMarker structure and styles, but recognize the
// additional statuses only at the beginning of a list item's first block.
export const alternateTasks: MarkdownConfig = {
  defineNodes: TaskList.defineNodes,
  parseBlock: [{
    name: 'TaskList', after: 'SetextHeading',
    leaf(cx, leaf) {
      if (cx.parentType().name !== 'ListItem' || !/^\[.\](?:[ \t]|$)/.test(leaf.content) || taskStatus(leaf.content[1]) === undefined) return null;
      return {
        nextLine: () => false,
        finish(ctx, item) {
          ctx.addLeafElement(item, ctx.elt('Task', item.start, item.start + item.content.length, [
            ctx.elt('TaskMarker', item.start, item.start + 3),
            ...ctx.parser.parseInline(item.content.slice(3), item.start + 3),
          ]));
          return true;
        },
      };
    },
  }],
};

const widgets = new WeakMap<HTMLElement, { task: TaskCheckbox; path: SVGPathElement; close?: () => void }>();
const svgNS = 'http://www.w3.org/2000/svg';

function icon(doc: Document, path: string) {
  const svg = doc.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const shape = doc.createElementNS(svgNS, 'path');
  shape.setAttribute('d', path);
  svg.append(shape);
  return { svg, shape };
}

function styleBox(box: HTMLElement, status: TaskStatus) {
  const { tone, filled } = taskAppearance(status);
  box.dataset.tone = tone;
  box.toggleAttribute('data-filled', filled);
}

function changeStatus(view: EditorView, button: HTMLElement, next: TaskStatus) {
  const data = widgets.get(button);
  if (!data || view.state.readOnly || data.task.status === next) return;
  const { from } = data.task;
  view.dispatch({ changes: { from: from + 1, to: from + 2, insert: next }, userEvent: 'input' });
}

function showStatuses(view: EditorView, button: HTMLButtonElement) {
  const data = widgets.get(button);
  if (!data || data.close || view.state.readOnly) return;
  const doc = button.ownerDocument;
  const popup = doc.createElement('dialog');
  popup.className = 'wb-task-status legible';
  popup.setAttribute('aria-label', 'Task status');
  const title = doc.createElement('h2');
  title.textContent = 'Task status';
  popup.append(title);
  const options = doc.createElement('div');
  options.className = 'wb-task-status-options';
  popup.append(options);
  const remove = () => {
    if (data.close !== remove) return;
    data.close = undefined;
    backdrop.destroy();
    if (popup.open) popup.close();
    popup.remove();
  };
  const backdrop = dismissBackdrop(popup, remove);
  data.close = remove;
  popup.addEventListener('close', remove, { once: true });
  popup.addEventListener('cancel', event => { event.preventDefault(); remove(); });
  for (const status of choices) {
    const option = doc.createElement('button');
    option.type = 'button';
    const box = doc.createElement('span');
    box.className = 'wb-task-box';
    box.setAttribute('aria-hidden', 'true');
    styleBox(box, status);
    box.append(icon(doc, statuses[status].path).svg);
    const label = doc.createElement('span');
    label.textContent = statuses[status].label;
    const key = doc.createElement('kbd');
    key.textContent = `[${status === ' ' ? '\u00a0' : status}]`;
    option.append(box, label, key);
    option.setAttribute('aria-pressed', String(status === data.task.status));
    option.autofocus = status === data.task.status;
    option.addEventListener('click', () => { remove(); changeStatus(view, button, status); });
    options.append(option);
  }
  options.addEventListener('keydown', event => {
    const buttons = [...options.querySelectorAll('button')];
    let next = buttons.findIndex(option => option === doc.activeElement);
    if (next < 0 || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    switch (event.key) {
      case 'ArrowLeft': next--; break;
      case 'ArrowRight': next++; break;
      case 'ArrowUp': next -= 2; break;
      case 'ArrowDown': next += 2; break;
      case 'Home': next = 0; break;
      case 'End': next = buttons.length - 1; break;
      default: return;
    }
    event.preventDefault();
    buttons[Math.max(0, Math.min(next, buttons.length - 1))].focus();
  });
  button.focus({ preventScroll: true });
  view.dom.append(popup);
  popup.showModal();
  const anchor = button.getBoundingClientRect();
  const { width, height } = popup.getBoundingClientRect();
  const { clientWidth, clientHeight } = doc.documentElement;
  popup.style.left = `${Math.max(8, Math.min(anchor.left, clientWidth - width - 8))}px`;
  popup.style.top = `${Math.max(8, Math.min(anchor.bottom + 5, clientHeight - height - 8))}px`;
}

export class TaskCheckbox extends WidgetType {
  readonly status: TaskStatus;
  constructor(marker: string, readonly from: number) { super(); this.status = taskStatus(marker) ?? ' '; }
  eq(other: TaskCheckbox) { return this.status === other.status && this.from === other.from; }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'wb-checkbox wb-task-box';
    const { svg, shape } = icon(doc, '');
    button.append(svg);
    widgets.set(button, { task: this, path: shape });
    this.updateDOM(button);
    button.addEventListener('mousedown', event => { if (event.button === 0) event.preventDefault(); });
    button.addEventListener('click', () => {
      const task = widgets.get(button)?.task;
      if (task?.status === ' ' || task?.status === 'x') changeStatus(view, button, task.status === 'x' ? ' ' : 'x');
      else showStatuses(view, button);
    });
    const open = (event: Event) => { event.preventDefault(); showStatuses(view, button); };
    button.addEventListener('contextmenu', open);
    button.addEventListener('keydown', event => {
      if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') open(event);
    });
    return button;
  }
  updateDOM(button: HTMLElement) {
    const data = widgets.get(button)!;
    data.task = this;
    const { label, tone, path } = statuses[this.status];
    styleBox(button, this.status);
    button.title = `${label} · Right-click for statuses`;
    button.setAttribute('aria-label', `Markdown task: ${label}`);
    button.setAttribute('aria-haspopup', 'dialog');
    if (tone === 'box') {
      button.setAttribute('role', 'checkbox');
      button.setAttribute('aria-checked', String(this.status === 'x'));
    } else {
      button.removeAttribute('role');
      button.removeAttribute('aria-checked');
    }
    data.path.setAttribute('d', path);
    return true;
  }
  destroy(button: HTMLElement) { widgets.get(button)?.close?.(); }
}
