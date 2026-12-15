// With Vite running: swift scripts/webkit-smoke.swift scripts/vim-completion-escape.js
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView, getCM } = await import('/scripts/editor-smoke.ts');
  const { newEditorState } = await import('/src/editor.ts');
  const { caretCompletionSource } = await import('/src/caret-completions.ts');
  const linkCompletion = caretCompletionSource(({ kind }) => kind === 'tag'
    ? [{ label: '#project', text: '#project', type: 'tag' }]
    : [{ label: 'Note', text: '[[Note]]', type: 'document' }]);
  const parent = document.body.appendChild(document.createElement('div'));
  parent.className = 'editor-host';
  parent.style.cssText = 'position:fixed;inset:0 auto auto 0;height:500px;width:810px';
  const state = live => newEditorState('', { anchor: 0, head: 0 }, live, true, { onUpdate() {}, follow() {}, linkCompletion });
  const view = new EditorView({ parent, state: state(true) });
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const wait = async (test, message) => {
    for (let i = 0; i < 80; i++) { if (test()) return; await frame(); }
    throw new Error(message);
  };
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const press = key => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const popup = () => view.dom.querySelector('.wb-caret-completions li');
  const insertMode = () => getCM(view).state.vim.insertMode;
  const parked = () => view.dom.hasAttribute('data-wb-caret-parked');
  try {
    for (const { live, keys, typed, result, accept, popupExpected } of [
      { live: true, keys: '[[', typed: ['[]', '[[]]'], result: '[[]]', popupExpected: true },
      { live: false, keys: '#', typed: ['#'], result: '#', popupExpected: true },
      { live: true, keys: '[[', typed: ['[]', '[[]]'], result: '[[Note]]', popupExpected: true, accept: true },
      { live: false, keys: '#', typed: ['#'], result: '#project', popupExpected: true, accept: true },
      { live: true, keys: '(', typed: ['()'], result: '()' },
    ]) {
      view.setState(state(live));
      view.focus();
      press('i');
      for (let i = 0; i < keys.length; i++) {
        document.execCommand('insertText', false, keys[i]);
        await wait(() => view.state.sliceDoc() === typed[i], `Could not type ${keys[i]} in Vim Insert`);
      }
      if (popupExpected) await wait(popup, `Missing popup for ${keys}`);
      if (accept) press('Enter');
      assert(insertMode(), `Editing ${keys} switched out of Insert before Escape`);
      press('Escape');
      await frame();
      assert(!insertMode() && !parked() && !popup(), `First Escape after ${keys} did not leave a visible Normal-mode caret`);
      assert(view.state.sliceDoc() === result, `Unexpected source after Escape: ${view.state.sliceDoc()}`);
      press('Escape');
      assert(parked(), `Second Escape after ${keys} did not park the caret`);
    }
    return { popupDismissal: true, linkAcceptance: true, tagAcceptance: true, autoPair: true, subsequentParking: true };
  } finally { view.destroy(); parent.remove(); }
})
