'use strict';

/**
 * سكرين شوتس حقيقية من نسخة شغالة + ملفات PDF مولّدة من نفس الصفحة.
 * بيستخدم Chrome المثبّت على الجهاز (puppeteer-core).
 *
 * التشغيل: npm run screenshots
 * النتيجة: screenshots/*.png و screenshots/*.pdf
 */

const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

const { startHarness, createClient } = require('./harness');

const OUT = path.join(__dirname, '..', 'screenshots');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';

const SHOTS = [
  { name: '01-login', path: '/login', full: false },
  { name: '02-admin-dashboard', path: '/admin', full: true },
  { name: '03-admin-request', path: null, full: true },
  { name: '04-admin-settings', path: '/admin/settings', full: true },
  { name: '05-admin-templates', path: '/admin/templates', full: true },
  { name: '06-teacher-dashboard', path: '/teacher', full: true, as: 'teacher' },
  { name: '07-teacher-new-request', path: '/teacher/new', full: true, as: 'teacher' },
  { name: '08-teacher-brand', path: '/teacher/brand', full: true, as: 'teacher' },
  { name: '09-admin-print-pdf', path: null, full: true },
  { name: '10-teacher-request', path: null, full: true, as: 'teacher' },
];

async function signIn(browser, base, username, password) {
  // بنسجّل الدخول عن طريق HTTP وبنحط الكوكيز في المتصفح — أسرع وأثبت من الفورم
  const client = createClient(base);
  const res = await client.post('/login', { username, password });
  if (!res.location || res.location.startsWith('/login')) throw new Error(`فشل الدخول: ${username}`);
  const token = [...client.cookies.entries()].find(([k]) => k.startsWith('td_session'));
  if (!token) throw new Error('مفيش كوكي جلسة');
  const setter = browser.setCookie ? browser.setCookie.bind(browser) : null;
  if (!setter) throw new Error('المتصفح مش بيدعم ضبط الكوكيز');
  await setter({ name: token[0], value: token[1], url: base, path: '/', httpOnly: true, sameSite: 'Lax' });
  return client;
}

