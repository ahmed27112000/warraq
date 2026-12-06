'use strict';
/* مراجعة سلوكية من الواجهة نفسها: ضغط وكتابة حقيقية على الهارنس المحلي.
   التشغيل: node test/qa-ui.js [العرض] [المرحلة]  — المراحل: login | teacher | adminreq | adminmgmt | all */
const puppeteer = require('puppeteer-core');
const fs = require('node:fs');
const path = require('node:path');
const { startHarness } = require('./harness');

const CHROME = '/usr/bin/google-chrome';
const W = Number(process.argv[2] || 1440);
const STAGE = process.argv[3] || 'all';
const SHOTS = '/tmp/qa/ui';
fs.mkdirSync(SHOTS, { recursive: true });

const findings = [];
const notes = [];
const ok = (m) => console.log('OK   ' + m);
const bad = (m) => { findings.push(m); console.log('FAIL ' + m); };
const note = (m) => { notes.push(m); console.log('NOTE ' + m); };

function want(stage) { return STAGE === 'all' || STAGE === stage; }

/* ---------- أدوات ---------- */
async function newUser(browser) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: W, height: 900 });
  await page.setCacheEnabled(false);
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') page.errors.push('console: ' + m.text().slice(0, 200)); });
  page.on('requestfailed', (r) => {
    const u = r.url();
    if (!u.includes('favicon') && !u.includes('service-worker')) page.errors.push('reqfail: ' + u.slice(-80) + ' ' + (r.failure() || {}).errorText);
  });
  page.on('response', (r) => { if (r.status() >= 500) page.errors.push('http' + r.status() + ': ' + r.url().slice(-80)); });
  page.ctx = ctx;
  return page;
}

async function go(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
}

async function login(page, base, u, p) {
  await go(page, base + '/login');
  await page.$eval('input[name=username]', (el) => { el.value = ''; });
  await page.$eval('input[name=password]', (el) => { el.value = ''; });
  await page.type('input[name=username]', u);
  await page.type('input[name=password]', p);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
    page.$eval('form[method=post] button[type=submit]', (b) => b.click()),
  ]);
}

async function flash(page) {
  return page.evaluate(() => {
    const el = document.querySelector('.flash, .banner, .alert, [role=alert]');
    return el ? el.innerText.replace(/\s+/g, ' ').trim().slice(0, 140) : '';
  });
}

async function setVal(page, sel, v) {
  const el = await page.$(sel);
  if (!el) return false;
  await el.click({ clickCount: 3 });
  await page.$eval(sel, (n) => { n.value = ''; });
  await el.type(String(v));
  return true;
}

async function submit(page, sel, expectNav = true) {
  const btn = await page.$(sel);
  if (!btn) throw new Error('مفيش زرار ' + sel);
  const disabled = await page.$eval(sel, (b) => b.disabled);
  if (disabled) throw new Error('الزرار معطّل ' + sel);
  if (expectNav) {
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
      page.$eval(sel, (b) => b.click()),
    ]);
  } else {
    await page.$eval(sel, (b) => b.click());
  }
}

async function pickTypes(page, howMany = 1, count = 2) {
  const boxes = await page.$$('[data-type-toggle]');
  if (!boxes.length) throw new Error('مفيش أنواع أسئلة في الفورم');
  for (let i = 0; i < Math.min(howMany, boxes.length); i++) {
    const checked = await page.evaluate((b) => b.checked, boxes[i]);
    if (!checked) await boxes[i].click();
  }
  const counts = await page.$$('[data-cost-input]');
  for (let i = 0; i < Math.min(howMany, counts.length); i++) {
    await counts[i].click({ clickCount: 3 });
    await page.evaluate((n) => { n.value = ''; }, counts[i]);
    await counts[i].type(String(count));
  }
  await page.waitForFunction(() => { const b = document.getElementById('submit-btn'); return b && !b.disabled; }, { timeout: 6000 }).catch(() => {});
  const st = await page.evaluate(() => ({
    disabled: document.getElementById('submit-btn').disabled,
    hint: (document.getElementById('submit-hint') || {}).innerText || '',
    total: (document.getElementById('cost-total') || {}).innerText || '',
    counts: [...document.querySelectorAll('[data-cost-input]')].map((n) => n.value),
    checks: [...document.querySelectorAll('[data-type-toggle]')].map((n) => n.checked),
  }));
  if (st.disabled) throw new Error('الزرار فضل معطّل — السبب من الصفحة: ' + JSON.stringify(st));
}

