// Decode a still frame without playing the file or retaining a video player
// and its source bytes for every card the user scrolls past.
export async function videoThumbnail(doc: Document, bytes: ArrayBuffer, mime: string | undefined, signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  const video = doc.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  try {
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown) => {
        clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
        video.onloadeddata = video.onerror = null;
        if (error) reject(error); else resolve();
      };
      const abort = () => finish(signal.reason);
      const timeout = setTimeout(() => finish(new Error('Video preview timed out.')), 8000);
      signal.addEventListener('abort', abort, { once: true });
      video.onloadeddata = () => finish();
      video.onerror = () => finish(new Error('Cannot decode video.'));
      video.src = url;
    });
    signal.throwIfAborted();
    const scale = Math.min(1, 640 / video.videoWidth, 400 / video.videoHeight);
    if (!video.videoWidth || !video.videoHeight) throw new Error('No video frame.');
    const canvas = doc.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Cannot draw video thumbnail.');
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Cannot create video thumbnail.')), 'image/jpeg', .85));
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
