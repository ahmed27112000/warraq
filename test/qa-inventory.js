'use strict';
/* جرد كامل: بيلف على كل صفحة في حساب الأدمن والمدرس ويطلّع كل عنصر تفاعلي فيها.
   التشغيل: node test/qa-inventory.js [admin|teacher]  → /tmp/qa/inventory-<role>.json + .md */
const puppeteer = require('puppeteer-core');
const fs = require('node:fs');
const path = require('node:path');
const { startHarness } = require('./harness');

const CHROME = '/usr/bin/google-chrome';
const ROLE = process.argv[2] || 'admin';
const W = Number(process.argv[3] || 1440);
const OUT = '/tmp/qa';
fs.mkdirSync(OUT, { recursive: true });

const CREDS = ROLE === 'admin' ? ['admin', 'Admin@2026'] : ['qa_demo', 'Teacher@2026'];
const SKIP = /\/(logout|delete|archive|restore|reject|complete|stop|toggle|deliver|credit|password|kill-switch)\b/;

async function login(page, base, u, p) {
  await page.goto(base + '/login', { waitUntil: 'domcontentloaded' });
  await page.type('input[name=username]', u);
  await page.type('input[name=password]', p);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
    page.$eval('form[method=post] button[type=submit]', (b) => b.click()),
  ]);
}

function harvest() {
  const txt = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || el.title || '').replace(/\s+/g, ' ').trim().slice(0, 90);
  const out = { title: '', h1: '', items: [], emptyStates: [], tables: [] };
  const h1 = document.querySelector('h1, .page-head h1, .thero h1');
  out.h1 = h1 ? txt(h1) : '';
  out.title = document.title || '';

  document.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href');
    if (!href || href.startsWith('#') || href.startsWith('javascript')) return;
    out.items.push({ kind: 'link', label: txt(a), href, disabled: false });
  });
  document.querySelectorAll('button').forEach((b) => {
    const form = b.form || b.closest('form');
    out.items.push({
      kind: 'button',
      label: txt(b),
      type: b.type,
      formAction: form ? form.getAttribute('action') : null,
      formMethod: form ? (form.getAttribute('method') || 'get') : null,
      disabled: !!b.disabled,
      hasConfirm: !!(form && form.dataset.confirm),
    });
  });
  document.querySelectorAll('input, select, textarea').forEach((el) => {
    if (['hidden'].includes(el.type)) return;
    out.items.push({
      kind: el.tagName.toLowerCase() === 'select' ? 'select' : (el.type === 'file' ? 'file' : (el.type === 'checkbox' || el.type === 'radio' ? el.type : 'input')),
      name: el.name || '',
      type: el.type || '',
      label: txt(el) || (el.labels && el.labels[0] ? txt(el.labels[0]) : ''),
      required: !!el.required,
      disabled: !!el.disabled,
      options: el.tagName === 'SELECT' ? [...el.options].map((o) => txt(o)).slice(0, 12) : undefined,
    });
  });
  document.querySelectorAll('table').forEach((t) => {
    out.tables.push({
      headers: [...t.querySelectorAll('thead th')].map((th) => txt(th)),
      rows: t.querySelectorAll('tbody tr').length,
    });
  });
  const empties = document.querySelectorAll('.empty, .empty-state, [data-empty]');
  empties.forEach((e) => out.emptyStates.push(txt(e)));
  const body = document.body.innerText;
  ['مفيش', 'لا يوجد', 'مفيش طلبات', 'مفيش مدرسين'].forEach((needle) => {
    if (body.includes(needle) && out.emptyStates.length < 6) out.emptyStates.push('نص في الصفحة: ' + needle);
  });
  return out;
}

