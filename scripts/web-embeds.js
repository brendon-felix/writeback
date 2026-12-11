// With Vite running, use scripts/webkit-smoke.swift or Playwright run-code.
// Playwright intercepts the reserved test hostname and serves a synthetic page.
async (page) => {
  const url = 'https://frame.example.test/docs';
  const canRoute = typeof page.route === 'function';
  const requests = [];
  if (canRoute) await page.route(url, route => {
    requests.push(route.request().headers());
    return route.fulfill({ contentType: 'text/html', body: '<h1>Isolated fixture</h1><script>parent.postMessage("web-embed fixture", "*")</script>' });
  });
  try {
    const result = await page.evaluate(async (routed = false) => {
      await import('/src/styles.css');
      const { EditorView } = await import('/scripts/editor-smoke.ts');
      const { newEditorState, previewMode, sourceDisplay } = await import('/src/editor.ts');
      const host = document.body.appendChild(document.createElement('div'));
      host.className = 'editor-host';
      host.style.cssText = 'position:fixed;inset:0 auto auto 0;height:700px;width:810px';
      const source = '# Embeds\n\n<iframe src="https://frame.example.test/docs" title="Synthetic docs" width="500" height="220" sandbox="allow-same-origin allow-top-navigation" onload="throw 0"></iframe>\n\n![](https://twitter.com/obsdmd/status/1580548874246443010)\n\n![](https://www.youtube.com/watch?v=NnTvZWp5Q7o)';
      let opened;
      const view = new EditorView({ parent: host, state: newEditorState(source, { anchor: 0, head: 0 }, true, false, { onUpdate() {}, follow() {}, openWeb(url) { opened = url; } }) });
      const check = (condition, message) => { if (!condition) throw new Error(message); };
      let delivered;
      const onMessage = event => {
        if (event.data === 'web-embed fixture' && event.source === host.querySelector('iframe')?.contentWindow) delivered = event.origin;
      };
      window.addEventListener('message', onMessage);
      try {
        const cards = host.querySelectorAll('.wb-web-embed');
        check(cards.length === 3 && !host.querySelector('iframe'), 'Opening the note should show only offline controls');
        await Promise.resolve();
        check(!cards[2].querySelector('button') && cards[2].textContent.includes('unavailable'), 'YouTube did not offer an honest browser fallback');
        cards[2].querySelector('[data-web-link]').click();
        check(opened === 'https://www.youtube.com/watch?v=NnTvZWp5Q7o', 'Browser fallback did not open the original video URL');
        const button = cards[0].querySelector('button');
        button.click();
        const frame = cards[0].querySelector('iframe');
        check(frame?.getAttribute('sandbox') === 'allow-scripts' && !frame.getAttribute('onload'), 'The frame copied untrusted capabilities');
        check(frame.referrerPolicy === 'no-referrer' && frame.getBoundingClientRect().height === 220, 'Frame dimensions or privacy settings went missing');
        check(button.getAttribute('aria-expanded') === 'true', 'The load button did not announce the expanded state');
        if (routed) {
          for (let i = 0; delivered === undefined && i < 80; i++) await new Promise(resolve => setTimeout(resolve, 16));
          check(delivered === 'null' && frame.contentDocument === null, 'The fixture did not load at an isolated origin');
        }
        button.click();
        check(!host.querySelector('iframe') && frame.contentWindow === null, 'Unloading did not discard the browsing context');
        view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
        check(!host.querySelector('.wb-web-embed') && view.state.sliceDoc() === source, 'Source mode changed the original markup');
        return { offline: true, sandbox: true, unload: true, source: true, networkFixture: routed };
      } finally { window.removeEventListener('message', onMessage); view.destroy(); host.remove(); }
    }, canRoute);
    if (canRoute && (requests.length !== 1 || requests[0].referer)) throw new Error(`Expected one user-initiated, referrer-free frame request, got ${requests.length}`);
    return result;
  } finally { if (canRoute) await page.unroute(url); }
}
