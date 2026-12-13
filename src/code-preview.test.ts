// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { livePreview } from './preview';
import { newEditorState, previewMode } from './editor';

let view: EditorView | undefined;
afterEach(() => {
  view?.destroy();
  vi.restoreAllMocks();
});
function editor(text: string) {
  return view = new EditorView({
    parent: document.body,
    state: newEditorState(text, { anchor: 0, head: 0 }, true, false, { onUpdate() {}, follow() {} }),
  });
}

it('reveals only the fenced block under the pointer or editor selection', () => {
  const text = 'Intro\n\n```js\nx()\n```\n\n~~~~\ny()\n~~~~';
  const view = editor(text);
  expect(view.dom.querySelectorAll('.wb-code-fence')).toHaveLength(4);
  expect(view.dom.querySelectorAll('.wb-code-revealed')).toHaveLength(0);
  const line = [...view.dom.querySelectorAll('.wb-code-line')].find(line => line.textContent === 'y()')!;
  line.dispatchEvent(new Event('pointerover', { bubbles: true }));
  expect([...view.dom.querySelectorAll('.wb-code-revealed .wb-code-fence')].map(e => e.textContent)).toEqual(['~~~~', '~~~~']);
  view.contentDOM.dispatchEvent(new Event('pointerleave'));
  expect(view.dom.querySelectorAll('.wb-code-revealed')).toHaveLength(0);
  view.dispatch({ selection: { anchor: text.indexOf('x()') } });
  expect([...view.dom.querySelectorAll('.wb-code-revealed .wb-code-fence')].map(e => e.textContent)).toEqual(['```js', '```']);
  view.dispatch({ effects: previewMode.reconfigure([]) });
  expect(view.dom.querySelector('.wb-code-copy')).toBeNull();
  expect(view.state.sliceDoc()).toBe(text);
  view.dispatch({ effects: previewMode.reconfigure(livePreview) });
  expect(view.dom.querySelector('.wb-code-copy')).not.toBeNull();
});

it('copies only the code, preserving its whitespace and leaving the note and caret alone', async () => {
  const text = 'Intro\n\n> ````text\n>   first  \n>\n> ```\n> \tlast\n> ````';
  const view = editor(text);
  const writeText = vi.fn(async (_text: string) => {});
  const before = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    const button = view.dom.querySelector<HTMLButtonElement>('.wb-code-copy button')!;
    const icon = () => button.querySelector('svg[aria-hidden="true"] path')?.getAttribute('d');
    const status = () => view.dom.querySelector('[role="status"]')?.textContent;
    const copyIcon = icon();
    expect(copyIcon).toBeTruthy();
    expect(button.getAttribute('aria-label')).toBe('Copy code');
    button.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('  first  \n\n```\n\tlast'));
    await vi.waitFor(() => expect(status()).toBe('Code copied to clipboard'));
    const successIcon = icon();
    expect(successIcon).toBeTruthy();
    expect(successIcon).not.toBe(copyIcon);
    writeText.mockRejectedValueOnce(new Error('Clipboard unavailable'));
    button.click();
    await vi.waitFor(() => expect(status()).toBe('Could not copy code to clipboard'));
    expect(icon()).toBeTruthy();
    expect([copyIcon, successIcon]).not.toContain(icon());
    expect(button.textContent).toBe('');
    expect(view.state.selection.main.head).toBe(0);
    expect(view.state.sliceDoc()).toBe(text);
  } finally {
    if (before) Object.defineProperty(navigator, 'clipboard', before);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});
