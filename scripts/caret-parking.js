// With Vite running, open scripts/webkit-fixture.html in Playwright CLI, then run:
// npx -y @playwright/cli run-code --filename scripts/caret-parking.js
async (page) => {
  const parked = '[data-wb-caret-parked]';
  const editor = page.locator('#parking-test .cm-editor');
  const attachment = editor.locator('.wb-attachment');
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const text = '![[Diagram.canvas]]\n\nClick this paragraph to edit.';
  const head = () => page.evaluate(() => window.parkingTest.state.selection.main.head);
  const isParked = () => editor.evaluate((el, selector) => el.matches(selector), parked);
  for (const modal of [false, true]) {
    await page.evaluate(async ({ text, modal }) => {
      await import('/src/styles.css');
      const { EditorView } = await import('/node_modules/.vite/deps/@codemirror_view.js');
      const { newEditorState } = await import('/src/editor.ts');
      const host = Object.assign(document.createElement('div'), { className: 'editor-host', id: 'parking-test' });
      host.style.cssText = 'position:fixed;inset:0 auto auto 0;height:480px;width:700px;z-index:10000;background:var(--panel)';
      const outside = document.createElement('div');
      outside.textContent = 'Outside the editor';
      outside.style.height = '28px';
      const button = document.createElement('button');
      button.textContent = 'Outside action';
      button.onclick = () => { button.dataset.used = 'yes'; };
      host.append(outside, button);
      document.body.append(host);
      const state = newEditorState(text, { anchor: 4, head: 4 }, true, modal, {
        onUpdate() {}, follow() {},
        loadImage: async () => new TextEncoder().encode('{"nodes":[],"edges":[]}').buffer,
      });
      const view = window.parkingTest = new EditorView({ parent: host, state });
      view.focus();
    }, { text, modal });
    try {
      const cursor = editor.locator(modal ? '.cm-fat-cursor' : '.cm-cursor-primary');
      await cursor.waitFor({ state: 'visible' });
      assert(await attachment.count() === 0, 'Editing an attachment should show its source');
      await page.keyboard.press('Escape');
      assert(await isParked(), `Escape did not park the ${modal ? 'Vim' : 'regular'} editor`);
      await cursor.waitFor({ state: 'hidden', timeout: 2000 });
      await attachment.waitFor({ state: 'visible', timeout: 2000 });
      assert(await isParked() && await head() === 4, 'Escape should hide the cursor without moving the bookmark');
      await page.keyboard.press('Enter');
      await cursor.waitFor({ state: 'visible' });
      assert(await attachment.count() === 0 && await head() === 4, 'Enter should restore editing at the bookmark');

      await page.keyboard.press('Escape');
      await page.keyboard.press('Tab');
      assert(!await isParked() && await head() === 4, 'Tab immediately after Escape should restore editing');

      await page.getByText('Outside the editor', { exact: true }).click();
      assert(await isParked(), 'Clicking blank chrome should hide the cursor');
      await page.keyboard.press('Tab');
      assert(!await isParked() && await head() === 4, 'Tab should restore without indenting or moving');
      await page.keyboard.press('Escape');
      await attachment.getByRole('button', { name: 'Edit attachment source' }).click();
      assert(!await isParked() && await attachment.count() === 0, 'Attachment controls should still work with the caret parked');

      const outsideButton = page.getByRole('button', { name: 'Outside action' });
      await outsideButton.click();
      assert(await isParked(), 'Clicking a control outside should hide the cursor');
      if (await outsideButton.evaluate(button => button === document.activeElement)) {
        await outsideButton.evaluate(button => delete button.dataset.used);
        await page.keyboard.press('Enter');
        assert(await outsideButton.getAttribute('data-used') === 'yes' && await isParked(), 'Enter belongs to the focused control');
      }
      await editor.getByText('Click this paragraph to edit.', { exact: true }).click();
      assert(!await isParked() && await head() >= text.indexOf('Click'), 'A text click should restore at its hit position');

      await page.keyboard.press('Escape');
      await page.keyboard.press('Shift+Tab');
      assert(!await editor.evaluate(el => el.querySelector('.cm-content') === document.activeElement), 'Shift-Tab should still leave the parked editor content');
      await editor.getByText('Click this paragraph to edit.', { exact: true }).click();

      if (modal) {
        await page.keyboard.press('i');
        await page.keyboard.press('Escape');
        await cursor.waitFor({ state: 'visible', timeout: 2000 });
        assert(!await isParked(), 'Escaping Vim Insert should keep the Normal-mode caret visible');
        await page.keyboard.press('Escape');
        assert(await isParked(), 'A second Escape should park the Vim Normal-mode caret');
        const before = await head();
        await page.keyboard.press('h');
        assert(!await isParked() && await head() === before - 1, 'The first Vim motion should run from the bookmark');
        await page.getByText('Outside the editor', { exact: true }).click();
        await page.keyboard.press('g');
        await page.keyboard.press('g');
        assert(!await isParked() && await head() === 0, 'A Vim motion prefix should work even after clicking blank chrome');
      }
      assert((await page.evaluate(() => window.parkingTest.state.doc.toString())) === text, 'Parking and restoring should not edit the note');
    } finally {
      await page.evaluate(() => { window.parkingTest.destroy(); document.querySelector('#parking-test').remove(); delete window.parkingTest; });
    }
  }
  return { escape: true, outsideClick: true, enter: true, tab: true, contentClick: true, vimMotion: true };
}
