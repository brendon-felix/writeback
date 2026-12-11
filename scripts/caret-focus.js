// With Vite running, verify the caret in focused and inactive editor states.
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/node_modules/.vite/deps/@codemirror_view.js');
  const { newEditorState } = await import('/src/editor.ts');
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const settle = async () => { await frame(); await frame(); };
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const host = Object.assign(document.createElement('div'), { className: 'editor-host' });
  host.style.cssText = 'position:fixed;inset:0 auto auto 0;height:500px;width:700px';
  const outside = document.createElement('button');
  host.append(outside);
  document.body.append(host);
  const view = new EditorView({ parent: host, state: newEditorState('Check the caret.', { anchor: 2, head: 2 }, true, true, { onUpdate() {}, follow() {} }) });
  try {
    view.focus();
    await settle();
    const cursor = host.querySelector('.cm-fat-cursor');
    const active = cursor.getBoundingClientRect();
    const layer = cursor.parentElement;
    const radius = getComputedStyle(cursor).borderRadius;
    const blink = () => getComputedStyle(layer).animationName;
    assert(blink() !== 'none', 'Focused Vim caret must keep its usual blink');
    const verifyInactive = () => {
      const rect = cursor.getBoundingClientRect();
      const style = getComputedStyle(cursor);
      assert(blink() === 'none', 'An inactive caret must not blink');
      assert(style.outlineStyle === 'none' && style.borderRadius === radius, 'Inactive caret changed its shape');
      assert(style.backgroundColor.startsWith('rgba(') && !style.backgroundColor.endsWith(', 0)'), 'Inactive caret should have a dim fill, not a hollow outline');
      assert(['x', 'y', 'width', 'height'].every(key => Math.abs(active[key] - rect[key]) < .5), 'Inactive caret moved or resized');
    };
    outside.focus({ preventScroll: true });
    await settle();
    verifyInactive();
    view.focus();
    await settle();
    window.dispatchEvent(new Event('blur'));
    assert(view.dom.classList.contains('cm-focused'), 'Window blur test should leave editor DOM focus in place');
    verifyInactive();
    window.dispatchEvent(new Event('focus'));
    assert(blink() !== 'none', 'Blink did not resume on activation');
    return { stableShape: true, stoppedInactiveBlink: true, resumedOnFocus: true };
  } finally { view.destroy(); host.remove(); }
})
