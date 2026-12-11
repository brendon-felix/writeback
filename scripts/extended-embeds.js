// With Vite running: swift scripts/webkit-smoke.swift scripts/extended-embeds.js
async (page) => page.evaluate(async () => {
  const { EditorView } = await import('/scripts/editor-smoke.ts');
  const { newEditorState, previewMode, sourceDisplay } = await import('/src/editor.ts');
  await import('/src/styles.css');
  const encoded = text => new TextEncoder().encode(text).buffer;
  const pdfObjects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 80] /Contents 5 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 90] /Contents 5 0 R >>',
    '<< /Length 29 >>\nstream\n0 0 1 rg\n10 10 40 30 re f\n\nendstream'];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const [i, body] of pdfObjects.entries()) { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; }
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const wav = new ArrayBuffer(1644), header = new DataView(wav);
  const letters = new TextEncoder();
  for (const [at, text] of [[0, 'RIFF'], [8, 'WAVEfmt '], [36, 'data']]) new Uint8Array(wav).set(letters.encode(text), at);
  header.setUint32(4, 1636, true); header.setUint32(16, 16, true); header.setUint16(20, 1, true);
  header.setUint16(22, 1, true); header.setUint32(24, 8000, true); header.setUint32(28, 16000, true);
  header.setUint16(32, 2, true); header.setUint16(34, 16, true); header.setUint32(40, 1600, true);
  const canvas = { nodes: [{ id: 'a', type: 'text', x: -30, y: 0, width: 110, height: 100 }, { id: 'b', type: 'link', x: 200, y: 0, width: 110, height: 100, url: 'https://no-network.invalid/' }], edges: [{ fromNode: 'a', toNode: 'b', fromSide: 'right', toSide: 'left' }] };
  // Generated VP8 clip; no external media fixture.
  const video = Uint8Array.from(atob('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHLTbuMU6uEElTDZ1OsggEY7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmpSrXsYMPQkBNgIxMYXZmNjMuMS4xMDNXQYxMYXZmNjMuMS4xMDMWVK5ryK4BAAAAAAAAP9eBAXPFiCtpiKqR0wDinIEAIrWcg3VuZIiBAIaFVl9WUDiDgQEj44OEBfXhAOCQsIEguoEgmoECVbCEVbmBARJUw2fWc3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2My4xLjEwM3NzsWPAi2PFiCtpiKqR0wDiZ8igRaOHRU5DT0RFUkSHk0xhdmM2My4xLjEwMyBsaWJ2cHgfQ7Z1QPzngQCjvoEAAIDQAgCdASogACAAAEcIhYWImYSIAgICdaoD+AIIISmecP7/TRL//Eqn8SqfxKp/8Sqf/Rh/DD+GH94Qo62BAGQA8QEABRCsABgMUU+Q25RwQ3sA/vJmr/9cB+cB+cB/Mt9TA/Dw/D4CqACjrIEAyADRAQAFEKwAGAAqV/QMALXMAP7yZq//XAfnAfnAfzLfUwPw8Pw+AqgAo6yBASwA0QEABRCsABgAKlf0DAC1zAD+8mav/1wH5wH5wH8y31MD8PD8PgKoAKOsgQGQANEBAAUQrAAYACpX9AwAtcwA/vJmr/9cB+cB+cB/Mt9TA/Dw/D4CqAA='.replace(/A{30,}/, 'A'.repeat(139))), c => c.charCodeAt(0)).buffer;
  const source = '# Embeds\n\n![[Document.pdf#page=2&height=200]]\n\n![[Map.canvas]]\n\n![[Tone.wav]]\n\n![[Clip.webm]]\n\n```query\nexample OR term\n```\n\n```mermaid\nflowchart LR\n  A[Start] --> B[End]\n```';
  const root = document.createElement('div'); root.className = 'editor-host'; root.style.height = '1000px'; document.body.append(root);
  const followed = [];
  const view = new EditorView({ parent: root, state: newEditorState(source, { anchor: 0, head: 0 }, true, false, {
    onUpdate() {}, follow(id) { followed.push(id); },
    query: async query => ({ truncated: false, hits: [{ id: 'match', title: 'Matching note', snippet: query }] }),
    loadImage: async path => path === 'Document.pdf' ? encoded(pdf) : path === 'Tone.wav' ? wav : path === 'Clip.webm' ? video : encoded(JSON.stringify(canvas)),
  }) });
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const wait = async (test, message) => { for (let i = 0; i < 220; i++) { const result = test(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 20)); } throw new Error(`${message}: ${root.textContent}`); };
  try {
    const page = await wait(() => root.querySelector('canvas[aria-label="PDF page 2 of 2"]'), 'PDF did not render specified page');
    assert(page.parentElement.style.maxHeight === '200px', 'PDF height not applied');
    root.querySelector('.wb-pdf-tools button').click();
    await wait(() => root.querySelector('[aria-label="PDF page 1 of 2"]'), 'PDF previous page did not render');
    assert(root.querySelectorAll('.wb-canvas-diagram rect').length === 2 && root.querySelector('.wb-canvas-diagram line'), 'Canvas did not show nodes and an edge');
    const audio = root.querySelector('audio');
    await wait(() => audio?.duration > 0, 'WAV did not decode');
    assert(audio.controls && !audio.autoplay, 'Audio controls missing or autoplay enabled');
    const supported = document.createElement('video').canPlayType('video/webm; codecs="vp8"');
    if (supported) await wait(() => root.querySelector('video')?.videoWidth === 32, 'WebM did not decode');
    else await wait(() => root.textContent.includes('not playable'), 'Unsupported video did not show a codec fallback');
    const videoResult = supported ? 'decoded' : 'codec fallback';
    const match = await wait(() => root.querySelector('.wb-fenced-query [data-note]'), 'Query did not render');
    match.click();
    assert(followed.join() === 'match', 'Search result did not follow link');
    await wait(() => root.querySelector('.wb-fenced-mermaid img')?.naturalWidth > 0, 'Mermaid diagram did not decode');
    view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
    assert(!root.querySelector('.wb-attachment, .wb-fenced-embed') && view.state.sliceDoc() === source, 'Source was changed');
    return { pdf: true, canvas: true, audio: true, video: videoResult, query: true, mermaid: true, source: true };
  } finally { view.destroy(); root.remove(); }
})
