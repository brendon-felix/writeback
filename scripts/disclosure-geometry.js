// With Vite running, use Playwright CLI's run-code --filename to verify real layout.
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/node_modules/.vite/deps/@codemirror_view.js');
  const { newEditorState } = await import('/src/editor.ts');
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const host = Object.assign(document.createElement('div'), { className: 'editor-host' });
  host.style.cssText = 'position:fixed;inset:0 auto auto 0;height:500px;width:850px';
  document.body.append(host);
  const text = '# Chapter [[long-source-destination|Short]]\n\nBody line one\n\nBody line two\n\n# Peer\n\nOutside paragraph';
  const view = new EditorView({ parent: host, state: newEditorState(text, { anchor: text.length, head: text.length }, true, true, { onUpdate() {}, follow() {} }) });
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const peer = () => [...view.contentDOM.querySelectorAll('.cm-line')].find(row => row.textContent === 'Peer');
  const overlay = () => view.scrollDOM.querySelector('.wb-fold-slide');
  const settle = async node => { await Promise.all(node.getAnimations().map(anim => anim.finished)); await frame(); };
  try {
    await frame(); await frame();
    view.focus();
    const expandedY = peer().getBoundingClientRect().top;
    host.querySelector('.wb-heading-fold').click();
    await frame(); await frame();
    assert(overlay(), 'The editor did not start a closing animation');
    const closing = overlay();
    const closeAnimation = closing.getAnimations()[0];
    const fullHeight = parseFloat(closeAnimation.effect.getKeyframes()[0].height);
    closeAnimation.pause(); closeAnimation.currentTime = 75;
    const middle = closing.getBoundingClientRect().height;
    assert(middle > 0 && middle < fullHeight, `Closing slide did not clip progressively: ${middle}/${fullHeight}`);
    closeAnimation.play();
    await settle(closing);
    assert(!overlay() && !host.textContent.includes('Body line two'), 'Collapsed rows or ghost remained after animation');
    assert(peer().getBoundingClientRect().top < expandedY, 'Peer did not move up');

    const placeholder = host.querySelector('.cm-foldPlaceholder');
    assert(placeholder instanceof HTMLButtonElement, 'Fold ellipsis must be an actionable button');
    const appearance = getComputedStyle(placeholder);
    assert(appearance.backgroundColor === 'rgba(0, 0, 0, 0)' && appearance.borderWidth === '0px', 'Fold ellipsis has a visible pill or border');
    // A real click starts with mousedown. If CodeMirror moves the caret onto
    // the heading here, Live Preview reveals the link markup under the pointer.
    const rect = placeholder.getBoundingClientRect();
    const clientX = rect.x + rect.width / 2, clientY = rect.y + rect.height / 2;
    placeholder.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 1, buttons: 1, clientX, clientY }));
    assert(view.state.selection.main.head === text.length, 'Pressing the ellipsis moved the editor caret');
    assert(document.elementFromPoint(clientX, clientY) === placeholder, 'The ellipsis moved out from under the pointer');
    placeholder.click();
    await frame(); await frame();
    const opening = overlay();
    assert(opening, 'Clicking the placeholder did not animate the unfold');
    const openAnimation = opening.getAnimations()[0];
    openAnimation.pause(); openAnimation.currentTime = 75;
    const reveal = opening.getBoundingClientRect().height;
    assert(reveal > 0 && reveal < fullHeight, `Opening slide did not reveal progressively: ${reveal}/${fullHeight}`);
    openAnimation.play();
    await settle(opening);
    assert(!overlay() && host.textContent.includes('Body line two'), 'Unfolded rows not restored');
    assert(Math.abs(peer().getBoundingClientRect().top - expandedY) < 1, 'Peer did not return to its original position');
    assert(view.state.sliceDoc() === text, 'The animation changed Markdown');

    const section = Object.assign(document.createElement('div'), { className: 'rail-accordion open' });
    const panel = Object.assign(document.createElement('div'), { className: 'rail-accordion-body' });
    const item = document.createElement('div');
    item.style.height = '120px';
    panel.append(item);
    section.append(panel);
    host.append(section);
    assert(section.getBoundingClientRect().height === 120, 'Accordion should be open');
    section.classList.remove('open');
    await frame(); await frame();
    const transition = section.getAnimations()[0];
    assert(transition, 'No accordion slide transition');
    transition.pause(); transition.currentTime = 75;
    const intermediate = section.getBoundingClientRect().height;
    assert(intermediate > 0 && intermediate < 120, `Accordion snapped instead of sliding: ${intermediate}`);
    transition.play();
    await settle(section);
    assert(section.getBoundingClientRect().height === 0, 'Accordion did not collapse');
    section.classList.add('open');
    await frame(); await frame();
    const expandAccordion = section.getAnimations()[0];
    assert(expandAccordion, 'No accordion opening transition');
    expandAccordion.pause(); expandAccordion.currentTime = 75;
    const accordionOpen = section.getBoundingClientRect().height;
    assert(accordionOpen > 0 && accordionOpen < 120, 'Accordion snapped open');
    expandAccordion.play();
    await settle(section);
    assert(section.getBoundingClientRect().height === 120, 'Accordion did not reopen');

    const realMatch = window.matchMedia;
    try {
      window.matchMedia = query => query === '(prefers-reduced-motion: reduce)' ? { matches: true } : realMatch.call(window, query);
      host.querySelector('.wb-heading-fold').click();
      await frame(); await frame();
      assert(!overlay() && !host.textContent.includes('Body line two'), 'Reduced motion did not skip the slide');
    } finally { window.matchMedia = realMatch; }
    return { closingHeight: middle, openingHeight: reveal, accordionClosingHeight: intermediate, accordionOpeningHeight: accordionOpen };
  } finally { view.destroy(); host.remove(); }
})
