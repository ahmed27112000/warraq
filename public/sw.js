'use strict';

/**
 * Service worker بسيط: بيخلي التطبيق يفتح من الشاشة الرئيسية بسرعة،
 * وبيسيب أي طلب لبيانات المستخدم يروح للسيرفر دايمًا (مفيش تخزين لبيانات
 * حد على الجهاز).
 */

const CACHE = 'warraq-v2';
const ASSETS = [
  '/assets/app.css',
  '/assets/app.js',
  '/assets/fonts/Cairo.ttf',
  '/assets/icons/icon-192.png',
  '/assets/icons/icon-48.png',
  '/assets/img/hero-warraq.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // الأصول الثابتة بس هي اللي بتتخزن — أي صفحة أو ملف مستخدم بتيجي من السيرفر
  const isAsset = url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/');
  if (!isAsset) return;

  event.respondWith(
    caches.match(request).then((cached) => cached || fetch(request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
      return res;
    }).catch(() => cached))
  );
});
