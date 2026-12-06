'use strict';
/* أزرار تفاصيل الطلب عند الأدمن: بدء، إضافة/حذف سؤال، تسليم كامل، تأكيد الاستلام، رفض. */
const puppeteer = require('puppeteer-core');
const fs = require('node:fs');
const path = require('node:path');
const { startHarness, createClient } = require('./harness');

const CHROME = '/usr/bin/google-chrome';
const W = Number(process.argv[2] || 1440);
const SHOTS = '/tmp/qa/actions';
fs.mkdirSync(SHOTS, { recursive: true });
const fails = [];
const notes = [];
const ok = (m) => console.log('OK   ' + m);
const bad = (m) => { fails.push(m); console.log('FAIL ' + m); };
const note = (m) => { notes.push(m); console.log('NOTE ' + m); };

async function login(page, base, u, p) {
  await page.goto(base + '/login', { waitUntil: 'domcontentloaded' });
  await page.type('input[name=username]', u);
  await page.type('input[name=password]', p);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
    page.$eval('form[method=post] button[type=submit]', (b) => b.click()),
  ]);
}
const flash = (page) => page.evaluate(() => {
  const el = document.querySelector('.flash, .banner, [role=alert]');
  return el ? el.innerText.replace(/\s+/g, ' ').trim().slice(0, 140) : '';
});
async function click(page, sel, wait = 4000) {
  const el = await page.$(sel);
  if (!el) throw new Error('مفيش ' + sel);
  const dis = await page.$eval(sel, (b) => b.disabled);
  if (dis) throw new Error('الزرار معطّل ' + sel);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: wait }).catch(() => {}),
    page.$eval(sel, (b) => b.click()),
  ]);
}

