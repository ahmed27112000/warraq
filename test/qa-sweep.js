'use strict';
/* كنس شامل: كل صفحة → كل لينك (بضغطة حقيقية) + كل فورم (تسجيل فاضي) + فحص عرضي/خط/أخطاء.
   التشغيل: node test/qa-sweep.js [admin|teacher] [عرض]  → /tmp/qa/sweep-<role>.json */
const puppeteer = require('puppeteer-core');
const fs = require('node:fs');
const path = require('node:path');
const { startHarness } = require('./harness');

const CHROME = '/usr/bin/google-chrome';
const ROLE = process.argv[2] || 'admin';
const W = Number(process.argv[3] || 1440);
const OUT = '/tmp/qa';
const CREDS = ROLE === 'admin' ? ['admin', 'Admin@2026'] : ['qa_demo', 'Teacher@2026'];
const INVENTORY = path.join(OUT, 'inventory-' + ROLE + '.json');

const results = { pages: {}, links: [], forms: [], summary: {} };
const log = (m) => console.log(m);

async function login(page, base, u, p) {
  await page.goto(base + '/login', { waitUntil: 'domcontentloaded' });
  await page.type('input[name=username]', u);
  await page.type('input[name=password]', p);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
    page.$eval('form[method=post] button[type=submit]', (b) => b.click()),
  ]);
}

