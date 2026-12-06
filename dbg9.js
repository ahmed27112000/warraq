const fs = require('fs');
const puppeteer = require('puppeteer-core');
const { startHarness, createClient } = require('./test/harness');
(async () => {
  const h = await startHarness({ demo: true });
  const c = createClient(h.base);
  await c.post('/login', { username: 'admin', password: 'Admin@2026' });
  const dash = await c.get('/admin');
  const ids = [...new Set([...String(dash.text).matchAll(/requests\/(\d+)/g)].map((x) => x[1]))];
  let html = '', target = '';
  for (const id of ids) {
    const r = await c.get(`/admin/requests/${id}/print?with=1`);
    if (String(r.text).includes('class="pdf-q"')) {
      html = String(r.text); target = `${h.base}/admin/requests/${id}/print?with=1`; break;
    }
  }
  const m = /<div id="pdf-source" hidden>([\s\S]*?)<\/div>\s*<div id="pdf-end"/.exec(html);
  if (!m) throw new Error('source capture failed');
  const patched = html.replace(m[1], m[1].repeat(5));
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage'], defaultViewport: { width: 1600, height: 1200 } });
  const p = await b.newPage();
  p.on('pageerror', (e) => console.log('PAGEERROR:', e.message));
  await p.setRequestInterception(true);
  p.on('request', (req) => {
    if (req.url() === target) req.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: patched });
    else req.continue();
  });
  await p.goto(target, { waitUntil: 'domcontentloaded' });
  await new Promise((r) => setTimeout(r, 2000));
  const info = await p.evaluate(() => ({
    pages: document.querySelectorAll('#pdf-stack .pdf-page').length,
    kids: [...document.querySelectorAll('.pdf-body')].map((b) => b.children.length),
    ends: [...document.querySelectorAll('.pdf-end')].map((e) => e.closest('.pdf-page') === document.querySelectorAll('#pdf-stack .pdf-page')[document.querySelectorAll('#pdf-stack .pdf-page').length - 1]),
    foots: [...document.querySelectorAll('.pdf-foot-num')].map((n) => n.textContent),
    overflow: [...document.querySelectorAll('.pdf-body')].map((b) => b.scrollHeight - b.clientHeight),
  }));
  console.log(JSON.stringify(info));
  const dataUrl = await p.evaluate(() => window.__makeExamPdf());
  fs.writeFileSync('/downloads/test-many.pdf', Buffer.from(String(dataUrl).split(',')[1], 'base64'));
  await b.close(); await h.stop(); process.exit(0);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