async function topUp(browser, base, amount = 100) {
  const ctx = await browser.createBrowserContext();
  const a = await ctx.newPage();
  await a.setViewport({ width: W, height: 900 });
  await login(a, base, 'admin', 'Admin@2026');
  await go(a, base + '/admin/teachers');
  const tid = await a.evaluate(() => {
    const link = [...document.querySelectorAll('a[href^="/admin/teachers/"]')]
      .map((x) => x.getAttribute('href')).find((x) => /^\/admin\/teachers\/\d+$/.test(x));
    return link ? link.split('/').pop() : '';
  });
  if (!tid) throw new Error('مفيش مدرس تجريبي');
  await go(a, base + '/admin/teachers/' + tid);
  await a.$eval('form[action$="/credit"] input[name=amount]', (el) => { el.value = ''; });
  await a.type('form[action$="/credit"] input[name=amount]', String(amount));
  await Promise.all([
    a.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
    a.$eval('form[action$="/credit"] button[type=submit]', (b) => b.click()),
  ]);
  await ctx.close();
}

async function createRequest(page, base, title = 'طلب تجربة واجهة') {
  await go(page, base + '/teacher/new');
  await page.type('input[name=title]', title);
  await page.type('textarea[name=lesson_text]', 'شرح تجريبي للدرس: النهايات والاتصال.');
  await pickTypes(page, 1, 2);
  await submit(page, '#submit-btn');
  const m = page.url().match(/\/teacher\/requests\/(\d+)/);
  return m ? m[1] : '';
}

async function step(name, fn) {
  try {
    const r = await fn();
    if (r === false) return false;
    return true;
  } catch (e) {
    bad(name + ' → استثناء: ' + e.message.split('\n')[0]);
    return false;
  }
}

function flashMsg(page, label, expect) {
  return flash(page).then((t) => {
    if (!t) { bad(label + ': مفيش رسالة ظاهرة'); return; }
    if (expect && !t.includes(expect)) bad(label + ': الرسالة مختلفة → ' + t);
    else ok(label + ' → ' + t);
  });
}

/* ---------- ملفات للاختبار ---------- */
const TMP = '/tmp/qa/files';
function makeFiles() {
  fs.mkdirSync(TMP, { recursive: true });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAIAQMAAAD+wSzIAAAABlBMVEX///+/v7+jQ3Y5AAAADklEQVQI12P4AIX8EAgALgAD/aNpbtEAAAAASUVORK5CYII=', 'base64');
  fs.writeFileSync(path.join(TMP, 'qa-logo.png'), png);
  fs.writeFileSync(path.join(TMP, 'qa-lesson.png'), png);
  const pdf = Buffer.from(
    '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n' +
    '4 0 obj<</Length 44>>stream\nBT /F1 12 Tf 20 100 Td (QA lesson) Tj ET\nendstream endobj\n' +
    '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n' +
    'trailer<</Root 1 0 R>>\n%%EOF\n', 'utf8');
  fs.writeFileSync(path.join(TMP, 'qa-lesson.pdf'), pdf);
  return TMP;
}

