'use strict';
const puppeteer = require('puppeteer-core');
const { startHarness, createClient } = require('./harness');
(async () => {
  const h = await startHarness({ demo: true });
  const admin = createClient(h.base);
  await admin.post('/login', { username: 'admin', password: 'Admin@2026' });
  const list = await admin.get('/admin/teachers');
  const tid = (list.text.match(/\/admin\/teachers\/(\d+)/) || [])[1];
  await admin.post(`/admin/teachers/${tid}/archive`, {});
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox','--disable-dev-shm-usage','--lang=ar-EG'] });
  try {
    for (const [w,hh,tag] of [[390,844,'m390'],[1440,900,'d1440']]) {
      const page = await browser.newPage();
      await page.setViewport({ width: w, height: hh });
      const token = [...admin.cookies.entries()].find(([k]) => k.startsWith('td_session'));
      await browser.setCookie({ name: token[0], value: token[1], url: h.base, path: '/', httpOnly: true, sameSite: 'Lax' });
      await page.goto(h.base + '/admin/teachers?show=archived', { waitUntil: 'domcontentloaded' });
      await page.evaluate(() => (document.fonts ? document.fonts.ready : null)).catch(()=>{});
      await new Promise(r=>setTimeout(r,300));
      await page.screenshot({ path: `/tmp/qa/arch-${tag}.png`, fullPage: true });
      await page.close();
    }
  } finally { await browser.close(); await h.stop(); }
  console.log('shots done');
})().catch(e => { console.error('FATAL', e); process.exit(1); });
