'use strict';
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { startHarness, createClient } = require('./harness');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const OUT = '/tmp/qa';
fs.mkdirSync(OUT, { recursive: true });

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const SIZES = (arg('sizes', '390,820,1440')).split(',').map(Number);
const THEMES = (arg('themes', 'light,dark')).split(',');
const USERS = (arg('users', 'admin,teacher')).split(',');
const SHOTS = arg('shots', '0') === '1';
const ONLY = arg('only', '');

async function signIn(browser, base, username, password) {
  const client = createClient(base);
  const res = await client.post('/login', { username, password });
  if (!res.location || res.location.startsWith('/login')) throw new Error('login failed ' + username);
  const token = [...client.cookies.entries()].find(([k]) => k.startsWith('td_session'));
  await browser.setCookie({ name: token[0], value: token[1], url: base, path: '/', httpOnly: true, sameSite: 'Lax' });
}

const AUDIT = () => {
  const out = { docScroll: 0, overflow: [], smallFont: [], smallTap: [], clipped: [], contrast: [], overflowY: [] };
  const de = document.documentElement;
  out.docScroll = Math.max(de.scrollWidth, document.body.scrollWidth) - window.innerWidth;
  const vw = window.innerWidth;
  const desc = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    const cls = (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 3).join('.');
    if (cls) s += '.' + cls;
    const t = (el.innerText || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return s + (t ? ' :: ' + t : '');
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') return null;
    return r;
  };
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null;
    const p = m[1].split(',').map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const bgOf = (el) => {
    let n = el;
    while (n && n !== document.documentElement.parentNode) {
      const cs = getComputedStyle(n);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') return null;
      const c = parse(cs.backgroundColor);
      if (c && c.a > 0.9) return c;
      n = n.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  };
  const all = document.querySelectorAll('body *');
  for (const el of all) {
    const r = visible(el); if (!r) continue;
    const cs = getComputedStyle(el);
    if (r.right > vw + 1.5 || r.left < -1.5) {
      if (el.closest('[aria-hidden="true"],.splash,svg') === null || el.closest('.splash'))
        out.overflow.push({ el: desc(el), left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width) });
    }
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
    const fs = parseFloat(cs.fontSize);
    if (hasText && fs < 12) out.smallFont.push({ el: desc(el), px: fs });
    if (['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) || el.getAttribute('role') === 'button') {
      const small = (r.width < 44 || r.height < 44);
      if (small && vw <= 820) out.smallTap.push({ el: desc(el), w: Math.round(r.width), h: Math.round(r.height) });
    }
    if (hasText && (cs.overflowX === 'hidden' || cs.overflow === 'hidden') && el.scrollWidth > el.clientWidth + 2)
      out.clipped.push({ el: desc(el), sw: el.scrollWidth, cw: el.clientWidth });
    if (hasText && el.children.length === 0) {
      const fg = parse(cs.color); const bg = bgOf(el);
      if (fg && bg && fg.a > 0.5) {
        const L1 = lum(fg), L2 = lum(bg);
        const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
        const bold = parseInt(cs.fontWeight, 10) >= 700;
        const large = fs >= 24 || (bold && fs >= 18.66);
        const need = large ? 3 : 4.5;
        if (ratio < need - 0.01) out.contrast.push({ el: desc(el), ratio: +ratio.toFixed(2), need, px: fs, color: cs.color, bg: `rgb(${bg.r},${bg.g},${bg.b})` });
      }
    }
  }
  const dedupe = (a, k) => { const seen = new Set(); return a.filter((x) => { const s = k(x); if (seen.has(s)) return false; seen.add(s); return true; }); };
  out.overflow = dedupe(out.overflow, (x) => x.el).slice(0, 25);
  out.smallFont = dedupe(out.smallFont, (x) => x.el).slice(0, 25);
  out.smallTap = dedupe(out.smallTap, (x) => x.el).slice(0, 40);
  out.clipped = dedupe(out.clipped, (x) => x.el).slice(0, 25);
  out.contrast = dedupe(out.contrast, (x) => x.el).slice(0, 30);
  return out;
};

(async () => {
  const harness = await startHarness({ demo: true });
  const base = harness.base;
  const report = {};
  const errors = [];
  let browsers = {};
  try {
    // discover ids
    const admin = createClient(base);
    await admin.post('/login', { username: 'admin', password: 'Admin@2026' });
    const adminDash = await admin.get('/admin');
    const reqIds = [...adminDash.text.matchAll(/\/admin\/requests\/(\d+)/g)].map((m) => m[1]);
    const reqId = reqIds[0];
    const teachers = [...adminDash.text.matchAll(/\/admin\/teachers\/(\d+)/g)].map((m) => m[1]);
    const teacherId = teachers[0];

    const pagesFor = (user) => {
      if (user === 'admin') {
        return [
          ['/admin', 'admin-dash'],
          ['/admin?status=pending', 'admin-dash-pending'],
          ['/admin?status=delivered', 'admin-dash-delivered'],
          ['/admin/teachers', 'teachers'],
          [`/admin/teachers/${teacherId}`, 'teacher-detail'],
          ['/admin/ledger', 'ledger'],
          ['/admin/settings', 'settings'],
          ['/admin/templates', 'templates'],
          ['/account', 'account'],
          [`/admin/requests/${reqId}`, 'request-detail'],
        ];
      }
      return [
        ['/teacher', 'teacher-dash'],
        ['/teacher/new', 'teacher-new'],
        ['/teacher/subject', 'teacher-subject'],
        ['/teacher/brand', 'teacher-brand'],
        ['/account', 'account'],
        ['/teacher/requests/1', 'teacher-request'],
      ];
    };

    const login = { admin: ['admin', 'Admin@2026'], teacher: ['qa_demo', 'Teacher@2026'] };
    for (const user of USERS) {
      for (const size of SIZES) {
        const browser = await puppeteer.launch({
          executablePath: CHROME, headless: 'new',
          args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none', '--lang=ar-EG'],
          defaultViewport: { width: size, height: size < 500 ? 844 : size < 900 ? 1180 : 900, deviceScaleFactor: 1 },
        });
        browsers[size] = browser;
        await signIn(browser, base, login[user][0], login[user][1]);
        const page = await browser.newPage();
        page.on('console', (m) => { if (m.type() === 'error') errors.push({ user, size, url: page.url(), msg: m.text().slice(0, 200) }); });
        page.on('pageerror', (e) => errors.push({ user, size, url: page.url(), msg: 'pageerror: ' + String(e).slice(0, 200) }));
        page.on('requestfailed', (r) => errors.push({ user, size, url: page.url(), msg: 'reqfail: ' + r.url().slice(0, 120) }));
        for (const theme of THEMES) {
          await page.evaluateOnNewDocument((t) => { try { localStorage.setItem('wrq_theme', t); } catch (e) {} }, theme);
          for (const [p, name] of pagesFor(user)) {
            if (ONLY && !name.includes(ONLY)) continue;
            const key = `${user}|${name}|${size}|${theme}`;
            try {
              const resp = await page.goto(base + p, { waitUntil: 'domcontentloaded', timeout: 20000 });
              const status = resp ? resp.status() : 0;
              await page.evaluate(() => (document.fonts ? document.fonts.ready : null)).catch(() => {});
              await new Promise((r) => setTimeout(r, 250));
              const a = await page.evaluate(AUDIT);
              const themeNow = await page.evaluate(() => document.documentElement.classList.contains('dark') || document.body.classList.contains('dark'));
              report[key] = { url: p, status, themeNow, ...a };
              if (SHOTS) {
                await page.screenshot({ path: path.join(OUT, `shot-${user}-${name}-${size}-${theme}.png`), fullPage: true });
              }
            } catch (e) {
              report[key] = { url: p, error: String(e).slice(0, 200) };
            }
          }
        }
        await browser.close();
      }
    }
    fs.writeFileSync(path.join(OUT, 'audit.json'), JSON.stringify({ report, errors }, null, 1));
    // compact summary
    for (const [k, v] of Object.entries(report)) {
      if (v.error) { console.log(`${k} ERROR ${v.error}`); continue; }
      const flags = [];
      if (v.status !== 200) flags.push(`status=${v.status}`);
      if (v.docScroll > 1) flags.push(`HSCROLL=${v.docScroll}`);
      if (v.overflow.length) flags.push(`overflow=${v.overflow.length}`);
      if (v.smallFont.length) flags.push(`smallFont=${v.smallFont.length}`);
      if (v.smallTap.length) flags.push(`smallTap=${v.smallTap.length}`);
      if (v.clipped.length) flags.push(`clipped=${v.clipped.length}`);
      if (v.contrast.length) flags.push(`contrast=${v.contrast.length}`);
      if (flags.length) console.log(`${k}  ${flags.join(' ')}`);
    }
    const uniqErr = [...new Set(errors.map((e) => `${e.user}@${e.size} ${e.msg}`))].slice(0, 15);
    if (uniqErr.length) console.log('CONSOLE:', JSON.stringify(uniqErr, null, 1));
    console.log('DONE');
  } finally {
    await harness.stop();
  }
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