(async () => {
  const FILES = makeFiles();
  const h = await startHarness({ demo: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'],
    defaultViewport: { width: W, height: 900 },
  });
  const created = { requests: [], teachers: [], subjects: [], types: [], templates: [] };

  try {
    /* ============ 1) الدخول والخروج ============ */
    if (want('login')) {
      const p = await newUser(browser);
      await login(p, h.base, 'qa_demo', 'wrongpass');
      p.url().includes('login_failed') ? ok('كلمة سر غلط → رسالة') : bad('كلمة سر غلط: ' + p.url());
      await flashMsg(p, 'نص رسالة كلمة السر الغلط', 'غلط');

      await login(p, h.base, 'no_such_user', 'whatever1');
      p.url().includes('login_failed') ? ok('مستخدم مش موجود → رسالة') : bad('مستخدم مش موجود: ' + p.url());

      await go(p, h.base + '/login');
      await Promise.all([
        p.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => {}),
        p.$eval('form[method=post] button[type=submit]', (b) => b.click()),
      ]);
      p.url().includes('/login') ? ok('تسجيل دخول فاضي → يفضل في صفحة الدخول') : bad('دخول فاضي راح لـ ' + p.url());

      await login(p, h.base, 'qa_demo', 'Teacher@2026');
      p.url().includes('/teacher') ? ok('دخول المدرس → لوحة المدرس') : bad('دخول المدرس راح لـ ' + p.url());
      await p.screenshot({ path: SHOTS + '/teacher-home-' + W + '.png' });

      // خروج
      const logoutSel = 'form[action="/logout"] button, form[action="/logout"] a';
      const hasLogout = await p.$(logoutSel);
      if (!hasLogout) bad('مفيش زرار خروج في واجهة المدرس');
      else {
        await Promise.all([
          p.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
          p.$eval(logoutSel, (b) => b.click()),
        ]);
        p.url().includes('logged_out') ? ok('الخروج → ' + p.url().split('/login')[1]) : bad('الخروج راح لـ ' + p.url());
        await go(p, h.base + '/teacher');
        p.url().includes('/login') ? ok('بعد الخروج، الدخول على /teacher يرجّع للدخول') : bad('بعد الخروج /teacher فتح! ' + p.url());
        await p.goBack().catch(() => {});
        await p.waitForFunction(() => true, { timeout: 3000 }).catch(() => {});
        const afterBack = p.url();
        if (afterBack.includes('/teacher') && !afterBack.includes('/login')) {
          const bodyTxt = await p.evaluate(() => document.body.innerText.slice(0, 200));
          if (/كلمة السر|تسجيل الدخول|دخول/.test(bodyTxt)) ok('زر الرجوع في المتصفح بيرجّع لصفحة الدخول (مفيش محتوى مسرّب)');
          else bad('زر الرجوع عرض محتوى بعد الخروج: ' + afterBack);
        } else ok('زر الرجوع بعد الخروج → ' + afterBack);
      }
      if (p.errors.length) note('أخطاء كونسول في صفحة المدرس: ' + p.errors.slice(0, 3).join(' | '));
    }

    /* ============ 2) المدرس: طلب جديد بوضعين ============ */
    let teacherPage = null;
    if (want('teacher') || want('adminreq')) {
      teacherPage = await newUser(browser);
      await login(teacherPage, h.base, 'qa_demo', 'Teacher@2026');
      if (want('teacher')) {
        await topUp(browser, h.base, 100);
        const p = teacherPage;
        // (أ) وضع المحتوى: نص بدون ملف
        await go(p, h.base + '/teacher/new');
        await p.type('input[name=title]', 'امتحان مراجعة — نص بس');
        await p.type('textarea[name=lesson_text]', 'درس النهايات والاتصال: النهاية عند نقطة، الاتصال، أمثلة محلولة.');
        await pickTypes(p, 1, 2);
        const cost = await p.evaluate(() => (document.getElementById('cost-total') || {}).innerText || '');
        cost ? ok('حساب التكلفة ظاهر: ' + cost.replace(/\s+/g, ' ')) : bad('التكلفة مش ظاهرة بعد اختيار عدد');
        await submit(p, '#submit-btn');
        if (/\/teacher\/requests\/\d+/.test(p.url())) {
          created.requests.push(p.url().split('/').pop());
          ok('طلب وضع المحتوى (نص) اتعمل → ' + p.url());
        } else bad('طلب وضع المحتوى: ' + p.url() + ' | ' + (await flash(p)));
        await p.screenshot({ path: SHOTS + '/req-detail-' + W + '.png' });

        // (ب) وضع الأسئلة الجاهزة مع ملف
        await go(p, h.base + '/teacher/new');
        await p.$eval('input[value=ready]', (el) => el.click());
        await p.waitForFunction(() => {
          const b = document.querySelector('[data-src-block=ready]');
          return b && getComputedStyle(b).display !== 'none';
        }, { timeout: 4000 }).catch(() => bad('تبديل وضع «أسئلة جاهزة» مش بيظهر الخانة'));
        await p.type('input[name=title]', 'امتحان أسئلة جاهزة');
        await p.type('textarea[name=ready_text]', '1) ما ناتج 2+2؟\nأ) 3\nب) 4\nج) 5\nد) 6\n2) حل المعادلة س+3=7.');
        const f = await p.$('input[name=lessons]');
        if (f) await f.uploadFile(path.join(FILES, 'qa-lesson.pdf'));
        await pickTypes(p, 1, 2);
        await submit(p, '#submit-btn');
        if (/\/teacher\/requests\/\d+/.test(p.url())) {
          created.requests.push(p.url().split('/').pop());
          ok('طلب وضع «أسئلة جاهزة» + ملف اتعمل → ' + p.url());
        } else bad('طلب «أسئلة جاهزة»: ' + p.url() + ' | ' + (await flash(p)));

        // (ج) تحقق: عنوان فاضي
        await go(p, h.base + '/teacher/new');
        await pickTypes(p, 1, 2);
        const titleRequired = await p.$eval('input[name=title]', (el) => el.required);
        titleRequired ? ok('عنوان الطلب إلزامي (المتصفح بيمنعه)') : bad('عنوان الطلب مش إلزامي في الفورم');

        // (د) مادتي + هويتي + الحساب
        for (const [url, label] of [['/teacher/subject', 'مادتي'], ['/teacher/brand', 'هويتي'], ['/teacher/account', 'الحساب']]) {
          const res = await p.goto(h.base + url, { waitUntil: 'domcontentloaded' }).catch(() => null);
          const code = res ? res.status() : 0;
          const len = await p.evaluate(() => document.body.innerText.trim().length);
          code === 200 && len > 100 ? ok(label + ' بيفتح (' + len + ' حرف)') : bad(label + ' مش سليم: ' + code + ' / ' + len);
          await p.screenshot({ path: SHOTS + '/page' + url.replace(/\//g, '-') + '-' + W + '.png', fullPage: false });
        }
        // رفع شعار في هويتي
        await go(p, h.base + '/teacher/brand');
        const logo = await p.$('input[name=logo]');
        if (logo) {
          await logo.uploadFile(path.join(FILES, 'qa-logo.png'));
          await submit(p, 'form[action="/teacher/brand"] button[type=submit]');
          const t = await flash(p);
          /تم|اتحفظ|بنجاح/.test(t) ? ok('رفع الشعار: ' + t) : note('رفع الشعار: ' + (t || p.url()));
        } else note('مفيش خانة رفع شعار في «هويتي»');
      }
    }

    /* ============ 3) الأدمن: الطلبات ============ */
    if (want('adminreq')) {
      if (!teacherPage) {
        teacherPage = await newUser(browser);
        await login(teacherPage, h.base, 'qa_demo', 'Teacher@2026');
      }
      await topUp(browser, h.base, 100);
      const seeded = await createRequest(teacherPage, h.base, 'طلب مراجعة الأدمن');
      if (seeded) { created.requests.push(seeded); ok('طلب تجربة اتعمل للأدمن → ' + seeded); }
      else bad('الطلب التجريبي للأدمن ماتعملش: ' + teacherPage.url());

      const a = await newUser(browser);
      await login(a, h.base, 'admin', 'Admin@2026');
      a.url().includes('/admin') ? ok('دخول الأدمن → ' + a.url()) : bad('دخول الأدمن راح لـ ' + a.url());
      await a.screenshot({ path: SHOTS + '/admin-dash-' + W + '.png' });

      for (const q of ['', '?status=pending', '?status=in_progress', '?status=delivered', '?status=completed', '?status=rejected', '?status=all', '?status=weird']) {
        const res = await a.goto(h.base + '/admin' + q, { waitUntil: 'domcontentloaded' }).catch(() => null);
        const code = res ? res.status() : 0;
        if (code === 200) ok('قائمة الطلبات' + (q || ' (افتراضي)') + ' بيفتح');
        else bad('قائمة الطلبات' + q + ' → ' + code);
      }
      // فلتر البحث
      const search = await a.$('input[name=q]');
      if (search) {
        await search.type('امتحان');
        await submit(a, 'form[method=get] button[type=submit]', true);
        ok('بحث في الطلبات → ' + a.url().replace(h.base, ''));
      } else note('مفيش خانة بحث في الطلبات');

      // فتح أحدث طلب
      await go(a, h.base + '/admin?status=all');
      const href = await a.evaluate(() => {
        const links = [...document.querySelectorAll('a[href^="/admin/requests/"]')].map((x) => x.getAttribute('href'));
        return links[0] || '';
      });
      if (!href) bad('مفيش أي طلب في قائمة الأدمن (الطلبات اللي اتعملت مش ظاهرة)');
      else {
        const rid = href.split('/').pop();
        await go(a, h.base + href);
        ok('تفاصيل الطلب بتفتح: ' + href);
        // بدء الشغل
        const startBtn = await a.$('form[action$="/start"] button');
        if (startBtn) {
          await submit(a, 'form[action$="/start"] button');
          await flashMsg(a, 'بدء الطلب', '');
        } else note('مفيش زرار «ابدأ» في الطلب');
        // إضافة سؤال
        const addForm = await a.$('form[action$="/questions"]');
        if (!addForm) bad('مفيش فورم إضافة سؤال في صفحة الطلب');
        else {
          await a.type('form[action$="/questions"] textarea[name=text]', 'سؤال تجربة: أوجد نهاية (س²−4)/(س−2) عند س=2.');
          const opts = await a.$$eval('form[action$="/questions"] select[name=item_id] option', (os) => os.map((o) => o.value).filter(Boolean));
          if (opts.length) await a.select('form[action$="/questions"] select[name=item_id]', opts[0]);
          else note('مفيش أنواع أسئلة في فورم إضافة السؤال');
          await submit(a, 'form[action$="/questions"] button[type=submit]');
          const t = await flash(a);
          /تم|اتضاف|بنجاح/.test(t) ? ok('إضافة سؤال: ' + t) : bad('إضافة سؤال: ' + (t || a.url()));
          const hasQ = await a.evaluate(() => document.body.innerText.includes('نهاية (س²−4)'));
          hasQ ? ok('السؤال ظهر في الصفحة') : bad('السؤال مش ظاهر بعد الإضافة');
          // تعديل السؤال
          const editLink = await a.$('a[href*="/questions/"][href*="edit"], form[action*="/questions/"] + * a');
          if (editLink) ok('فيه رابط تعديل للسؤال');
          else note('مفيش تعديل سؤال مباشر (مفيش رابط edit)');
          // حذف السؤال
          const delBtn = await a.$('form[action^="/admin/questions/"] button');
          if (delBtn) {
            const confirmTxt = await a.$eval('form[action^="/admin/questions/"] button', (b) => b.getAttribute('data-confirm') || '');
            note('تأكيد حذف السؤال: ' + (confirmTxt || 'مفيش تأكيد'));
            a.once('dialog', (d) => d.accept());
            await submit(a, 'form[action^="/admin/questions/"] button');
            const t2 = await flash(a);
            /تم|اتحذف|بنجاح/.test(t2) ? ok('حذف سؤال: ' + t2) : bad('حذف سؤال: ' + (t2 || a.url()));
          } else bad('مفيش زرار حذف سؤال');
        }
        // تسليم كامل مع ملف
        const deliverForm = await a.$('form[action$="/deliver"]');
        if (!deliverForm) bad('مفيش فورم تسليم في صفحة الطلب');
        else {
          const fileInput = await a.$('form[action$="/deliver"] input[type=file]');
          if (fileInput) await fileInput.uploadFile(path.join(FILES, 'qa-lesson.pdf'));
          const noteInput = await a.$('form[action$="/deliver"] textarea[name=note]');
          if (noteInput) await noteInput.type('تسليم تجريبي');
          const btn = await a.$('form[action$="/deliver"] button[type=submit]');
          const dis = btn ? await a.$eval('form[action$="/deliver"] button[type=submit]', (b) => b.disabled) : true;
          if (dis) bad('زرار التسليم معطّل قبل أي إجراء');
          else {
            await submit(a, 'form[action$="/deliver"] button[type=submit]');
            const t = await flash(a);
            /تم|اتسلّم|بنجاح/.test(t) ? ok('تسليم كامل: ' + t) : bad('تسليم كامل: ' + (t || a.url()));
            const dl = await a.$$eval('a[href*="/files/"], a[href*="download"], a[href*="/admin/files"]', (as) => as.map((x) => x.getAttribute('href')).slice(0, 5));
            dl.length ? ok('روابط تنزيل في الطلب: ' + dl.length) : note('مفيش روابط تنزيل ظاهرة بعد التسليم');
          }
        }
        // تصدير Word و PDF
        for (const kind of ['docx', 'pdf']) {
          for (const ans of ['', '&answers=1']) {
            const u = h.base + '/admin/requests/' + rid + '/export?format=' + kind + ans;
            const r = await a.evaluate(async (url) => {
              const res = await fetch(url, { credentials: 'same-origin' });
              const buf = await res.arrayBuffer();
              return { status: res.status, len: buf.byteLength, type: res.headers.get('content-type'), cd: res.headers.get('content-disposition') };
            }, u).catch((e) => ({ status: 0, len: 0, err: e.message }));
            if (r.status === 200 && r.len > 1000) ok('تصدير ' + kind + (ans ? ' + إجابات' : ' بدون إجابات') + ' → ' + r.len + ' بايت (' + r.type + ')');
            else bad('تصدير ' + kind + (ans ? ' + إجابات' : '') + ' فشل: ' + JSON.stringify(r));
          }
        }
        // طباعة/معاينة
        const pr = await a.goto(h.base + '/admin/requests/' + rid + '/print', { waitUntil: 'domcontentloaded' }).catch(() => null);
        pr && pr.status() === 200 ? ok('معاينة الطباعة بيفتح') : bad('معاينة الطباعة: ' + (pr ? pr.status() : 'خطأ'));
      }
    }

    /* ============ 4) الأدمن: الإدارة ============ */
    if (want('adminmgmt')) {
      const a = await newUser(browser);
      await login(a, h.base, 'admin', 'Admin@2026');

      // مدرس جديد
      await go(a, h.base + '/admin/teachers');
      const uname = 'qa_ui_' + Date.now().toString().slice(-5);
      await a.type('input[name=name]', 'مستر اختبار واجهة');
      await a.type('input[name=username]', uname);
      await a.type('input[name=password]', 'QaPass@2026');
      await submit(a, 'form[action="/admin/teachers"] button[type=submit]');
      let t = await flash(a);
      /تم|اتضاف/.test(t) ? ok('إضافة مدرس: ' + t) : bad('إضافة مدرس: ' + (t || a.url()));
      const hasNew = await a.evaluate((u) => document.body.innerText.includes(u), uname);
      hasNew ? ok('المدرس الجديد ظاهر في القائمة') : bad('المدرس الجديد مش في القائمة');

      // تكرار اسم المستخدم
      await go(a, h.base + '/admin/teachers');
      await a.type('input[name=name]', 'مكرر');
      await a.type('input[name=username]', uname);
      await a.type('input[name=password]', 'QaPass@2026');
      await submit(a, 'form[action="/admin/teachers"] button[type=submit]');
      t = await flash(a);
      t ? ok('اسم مستخدم مكرر → ' + t) : bad('اسم مستخدم مكرر: مفيش رسالة');

      // صفحة المدرس: كريديت، إيقاف، كلمة سر، أرشفة
      const tid = await a.evaluate(() => {
        const link = [...document.querySelectorAll('a[href^="/admin/teachers/"]')].map((x) => x.getAttribute('href')).find((h) => /^\/admin\/teachers\/\d+$/.test(h));
        return link ? link.split('/').pop() : '';
      });
      if (!tid) bad('مفيش رابط لصفحة مدرس');
      else {
        await go(a, h.base + '/admin/teachers/' + tid);
        // كريديت
        if (await a.$('form[action$="/credit"] input[name=amount]')) {
          await setVal(a, 'form[action$="/credit"] input[name=amount]', '50');
          await submit(a, 'form[action$="/credit"] button[type=submit]');
          const tc = await flash(a);
          /تم|اتضاف|رصيد/.test(tc) ? ok('شحن كريديت: ' + tc) : bad('شحن كريديت: ' + (tc || a.url()));
        } else bad('مفيش فورم شحن كريديت');
        // إيقاف
        if (await a.$('form[action$="/toggle"] button')) {
          await submit(a, 'form[action$="/toggle"] button');
          const tt = await flash(a);
          ok('تبديل حالة المدرس: ' + (tt || 'اتنفذ'));
          await submit(a, 'form[action$="/toggle"] button');
          await flash(a);
        } else bad('مفيش زرار إيقاف/تشغيل');
        // كلمة سر
        if (await a.$('form[action$="/password"] input[name=password]')) {
          await a.type('form[action$="/password"] input[name=password]', 'QaPass@2027');
          await submit(a, 'form[action$="/password"] button[type=submit]');
          const tp = await flash(a);
          /تم|اتغير/.test(tp) ? ok('تغيير كلمة سر المدرس: ' + tp) : bad('تغيير كلمة سر المدرس: ' + (tp || a.url()));
        }
        // أرشفة
        if (await a.$('form[action$="/archive"] button')) {
          await submit(a, 'form[action$="/archive"] button');
          const ta = await flash(a);
          /أرشفة|اتأرشف|تم/.test(ta) ? ok('أرشفة: ' + ta) : bad('أرشفة: ' + (ta || a.url()));
          await go(a, h.base + '/admin/teachers?show=archived');
          const inArch = await a.evaluate((u) => document.body.innerText.includes(u), uname);
          inArch ? ok('المدرس المؤرشف ظاهر في تبويب المؤرشفين') : bad('المدرس المؤرشف مش ظاهر');
          // دخول مدرس مؤرشف
          const p2 = await newUser(browser);
          await login(p2, h.base, uname, 'QaPass@2027');
          p2.url().includes('account_archived') ? ok('دخول مدرس مؤرشف مرفوض برسالة') : bad('مدرس مؤرشف دخل! ' + p2.url());
          // استرجاع
          await go(a, h.base + '/admin/teachers?show=archived');
          if (await a.$('form[action$="/restore"] button')) {
            await submit(a, 'form[action$="/restore"] button');
            const tr = await flash(a);
            /استرجاع|رجع|تم/.test(tr) ? ok('استرجاع: ' + tr) : bad('استرجاع: ' + (tr || a.url()));
          } else bad('مفيش زرار استرجاع للمؤرشف');
        } else bad('مفيش زرار أرشفة في صفحة المدرس');
      }

      // الإعدادات: مادة + نوع سؤال + سعر
      await go(a, h.base + '/admin/settings');
      if (await a.$('form[action="/admin/subjects"] input[name=name]')) {
        await a.type('form[action="/admin/subjects"] input[name=name]', 'مادة اختبار واجهة');
        await submit(a, 'form[action="/admin/subjects"] button[type=submit]');
        t = await flash(a);
        /تم|اتضاف/.test(t) ? ok('إضافة مادة: ' + t) : bad('إضافة مادة: ' + (t || a.url()));
        // مادة مكررة
        await a.type('form[action="/admin/subjects"] input[name=name]', 'مادة اختبار واجهة');
        await submit(a, 'form[action="/admin/subjects"] button[type=submit]');
        t = await flash(a);
        t ? ok('مادة مكررة → ' + t) : bad('مادة مكررة: مفيش رسالة');
        // حذف المادة
        const delSub = await a.$('form[action^="/admin/subjects/"][action$="/delete"] button, form[action^="/admin/subjects/"] button');
        if (delSub) {
          await submit(a, 'form[action^="/admin/subjects/"] button');
          const td = await flash(a);
          /تم|اتحذف/.test(td) ? ok('حذف مادة: ' + td) : bad('حذف مادة: ' + (td || a.url()));
        } else note('مفيش زرار حذف مادة');
      } else bad('مفيش فورم إضافة مادة');

      // نوع سؤال
      if (await a.$('form[action="/admin/question-types"] input[name=name]')) {
        await a.type('form[action="/admin/question-types"] input[name=name]', 'نوع اختبار');
        await submit(a, 'form[action="/admin/question-types"] button[type=submit]');
        t = await flash(a);
        /تم|اتضاف/.test(t) ? ok('إضافة نوع سؤال: ' + t) : bad('إضافة نوع سؤال: ' + (t || a.url()));
      } else bad('مفيش فورم إضافة نوع سؤال');

      // سعر
      if (await a.$('form[action="/admin/settings/min-price"] input[name=min_price]')) {
        const cur = await a.$eval('form[action="/admin/settings/min-price"] input[name=min_price]', (el) => el.value);
        await setVal(a, 'form[action="/admin/settings/min-price"] input[name=min_price]', '5');
        await submit(a, 'form[action="/admin/settings/min-price"] button[type=submit]');
        const tp = await flash(a);
        /تم|اتغير/.test(tp) ? ok('تغيير أقل سعر: ' + tp) : bad('تغيير أقل سعر: ' + (tp || a.url()));
        // سعر غلط
        await setVal(a, 'form[action="/admin/settings/min-price"] input[name=min_price]', 'abc');
        await submit(a, 'form[action="/admin/settings/min-price"] button[type=submit]');
        const tw = await flash(a);
        tw ? note('سعر غير رقمي → ' + tw) : note('سعر غير رقمي: مفيش رسالة');
        await setVal(a, 'form[action="/admin/settings/min-price"] input[name=min_price]', cur);
        await submit(a, 'form[action="/admin/settings/min-price"] button[type=submit]');
      } else bad('مفيش فورم أقل سعر');

      // القوالب
      await go(a, h.base + '/admin/templates');
      if (await a.$('form[action="/admin/templates"] input[name=name]')) {
        await a.type('form[action="/admin/templates"] input[name=name]', 'قالب اختبار');
        const ref = await a.$('form[action="/admin/templates"] input[type=file]');
        if (ref) await ref.uploadFile(path.join(FILES, 'qa-logo.png'));
        await submit(a, 'form[action="/admin/templates"] button[type=submit]');
        t = await flash(a);
        /تم|اتضاف/.test(t) ? ok('إضافة قالب: ' + t) : bad('إضافة قالب: ' + (t || a.url()));
        const prev = await a.$('a[href*="/preview"]');
        if (prev) {
          const href = await a.$eval('a[href*="/preview"]', (x) => x.getAttribute('href'));
          const r = await a.goto(h.base + href, { waitUntil: 'domcontentloaded' }).catch(() => null);
          r && r.status() === 200 ? ok('معاينة القالب بيفتح') : bad('معاينة القالب: ' + (r ? r.status() : 'خطأ'));
        } else note('مفيش رابط معاينة للقالب');
      } else note('مفيش فورم إضافة قالب');

      // سجل الكريديت
      for (const q of ['', '?type=credit', '?type=debit', '?teacher=' + (created.teachers[0] || '')]) {
        const r = await a.goto(h.base + '/admin/ledger' + q, { waitUntil: 'domcontentloaded' }).catch(() => null);
        r && r.status() === 200 ? ok('سجل الكريديت' + (q || ' (افتراضي)') + ' بيفتح') : bad('سجل الكريديت' + q + ' → ' + (r ? r.status() : 'خطأ'));
      }

      // حساب الأدمن + تغيير كلمة السر (تجربة كلمة سر غلط فقط، مش هنغيّر الحقيقية)
      await go(a, h.base + '/admin/account');
      if (await a.$('form[action$="/password"] input[name=current_password]')) {
        await a.type('form[action$="/password"] input[name=current_password]', 'wrongpass1');
        await a.type('form[action$="/password"] input[name=new_password]', 'NewPass@2026');
        await a.type('form[action$="/password"] input[name=confirm_password]', 'NewPass@2026');
        await submit(a, 'form[action$="/password"] button[type=submit]');
        t = await flash(a);
        /غلط|مش صح|خطأ/.test(t) ? ok('تغيير كلمة السر بكلمة سر حالية غلط → ' + t) : bad('كلمة سر حالية غلط: ' + (t || a.url()));
        // عدم تطابق
        await go(a, h.base + '/admin/account');
        await a.type('form[action$="/password"] input[name=current_password]', 'Admin@2026');
        await a.type('form[action$="/password"] input[name=new_password]', 'NewPass@2026');
        await a.type('form[action$="/password"] input[name=confirm_password]', 'Other@2026x');
        await submit(a, 'form[action$="/password"] button[type=submit]');
        t = await flash(a);
        /متطابق|مش زي/.test(t) ? ok('كلمتا السر مش متطابقتين → ' + t) : bad('عدم تطابق كلمة السر: ' + (t || a.url()));
      } else note('مفيش فورم تغيير كلمة سر في حساب الأدمن');
    }
  } catch (e) {
    bad('خطأ عام: ' + e.message.split('\n')[0]);
  } finally {
    console.log('\n===== ملخص (' + W + 'px، مرحلة ' + STAGE + ') =====');
    console.log('مشاكل: ' + findings.length);
    findings.forEach((f, i) => console.log('  ' + (i + 1) + '. ' + f));
    if (notes.length) { console.log('ملاحظات: ' + notes.length); notes.forEach((n) => console.log('  - ' + n)); }
    fs.writeFileSync('/tmp/qa/ui-findings-' + W + '-' + STAGE + '.json', JSON.stringify({ findings, notes, created }, null, 2));
    await browser.close().catch(() => {});
    await h.stop().catch(() => {});
    process.exit(findings.length ? 1 : 0);
  }
})();
