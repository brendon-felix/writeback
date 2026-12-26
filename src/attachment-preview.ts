import { WidgetType, type EditorView } from '@codemirror/view';
import { loadVaultImage } from './image-preview';
import { canvasPreview } from './canvas-preview';
import { attachmentLink, ignoreAttachmentWidgetEvent } from './attachment-link';

const audio: Record<string, string> = { flac: 'audio/flac', m4a: 'audio/mp4', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', '3gp': 'audio/3gpp' };
const video: Record<string, string> = { mkv: 'video/x-matroska', mov: 'video/quicktime', mp4: 'video/mp4', ogv: 'video/ogg', webm: 'video/webm' };

export function attachmentSpec(raw: string, label: string, wiki = true) {
  let [path, fragment] = raw.trim().split('#', 2);
  if (!path || /^(?:[a-z][a-z\d+.-]*:|\/\/|\\)/i.test(path)) return;
  try { if (!wiki) path = decodeURIComponent(path); } catch { return; }
  const ext = /\.([a-z\d]+)$/i.exec(path)?.[1].toLowerCase() ?? '';
  const kind: 'pdf' | 'canvas' | 'audio' | 'video' | undefined = ext === 'pdf' || ext === 'canvas' ? ext : Object.hasOwn(audio, ext) ? 'audio' : Object.hasOwn(video, ext) ? 'video' : undefined;
  if (!kind) return;
  const options = new URLSearchParams(fragment);
  const number = (key: string, fallback: number, max: number, min = 1) => {
    const value = options.get(key) ?? '';
    return /^[1-9]\d{0,6}$/.test(value) ? Math.min(max, Math.max(min, Number(value))) : fallback;
  };
  return { path, wiki, label: label.trim() || path.split('/').at(-1)!, kind, mime: audio[ext] ?? video[ext], page: number('page', 1, 100000), height: number('height', 420, 1200, 100) };
}

type Spec = NonNullable<ReturnType<typeof attachmentSpec>>;
const lifetimes = new WeakMap<HTMLElement, AbortController>();
export class AttachmentWidget extends WidgetType {
  constructor(readonly spec: Spec, readonly from: number, readonly block: boolean, readonly file?: string) { super(); }
  eq(other: AttachmentWidget) {
    const a = this.spec, b = other.spec;
    return this.from === other.from && this.file === other.file && this.block === other.block && a.path === b.path && a.wiki === b.wiki && a.label === b.label && a.page === b.page && a.height === b.height;
  }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const host = doc.createElement(this.block ? 'div' : 'span');
    host.className = 'wb-attachment';
    const caption = doc.createElement('span');
    caption.className = 'wb-wiki-source';
    caption.textContent = this.spec.label;
    attachmentLink(caption, this.spec.path, this.spec.wiki, this.spec.label, this.spec.kind === 'pdf' ? `page=${this.spec.page}` : undefined);
    const body = doc.createElement(this.block ? 'div' : 'span');
    const fallback = (text: string) => {
      body.textContent = text;
      body.removeAttribute('aria-busy');
      caption.classList.add('wb-wiki-unresolved');
      view.requestMeasure();
    };
    host.append(caption);
    if (!view.state.readOnly) {
      const edit = doc.createElement('button');
      edit.type = 'button'; edit.textContent = 'Edit';
      edit.setAttribute('aria-label', 'Edit attachment source');
      edit.onclick = () => { view.dispatch({ selection: { anchor: this.from } }); view.focus(); };
      host.append(edit);
    }
    host.append(body);
    body.className = 'wb-attachment-body';
    body.textContent = 'Loading attachment…';
    body.setAttribute('aria-busy', 'true');
    const lifetime = new AbortController();
    const { signal } = lifetime;
    lifetimes.set(host, lifetime);
    const load = view.state.facet(loadVaultImage);
    void load?.(this.spec.path, this.spec.wiki).then(async bytes => {
      if (signal.aborted) return;
      if (this.spec.kind === 'canvas') body.replaceChildren(canvasPreview(doc, bytes));
      else if (this.spec.kind === 'pdf') {
        const { renderPdf } = await import('./pdf-preview');
        if (!signal.aborted) await renderPdf(body, bytes, this.spec.page, this.spec.height, signal, () => view.requestMeasure());
      } else {
        const media = this.spec.kind === 'audio' ? doc.createElement('audio') : doc.createElement('video');
        media.controls = true;
        media.preload = 'metadata';
        media.setAttribute('aria-label', this.spec.label);
        const url = URL.createObjectURL(new Blob([bytes], { type: this.spec.mime }));
        signal.addEventListener('abort', () => { media.removeAttribute('src'); media.load(); URL.revokeObjectURL(url); }, { once: true });
        media.addEventListener('loadedmetadata', () => { if (!signal.aborted) view.requestMeasure(); });
        media.addEventListener('error', () => { if (!signal.aborted) fallback('This audio or video format is not playable in this system WebView.'); });
        media.src = url;
        body.replaceChildren(media);
      }
      body.removeAttribute('aria-busy');
      if (!signal.aborted) view.requestMeasure();
    }).catch(error => { if (!signal.aborted) fallback(String(error instanceof Error ? error.message : error)); });
    return host;
  }
  ignoreEvent(event: Event) { return ignoreAttachmentWidgetEvent(event); }
  destroy(dom: HTMLElement) { lifetimes.get(dom)?.abort(); }
}
