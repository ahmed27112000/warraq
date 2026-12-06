'use strict';

/**
 * توليد أيقونات التطبيق (PWA) من نفس هوية المنصة.
 * التشغيل: node scripts/make-icons.js
 */

const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

const OUT = path.join(__dirname, '..', 'public', 'icons');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const SIZES = [
  { file: 'icon-192.png', size: 192 },
  { file: 'icon-512.png', size: 512 },
  { file: 'apple-touch-icon.png', size: 180 },
];

function html(size) {
  const radius = Math.round(size * 0.22);
  const fontSize = Math.round(size * 0.56);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;background:transparent}
    .wrap{width:${size}px;height:${size}px;display:grid;place-items:center;
      background:linear-gradient(135deg,#0d9488 0%,#1d4ed8 100%);border-radius:${radius}px}
    .mark{font-family:'DejaVu Sans',Arial,sans-serif;font-size:${fontSize}px;font-weight:700;
      color:#fff;line-height:1;margin-top:-${Math.round(size * 0.04)}px}
  </style></head><body><div class="wrap"><span class="mark">∑</span></div></body></html>`;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    for (const { file, size } of SIZES) {
      const page = await browser.newPage();
      await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
      await page.setContent(html(size), { waitUntil: 'domcontentloaded' });
      await page.screenshot({ path: path.join(OUT, file), omitBackground: true });
      await page.close();
      console.log(`  ✓ ${file} (${size}px)`);
    }
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('فشل توليد الأيقونات:', err.message);
  process.exit(1);
});