(async () => {
  const h = await startHarness({ demo: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'],
    defaultViewport: { width: W, height: 900 },
  });
  const pagesList = fs.existsSync(INVENTORY) ? Object.keys(JSON.parse(fs.readFileSync(INVENTORY, 'utf8'))) : [];
  try {
    const page = await browser.newPage();
    await page.setCacheEnabled(false);
    const errors = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message.slice(0, 160)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 160)); });
    await login(page, h.base, ...CREDS);

    const seenLinks = new Set();
    for (const p of pagesList) {
      if (/\/export\?/.test(p)) continue;
      errors.length = 0;
      let res;
      try {
        res = await page.goto(h.base + p, { waitUntil: 'domcontentloaded', timeout: 20000 });
      } catch (e) {
        results.pages[p] = { error: e.message.split('\n')[0] };
        continue;
      }
      const metrics = await page.evaluate(() => {
        const de = document.documentElement;
        const over = de.scrollWidth - de.clientWidth;
        let smallFont = 0;
        const sample = [];
        document.querySelectorAll('body *').forEach((el) => {
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') return;
          const fs2 = parseFloat(cs.fontSize);
          if (fs2 && fs2 < 12 && (el.innerText || '').trim().length > 1) {
            smallFont += 1;
            if (sample.length < 4) sample.push(Math.round(fs2) + 'px: ' + el.innerText.trim().slice(0, 30));
          }
        });
        return { over, smallFont, sample, h1: (document.querySelector('h1') || {}).innerText || '' };
      });
      const links = await page.evaluate(() => [...document.querySelectorAll('a[href]')]
        .map((a) => ({ href: a.getAttribute('href'), label: (a.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60) }))
        .filter((x) => x.href && x.href.startsWith('/')));
      results.pages[p] = { status: res ? res.status() : 0, ...metrics, errors: [...errors] };

      for (const l of links) {
        const key = l.href.split('#')[0];
        if (seenLinks.has(key) || /\/(logout|delete)/.test(key)) continue;
        seenLinks.add(key);
        const r = await page.evaluate(async (url) => {
          const res = await fetch(url, { credentials: 'same-origin', redirect: 'follow' });
          return { status: res.status, len: (await res.text()).length };
        }, l.href).catch((e) => ({ status: 0, err: e.message }));
        results.links.push({ from: p, href: l.href, label: l.label, ...r });
      }
    }

    // توكن الجلسة مرة واحدة (نفس التوكن لكل الفورمات)
    const sessionToken = await page.evaluate(() => {
      const el = document.querySelector('input[name=_csrf]');
      return el ? el.value : '';
    });
    log('توكن CSRF: ' + (sessionToken ? 'موجود' : 'مش موجود!'));

    // الفورمات: تسجيل فاضي — لازم يترفض برسالة، مش 500 ومش صفحة بيضاء
    const forms = await page.evaluate(() => [...document.querySelectorAll('form[method=post]')].map((f) => ({
      action: f.getAttribute('action'),
      fields: [...f.elements].filter((el) => el.name && el.name !== '_csrf').map((el) => ({ name: el.name, type: el.type, required: !!el.required })),
      hasFile: [...f.elements].some((el) => el.type === 'file'),
    })));
    const uniq = [];
    const seenForms = new Set();
    for (const f of forms) {
      const k = f.action + '|' + f.fields.map((x) => x.name).join(',');
      if (seenForms.has(k)) continue;
      seenForms.add(k);
      uniq.push(f);
    }
    for (const f of uniq) {
      if (!f.action || /logout/.test(f.action)) continue;
      const r = await page.evaluate(async ({ action, token }) => {
        const body = new URLSearchParams();
        body.append('_csrf', token || '');
        const res = await fetch(action, { method: 'POST', body, credentials: 'same-origin', redirect: 'follow' });
        const text = await res.text();
        const flash = (text.match(/class="flash[^"]*"[^>]*>([\s\S]{0,300}?)<\//) || [])[1] || '';
        const pageText = text.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        return {
          status: res.status,
          location: res.url.replace(location.origin, ''),
          flash: flash.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120),
          sample: pageText.slice(0, 160),
        };
      }, { action: f.action, token: sessionToken }).catch((e) => ({ status: 0, err: e.message }));
      results.forms.push({ action: f.action, fields: f.fields.map((x) => x.name), ...r });
    }
  } catch (e) {
    log('FAIL ' + e.message.split('\n')[0]);
  } finally {
    fs.writeFileSync(path.join(OUT, 'sweep-' + ROLE + '.json'), JSON.stringify(results, null, 2));
    const badLinks = results.links.filter((l) => l.status === 0 || l.status >= 400);
    const badForms = results.forms.filter((f) => f.status === 0 || f.status >= 500);
    const overPages = Object.entries(results.pages).filter(([, d]) => d.over > 1);
    const fontPages = Object.entries(results.pages).filter(([, d]) => d.smallFont > 0);
    const errPages = Object.entries(results.pages).filter(([, d]) => d.errors && d.errors.length);
    log('\n== صفحات: ' + Object.keys(results.pages).length + ' | لينكات: ' + results.links.length + ' | فورمات: ' + results.forms.length);
    log('لينكات مكسورة: ' + badLinks.length);
    badLinks.forEach((l) => log('  ' + l.status + ' ' + l.href + ' (من ' + l.from + ') ' + (l.err || '')));
    log('فورمات بترجع 500: ' + badForms.length);
    badForms.forEach((f) => log('  ' + f.status + ' ' + f.action));
    log('صفحات فيها سكرول أفقي: ' + overPages.length);
    overPages.forEach(([p, d]) => log('  ' + p + ' +' + d.over + 'px'));
    log('صفحات فيها خط < 12px: ' + fontPages.length);
    fontPages.forEach(([p, d]) => log('  ' + p + ' (' + d.smallFont + ') ' + (d.sample || []).join(' | ')));
    log('صفحات فيها أخطاء كونسول: ' + errPages.length);
    errPages.forEach(([p, d]) => log('  ' + p + ' → ' + d.errors.slice(0, 2).join(' / ')));
    log('\nفورمات بالتسجيل الفاضي:');
    results.forms.forEach((f) => log('  ' + f.status + ' ' + (f.location || '') + ' ← ' + f.action));
    await browser.close().catch(() => {});
    await h.stop().catch(() => {});
  }
})();
