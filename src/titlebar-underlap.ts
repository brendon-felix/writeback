const editorScroll = '.editor-frame:not([hidden]) > .editor-host > .cm-editor > .cm-scroller';

// Track the visible workspace surface, not nested scrollers in Markdown widgets
// or the retained (inactive) Gallery. The Svelte action parameter lets a route
// change invalidate the measurement even if no scroll event is dispatched.
export function watchTitlebarUnderlap(pane: HTMLElement, _route: unknown) {
  if (!pane.closest('.mac')) return;
  const bar = pane.querySelector<HTMLElement>('.window-bar');
  if (!bar) return;

  const scrollSurface = () => pane.querySelector<HTMLElement>('[data-main-scroll]:not([inert])')
    ?? pane.querySelector<HTMLElement>(editorScroll);
  let frame = 0;
  let observed: HTMLElement | null = null;

  const measure = () => {
    frame = 0;
    const scroller = scrollSurface();
    if (observed !== scroller) {
      if (observed) resize.unobserve(observed);
      if (scroller) resize.observe(scroller);
      observed = scroller;
    }

    let underlap = false;
    if (scroller && scroller.scrollTop > 0) {
      // CodeMirror keeps the top inset inside .cm-content; the other surfaces
      // wrap their content in a first child. Ignore the leading blank inset.
      const content = scroller.matches(editorScroll)
        ? scroller.querySelector('.cm-content')
        : scroller.firstElementChild;
      if (content) {
        const titlebar = bar.getBoundingClientRect();
        const clip = scroller.getBoundingClientRect();
        const bounds = content.getBoundingClientRect();
        const padding = getComputedStyle(content);
        const top = Math.max(clip.top, bounds.top + (parseFloat(padding.paddingTop) || 0));
        const bottom = Math.min(clip.bottom, bounds.bottom - (parseFloat(padding.paddingBottom) || 0));
        underlap = top < titlebar.bottom && bottom > Math.max(top, titlebar.top);
      }
    }
    pane.toggleAttribute('data-titlebar-underlap', underlap);
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
  const onScroll = (event: Event) => { if (event.target === scrollSurface()) schedule(); };
  const resize = new ResizeObserver(schedule);
  resize.observe(pane);
  pane.addEventListener('scroll', onScroll, { capture: true, passive: true });
  schedule();

  return {
    update: schedule,
    destroy() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      pane.removeEventListener('scroll', onScroll, true);
      pane.removeAttribute('data-titlebar-underlap');
    },
  };
}
