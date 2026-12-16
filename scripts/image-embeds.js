// With Vite running: swift scripts/webkit-smoke.swift scripts/image-embeds.js
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/scripts/editor-smoke.ts');
  const { newEditorState, previewMode, sourceDisplay } = await import('/src/editor.ts');
  const parent = document.createElement('div');
  parent.className = 'editor-host';
  parent.style.cssText = 'position:fixed;inset:0 auto auto 0;height:640px;width:700px';
  document.body.append(parent);
  const source = [
    '# Image embeds', 'Inline ![[Diagram.png]] image.', '![[Diagram.png#invert|60]]',
    '![[Attachments/Diagram.png|Floor plan|50x40]]', '![30](Attachments/Diagram.png)', '![[Vector.svg#invert|40]]',
    '![250](https://example.invalid/Remote.png)', '`![[No load.png]]`', '[[Ordinary link.png]]',
    '![[Missing.png|30]]', '![[Dark.png]]', '![[Dark.png#invert]]', '![[Transparent.png]]', '![[Transparent.png#invert]]',
  ].join('\n\n');
  const raster = document.createElement('canvas');
  raster.width = 4;
  raster.height = 2;
  const context = raster.getContext('2d');
  const rasterBytes = (color) => {
    context.clearRect(0, 0, raster.width, raster.height);
    if (color) {
      context.fillStyle = color;
      context.fillRect(0, 0, raster.width, raster.height);
    }
    return Uint8Array.from(atob(raster.toDataURL('image/png').split(',')[1]), char => char.charCodeAt(0)).buffer;
  };
  const lightBytes = rasterBytes('#ddd');
  const darkBytes = rasterBytes('#444');
  const clearBytes = rasterBytes();
  const requests = [];
  const view = new EditorView({ parent, state: newEditorState(source, { anchor: 0, head: 0 }, true, false, {
    onUpdate() {}, follow() {}, async loadImage(path, wiki) {
      requests.push([path, wiki]);
      if (path === 'Missing.png') throw new Error('Synthetic missing attachment');
      if (path === 'Vector.svg') return new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="2"><style>.bar {fill: #bb3232}</style><rect class="bar" width="4" height="2"/></svg>').buffer;
      return path === 'Dark.png' ? darkBytes : path === 'Transparent.png' ? clearBytes : lightBytes;
    },
  }) });
  const wait = async (check) => {
    for (let i = 0; i < 80; i++) { const result = check(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 16)); }
    throw new Error('Images did not finish loading');
  };
  const assert = (result, message) => { if (!result) throw new Error(message); };
  const bySize = (img, width, height) => {
    const rect = img.getBoundingClientRect();
    return Math.abs(rect.width - width) < .1 && Math.abs(rect.height - height) < .1;
  };
  try {
    const [natural, scaled, fixed, markdown, vector, darkPlain, darkInvert, clearPlain, clearInvert] = await wait(() => {
      const images = [...parent.querySelectorAll('.wb-image img')];
      return images.length === 9 && images.every(img => img.naturalWidth === 4) && images[0].dataset.imageBackground && images;
    });
    assert(bySize(natural, 4, 2), 'Plain ![[image]] did not preserve the natural size');
    assert(bySize(scaled, 60, 30) && !scaled.hasAttribute('height'), 'Width-only resizing did not preserve the 2:1 aspect ratio');
    assert(bySize(fixed, 50, 40) && fixed.alt === 'Floor plan', 'Width × height or alt text was not applied');
    assert(bySize(markdown, 30, 15), 'Sized local Markdown image did not scale proportionally');
    assert(vector.alt === 'Vector.svg' && bySize(vector, 40, 20), 'SVG did not decode at the requested proportional size');
    assert(requests.length === 10 && requests.filter(([, wiki]) => wiki).length === 9 && requests.some(([path, wiki]) => path === 'Attachments/Diagram.png' && wiki), 'Only actual embeds should request attachments, and only wiki embeds use wiki lookup');
    assert(parent.querySelector('.wb-image-missing')?.title.includes('Synthetic missing attachment'), 'Missing attachment state was lost');
    assert(parent.querySelector('[data-web-link]') && !parent.querySelector('img[src^="http"]'), 'Remote image should stay click-to-open');
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    const paper = document.createElement('span');
    paper.style.backgroundColor = 'var(--paper)';
    parent.append(paper);
    const paperColor = getComputedStyle(paper).backgroundColor;
    paper.remove();
    const check = (img, tone, invert, enabled = true) => {
      const blend = enabled && tone && (tone === 'dark') === (dark !== invert);
      const style = getComputedStyle(img);
      const backdrop = getComputedStyle(img.parentElement);
      const label = `${tone ?? 'transparent'}${invert ? ' #invert' : ''} (${enabled ? 'enabled' : 'disabled'})`;
      assert(img.dataset.imageBackground === tone, `${label}: background tone misclassified`);
      assert(style.mixBlendMode === (blend ? (dark ? 'screen' : 'multiply') : 'normal'), `${label}: unexpected blend mode`);
      assert(backdrop.backgroundColor === (blend ? paperColor : 'rgba(0, 0, 0, 0)') && (backdrop.isolation === 'isolate') === Boolean(blend), `${label}: unexpected local backdrop`);
      assert(style.filter.includes('hue-rotate(180deg)') === invert, `${label}: inversion should be independent of blending`);
      assert(style.filter.includes('contrast(') === Boolean(blend), `${label}: only blended images should normalize their levels`);
      if (!blend) assert(style.filter === (invert ? 'invert(1) hue-rotate(180deg)' : 'none'), `${label}: unexpected standalone filter`);
    };
    const cases = [[natural, 'light', false], [scaled, 'light', true], [darkPlain, 'dark', false], [darkInvert, 'dark', true],
      [clearPlain, undefined, false], [clearInvert, undefined, true], [vector, 'dark', true]];
    const root = document.documentElement;
    const previous = root.getAttribute('data-image-background-blending');
    try {
      root.removeAttribute('data-image-background-blending');
      for (const [img, tone, invert] of cases) check(img, tone, invert);
      root.setAttribute('data-image-background-blending', 'off');
      for (const [img, tone, invert] of cases) check(img, tone, invert, false);
    } finally {
      if (previous === null) root.removeAttribute('data-image-background-blending');
      else root.setAttribute('data-image-background-blending', previous);
    }
    const at = source.indexOf('![[Diagram.png#invert|60]]');
    view.dispatch({ selection: { anchor: at + 2 } });
    assert(!parent.contains(scaled) && [...parent.querySelectorAll('.wb-wiki-source')].some(span => span.textContent === '![[Diagram.png#invert|60]]'), 'Caret did not reveal the embed syntax with wiki link styling');
    view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
    assert(!parent.querySelector('.wb-image') && view.state.sliceDoc() === source, 'Source mode lost original Markdown');
    return { natural: true, width: true, explicitSize: true, alt: true, vaultLookup: true, source: true, invert: dark ? 'dark' : 'light' };
  } finally { view.destroy(); parent.remove(); }
})
