/* 비주얼브릿지 베뉴 레퍼런스 — Service Worker
   앱 셸은 캐시 우선(+백그라운드 갱신), 사진은 캐시 우선으로 저장해 현장에서
   전파가 약해도 이미 본 사진은 바로 열리게 합니다. */

const VERSION = 'vb-venue-1.1.0';
const SHELL_CACHE = VERSION + '-shell';
const IMAGE_CACHE = VERSION + '-images';

const SHELL_ASSETS = [
  './',
  'index.html',
  'data.js',
  'manifest.webmanifest',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil((async function () {
    const cache = await caches.open(SHELL_CACHE);
    await Promise.all(SHELL_ASSETS.map(async function (url) {
      try {
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (res && (res.ok || res.type === 'opaque')) await cache.put(url, res);
      } catch (err) {
        /* 한 파일이 실패해도 설치는 계속 진행 */
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', function (event) {
  event.waitUntil((async function () {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(function (k) { return k !== SHELL_CACHE && k !== IMAGE_CACHE; })
      .map(function (k) { return caches.delete(k); }));
    await self.clients.claim();
  })());
});

function isImageRequest(url) {
  return /\.(jpe?g|png|webp|gif|avif|svg)(\?.*)?$/i.test(url.pathname);
}

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;

  // 화면 이동: 네트워크 우선, 오프라인이면 캐시된 index.html
  if (req.mode === 'navigate') {
    event.respondWith((async function () {
      try {
        const res = await fetch(req);
        if (res && res.ok) {
          const cache = await caches.open(SHELL_CACHE);
          cache.put('index.html', res.clone());
        }
        return res;
      } catch (err) {
        const cache = await caches.open(SHELL_CACHE);
        const cached = (await cache.match('index.html')) || (await cache.match('./'));
        return cached || Response.error();
      }
    })());
    return;
  }

  // 사진: 캐시 우선 → 없으면 받아서 저장 (한 번 본 사진은 오프라인에서도 표시)
  if (isImageRequest(url)) {
    event.respondWith((async function () {
      const cache = await caches.open(IMAGE_CACHE);
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res && res.ok) await cache.put(req, res.clone());
        return res;
      } catch (err) {
        return hit || Response.error();
      }
    })());
    return;
  }

  // 그 밖의 앱 파일: 캐시 우선 + 백그라운드 갱신
  event.respondWith((async function () {
    const cache = await caches.open(SHELL_CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    const network = fetch(req).then(function (res) {
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    }).catch(function () { return null; });
    return hit || (await network) || Response.error();
  })());
});

/* 페이지에서 "오프라인 저장"을 누르면 모든 사진을 미리 받아 둡니다. */
self.addEventListener('message', function (event) {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'CACHE_IMAGES' && Array.isArray(data.urls)) {
    event.waitUntil(cacheImages(data.urls, event.source || null));
  }
});

async function cacheImages(urls, client) {
  const cache = await caches.open(IMAGE_CACHE);
  const queue = urls.slice();
  const total = urls.length;
  let done = 0;
  let failed = 0;
  let lastPost = 0;

  function post(msg) {
    if (client) {
      try { client.postMessage(msg); } catch (e) { /* 페이지가 닫혔으면 무시 */ }
    }
  }

  async function worker() {
    while (queue.length) {
      const u = queue.shift();
      try {
        const hit = await cache.match(u, { ignoreSearch: true });
        if (!hit) {
          const res = await fetch(u);
          if (res && res.ok) {
            await cache.put(u, res.clone());
          } else {
            failed++;
          }
        }
      } catch (err) {
        failed++;
      }
      done++;
      if (done - lastPost >= 5) {
        lastPost = done;
        post({ type: 'CACHE_PROGRESS', done: done, total: total, failed: failed });
      }
    }
  }

  await Promise.all([worker(), worker(), worker()]);
  post({ type: 'CACHE_DONE', done: done, total: total, failed: failed });
}
