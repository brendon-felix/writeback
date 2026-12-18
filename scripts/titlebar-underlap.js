// With Vite running, use /scripts/webkit-fixture.html. Playwright also checks actual pointer hover.
async (page) => {
  const hover = Boolean(page.mouse);
  if (hover) await page.mouse.move(20, 200);
  const result = await page.evaluate(async () => {
    const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
    const { mount, unmount } = await import('/scripts/editor-smoke.ts');
    const { default: Workspace } = await import('/src/Workspace.svelte');
    await import('/src/styles.css');
    const vault = { kind: 'folder', root: '/Synthetic/Titlebar', name: 'Titlebar' };
    const key = `writeback.layout.1.vault:${vault.root}`;
    const saved = localStorage.getItem(key);
    const notes = Array.from({ length: 24 }, (_, i) => ({ id: `draft-${i}`, title: `Draft ${i}`, path: `Draft ${i}.md`, group: 'Workspace', modifiedMs: 0 }));
    localStorage.setItem(key, JSON.stringify({ active: notes[0].id, tabs: [notes[0].id], rail: true }));
    mockWindows('main');
    mockIPC((command, args) => {
      if (command === 'get_workspace') return vault;
      if (command === 'vault_catalog') return { notes, folders: [] };
      if (command === 'read_note') return { summary: notes.find(note => note.id === args.id), text: 'A line of text.\n'.repeat(160), revision: '1' };
      if (command === 'pending_local_files') return { notes: [], errors: [] };
    }, { shouldMockEvents: true });
    const app = mount(Workspace, { target: document.getElementById('app') });
    window.titlebarTestCleanup = async () => {
      await unmount(app);
      if (saved === null) localStorage.removeItem(key); else localStorage.setItem(key, saved);
    };
    const pane = document.querySelector('.note-pane');
    const bar = pane.querySelector('.window-bar');
    const edge = pane.querySelector('.top-edge');
    const underlap = () => pane.hasAttribute('data-titlebar-underlap');
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const wait = async (test, message) => {
      for (let i = 0; i < 80; i++) { const result = test(); if (result) return result; await frame(); }
      throw new Error(message);
    };
    const blur = style => style.backdropFilter || style.webkitBackdropFilter || 'none';
    const reduced = matchMedia('(prefers-reduced-transparency: reduce)').matches;
    const frosted = !reduced && (CSS.supports('backdrop-filter', 'blur(20px)') || CSS.supports('-webkit-backdrop-filter', 'blur(20px)'));
    const assertMaterial = () => {
      const style = getComputedStyle(edge);
      const alpha = Number(style.backgroundColor.match(/rgba\([^)]*,\s*([\d.]+)\)$/)?.[1] ?? 1);
      if (alpha < .85 || (frosted ? !blur(style).startsWith('blur(20px)') : alpha !== 1 || blur(style) !== 'none')) throw new Error(`Incorrect active titlebar material: ${style.backgroundColor}, ${blur(style)}`);
    };
    const assertRest = () => {
      if (underlap()) throw new Error('Inactive content left an underlap behind');
      // In native WKWebView the real pointer may already be over the toolbar.
      if (bar.matches(':hover')) return;
      const style = getComputedStyle(edge);
      if (style.backgroundColor !== 'rgba(0, 0, 0, 0)' || blur(style) !== 'none' || style.borderBottomColor !== 'rgba(0, 0, 0, 0)') throw new Error('Expected transparent, unfiltered titlebar at rest');
    };
    try {
      const editor = await wait(() => pane.querySelector('.cm-scroller'), 'The note editor did not open');
      await wait(() => editor.scrollHeight > editor.clientHeight + 100, 'The fixture cannot scroll');
      assertRest();
      editor.scrollTop = 4;
      await frame(); await frame();
      assertRest();
      editor.scrollTop = 85;
      await wait(underlap, 'The titlebar did not detect editor content passing underneath it');
      assertMaterial();
      editor.scrollTop = 0;
      await wait(() => !underlap(), 'Returning to the editor top did not clear the titlebar');
      assertRest();

      document.querySelector('.rail-dock .rail-gallery').click();
      const gallery = await wait(() => pane.querySelector('#vault-gallery:not([inert])'), 'Gallery did not open');
      await wait(() => gallery.scrollHeight > gallery.clientHeight + 100, 'Gallery fixture cannot scroll');
      // Gallery focuses its breadcrumb on entry. Test the idle material separately.
      document.activeElement?.blur();
      assertRest();
      gallery.scrollTop = 4;
      await frame(); await frame();
      assertRest();
      gallery.scrollTop = 85;
      await wait(underlap, 'The titlebar did not detect Gallery cards passing underneath it');
      assertMaterial();
      gallery.querySelector('[data-gallery-note="draft-1"]').click();
      await wait(() => gallery.hasAttribute('inert'), 'Opening a card did not retain the Gallery in the background');
      await wait(() => pane.querySelector('.cm-scroller') && !underlap(), 'Retained Gallery kept the titlebar active after navigation');
      assertRest();

      window.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'f', code: 'KeyF', altKey: true, [/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true,
        bubbles: true, cancelable: true,
      }));
      await wait(() => pane.closest('.focus-mode'), 'Focus Mode did not open');
      document.activeElement?.blur();
      const focusedEditor = pane.querySelector('.cm-scroller');
      focusedEditor.scrollTop = 85;
      await wait(underlap, 'The titlebar did not detect underlap in Focus Mode');
      assertMaterial();
      focusedEditor.scrollTop = 0;
      await wait(() => !underlap(), 'Focus Mode titlebar did not clear at the top');
      if (!bar.matches(':hover') && !document.querySelector('.sidebar-toggle:hover')) assertRest();
      const control = document.querySelector('.sidebar-toggle');
      control.focus();
      if (control.matches(':focus-visible')) assertMaterial();
      control.blur();
      return { rest: true, insetOnly: true, editor: true, gallery: true, focusMode: true, reduced };
    } catch (error) {
      await window.titlebarTestCleanup();
      throw error;
    }
  });
  try {
    if (hover) {
      await page.locator('.window-bar').hover({ position: { x: 250, y: 25 } });
      await page.evaluate(() => {
        const style = getComputedStyle(document.querySelector('.top-edge'));
        if (style.backgroundColor === 'rgba(0, 0, 0, 0)') throw new Error('Hover did not reveal the titlebar material in Focus Mode');
        if (matchMedia('(prefers-reduced-transparency: reduce)').matches && (style.backdropFilter || style.webkitBackdropFilter || 'none') !== 'none') throw new Error('Hover revealed blur under Reduce Transparency');
      });
      await page.mouse.move(400, 200);
      await page.evaluate(() => {
        if (getComputedStyle(document.querySelector('.top-edge')).backgroundColor !== 'rgba(0, 0, 0, 0)') throw new Error('Pointer exit did not clear the titlebar');
      });
      // Focus a native-tab-order control without putting the pointer in the toolbar.
      await page.keyboard.press('Tab');
      await page.locator('.sidebar-toggle').focus();
      await page.evaluate(() => {
        if (!document.activeElement?.matches('.sidebar-toggle:focus-visible') || getComputedStyle(document.querySelector('.top-edge')).backgroundColor === 'rgba(0, 0, 0, 0)') throw new Error('Keyboard focus did not reveal the titlebar');
      });
    }
    return { ...result, hover, keyboardFocus: hover };
  } finally {
    await page.evaluate(() => window.titlebarTestCleanup());
  }
}