async function shot(page, name, { full = true } = {}) {
  console.log(`  … ${name}`);
  const file = path.join(OUT, `${name}.png`);
  const viewport = page.viewport();
  const height = await page.evaluate(() => Math.max(
    document.documentElement.scrollHeight, document.body.scrollHeight, window.innerHeight
  ));
  await page.screenshot({
    path: file,
    clip: { x: 0, y: 0, width: viewport.width, height: full ? height : viewport.height },
    captureBeyondViewport: true,
  });
  console.log(`  ✓ ${name}.png`);
  return file;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const harness = await startHarness({ demo: true });
  const launch = (width, height) => puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none', '--lang=ar-EG'],
    defaultViewport: { width, height, deviceScaleFactor: 1 },
  });

  // متصفح لكل مستخدم — عشان كل واحد بكوكيزه وجلسته
  const adminBrowser = await launch(1600, 1000);
  const teacherBrowser = await launch(1600, 1000);

  try {
    const adminPage = await adminBrowser.newPage();
    const teacherPage = await teacherBrowser.newPage();
    await adminPage.emulateMediaType('screen');
    await teacherPage.emulateMediaType('screen');

    console.log('تسجيل الدخول…');
    await signIn(adminBrowser, harness.base, 'admin', 'Admin@2026');
    await signIn(teacherBrowser, harness.base, 'qa_demo', 'Teacher@2026');
    console.log('جاهز للتصوير');

    // نجيب أرقام الطلبات من لوحة الأدمن
    await adminPage.goto(`${harness.base}/admin`, { waitUntil: 'domcontentloaded' });
    const adminRequestId = await adminPage.evaluate(() => {
      const links = [...document.querySelectorAll('a[href^="/admin/requests/"]')];
      const delivered = links.find((a) => a.closest('tr') && a.closest('tr').textContent.includes('جاهز للتحميل'));
      return (delivered || links[0]).getAttribute('href').split('/').pop();
    });

    await teacherPage.goto(`${harness.base}/teacher`, { waitUntil: 'domcontentloaded' });
    const teacherRequestId = await teacherPage.evaluate(() => {
      const links = [...document.querySelectorAll('a[href^="/teacher/requests/"]')];
      const delivered = links.find((a) => a.closest('tr') && a.closest('tr').textContent.includes('جاهز للتحميل'));
      return (delivered || links[0]).getAttribute('href').split('/').pop();
    });

    for (const item of SHOTS) {
      const page = item.as === 'teacher' ? teacherPage : adminPage;
      let target = item.path;
      if (!target && item.name === '03-admin-request') target = `/admin/requests/${adminRequestId}`;
      if (!target && item.name === '09-admin-print-pdf') target = `/admin/requests/${adminRequestId}/print?with=1`;
      if (!target && item.name === '10-teacher-request') target = `/teacher/requests/${teacherRequestId}`;

      const responses = [];
  const onResp = (r) => { if (r.url().includes('/assets/')) responses.push([r.status(), r.url()]); };
  page.on('response', onResp);
  await page.goto(`${harness.base}${target}`, { waitUntil: 'domcontentloaded' });
  page.off('response', onResp);
  const bad = responses.filter(([st]) => st >= 400);
  if (bad.length) throw new Error(`أصول مش محمّلة: ${JSON.stringify(bad)}`);
      await page.evaluate(() => (document.fonts ? document.fonts.ready : Promise.resolve()));
      await new Promise((r) => setTimeout(r, 350));
      await shot(page, item.name, { full: item.full });
    }

    // مقاسات الموبايل والتابلت — مع التأكد إن مفيش سكرول أفقي
    console.log('مقاسات الموبايل…');
    const SIZES = [
      { w: 360, h: 640, tag: 'm360' },
      { w: 390, h: 844, tag: 'm390' },
      { w: 768, h: 1024, tag: 't768' },
      // 1024 هي العرض اللي صفحة الإعدادات كانت بتطلع فيه سكرول أفقي،
      // فبتفضل تحت الاختبار هنا.
      { w: 1024, h: 768, tag: 'd1024' },
      { w: 1280, h: 800, tag: 'd1280' },
      { w: 1366, h: 768, tag: 'd1366' },
      { w: 1440, h: 900, tag: 'd1440' },
    ];
    const PAGES = [
      { path: '/teacher', name: 'teacher-dashboard', as: 'teacher' },
      { path: '/teacher/new', name: 'teacher-new', as: 'teacher' },
      { path: '/admin', name: 'admin-dashboard', as: 'admin' },
      // صفحة الإعدادات: كانت بتطلع سكرول أفقي على 1024
      { path: '/admin/settings', name: 'admin-settings', as: 'admin' },
    ];

    for (const size of SIZES) {
      // الكوكيز على مستوى المتصفح، فالأدمن والمدرس كل واحد في متصفح لوحده
      const teacherBrowser = await launch(size.w, size.h);
      const adminBrowser = await launch(size.w, size.h);
      try {
        await signIn(teacherBrowser, harness.base, 'qa_demo', 'Teacher@2026');
        await signIn(adminBrowser, harness.base, 'admin', 'Admin@2026');
        for (const item of PAGES) {
          const browser = item.as === 'admin' ? adminBrowser : teacherBrowser;
          const page = await browser.newPage();
          try {
            await page.goto(`${harness.base}${item.path}`, { waitUntil: 'domcontentloaded' });
            await page.evaluate(() => (document.fonts ? document.fonts.ready : Promise.resolve()));
            const overflow = await page.evaluate(() => {
              const win = window.innerWidth;
              // أشكال SVG الداخلية (circle/path) ليها إحداثيات مش إحداثيات
              // الصفحة، فبتطلع «بره الشاشة» وهي جوّه الأيقونة — بنفحص عناصر
              // HTML بس. السكرول الأفقي نفسه بيتقاس من scrollWidth.
              const wide = [...document.querySelectorAll('body *')]
                .filter((el) => !el.closest('svg'))
                .filter((el) => {
                  const r = el.getBoundingClientRect();
                  return r.width > 0 && (r.right > win + 1 || r.left < -1);
                })
                .slice(0, 5)
                .map((el) => `${el.tagName}.${String(el.className || '').split(' ')[0]}(${Math.round(el.getBoundingClientRect().right)})`);
              return { doc: document.documentElement.scrollWidth, win, wide };
            });
            // الحكم على السكرول الأفقي نفسه (scrollWidth) مش على أي عنصر
            // واخد مكانه بره الشاشة: درج القائمة الجانبية بيتحرّك بره الشاشة
            // عن قصد، وده مش أوفر فلو. العناصر الواسعة بتتطبع للتشخيص بس.
            if (overflow.doc > overflow.win + 1) {
              throw new Error(`أوفر فلو على ${size.w}px في ${item.path}: doc=${overflow.doc} win=${overflow.win} ${overflow.wide.join(', ')}`);
            }
            await shot(page, `${size.tag}-${item.name}`, { full: true });
          } finally {
            await page.close().catch(() => {});
          }
        }
      } finally {
        await teacherBrowser.close().catch(() => {});
        await adminBrowser.close().catch(() => {});
      }
    }

    // توليد PDF من نفس الصفحة (نفس الكود اللي الزرار بيستخدمه)
    console.log('توليد PDF…');
    for (const withAnswers of [1, 0]) {
      await adminPage.goto(`${harness.base}/admin/requests/${adminRequestId}/print?with=${withAnswers}`, {
        waitUntil: 'domcontentloaded',
      });
      await adminPage.evaluate(() => (document.fonts ? document.fonts.ready : Promise.resolve()));
      const dataUri = await adminPage.evaluate(() => window.__makeExamPdf());
      const base64 = String(dataUri).split(',')[1];
      const file = path.join(OUT, withAnswers ? 'exam-with-answers.pdf' : 'exam-without-answers.pdf');
      fs.writeFileSync(file, Buffer.from(base64, 'base64'));
      console.log(`  ✓ ${path.basename(file)} (${Math.round(fs.statSync(file).size / 1024)} ك.ب)`);
    }
  } finally {
    await adminBrowser.close().catch(() => {});
    await teacherBrowser.close().catch(() => {});
    await harness.stop();
  }
})().catch((err) => {
  console.error('فشل إنشاء السكرين شوتس:', err.message);
  process.exit(1);
});
