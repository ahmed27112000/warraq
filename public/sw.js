'use strict';

/**
 * Service worker: بيسرّع الفتح من الشاشة الرئيسية، وبيضمن إن أي إصلاح
 * بيوصل للمستخدم فورًا.
 *
 * القواعد:
 * - الكود (app.js / app.css) بيتجاب من الشبكة الأول (network-first) —
 *   الكاش للطوارئ بس، ولو السيرفر رجّع غير 200 ما بنخزّنش حاجة.
 * - الصور والخطوط: كاش الأول مع تحديث في الخلفية.
 * - أي صفحة HTML أو بيانات مستخدم: للسيرفر دايمًا.
 */

const CACHE = 'warraq-v10';
const CODE = ['/assets/app.js', '/assets/app.css'];
const MEDIA = [
  '/assets/fonts/Cairo.ttf',
  '/assets/icons/icon-192.png',
  '/assets/icons/icon-48.png',
  '/assets/img/hero-warraq.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.all([...CODE, ...MEDIA].map((url) =>
        fetch(url, { cache: 'no-store' })
          .then((res) => (res && res.ok ? cache.put(url, res.clone()) : null))
          .catch(() => null)
      )))
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (CODE.includes(url.pathname)) {
    event.respondWith(
      fetch(request, { cache: 'no-store' })
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(request).then((cached) => cached || Response.error()))
    );
    return;
  }

  if (MEDIA.includes(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const network = fetch(request).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return res;
        }).catch(() => cached);
        return cached || network;
      })
    );
  }
});
