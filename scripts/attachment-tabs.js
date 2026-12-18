// With Vite running: swift scripts/webkit-smoke.swift scripts/attachment-tabs.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  mockWindows('main');
  const root = '/Synthetic test/Attachment tabs';
  const original = '# Index\n\n![[Assets/Diagram.png]]\n\n![[Assets/Report.pdf#page=2]]\n';
  const note = { summary: { id: 'vault-index', title: 'Index', path: 'Index.md', group: 'Workspace', modifiedMs: 0 }, text: original, revision: '1' };
  let files = ['Assets/Diagram.png', 'Assets/Report.pdf', 'Assets/Board.canvas', 'Assets/Recording.mp3', 'Assets/Clip.mp4', 'Assets/Banner.png', 'Assets/Strip.png', 'Assets/Tall.png'];
  const plain = { summary: { id: 'plain', title: 'Log', path: 'Assets/Log.txt', group: 'Workspace', modifiedMs: 30 }, text: '# Literal text\n**not Markdown**', revision: '1' };
  const canvas = new TextEncoder().encode(JSON.stringify({ nodes: [{ id: 'box', type: 'text', x: 0, y: 0, width: 100, height: 80 }] })).buffer;
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLrtAAAAABJRU5ErkJggg=='), c => c.charCodeAt(0)).buffer;
  async function imageBytes(width, height) {
    const image = document.createElement('canvas');
    image.width = width;
    image.height = height;
    return (await new Promise(resolve => image.toBlob(resolve))).arrayBuffer();
  }
  const previews = {
    'Assets/Banner.png': await imageBytes(320, 200),
    'Assets/Strip.png': await imageBytes(640, 32),
    'Assets/Tall.png': await imageBytes(32, 640),
  };
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << >> >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
  const bytes = new TextEncoder().encode(pdf).buffer;
  const catalog = () => ({ notes: [note.summary, plain.summary], folders: ['Assets'], attachments: files,
    attachmentTimes: Object.fromEntries(files.map((file, i) => [file, { modifiedMs: [40, 20, 10, 5, 1][i] ?? 0, createdMs: i + 1 }])),
  });
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Attachment tabs' };
    if (command === 'vault_catalog') return catalog();
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'read_note') return args.id === note.summary.id ? { ...note } : args.id === plain.summary.id ? plain : undefined;
    if (command === 'save_note') return { ...note, text: args.text };
    if (command === 'read_vault_attachment' || command === 'read_vault_image') {
      if (args.path.endsWith('.mp4')) throw Error('Unsupported video codec');
      if (args.path.endsWith('.mp3')) throw Error('Gallery must not load audio bytes');
      return (previews[args.path] ?? (args.path.endsWith('.pdf') ? bytes : args.path.endsWith('.canvas') ? canvas : png)).slice(0);
    }
    if (command === 'change_vault_tree') {
      const { action } = args;
      if (action.path !== files[0] || action.parent !== 'Assets' || action.name !== 'Overview.png' || !action.updateLinks) throw Error(`Unexpected rename request ${JSON.stringify(action)}`);
      const from = note.text.indexOf('Assets/Diagram.png'), to = from + 'Assets/Diagram.png'.length;
      const insert = 'Assets/Overview.png';
      files = [insert, ...files.slice(1)];
      note.text = note.text.slice(0, from) + insert + note.text.slice(to);
      note.revision = '2';
      return { ...catalog(), linkUpdates: [{ id: note.summary.id, previous: '1', revision: '2', changes: [{ from, to, insert }] }] };
    }
  }, { shouldMockEvents: true });
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  const key = `writeback.layout.1.vault:${root}`;
  const backup = localStorage.getItem(key);
  localStorage.removeItem(key);
  const app = mount(Workspace, { target: document.getElementById('app') });
  const find = selector => document.querySelector(selector);
  const wait = async (test, message) => {
    for (let i = 0; i < 300; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw Error(`${message}: ${find('.attachment-stage [role="alert"]')?.textContent ?? ''}`);
  };
  const button = (text, selector = '.rail-dock button') => [...document.querySelectorAll(selector)].find(el => el.textContent.trim() === text);
  try {
    (await wait(() => find('.rail-gallery:not([disabled])'), 'Missing Gallery entry')).click();
    const assets = await wait(() => find('[data-gallery-folder="Assets"]'), 'Missing Assets folder card');
    const recent = [...assets.querySelectorAll('.folder-note-title')].map(row => row.textContent);
    if (recent.join(',') !== 'Diagram.png,Log.txt,Report.pdf,Board.canvas,Recording.mp3,Clip.mp4') throw Error(`Mixed file recents were out of order: ${recent}`);
    for (const entry of assets.querySelectorAll('.folder-entry')) {
      const title = entry.querySelector('.folder-note-title');
      const body = entry.querySelector('.folder-entry-body').getBoundingClientRect();
      const below = ['Diagram.png', 'Report.pdf'].includes(title.textContent);
      const bounds = title.getBoundingClientRect();
      if (below ? bounds.top < body.bottom - 1 : bounds.bottom > body.top + 1) {
        throw Error(`${title.textContent} folder preview title should sit ${below ? 'below' : 'above'} its preview`);
      }
    }
    await wait(() => assets.querySelector('.folder-entry [data-attachment-kind="image"] img')?.naturalWidth &&
      assets.querySelector('.folder-entry .mini-source')?.textContent.includes('**not Markdown**'), 'Folder did not show both a real thumbnail and a literal text excerpt');
    assets.click();
    const card = name => find(`[data-gallery-note="attachment:Assets/${name}"]`);
    const imageCard = await wait(() => card('Diagram.png'), 'Missing image card');
    await wait(() => imageCard.querySelector('img')?.naturalWidth, 'Image card did not render its thumbnail');
    const pdfCard = await wait(() => {
      const image = card('Report.pdf')?.querySelector('img');
      return image?.classList.contains('ready') && image;
    }, 'PDF card did not render a first-page thumbnail');
    const pdfStyle = getComputedStyle(pdfCard);
    if (pdfCard.naturalHeight <= pdfCard.naturalWidth || pdfStyle.objectFit !== 'cover' ||
        pdfStyle.objectPosition !== '0% 0%' || pdfStyle.padding !== '0px') {
      throw Error('A portrait PDF thumbnail should fill the card from the top without padding');
    }
    const pdfRect = pdfCard.getBoundingClientRect();
    const fullPageHeight = pdfRect.width * pdfCard.naturalHeight / pdfCard.naturalWidth;
    if (Math.abs(pdfRect.height - fullPageHeight) > 1) throw Error('A standard portrait PDF should show the entire first page at full width');
    await wait(() => card('Board.canvas')?.querySelector('.wb-canvas-diagram rect'), 'Canvas card did not render a diagram');
    const gallery = find('#vault-gallery');
    gallery.scrollTop = gallery.scrollHeight;
    await wait(() => find('[data-gallery-note="plain"] .plain-preview')?.textContent.includes('**not Markdown**'), 'Plain text card did not render literal text');
    if (card('Recording.mp3')?.querySelector('[data-attachment-kind="audio"]')?.textContent.trim() !== 'Audio' ||
        card('Clip.mp4')?.querySelector('[data-attachment-kind="video"]')?.textContent.trim() !== 'Video') throw Error('Missing media fallback');
    const label = imageCard.querySelector('.card-label');
    if (label?.textContent.trim() !== 'Diagram.png' || getComputedStyle(imageCard).padding !== '0px') throw Error('Attachment should have an edge-to-edge preview and a filename');
    for (const [file, below] of [['Diagram.png', true], ['Report.pdf', true], ['Recording.mp3', false]]) {
      const entry = card(file);
      const titleBox = entry.querySelector('.card-label').getBoundingClientRect();
      const previewBox = entry.querySelector('[data-attachment-kind]').getBoundingClientRect();
      if (below ? titleBox.top < previewBox.bottom - 1 : titleBox.bottom > previewBox.top + 1) {
        throw Error(`${file} title should sit ${below ? 'below' : 'above'} its preview`);
      }
    }
    for (const [file, shape] of [['Banner.png', 'fit'], ['Strip.png', 'min'], ['Tall.png', 'max']]) {
      const image = await wait(() => {
        const preview = card(file)?.querySelector('[data-attachment-kind="image"]');
        preview?.scrollIntoView({ block: 'nearest' });
        return preview?.querySelector('img.ready');
      }, `Missing ${file} thumbnail`);
      const { width, height } = image.getBoundingClientRect();
      const naturalHeight = width * image.naturalHeight / image.naturalWidth;
      const expected = shape === 'fit' ? naturalHeight : shape === 'min' ? 104 : 320;
      if (Math.abs(width - card(file).clientWidth) > 1) throw Error(`${file} preview should fill the card width`);
      const style = getComputedStyle(image);
      if (style.objectPosition !== '0% 0%') throw Error(`${file} preview should crop from the bottom or right only`);
      if (Math.abs(height - expected) > 1 || style.objectFit !== 'cover') {
        throw Error(`${file} preview should use ${shape} sizing: expected ${expected}px, got ${height}px`);
      }
    }
    imageCard.scrollIntoView({ block: 'nearest' });
    const thumbnail = imageCard.querySelector('img');
    imageCard.click();
    await wait(() => find('.attachment-pane[aria-label="Diagram.png preview"] img')?.naturalWidth, 'Gallery did not open the attachment viewer');
    if (!gallery.inert || !thumbnail.isConnected || getComputedStyle(thumbnail).visibility !== 'hidden') throw Error('A retained thumbnail painted over the attachment viewer');
    find('[aria-label="View history"] button[aria-label="Back"]').click();
    await wait(() => find('#vault-gallery:not([inert])'), 'Back did not restore Gallery from an attachment');
    if (find('.attachment-pane') || thumbnail !== imageCard.querySelector('img') || getComputedStyle(thumbnail).visibility !== 'visible') throw Error('Returning to Gallery should hide the viewer and reuse the thumbnail');
    (await wait(() => find('.rail-dock [aria-label="Show files"]'), 'Missing Files switch')).click();
    (await wait(() => button('Index.md'), 'Missing note')).click();
    const embed = await wait(() => find('#note-editor [aria-label="Open Diagram.png in a tab"]'), 'Missing image link');
    embed.focus();
    embed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await wait(() => find('.attachment-pane img')?.naturalWidth, 'Dedicated image did not load');
    const reachesTopEdge = selector => Math.abs(find(selector).getBoundingClientRect().top - find('.top-edge').getBoundingClientRect().top) < 1;
    if (!reachesTopEdge('.attachment-image-scroll')) throw Error('Image view is clipped below the shared top edge');
    const toolbar = getComputedStyle(find('.attachment-tools'));
    if (toolbar.backgroundImage !== 'none' || toolbar.backgroundColor !== 'rgba(0, 0, 0, 0)') throw Error('Attachment toolbar adds a second fade below the shared top edge');
    const topEdge = find('.top-edge');
    if (document.documentElement.classList.contains('mac')) {
      if (topEdge.offsetHeight !== 52 || getComputedStyle(topEdge).borderBottomWidth !== '1px') throw Error('Attachment does not share the macOS titlebar material');
    } else if (getComputedStyle(topEdge, '::after').backgroundImage === 'none') throw Error('Shared top-edge fade was removed');
    find('.attachment-pane [aria-label="Zoom in"]').click();
    await wait(() => find('.attachment-pane .attachment-fit')?.textContent === '125%', 'Image zoom did not change');
    find('.attachment-pane [aria-label="Rename attachment"]').click();
    const dialog = await wait(() => find('.vault-dialog[open]'), 'Rename did not open');
    const input = dialog.querySelector('input');
    input.value = 'Overview';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    dialog.querySelector('[type=submit]').click();
    await wait(() => find('.attachment-pane[aria-label="Overview.png preview"] img')?.naturalWidth, 'Renamed image tab did not follow its file');
    find('.rail-dock [aria-label="Show tabs"]').click();
    (await wait(() => button('Index', '.rail-dock .tab-main'), 'The original note was not kept open')).click();
    const view = EditorView.findFromDOM(await wait(() => find('#note-editor .cm-editor'), 'Missing note editor'));
    if (!view.state.sliceDoc().includes('![[Assets/Overview.png]]')) throw Error('Open note did not receive the link rewrite');
    const at = view.state.sliceDoc().indexOf('![[Assets/Report.pdf');
    view.dispatch({ selection: { anchor: at } });
    view.focus();
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', [/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true, bubbles: true, cancelable: true }));
    const pageInput = () => find('.attachment-pane [aria-label="PDF page"]');
    await wait(() => pageInput()?.value === '2' && !!find('.pdfViewer [data-page-number="2"] canvas'), 'PDF.js did not open to the embedded page');
    if (!reachesTopEdge('.attachment-pdf-scroll')) throw Error('PDF view is clipped below the shared top edge');
    const pageTop = find('.pdfViewer [data-page-number="2"]').getBoundingClientRect().top;
    const toolbarBottom = find('.attachment-tools').getBoundingClientRect().bottom;
    if (pageTop < toolbarBottom - 1) throw Error(`PDF navigation landed under the toolbar: ${pageTop} < ${toolbarBottom}`);
    find('.attachment-pane [aria-label="Previous page"]').click();
    await wait(() => pageInput()?.value === '1', 'PDF page navigation did not work');
    const before = find('.attachment-pane .attachment-fit').textContent;
    find('.attachment-pane [aria-label="Zoom out"]').click();
    await wait(() => find('.attachment-pane .attachment-fit').textContent !== before, 'PDF zoom did not change');
    return { image: true, rename: true, linkUpdate: true, pdf: true, keyboard: true, galleryAttachments: true, thumbnailAspectRatios: true, mixedRecents: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
  }
})
