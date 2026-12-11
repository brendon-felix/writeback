// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { newEditorState, previewMode, sourceDisplay } from './editor';
import { iframeEmbed, providerEmbed } from './web-embed';

const rects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');
beforeAll(() => { if (!rects) Object.defineProperty(Range.prototype, 'getClientRects', { value: () => [], configurable: true }); });
afterAll(() => { if (!rects) Reflect.deleteProperty(Range.prototype, 'getClientRects'); });

function frameFor(url: string) {
  const node = document.createElement('iframe');
  node.setAttribute('src', url);
  return iframeEmbed(node);
}

describe('web embeds', () => {
  it('only frames HTTPS destinations with public-looking hostnames and no credentials', () => {
    expect(frameFor('https://example.org/page?x=1#heading')).toMatchObject({ frame: 'https://example.org/page?x=1#heading', height: 360 });
    for (const url of ['http://example.org/', 'https://127.1/', 'https://[::1]/', 'https://localhost./', 'https://dev.local/', 'https://example.org:8080/']) {
      expect(frameFor(url)).toMatchObject({ url: expect.any(String), frame: undefined, reason: expect.any(String) });
    }
    for (const url of ['javascript:alert(1)', '//example.org/', 'data:text/html,hi', 'file:///tmp/a', 'https://user:pass@example.org/']) {
      expect(frameFor(url)).toBeUndefined();
    }
  });

  it('recognizes provider URLs without matching impostor hosts or sending along tracking parameters', () => {
    const post = providerEmbed('https://x.com/obsdmd/status/1580548874246443010?s=20', '');
    expect(post).toMatchObject({ title: 'X / Twitter post', post: 'https://x.com/obsdmd/status/1580548874246443010' });
    expect(providerEmbed('https://twitter.com.example.org/user/status/123', '')).toBeUndefined();
    expect(providerEmbed('https://x.com/user/status/invalid123', '')).toBeUndefined();
    expect(providerEmbed('https://youtu.be/NnTvZWp5Q7o?t=1m12s&autoplay=1', '')?.youtube).toEqual({ id: 'NnTvZWp5Q7o', start: 72 });
    for (const url of ['https://www.youtube.com/watch?v=NnTvZWp5Q7o', 'https://youtu.be/NnTvZWp5Q7o', 'https://www.youtube-nocookie.com/embed/NnTvZWp5Q7o']) {
      expect(providerEmbed(url, '')).toMatchObject({ title: 'YouTube video', youtube: { id: 'NnTvZWp5Q7o', start: 0 } });
      expect(frameFor(url)?.frame).toBeUndefined();
    }
  });

  it('fetches a bounded, inert X post only on request and cancels it when the widget is removed', async () => {
    const source = 'Intro\n\n![](https://twitter.com/obsdmd/status/1580548874246443010?s=1)';
    const parent = document.body.appendChild(document.createElement('div'));
    const response = { html: '<blockquote><p>A public post</p><script>bad()</script><img src="https://tracker.test/pixel"><iframe src="https://tracker.test"></iframe><a href="https://x.com/obsdmd">Author</a></blockquote>' };
    const fetchPost = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(response));
    const view = new EditorView({ parent, state: newEditorState(source, { anchor: 0, head: 0 }, true, false, { onUpdate() {}, follow() {} }) });
    try {
      const button = parent.querySelector<HTMLButtonElement>('.wb-web-embed button')!;
      expect(fetchPost).not.toHaveBeenCalled();
      button.click();
      await vi.waitFor(() => expect(parent.querySelector('.wb-web-post p')?.textContent).toBe('A public post'));
      expect(parent.querySelector('.wb-web-post img, .wb-web-post iframe, .wb-web-post script')).toBeNull();
      const request = new URL(String(fetchPost.mock.calls[0][0]));
      const options = fetchPost.mock.calls[0][1]!;
      expect(request.origin + request.pathname).toBe('https://publish.x.com/oembed');
      expect(request.searchParams.get('url')).toBe('https://x.com/obsdmd/status/1580548874246443010');
      expect(options).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
      button.click();
      expect(options.signal?.aborted).toBe(true);
      fetchPost.mockImplementationOnce(async () => Response.json({ html: 'a'.repeat(65_536) }));
      button.click();
      await vi.waitFor(() => expect(parent.querySelector('[role=status]')?.textContent).toContain('could not load'));
      expect(parent.querySelector('.wb-web-post')?.textContent).toBe('');
      view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
      expect(fetchPost.mock.calls[1][1]?.signal?.aborted).toBe(true);
      expect(parent.querySelector('.wb-web-post')).toBeNull();
      expect(view.state.sliceDoc()).toBe(source);
    } finally { view.destroy(); parent.remove(); fetchPost.mockRestore(); }
  });

  it('loads explicitly in a new sandbox, ignores note-supplied permissions, unloads and preserves source', () => {
    const url = 'https://example.org/embedded';
    const source = `Intro\n\n<iframe src="${url}" title="Sample" width="450" height="99999" sandbox="allow-same-origin allow-top-navigation" srcdoc="&lt;p&gt;Do not render&lt;/p&gt;" allow="camera *" onload="bad()"></iframe>\n\n![](https://x.com/obsdmd/status/1580548874246443010)\n\n![](https://www.youtube.com/watch?v=NnTvZWp5Q7o)`;
    const parent = document.body.appendChild(document.createElement('div'));
    const openWeb = vi.fn();
    const view = new EditorView({ parent, state: newEditorState(source, { anchor: 0, head: 0 }, true, false, { onUpdate() {}, follow() {}, openWeb }) });
    try {
      const cards = parent.querySelectorAll<HTMLElement>('.wb-web-embed');
      expect(cards).toHaveLength(3);
      expect(parent.querySelector('iframe')).toBeNull();
      expect(cards[0].style.inlineSize).toBe('450px');
      expect(cards[2].querySelector('button')).toBeNull();
      const toggle = cards[0].querySelector('button')!;
      expect(toggle.textContent).toBe('Load preview');
      toggle.click();
      const frame = cards[0].querySelector('iframe')!;
      expect(frame.src).toBe(url);
      expect(frame.title).toBe('Sample');
      expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
      expect(frame.getAttribute('allow')).toContain("camera 'none'");
      expect(frame.getAttribute('style')).toContain('900px');
      expect(frame.getAttribute('srcdoc')).toBeNull();
      expect(frame.getAttribute('onload')).toBeNull();
      expect(frame.referrerPolicy).toBe('no-referrer');
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      toggle.click();
      expect(parent.querySelector('iframe')).toBeNull();
      cards[2].querySelector<HTMLElement>('[data-web-link]')!.click();
      expect(openWeb).toHaveBeenCalledWith('https://www.youtube.com/watch?v=NnTvZWp5Q7o');
      toggle.click();
      view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
      expect(parent.querySelector('iframe, .wb-web-embed')).toBeNull();
      expect(view.state.sliceDoc()).toBe(source);
    } finally { view.destroy(); parent.remove(); }
  });
});
