'use strict';
/* عناصر مشتركة: مفتاح الوضع الليلي، قائمة الموبايل، وروابط تنزيل الملفات. */
const puppeteer = require('puppeteer-core');
const { startHarness, createClient } = require('./harness');
const fails = []; const ok = (m) => console.log('OK   ' + m); const bad = (m) => { fails.push(m); console.log('FAIL ' + m); };

async function login(page, base, u, p) {
  await page.goto(base + '/login', { waitUntil: 'domcontentloaded' });
  await page.type('input[name=username]', u); await page.type('input[name=password]', p);
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }).catch(() => {}), page.$eval('form[method=post] button[type=submit]', (b) => b.click())]);
}

(async () => {
  const h = await startHarness({ demo: true });
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--lang=ar-EG'], defaultViewport: { width: 390, height: 844 } });
  try {
    const p = await b.newPage();
    await p.setCacheEnabled(false);
    const errs = [];
    p.on('pageerror', (e) => errs.push(e.message.slice(0, 120)));
    await login(p, h.base, 'admin', 'Admin@2026');

    // مفتاح الوضع الليلي
    const darkBtn = await p.$('#wq-theme [data-theme=dark]');
    if (!darkBtn) bad('مفيش زرار وضع ليلي');
    else {
      await darkBtn.click();
      await new Promise((r) => setTimeout(r, 200));
      const isDark = await p.evaluate(() => document.querySelector('.d') && document.querySelector('.d').classList.contains('dark'));
      isDark ? ok('الوضع الليلي اشتغل') : bad('الوضع الليلي مشتغلش');
      await p.evaluate(() => document.querySelector('#wq-theme [data-theme=light]').click());
      await new Promise((r) => setTimeout(r, 200));
      const isLight = await p.evaluate(() => !document.querySelector('.d').classList.contains('dark'));
      isLight ? ok('الرجوع للنهاري شغال') : bad('الرجوع للنهاري مشتغلش');
      // يفضل محفوظ بعد التنقل؟
      await p.evaluate(() => document.querySelector('#wq-theme [data-theme=dark]').click());
      await new Promise((r) => setTimeout(r, 150));
      await p.goto(h.base + '/admin/teachers', { waitUntil: 'domcontentloaded' });
      const kept = await p.evaluate(() => document.querySelector('.d').classList.contains('dark'));
      kept ? ok('اختيار الوضع الليلي بيفضل بعد التنقل') : bad('الوضع الليلي اتمسح بعد التنقل');
      await p.evaluate(() => document.querySelector('#wq-theme [data-theme=light]').click());
    }

    // التنقل: على 390 مفيش قائمة جانبية — شريط سفلي
    const bottom = await p.evaluate(() => {
      const links = [...document.querySelectorAll('a[href]')].filter((a) => {
        const r = a.getBoundingClientRect();
        return r.top > window.innerHeight - 90 && r.width > 20;
      });
      return links.map((a) => a.getAttribute('href')).slice(0, 8);
    });
    bottom.length ? ok('شريط سفلي على 390 فيه ' + bottom.length + ' لينك: ' + bottom.slice(0, 5).join(' ')) : bad('مفيش شريط تنقل سفلي على 390');
    const sideHidden = await p.evaluate(() => {
      const side = document.getElementById('wq-side');
      return !side || getComputedStyle(side).display === 'none';
    });
    sideHidden ? ok('القائمة الجانبية مخفية على 390 زي المتوقع') : bad('القائمة الجانبية ظاهرة على 390 ومحتاجة سكرول');

    // على 1440: زرار طي القائمة
    await p.setViewport({ width: 1440, height: 900 });
    await p.goto(h.base + '/admin', { waitUntil: 'domcontentloaded' });
    const expandedBefore = await p.$eval('#wq-side-toggle', (b) => b.getAttribute('aria-expanded'));
    await p.evaluate(() => document.getElementById('wq-side-toggle').click());
    await new Promise((r) => setTimeout(r, 250));
    const expandedAfter = await p.$eval('#wq-side-toggle', (b) => b.getAttribute('aria-expanded'));
    expandedBefore !== expandedAfter ? ok('زرار طي القائمة الجانبية شغال (' + expandedBefore + ' → ' + expandedAfter + ')') : bad('زرار طي القائمة مش بيغير الحالة');
    await p.evaluate(() => document.getElementById('wq-side-toggle').click());

    // روابط تنزيل الملفات
    const c = await createClient(h.base);
    await c.get('/login'); await c.post('/login', { username: 'admin', password: 'Admin@2026' });
    const det = await c.get('/admin/requests/3');
    const links = [...new Set([...det.text.matchAll(/href="([^"]*(?:files|download)[^"]*)"/g)].map((m) => m[1]))];
    if (!links.length) console.log('NOTE مفيش روابط ملفات في الطلب 3');
    for (const l of links.slice(0, 6)) {
      const r = await p.evaluate(async (url) => {
        const res = await fetch(url, { credentials: 'same-origin' });
        const buf = await res.arrayBuffer();
        return { status: res.status, len: buf.byteLength, type: res.headers.get('content-type') };
      }, l).catch((e) => ({ status: 0, err: e.message }));
      r.status === 200 && r.len > 200 ? ok('تنزيل ' + l.slice(0, 40) + ' → ' + r.len + ' بايت (' + r.type + ')') : bad('تنزيل ' + l + ' → ' + JSON.stringify(r));
    }

    if (errs.length) bad('أخطاء جافاسكربت: ' + errs.slice(0, 3).join(' | '));
  } catch (e) {
    bad('استثناء: ' + e.message.split('\n')[0]);
  } finally {
    console.log('\nمشاكل: ' + fails.length);
    fails.forEach((f, i) => console.log('  ' + (i + 1) + '. ' + f));
    await b.close().catch(() => {});
    await h.stop().catch(() => {});
    process.exit(fails.length ? 1 : 0);
  }
})();
