import { renderSafeHtml, setWebLink, webLink } from './html-preview';
import { inlineYouTubeAvailable, openYouTube, type YouTubeVideo } from './youtube-player';

export type WebEmbed = { url: string; youtube?: YouTubeVideo; frame?: string; post?: string; title: string; reason?: string; width?: number; height: number };
const activePreviews = new WeakMap<HTMLElement, () => void>();
const youtube = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'www.youtu.be', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);
const social = new Set(['twitter.com', 'www.twitter.com', 'mobile.twitter.com', 'x.com', 'www.x.com', 'mobile.x.com']);
const youtubeReason = 'Inline YouTube is unavailable on this platform. Open the video in your browser.';

function startTime(url: URL) {
  const time = url.searchParams.get('start') ?? url.searchParams.get('t') ?? new URLSearchParams(url.hash.slice(1)).get('t') ?? '';
  if (/^\d{1,6}$/.test(time)) return Math.min(Number(time), 604_800);
  const parts = /^(?:(\d{1,3})h)?(?:(\d{1,3})m)?(?:(\d{1,3})s)?$/.exec(time);
  return parts ? Math.min(Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 + Number(parts[3] ?? 0), 604_800) : 0;
}

function urlAt(source: string) {
  const safe = source.length <= 4096 && webLink(source.trim());
  return safe ? new URL(safe) : undefined;
}

function canFrame(url: URL) {
  // Require a public-looking HTTPS hostname, not a local service or IP literal.
  const hostname = url.hostname.replace(/\.$/, '');
  return url.protocol === 'https:' && hostname.includes('.') && !url.port &&
    !/^[\d.]+$|:/.test(hostname) && !/(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)$/.test(hostname);
}

function title(value: string, fallback: string) { return value.replace(/\s+/g, ' ').trim().slice(0, 160) || fallback; }

export function providerEmbed(source: string, label: string): WebEmbed | undefined {
  const url = urlAt(source);
  if (!url || url.port) return;
  const host = url.hostname.replace(/\.$/, '');
  if (youtube.has(host)) {
    const id = url.pathname === '/watch' ? url.searchParams.get('v') : /^\/(?:embed\/|shorts\/|live\/)?([\w-]{11})\/?$/.exec(url.pathname)?.[1];
    if (id && /^[\w-]{11}$/.test(id)) return { url: url.href, youtube: { id, start: startTime(url) }, title: title(label, 'YouTube video'), height: 360 };
  }
  if (social.has(host)) {
    const path = /^\/(?:[a-z\d_]+\/status|i\/web\/status)\/\d{1,20}\/?$/i.exec(url.pathname)?.[0];
    if (path) return { url: url.href, post: `https://x.com${path}`, title: title(label, 'X / Twitter post'), width: 560, height: 420 };
  }
}

function dimension(raw: string | null, min: number, max: number) {
  return raw && /^\d{1,5}(?:px)?$/i.test(raw.trim()) ? Math.max(min, Math.min(max, Number.parseInt(raw))) : undefined;
}

export function iframeEmbed(element: Element): WebEmbed | undefined {
  const url = urlAt(element.getAttribute('src') ?? '');
  if (!url) return;
  const provider = providerEmbed(url.href, element.getAttribute('title') ?? '');
  const blocked = youtube.has(url.hostname.replace(/\.$/, ''));
  const frame = !blocked && !provider?.post && canFrame(url) ? url.href : undefined;
  return {
    url: url.href, frame, post: provider?.post, youtube: provider?.youtube,
    title: provider?.title ?? title(element.getAttribute('title') ?? '', url.hostname),
    reason: blocked ? (provider?.youtube ? undefined : 'This YouTube URL is not a single video.') : !frame && !provider?.post ? 'Only HTTPS pages on public hostnames and the standard port can load inline.' : undefined,
    width: dimension(element.getAttribute('width'), 200, 1440) ?? provider?.width,
    height: dimension(element.getAttribute('height'), 120, 900) ?? provider?.height ?? 360,
  };
}

async function loadPost(url: string, signal: AbortSignal) {
  const query = new URLSearchParams({ url, omit_script: 'true', dnt: 'true' });
  const response = await fetch(`https://publish.x.com/oembed?${query}`, {
    signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store',
  });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json') || !response.body) throw new Error('Post unavailable');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let length = 0, json = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 64 * 1024) throw new Error('Post response too large');
      json += decoder.decode(value, { stream: true });
    }
  } finally { void reader.cancel().catch(() => {}); }
  const { html } = JSON.parse(json + decoder.decode());
  if (typeof html !== 'string' || !html.trim()) throw new Error('Post unavailable');
  return html;
}

