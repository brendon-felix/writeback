import { invoke, isTauri } from '@tauri-apps/api/core';

let nextToken = 0;
let active: (() => void) | undefined;
let available: Promise<boolean> | undefined;

export function inlineYouTubeAvailable() {
  return available ??= isTauri() ? invoke<boolean>('youtube_available').catch(() => false) : Promise.resolve(false);
}

export type YouTubeVideo = { id: string; start: number };

function visibleBounds(slot: HTMLElement) {
  if (!slot.isConnected || slot.ownerDocument.hidden) return;
  const { x, y, width, height } = slot.getBoundingClientRect();
  if (width < 200 || height < 200) return;
  const doc = slot.ownerDocument;
  // The native player cannot be clipped or occluded by HTML. Only display it
  // when its entire slot is inside the editor and clear of dialogs and chrome.
  for (const [px, py] of [[x + 1, y + 1], [x + width - 1, y + 1], [x + 1, y + height - 1], [x + width - 1, y + height - 1], [x + width / 2, y + height / 2]]) {
    if (!slot.contains(doc.elementFromPoint(px, py))) return;
  }
  return { x, y, width, height };
}

export function openYouTube(slot: HTMLElement, video: YouTubeVideo, status: (text: string) => void, ended: () => void) {
  active?.();
  const token = ++nextToken;
  let done = false, frame = 0, last = '';
  const win = slot.ownerDocument.defaultView!;
  const close = () => {
    if (done) return;
    done = true;
    if (active === close) active = undefined;
    win.cancelAnimationFrame(frame);
    slot.ownerDocument.removeEventListener('visibilitychange', update);
    void invoke('close_youtube', { token }).catch(() => {});
    ended();
  };
  function update() {
    if (done) return;
    if (!slot.isConnected || slot.ownerDocument.hidden) { close(); return; }
    const bounds = visibleBounds(slot);
    const key = JSON.stringify(bounds ?? null);
    if (key !== last) {
      last = key;
      status(bounds ? 'Use the YouTube player to start playback.' : 'Scroll the full player into view to resume.');
      void invoke('position_youtube', { token, bounds: bounds ?? null }).catch(() => {});
    }
  }
  function track() {
    update();
    if (!done) frame = win.requestAnimationFrame(track);
  }
  active = close;
  slot.ownerDocument.addEventListener('visibilitychange', update);
  frame = win.requestAnimationFrame(() => {
    const bounds = visibleBounds(slot);
    if (done) return;
    if (!bounds) { close(); status('Scroll the full player into view, then try again.'); return; }
    last = JSON.stringify(bounds);
    status('Use the YouTube player to start playback.');
    void invoke('show_youtube', { token, video: video.id, start: video.start, bounds }).then(() => {
      if (done) void invoke('close_youtube', { token }).catch(() => {});
      else track();
    }).catch(() => { if (!done) { close(); status('Could not open the player. Open the video in your browser.'); } });
  });
  return close;
}

export function stopInlineYouTube() { active?.(); }