(async () => {
  const h = await startHarness({ demo: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'],
    defaultViewport: { width: W, height: 900 },
  });
  const pages = {};
  try {
    const page = await browser.newPage();
    await page.setCacheEnabled(false);
    await login(page, h.base, ...CREDS);
    const start = new URL(page.url()).pathname + new URL(page.url()).search;
    const SEEDS = ROLE === 'admin'
      ? ['/admin/templates']
      : ['/teacher', '/teacher/new', '/teacher/subject', '/teacher/brand', '/teacher/account'];
    const queue = [start, ...SEEDS];
    const seen = new Set();
    while (queue.length && seen.size < 60) {
      const p = queue.shift();
      if (seen.has(p) || SKIP.test(p)) continue;
      seen.add(p);
      let res;
      try {
        res = await page.goto(h.base + p, { waitUntil: 'domcontentloaded', timeout: 20000 });
      } catch (e) {
        pages[p] = { error: e.message.split('\n')[0] };
        continue;
      }
      const status = res ? res.status() : 0;
      if (status !== 200 && status !== 304) { pages[p] = { status }; continue; }
      const data = await page.evaluate(harvest);
      pages[p] = { status, ...data };
      // لينكات داخلية جديدة
      for (const it of data.items) {
        if (it.kind !== 'link' || !it.href || !it.href.startsWith('/')) continue;
        if (SKIP.test(it.href)) continue;
        const clean = it.href.split('#')[0];
        if (!seen.has(clean) && !queue.includes(clean)) queue.push(clean);
      }
      // تبويبات/فلاتر بصيغة ?show= أو ?status=
      const tabs = await page.evaluate(() => [...document.querySelectorAll('a[href*="?"]')].map((a) => a.getAttribute('href')));
      for (const t of tabs) {
        if (t && t.startsWith('/') && !seen.has(t) && !queue.includes(t) && !SKIP.test(t)) queue.push(t);
      }
    }
  } catch (e) {
    console.log('FAIL ' + e.message.split('\n')[0]);
  } finally {
    const file = path.join(OUT, 'inventory-' + ROLE + '.json');
    fs.writeFileSync(file, JSON.stringify(pages, null, 2));
    let md = '# جرد ' + (ROLE === 'admin' ? 'الأدمن' : 'المدرس') + '\n\n';
    let total = 0;
    for (const [p, d] of Object.entries(pages)) {
      if (d.error || (d.status !== 200 && d.status !== 304)) { md += `## ${p} — ${d.error || d.status}\n\n`; continue; }
      total += d.items.length;
      md += `## ${p} — «${d.h1 || d.title}» (${d.items.length} عنصر، ${d.tables.length} جدول)\n\n`;
      const groups = {};
      for (const it of d.items) {
        const k = it.kind + (it.formAction ? ' → ' + it.formAction : '');
        (groups[k] = groups[k] || []).push(it);
      }
      for (const [k, list] of Object.entries(groups)) {
        md += `- ${k} (${list.length}): ` + list.map((x) => x.label || x.name || '؟').filter(Boolean).slice(0, 14).join(' | ') + '\n';
      }
      if (d.tables.length) md += '- جداول: ' + d.tables.map((t) => `${t.rows} صف [${t.headers.join(' / ')}]`).join(' ; ') + '\n';
      if (d.emptyStates.length) md += '- حالات فاضية: ' + d.emptyStates.join(' | ') + '\n';
      md += '\n';
    }
    fs.writeFileSync(path.join(OUT, 'inventory-' + ROLE + '.md'), md);
    console.log('صفحات: ' + Object.keys(pages).length + ' | عناصر: ' + total);
    for (const [p, d] of Object.entries(pages)) {
      console.log((d.error ? 'ERR ' : ((d.status === 200 || d.status === 304) ? 'OK  ' : 'HTTP' + d.status + ' ')) + p + (d.items ? ' — ' + (d.h1 || d.title).slice(0, 40) + ' (' + d.items.length + ')' : ''));
    }
    await browser.close().catch(() => {});
    await h.stop().catch(() => {});
  }
})();
