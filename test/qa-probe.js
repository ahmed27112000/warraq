'use strict';
const puppeteer = require('puppeteer-core');
const { startHarness, createClient } = require('./harness');
const CHROME = '/usr/bin/google-chrome';
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const URLP = arg('url', '/admin');
const W = Number(arg('w', 1440)), H = Number(arg('h', 900));
const USER = arg('user', 'admin');
const JS = arg('js', '');
const SHOT = arg('shot', '');

async function signIn(browser, base, username, password) {
  const client = createClient(base);
  const res = await client.post('/login', { username, password });
  if (!res.location || res.location.startsWith('/login')) throw new Error('login failed');
  const token = [...client.cookies.entries()].find(([k]) => k.startsWith('td_session'));
  await browser.setCookie({ name: token[0], value: token[1], url: base, path: '/', httpOnly: true, sameSite: 'Lax' });
}

(async () => {
  const h = await startHarness({ demo: true });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'], defaultViewport: { width: W, height: H, deviceScaleFactor: 1 } });
  try {
    await signIn(browser, h.base, USER === 'admin' ? 'admin' : 'qa_demo', USER === 'admin' ? 'Admin@2026' : 'Teacher@2026');
    const page = await browser.newPage();
    await page.goto(h.base + URLP, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => (document.fonts ? document.fonts.ready : null)).catch(() => {});
    await new Promise((r) => setTimeout(r, 300));
    const out = await page.evaluate(new Function('return (async () => {' + (JS || 'return null;') + '})()'));
    console.log(JSON.stringify(out, null, 1));
    if (SHOT) await page.screenshot({ path: SHOT, fullPage: false });
  } finally { await browser.close(); await h.stop(); }
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
