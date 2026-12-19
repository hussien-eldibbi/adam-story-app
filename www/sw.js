/* Service worker: app shell + full audio cache with byte-range playback. */
const CACHE_NAME = 'adam-story-offline-v4';
const AUDIO_CACHE_NAME = 'adam-story-audio-v4';
const AUDIO_URL = new URL('./book-audio.mp3', self.location.href).href;
const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith('adam-story-') && ![CACHE_NAME, AUDIO_CACHE_NAME].includes(key))
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

async function cacheFullAudio() {
  const cache = await caches.open(AUDIO_CACHE_NAME);
  const existing = await cache.match(AUDIO_URL);
  if (existing) return 'already-cached';

  const response = await fetch(AUDIO_URL, { cache: 'no-store' });
  if (!response.ok || response.status !== 200) {
    throw new Error(`Audio download failed: HTTP ${response.status}`);
  }
  await cache.put(AUDIO_URL, response);
  return 'cached';
}

self.addEventListener('message', (event) => {
  if (!event.data || event.data.type !== 'CACHE_AUDIO') return;
  event.waitUntil((async () => {
    try {
      const status = await cacheFullAudio();
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      clients.forEach((client) => client.postMessage({ type: 'AUDIO_CACHE_STATUS', status }));
    } catch (error) {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      clients.forEach((client) => client.postMessage({ type: 'AUDIO_CACHE_STATUS', status: 'failed' }));
    }
  })());
});

function makeRangeResponse(fullResponse, rangeHeader) {
  return fullResponse.arrayBuffer().then((buffer) => {
    const size = buffer.byteLength;
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader || '');
    if (!match) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });

    let start;
    let end;
    if (match[1] === '') {
      const suffixLength = Number(match[2]);
      if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      }
      start = Math.max(0, size - suffixLength);
      end = size - 1;
    } else {
      start = Number(match[1]);
      end = match[2] ? Number(match[2]) : size - 1;
    }

    if (!Number.isInteger(start) || !Number.isInteger(end) || start >= size || start > end) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
    end = Math.min(end, size - 1);
    const headers = new Headers(fullResponse.headers);
    headers.set('Content-Type', fullResponse.headers.get('Content-Type') || 'audio/mpeg');
    headers.set('Accept-Ranges', 'bytes');
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    headers.set('Content-Length', String(end - start + 1));
    return new Response(buffer.slice(start, end + 1), { status: 206, statusText: 'Partial Content', headers });
  });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const requestUrl = new URL(request.url);

  if (requestUrl.href === AUDIO_URL) {
    event.respondWith((async () => {
      const audioCache = await caches.open(AUDIO_CACHE_NAME);
      const cachedAudio = await audioCache.match(AUDIO_URL);
      if (cachedAudio) {
        const range = request.headers.get('Range');
        return range ? makeRangeResponse(cachedAudio, range) : cachedAudio;
      }
      try {
        return await fetch(request);
      } catch (_) {
        return new Response('التسجيل الصوتي غير محفوظ بعد. اتصل بالإنترنت وافتح التطبيق لتحميله.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    try {
      const response = await fetch(request);
      if (response && response.status === 200 && (response.type === 'basic' || response.type === 'cors')) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
      }
      return response;
    } catch (_) {
      if (request.mode === 'navigate') {
        return (await caches.match('./index.html')) || new Response('الصفحة غير متاحة دون اتصال.', { status: 503 });
      }
      return new Response('', { status: 504, statusText: 'Offline' });
    }
  })());
});