export function disposeWebEmbeds(root: HTMLElement) {
  for (const host of root.querySelectorAll<HTMLElement>('.wb-web-embed')) activePreviews.get(host)?.();
}

export function webEmbedElement(doc: Document, spec: WebEmbed, measure: () => void) {
  const host = doc.createElement('span');
  host.className = 'wb-web-embed';
  if (spec.width) host.style.inlineSize = `${spec.width}px`;
  const label = doc.createElement('strong');
  label.textContent = spec.title;
  const origin = doc.createElement('small');
  origin.textContent = spec.post ? 'publish.x.com' : new URL(spec.frame ?? spec.url).hostname;
  const actions = doc.createElement('span');
  actions.className = 'wb-web-embed-actions';
  const browser = doc.createElement('span');
  browser.className = 'wb-web-embed-link';
  browser.textContent = 'Open in browser';
  setWebLink(browser, spec.url);
  const status = doc.createElement('small');
  status.setAttribute('role', 'status');
  status.textContent = spec.reason ?? 'This page connects to its site only when you load it.';
  host.append(label, origin, actions, status);
  if (spec.frame || spec.post) {
    const { frame: frameUrl, post } = spec;
    const toggle = doc.createElement('button');
    toggle.type = 'button';
    toggle.textContent = 'Load preview';
    toggle.setAttribute('aria-label', `Load preview: ${spec.title}`);
    toggle.setAttribute('aria-expanded', 'false');
    toggle.addEventListener('mousedown', event => { if (event.button === 0) event.preventDefault(); });
    toggle.addEventListener('click', () => {
      const dispose = activePreviews.get(host);
      if (dispose) {
        dispose();
        toggle.textContent = 'Load preview';
        toggle.setAttribute('aria-label', `Load preview: ${spec.title}`);
        toggle.setAttribute('aria-expanded', 'false');
        status.textContent = 'Preview unloaded.';
        measure();
        return;
      }
      if (frameUrl) {
        const frame = doc.createElement('iframe');
        frame.title = spec.title;
        // Do not copy any capability-bearing attributes from the note. An
        // opaque origin isolates even a redirect, and no top navigation or
        // popups, downloads, forms or permissions are granted to the frame.
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.setAttribute('allow', "autoplay 'none'; camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'; fullscreen 'none'");
        frame.referrerPolicy = 'no-referrer';
        frame.style.blockSize = `${spec.height}px`;
        frame.src = frameUrl;
        host.append(frame);
        activePreviews.set(host, () => { frame.remove(); activePreviews.delete(host); });
        status.textContent = 'If the site blocks embedding, open it in your browser.';
      } else if (post) {
        const controller = new AbortController();
        const body = doc.createElement('span');
        body.className = 'wb-web-post';
        host.append(body);
        activePreviews.set(host, () => { controller.abort(); body.remove(); activePreviews.delete(host); });
        status.textContent = 'Loading post…';
        void loadPost(post, controller.signal).then(html => {
          if (controller.signal.aborted) return;
          body.replaceChildren(renderSafeHtml(doc, html));
          status.textContent = 'Post preview. Open in browser to see media and replies.';
          measure();
        }).catch(() => {
          if (controller.signal.aborted) return;
          status.textContent = 'This post could not load. Open it in your browser.';
          measure();
        });
      }
      toggle.textContent = 'Unload preview';
      toggle.setAttribute('aria-label', `Unload preview: ${spec.title}`);
      toggle.setAttribute('aria-expanded', 'true');
      measure();
    });
    actions.append(toggle);
  }
  if (spec.youtube) {
    const video = spec.youtube;
    status.textContent = 'Checking inline playback availability…';
    void inlineYouTubeAvailable().then(available => {
      if (!host.isConnected) return;
      if (!available) { status.textContent = youtubeReason; measure(); return; }
      status.textContent = 'Connect to YouTube only when you load the player.';
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = 'Load player';
      button.setAttribute('aria-expanded', 'false');
      button.addEventListener('mousedown', event => { if (event.button === 0) event.preventDefault(); });
      button.addEventListener('click', () => {
        const existing = activePreviews.get(host);
        if (existing) { existing(); return; }
        const slot = doc.createElement('span');
        slot.className = 'wb-youtube-slot';
        slot.textContent = 'YouTube player';
        host.append(slot);
        slot.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        button.textContent = 'Unload player';
        button.setAttribute('aria-expanded', 'true');
        measure();
        activePreviews.set(host, openYouTube(slot, video, message => { status.textContent = message; }, () => {
          activePreviews.delete(host);
          slot.remove();
          button.textContent = 'Load player';
          button.setAttribute('aria-expanded', 'false');
          status.textContent = 'Player unloaded.';
          measure();
        }));
      });
      actions.prepend(button);
      measure();
    });
  }
  actions.append(browser);
  return host;
}
