'use strict';
/* تلات حالات لزرار «إرسال الطلب»: رصيد قليل / حقول ناقصة / جاهز.
   التشغيل: node test/qa-formstate.js [قبل|بعد]  — الصور بتتحفظ في /tmp/qa/form-<الحالة>/ */
const puppeteer = require('puppeteer-core');
const fs = require('node:fs');
const path = require('node:path');
const { startHarness } = require('./harness');

const CHROME = '/usr/bin/google-chrome';
const TAG = process.argv[2] || 'حالة';
const OUT = '/tmp/qa/form-' + (TAG === 'قبل' ? 'before' : 'after');
const W = Number(process.argv[3] || 1440);
fs.mkdirSync(OUT, { recursive: true });

const rows = [];
function record(name, state) {
  rows.push({ name, ...state });
  console.log(name + ' → ' + JSON.stringify(state));
}

async function login(page, base, u, p) {
  await page.goto(base + '/login', { waitUntil: 'domcontentloaded' });
  await page.type('input[name=username]', u);
  await page.type('input[name=password]', p);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
    page.$eval('form[method=post] button[type=submit]', (b) => b.click()),
  ]);
}

async function state(page) {
  return page.evaluate(() => {
    const btn = document.getElementById('submit-btn');
    const hint = document.getElementById('submit-hint');
    const total = document.getElementById('cost-total');
    const warn = document.getElementById('cost-warning');
    const form = document.getElementById('request-form');
    return {
      disabled: btn.disabled,
      hint: (hint.innerText || '').replace(/\s+/g, ' ').trim(),
      total: (total.innerText || '').replace(/\s+/g, ' ').trim(),
      costWarn: (warn.innerText || '').replace(/\s+/g, ' ').trim(),
      balance: form.dataset.balance,
    };
  });
}

async function shoot(page, file) {
  await page.evaluate(() => {
    const el = document.getElementById('submit-btn');
    if (el) el.scrollIntoView({ block: 'center' });
  });
  await new Promise((r) => setTimeout(r, 250));
  await page.screenshot({ path: path.join(OUT, file) });
}

async function pickType(page, n = 2) {
  const box = (await page.$$('[data-type-toggle]'))[0];
  if (!(await page.evaluate((el) => el.checked, box))) await box.click();
  const count = (await page.$$('[data-cost-input]'))[0];
  await count.click({ clickCount: 3 });
  await page.evaluate((el) => { el.value = ''; }, count);
  await count.type(String(n));
  await new Promise((r) => setTimeout(r, 250));
}

(async () => {
  const h = await startHarness({ demo: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'],
    defaultViewport: { width: W, height: 900 },
  });
  try {
    const t = await browser.newPage();
    await login(t, h.base, 'qa_demo', 'Teacher@2026');

    // طلب بتكلفة 10 عشان الرصيد يبقى 5 (15 − 10)
    await t.goto(h.base + '/teacher/new', { waitUntil: 'domcontentloaded' });
    await t.type('input[name=title]', 'طلب لحجز الرصيد');
    await t.type('textarea[name=lesson_text]', 'محتوى تجريبي لدرس.');
    await pickType(t, 2);
    await Promise.all([
      t.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
      t.$eval('#submit-btn', (b) => b.click()),
    ]);
    if (!/\/teacher\/requests\/\d+/.test(t.url())) throw new Error('الطلب المحجوز ماتعملش: ' + t.url());

    // حالة 1: الرصيد 5 والتكلفة 10 والحقول كاملة
    await t.goto(h.base + '/teacher/new', { waitUntil: 'domcontentloaded' });
    await t.type('input[name=title]', 'امتحان على النهايات');
    await t.type('textarea[name=lesson_text]', 'شرح النهايات والاتصال مع أمثلة.');
    await pickType(t, 2);
    const s1 = await state(t);
    record('حالة 1: رصيد 5 وتكلفة 10', s1);
    await shoot(t, '1-short-' + W + '.png');

    // زيادة الرصيد من عند الأدمن عشان الحالات 2 و3
    const actx = await browser.createBrowserContext();
    const a = await actx.newPage();
    await a.setViewport({ width: W, height: 900 });
    await login(a, h.base, 'admin', 'Admin@2026');
    await a.goto(h.base + '/admin/teachers', { waitUntil: 'domcontentloaded' });
    const tid = await a.evaluate(() => {
      const link = [...document.querySelectorAll('a[href^="/admin/teachers/"]')]
        .map((x) => x.getAttribute('href'))
        .find((x) => /^\/admin\/teachers\/\d+$/.test(x));
      return link ? link.split('/').pop() : '';
    });
    if (!tid) throw new Error('مفيش مدرس تجريبي في القائمة');
    await a.goto(h.base + '/admin/teachers/' + tid, { waitUntil: 'domcontentloaded' });
    await a.$eval('form[action$="/credit"] input[name=amount]', (el) => { el.value = ''; });
    await a.type('form[action$="/credit"] input[name=amount]', '100');
    await Promise.all([
      a.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
      a.$eval('form[action$="/credit"] button[type=submit]', (b) => b.click()),
    ]);

    // حالة 2: رصيد كافي + حقول ناقصة (بنفضّي العنوان والنص زي مستخدم مسحهم)
    await t.goto(h.base + '/teacher/new', { waitUntil: 'domcontentloaded' });
    await t.evaluate(() => {
      for (const sel of ['input[name=title]', 'textarea[name=lesson_text]', 'textarea[name=ready_text]']) {
        const el = document.querySelector(sel);
        if (el) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); }
      }
    });
    await pickType(t, 2);
    const s2 = await state(t);
    record('حالة 2: رصيد كافي وحقول ناقصة', s2);
    await shoot(t, '2-missing-' + W + '.png');

    // حالة 3: رصيد كافي وحقول كاملة
    await t.type('input[name=title]', 'امتحان على الاتصال');
    await t.type('textarea[name=lesson_text]', 'شرح الاتصال عند نقطة مع أمثلة.');
    await new Promise((r) => setTimeout(r, 250));
    const s3 = await state(t);
    record('حالة 3: رصيد كافي وحقول كاملة', s3);
    await shoot(t, '3-ready-' + W + '.png');

    fs.writeFileSync(path.join(OUT, 'states.json'), JSON.stringify(rows, null, 2));
  } catch (e) {
    console.log('FAIL ' + e.message.split('\n')[0]);
  } finally {
    await browser.close().catch(() => {});
    await h.stop().catch(() => {});
  }
})();
