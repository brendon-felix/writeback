const delay = 450, gap = 8, edge = 8;

/** Name the `data-tip` control under the pointer or keyboard focus, with its `data-keys`. */
export function tooltips(root: HTMLElement) {
  let tip: HTMLElement | undefined, target: HTMLElement | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  let hidden = 0;

  function hide() {
    clearTimeout(timer);
    if (tip) hidden = performance.now();
    tip?.remove();
    tip = undefined;
  }

  function show() {
    // An open menu takes the tooltip's place.
    if (!target?.isConnected || target.getAttribute('aria-expanded') === 'true') return;
    const pane = root.parentElement!, around = pane.getBoundingClientRect(), box = target.getBoundingClientRect();
    tip = document.createElement('div');
    tip.className = 'board-tip legible';
    tip.setAttribute('aria-hidden', 'true'); // Controls carry their own labels.
    tip.append(target.dataset.tip!);
    if (target.dataset.keys) for (const keys of target.dataset.keys.split(' / ')) tip.append(Object.assign(document.createElement('kbd'), { textContent: keys }));
    pane.append(tip);
    const left = box.left - around.left + (box.width - tip.offsetWidth) / 2;
    tip.style.left = `${Math.max(edge, Math.min(around.width - edge - tip.offsetWidth, left))}px`;
    tip.style.top = `${box.top - around.top - gap - tip.offsetHeight}px`;
  }

  function enter(next: HTMLElement | undefined, wait: number) {
    if (next === target) return;
    hide();
    target = next;
    // Moving along the toolbar shows the next name at once.
    if (next) timer = setTimeout(show, performance.now() - hidden < 300 ? 0 : wait);
  }

  const find = (event: Event) => event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tip]') ?? undefined : undefined;
  const over = (event: PointerEvent) => { if (event.pointerType !== 'touch') enter(find(event), delay); };
  const leave = () => enter(undefined, 0);
  const focus = (event: FocusEvent) => { const next = find(event); if (next?.matches(':focus-visible')) enter(next, 0); };

  root.addEventListener('pointerover', over);
  root.addEventListener('pointerleave', leave);
  root.addEventListener('pointerdown', hide);
  root.addEventListener('focusin', focus);
  root.addEventListener('focusout', leave);
  document.addEventListener('keydown', hide, true);
  return { destroy() { leave(); document.removeEventListener('keydown', hide, true); } };
}

/** Attributes that name a control and its shortcuts, for `tooltips` and screen readers. */
export function tip(label: string, ...keys: string[]) {
  const names: Record<string, string> = { '⌘': 'Meta', '⌥': 'Alt', Ctrl: 'Control' };
  return { 'data-tip': label, ...(keys.length ? { 'data-keys': keys.join(' / '),
    'aria-keyshortcuts': keys.map(chord => chord.split(' ').map(key => names[key] ?? key).join('+')).join(' ') } : {}) };
}
