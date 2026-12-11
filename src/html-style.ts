// Note styles are presentation only. Never copy a style attribute, rule,
// selector or class verbatim to the document.
export const snippetLimit = 16_384;
const color = '(?:#[0-9a-f]{3,8}|[a-z]+|(?:rgb|rgba|hsl|hsla)\\([\\d.,%+\\-/\\s]+\\))';
const colors = new RegExp(`^${color}(?:\\s+${color}){0,3}$`, 'i');
const family = /^[\p{L}\p{M}\p{N}\s_'",-]+$/u;
const size = /^(\d+(?:\.\d+)?|\.\d+)(px|em|rem|%)?$/i;
const classes = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/;
const prefix = 'wb-author-html-';

function boundedSize(value: string, px: number, relative: number, percent = 0, number = 0) {
  const match = size.exec(value);
  if (!match) return false;
  const units = match[2]?.toLowerCase();
  const amount = Number(match[1]);
  return amount <= (units === 'px' ? px : units === '%' ? percent : units ? relative : number);
}

function presentation(property: string, value: string) {
  if (value.length > 200) return false;
  switch (property) {
    case 'color': case 'background-color': case 'border-color': case 'text-decoration-color':
      return colors.test(value);
    case 'font-family': return family.test(value);
    case 'font-size': return /^(?:xx-small|x-small|small|medium|large|x-large|xx-large|smaller|larger)$/i.test(value) || boundedSize(value, 96, 4, 400);
    case 'font-style': return /^(?:normal|italic|oblique)$/i.test(value);
    case 'font-weight': return /^(?:normal|bold|bolder|lighter|[1-9]00)$/i.test(value);
    case 'font-variant': return /^(?:normal|small-caps)$/i.test(value);
    case 'line-height': return value === 'normal' || boundedSize(value, 120, 4, 400, 4);
    case 'letter-spacing': return value === 'normal' || boundedSize(value, 10, 0.5);
    case 'text-align': return /^(?:start|end|left|right|center|justify)$/i.test(value);
    case 'text-decoration': case 'text-decoration-line': return /^(?:none|(?:underline|overline|line-through)(?:\s+(?:underline|overline|line-through)){0,2})$/i.test(value);
    case 'text-decoration-style': return /^(?:solid|double|dotted|dashed|wavy)$/i.test(value);
    case 'text-transform': return /^(?:none|capitalize|uppercase|lowercase)$/i.test(value);
    case 'border-style': return /^(?:none|solid|double|dotted|dashed)$/i.test(value);
    case 'border-width': case 'border-radius': case 'padding':
      return value.split(/\s+/).length <= 4 && value.split(/\s+/).every(v => boundedSize(v, 24, 1.5));
    default: return false;
  }
}

function declarations(doc: Document, source: string) {
  const input = doc.createElement('span').style;
  input.cssText = source;
  const safe = doc.createElement('span').style;
  for (const property of Array.from(input)) {
    const value = input.getPropertyValue(property).trim();
    // Deliberately discard !important: inline formatting can override a class.
    if (presentation(property, value)) safe.setProperty(property, value);
  }
  return safe.cssText;
}

export function applyHtmlFormatting(doc: Document, input: Element, output: HTMLElement) {
  const names = (input.getAttribute('class') ?? '').slice(0, 512).split(/[\t\n\f\r ]+/);
  for (const name of names.filter(name => classes.test(name)).slice(0, 12)) output.classList.add(prefix + name);
  const source = input.getAttribute('style');
  if (source && source.length <= 2048) output.style.cssText = declarations(doc, source);
}

/** A bounded subset of CSS snippets for HTML class styling, not app themes. */
export function htmlSnippet(doc: Document, source: string) {
  if (source.length > snippetLimit) return '';
  let css = '';
  // Only accept flat rules. Reject the entire snippet on nested rules/at-rules
  // so selectors cannot escape their original context by error recovery.
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  const rule = /\s*([^{}]+)\{([^{}]*)\}/gy;
  while (rule.lastIndex < text.length) {
    const match = rule.exec(text);
    if (!match || match[1].includes('@')) return '';
    const selectors = match[1].split(',').map(part => {
      const selector = /^(?:\.([a-zA-Z_][a-zA-Z0-9_-]{0,63})\s+)?(?:(span|div))?\.([a-zA-Z_][a-zA-Z0-9_-]{0,63})$/.exec(part.trim());
      return selector && `${selector[1] ? `.wb-note-property-${selector[1]} ` : ''}${selector[2] ?? ''}.${prefix}${selector[3]}`;
    });
    if (selectors.some(selector => !selector)) continue;
    const style = declarations(doc, match[2]);
    if (style) css += `${selectors.join(', ')} { ${style} }\n`;
  }
  return css;
}