(async () => {
  const h = await startHarness({ demo: true });
  const c = await createClient(h.base);
  // طلبين جداد بسرعة على مستوى HTTP (نفس التطبيق)
  await c.get('/login');
  await c.post('/login', { username: 'qa_demo', password: 'Teacher@2026' });
  // اشحن رصيد المدرس التجريبي الأول
  const adm = await createClient(h.base);
  await adm.get('/login');
  await adm.post('/login', { username: 'admin', password: 'Admin@2026' });
  const listPage = await adm.get('/admin/teachers');
  const tid = (listPage.text.match(/href="\/admin\/teachers\/(\d+)"/) || [])[1];
  if (tid) {
    await adm.get('/admin/teachers/' + tid);
    const cr = await adm.post('/admin/teachers/' + tid + '/credit', { amount: '200' });
    console.log('شحن رصيد المدرس ' + tid + ': ' + (cr.location || ''));
  } else console.log('NOTE مفيش مدرس للشحن');
  const mk = async (title) => {
    const page = await c.get('/teacher/new');
    const typeId = (page.text.match(/name="count_(\d+)"/) || [])[1];
    const r = await c.post('/teacher/requests', {
      source_mode: 'content', title, lesson_text: 'شرح الدرس للتجربة.', duration_min: '60', total_marks: '40',
      ['type_' + typeId]: '1', ['count_' + typeId]: '1',
    });
    const m = (r.location || '').match(/requests\/(\d+)/);
    if (!m) console.log('NOTE إنشاء طلب فشل: ' + r.location);
    return m ? m[1] : '';
  };
  const reqA = await mk('طلب إجراءات أ');
  const reqB = await mk('طلب إجراءات ب');
  const reqC = await mk('طلب تسليم جزئي');
  console.log('طلبات: ' + reqA + ' / ' + reqB);

  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'],
    defaultViewport: { width: W, height: 900 },
  });
  try {
    const page = await browser.newPage();
    await page.setCacheEnabled(false);
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 120)));
    page.on('dialog', (d) => d.accept());
    await login(page, h.base, 'admin', 'Admin@2026');

    // ---- الطلب أ ----
    await page.goto(h.base + '/admin/requests/' + reqA, { waitUntil: 'domcontentloaded' });
    const startBtn = await page.$('form[action$="/start"] button');
    startBtn ? ok('زرار «بدء العمل» موجود') : bad('مفيش زرار بدء العمل');
    if (startBtn) {
      await click(page, 'form[action$="/start"] button');
      const t = await flash(page);
      /جاري التنفيذ/.test(t) ? ok('بدء: ' + t) : bad('بدء: ' + (t || page.url()));
    }

    // إضافة سؤال
    const hasForm = await page.$('form[action$="/questions"]');
    if (!hasForm) bad('مفيش فورم إضافة سؤال');
    else {
      const opts = await page.$$eval('form[action$="/questions"] select[name=item_id] option', (os) => os.map((o) => o.value).filter(Boolean));
      if (!opts.length) bad('فورم السؤال مفيهوش أنواع (item_id فاضي)');
      else {
        await page.select('form[action$="/questions"] select[name=item_id]', opts[0]);
        await page.type('form[action$="/questions"] textarea[name=text]', 'سؤال تجربة: احسب نهاية (س²−4)/(س−2) عند س=2.');
        await click(page, 'form[action$="/questions"] button[type=submit]');
        const t = await flash(page);
        /اتضاف|تم/.test(t) ? ok('إضافة سؤال: ' + t) : bad('إضافة سؤال: ' + (t || page.url()));
        const shown = await page.evaluate(() => document.body.innerText.includes('احسب نهاية'));
        shown ? ok('السؤال ظاهر في الصفحة') : bad('السؤال مش ظاهر');
        await page.screenshot({ path: path.join(SHOTS, 'q-added-' + W + '.png') });

        // حذف السؤال
        const del = await page.$('form[action^="/admin/questions/"] button');
        if (!del) bad('مفيش زرار حذف سؤال');
        else {
          const confirmTxt = await page.$eval('form[action^="/admin/questions/"] button', (b) => b.getAttribute('data-confirm') || '');
          note('تأكيد حذف السؤال: ' + (confirmTxt || 'مفيش'));
          await click(page, 'form[action^="/admin/questions/"] button');
          const t2 = await flash(page);
          /اتحذف|تم/.test(t2) ? ok('حذف سؤال: ' + t2) : bad('حذف سؤال: ' + (t2 || page.url()));
        }
      }
    }

    // تسليم بدون ملف ومفيش أسئلة
    await page.goto(h.base + '/admin/requests/' + reqA, { waitUntil: 'domcontentloaded' });
    if (await page.$('form[action$="/deliver"]')) {
      await click(page, 'form[action$="/deliver"] button[type=submit]');
      const t = await flash(page);
      note('تسليم بدون ملف: ' + (t || page.url()));
    }

    // تسليم كامل مع ملف — بعد ما نسجّل السؤال المطلوب
    await page.goto(h.base + '/admin/requests/' + reqA, { waitUntil: 'domcontentloaded' });
    if (await page.$('form[action$="/questions"]')) {
      const o2 = await page.$$eval('form[action$="/questions"] select[name=item_id] option', (os) => os.map((o) => o.value).filter(Boolean));
      if (o2.length) {
        await page.select('form[action$="/questions"] select[name=item_id]', o2[0]);
        await page.type('form[action$="/questions"] textarea[name=text]', 'سؤال للتسليم: اشرح معنى الاتصال عند نقطة.');
        await click(page, 'form[action$="/questions"] button[type=submit]');
        console.log('OK   سؤال التسليم: ' + (await flash(page)));
      }
    }
    const pdf = '/tmp/qa/files/qa-lesson.pdf';
    const fileInput = await page.$('form[action$="/deliver"] input[type=file]');
    if (!fileInput) bad('مفيش خانة ملفات في التسليم');
    else {
      await fileInput.uploadFile(pdf);
      await page.evaluate(() => { const r = document.querySelector('form[action$="/deliver"] input[name=mode][value=full]'); if (r) r.checked = true; });
      await click(page, 'form[action$="/deliver"] button[type=submit]');
      const t = await flash(page);
      /اتسلّم|تم التسليم|delivered|سلّم/.test(t) ? ok('تسليم كامل: ' + t) : bad('تسليم كامل: ' + (t || page.url()));
      const dl = await page.$$eval('a[href*="/files/"], a[href*="download"]', (as) => as.map((a) => a.getAttribute('href')));
      dl.length ? ok('روابط تنزيل بعد التسليم: ' + dl.length) : bad('مفيش روابط تنزيل بعد التسليم');
      for (const href of dl.slice(0, 4)) {
        const r = await page.evaluate(async (url) => {
          const res = await fetch(url, { credentials: 'same-origin' });
          const buf = await res.arrayBuffer();
          return { status: res.status, len: buf.byteLength, type: res.headers.get('content-type') };
        }, href).catch((e) => ({ status: 0, err: e.message }));
        r.status === 200 && r.len > 100
          ? ok('تنزيل ' + String(href).slice(0, 34) + ' → ' + r.len + ' بايت (' + r.type + ')')
          : bad('تنزيل ' + href + ' → ' + JSON.stringify(r));
      }
      await page.screenshot({ path: path.join(SHOTS, 'delivered-' + W + '.png') });
    }

    // تأكيد الاستلام
    if (await page.$('form[action$="/complete"] button')) {
      await click(page, 'form[action$="/complete"] button');
      const t = await flash(page);
      /مكتمل|تم/.test(t) ? ok('تأكيد الاستلام: ' + t) : bad('تأكيد الاستلام: ' + (t || page.url()));
    } else note('مفيش زرار تأكيد الاستلام بعد التسليم');

    // ---- الطلب ب: رفض بسبب ----
    await page.goto(h.base + '/admin/requests/' + reqB, { waitUntil: 'domcontentloaded' });
    const reason = await page.$('form[action$="/reject"] input[name=reason]');
    if (!reason) bad('مفيش خانة سبب الرفض');
    else {
      const required = await page.$eval('form[action$="/reject"] input[name=reason]', (el) => el.required);
      required ? ok('سبب الرفض إلزامي') : bad('سبب الرفض مش إلزامي');
      await page.type('form[action$="/reject"] input[name=reason]', 'المواصفات مش واضحة');
      await click(page, 'form[action$="/reject"] button[type=submit]');
      const t = await flash(page);
      /مرفوض|رفض|تم/.test(t) ? ok('رفض الطلب: ' + t) : bad('رفض الطلب: ' + (t || page.url()));
      const st = await page.evaluate(() => document.body.innerText.includes('مرفوض'));
      st ? ok('حالة الطلب بقت مرفوض') : bad('الحالة مش مرفوض');
    }

    // ---- الطلب ج: تسليم جزئي ----
    if (reqC) {
      await page.goto(h.base + '/admin/requests/' + reqC, { waitUntil: 'domcontentloaded' });
      if (await page.$('form[action$="/start"] button')) await click(page, 'form[action$="/start"] button');
      // سؤال واحد بس من سؤالين مطلوبين
      const o3 = await page.$$eval('form[action$="/questions"] select[name=item_id] option', (os) => os.map((o) => o.value).filter(Boolean));
      if (o3.length) {
        await page.select('form[action$="/questions"] select[name=item_id]', o3[0]);
        await page.type('form[action$="/questions"] textarea[name=text]', 'سؤال جزئي: عرّف النهاية.');
        await click(page, 'form[action$="/questions"] button[type=submit]');
        console.log('OK   سؤال الجزئي: ' + (await flash(page)));
      }
      await page.goto(h.base + '/admin/requests/' + reqC, { waitUntil: 'domcontentloaded' });
      const partialRadio = await page.$('form[action$="/deliver"] input[name=mode][value=partial]');
      if (!partialRadio) bad('مفيش اختيار تسليم جزئي');
      else {
        await page.evaluate(() => { const r = document.querySelector('form[action$="/deliver"] input[name=mode][value=partial]'); r.checked = true; });
        const fileC = await page.$('form[action$="/deliver"] input[type=file]');
        if (fileC) await fileC.uploadFile(pdf);
        await click(page, 'form[action$="/deliver"] button[type=submit]');
        const t = await flash(page);
        /اتسلّم|تم التسليم|تم/.test(t) ? ok('تسليم جزئي: ' + t) : bad('تسليم جزئي: ' + (t || page.url()));
        const st = await page.evaluate(() => document.body.innerText);
        /جزئي|اكتفاء/.test(st) ? ok('الصفحة بتوضح إن التسليم جزئي') : note('الصفحة مش بتقول جزئي صريح');
      }
    } else note('طلب التسليم الجزئي ماتعملش');

    if (errs.length) note('أخطاء جافاسكربت في الصفحة: ' + errs.slice(0, 3).join(' | '));
  } catch (e) {
    bad('استثناء: ' + e.message.split('\n')[0]);
  } finally {
    console.log('\nمشاكل: ' + fails.length);
    fails.forEach((f, i) => console.log('  ' + (i + 1) + '. ' + f));
    if (notes.length) notes.forEach((n) => console.log('  - ' + n));
    await browser.close().catch(() => {});
    await h.stop().catch(() => {});
    process.exit(fails.length ? 1 : 0);
  }
})();
