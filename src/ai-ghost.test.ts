// @vitest-environment jsdom
import { EditorState } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';
import { AiGhostWidget } from './ai-ghost';

let editor: EditorView | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; document.body.replaceChildren(); });

function render(widget: AiGhostWidget) {
  const doc = 'Already typed';
  editor = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc, extensions: [EditorView.lineWrapping,
      EditorView.decorations.of(Decoration.set([Decoration.widget({ widget, side: 1 }).range(doc.length)])),
    ] }),
  });
  expect(editor.state.sliceDoc()).toBe(doc);
  return editor.contentDOM.querySelector<HTMLElement>('.wb-ai-ghost')!;
}

const breaks = (text: string) => text.match(/\r\n|[\r\n]/g) ?? [];

describe('AI ghost widget', () => {
  it('renders exact source text as inert, non-editable content outside the document', () => {
    const source = ' **bold** [[Note|alias]] <img src=x>\r\n\r\n\tline\n';
    const widget = new AiGhostWidget(source, false, true);
    const ghost = render(widget);
    expect(ghost.textContent).toBe(source);
    expect(ghost.querySelector('strong, img, a')).toBeNull();
    expect(ghost.getAttribute('aria-hidden')).toBe('true');
    expect(ghost.hasAttribute('inert')).toBe(true);
    expect(ghost.getAttribute('contenteditable')).toBe('false');
    expect(widget.ignoreEvent(new Event('click'))).toBe(true);
    expect(widget.lineBreaks).toBe(3);
  });

  it('renders nested emphasis, code, highlights, wiki aliases and link labels in Live Preview', () => {
    const text = ' ***both*** and ==🟩green==, `` *literal* ` ``; [[Note]] [[Note#Heading|alias]], [**read**](https://example.com/a_(b) "title"), and <https://example.com>.';
    const ghost = render(new AiGhostWidget(text, true));
    expect(ghost.textContent).toBe(' both and green, *literal* `; Note alias, read, and https://example.com.');
    expect(ghost.querySelector('em strong')?.textContent).toBe('both');
    expect(ghost.querySelector('mark.wb-highlight-green')?.textContent).toBe('green');
    expect(ghost.querySelector('code')?.textContent).toBe('*literal* `');
    expect(ghost.querySelector('span.wb-ai-ghost-link strong')?.textContent).toBe('read');
  });

  it('keeps resources and HTML literal while dropping link destinations from the DOM', () => {
    const raw = '![image](https://evil.test/image) ![[note.png|embed]] <iframe src="https://evil.test/frame"></iframe> <img src=x onerror=alert(1)> <script>alert(1)</script>';
    const ghost = render(new AiGhostWidget(`${raw} [go](javascript:alert(1)) [[Target|<img src=x onerror=alert(2)>]]`, true));
    expect(ghost.textContent).toBe(`${raw} go <img src=x onerror=alert(2)>`);
    expect(ghost.querySelector('img, iframe, script, a, object, svg, [src], [srcset], [href], [style], [onerror], [tabindex], [role], [data-note], [data-web-link]')).toBeNull();
  });

  it('preserves line breaks and leaves multiline inline constructs literal', () => {
    const text = ' _one_\r\n\r\n**two**\n`first\nsecond`\n';
    const widget = new AiGhostWidget(text, true);
    const ghost = render(widget);
    expect(ghost.textContent).toBe(' one\r\n\r\ntwo\n`first\nsecond`\n');
    expect(breaks(ghost.textContent!)).toEqual(breaks(text));
    expect(widget.lineBreaks).toBe(5);
    expect(ghost.lastElementChild?.textContent).toBe('');
  });

  it('styles standalone headings only and keeps unsupported block syntax literal', () => {
    const continuation = render(new AiGhostWidget('## **Still inline**', true));
    expect(continuation.textContent).toBe('## Still inline');
    expect(continuation.querySelector('.wb-ai-ghost-heading')).toBeNull();
    const standalone = new AiGhostWidget('## **Heading** ##\n\n```md\n**code**\n```', true, true).toDOM(editor!);
    expect(standalone.querySelector('.wb-ai-ghost-heading strong')?.textContent).toBe('Heading');
    expect(standalone.textContent).toBe('Heading\n\n```md\n**code**\n```');
  });

  it('leaves escaped, incomplete, and unresolved markup readable', () => {
    const ghost = render(new AiGhostWidget(String.raw`\*not emphasis* \[[literal]] [missing] [[no alias|]] **still typing`, true));
    expect(ghost.textContent).toBe('*not emphasis* [[literal]] [missing] [[no alias|]] **still typing');
    expect(ghost.children).toHaveLength(0);
  });

  it('compares by text, display mode and first-line context', () => {
    const widget = new AiGhostWidget('text', true);
    expect(widget.eq(new AiGhostWidget('text', true, false))).toBe(true);
    expect(widget.eq(new AiGhostWidget('other', true))).toBe(false);
    expect(widget.eq(new AiGhostWidget('text', false))).toBe(false);
    expect(widget.eq(new AiGhostWidget('text', true, true))).toBe(false);
    expect(widget.lineBreaks).toBe(0);
  });
});
