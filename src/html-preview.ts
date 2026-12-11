import { applyHtmlFormatting } from './html-style';

const htmlNamespace = 'http://www.w3.org/1999/xhtml';
const tags = new Set(`a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i ins kbd li main mark ol p pre q rp rt ruby s samp section small span strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr`.split(' '));
const drop = new Set('audio button canvas embed form iframe input link math meta noscript object script select style svg template textarea video'.split(' '));

// URLs in notes are inert until a deliberate click. Every app-side opener
// must validate again before handing a URL to the operating system.
export function webLink(value: string) {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Relative or invalid URL. */ }
  return undefined;
}

export function setWebLink(element: HTMLElement, value: string) {
  const url = webLink(value);
  if (!url) return false;
  element.dataset.webLink = url;
  element.setAttribute('role', 'link');
  element.tabIndex = 0;
  return true;
}

const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const rawTextTags = new Set('iframe script style textarea title xmp'.split(' '));

/** Lezer ends HTML blocks at blank lines, even if a root tag is still open.
 * Do not let the browser silently repair that fragment into a preview. */
export function completeHtmlBlock(source: string) {
  if (/\n[\t \r]*\n/.test(source)) return false;
  const tokens = /<!--[\s\S]*?-->|<![^>]*>|<\?[^>]*\?>|<(\/?)([a-z][a-z0-9:-]*)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi;
  let root = '', depth = 0;
  for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
    if (!token[2]) continue;
    const name = token[2].toLowerCase();
    if (!token[1] && rawTextTags.has(name)) {
      const end = new RegExp(`</${name}\\s*>`, 'gi');
      end.lastIndex = tokens.lastIndex;
      if (!end.exec(source)) return false;
      tokens.lastIndex = end.lastIndex;
      continue;
    }
    if (depth && name === root) {
      depth += token[1] ? -1 : 1;
    } else if (!depth) {
      if (token[1]) return false;
      if (!voidTags.has(name)) { root = name; depth = 1; }
    }
  }
  return depth === 0;
}

type HtmlPreviewOptions = { noteFormatting?: boolean; previewFrame?: (element: Element) => Node | undefined };

// Parse into a template (inert, including subresource requests), then rebuild.
// IDs, handlers, resource attributes and arbitrary CSS never enter the app DOM.
export function renderSafeHtml(doc: Document, source: string, { noteFormatting, previewFrame }: HtmlPreviewOptions = {}): DocumentFragment {
  const fragment = doc.createDocumentFragment();
  const template = doc.createElement('template');
  template.innerHTML = source;
  let budget = 4000;
  function copy(parent: Node, child: Node, depth: number) {
    if (--budget < 0 || depth > 64) return;
    if (child.nodeType === 3) { parent.appendChild(doc.createTextNode(child.nodeValue ?? '')); return; }
    if (child.nodeType !== 1) return;
    const input = child as Element;
    const name = input.localName;
    if (input.namespaceURI !== htmlNamespace) return;
    if (name === 'iframe' && previewFrame) {
      const preview = previewFrame(input);
      if (preview) parent.appendChild(preview);
      return;
    }
    if (drop.has(name)) return;
    if (!tags.has(name)) {
      for (const nested of input.childNodes) copy(parent, nested, depth + 1);
      return;
    }
    const output = doc.createElement(name);
    if (noteFormatting) applyHtmlFormatting(doc, input, output);
    for (const attr of ['title', 'lang', 'dir']) {
      const value = input.getAttribute(attr);
      if (value !== null && (attr !== 'dir' || /^(?:ltr|rtl|auto)$/i.test(value))) output.setAttribute(attr, value);
    }
    if (name === 'details' && input.hasAttribute('open')) output.setAttribute('open', '');
    if (name === 'a') setWebLink(output, input.getAttribute('href') ?? '');
    for (const [attribute, allowed] of [
      ['colspan', name === 'td' || name === 'th'], ['rowspan', name === 'td' || name === 'th'],
      ['span', name === 'col' || name === 'colgroup'], ['start', name === 'ol'], ['value', name === 'li'],
    ] as const) {
      const value = input.getAttribute(attribute);
      if (allowed && value && /^-?\d{1,3}$/.test(value)) output.setAttribute(attribute, value);
    }
    if (name === 'th' && /^(?:col|colgroup|row|rowgroup)$/.test(input.getAttribute('scope') ?? '')) {
      output.setAttribute('scope', input.getAttribute('scope')!);
    }
    parent.appendChild(output);
    for (const nested of input.childNodes) copy(output, nested, depth + 1);
  }
  for (const child of template.content.childNodes) copy(fragment, child, 0);
  return fragment;
}

export function decodeEntity(doc: Document, source: string) {
  if (!/^&(?:#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z\d]*);$/.test(source)) return source;
  const decoder = doc.createElement('textarea');
  decoder.innerHTML = source;
  return decoder.value;
}