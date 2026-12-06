'use strict';
/* اختبار من الواجهة نفسها: ضغط وكتابة حقيقية على الهارنس المحلي */
const puppeteer = require('puppeteer-core');
const { startHarness } = require('./harness');
const CHROME = '/usr/bin/google-chrome';
const W = Number(process.argv[2] || 1440);
const findings = [];
const ok = (m) => console.log('OK   ' + m);
const bad = (m) => { findings.push(m); console.log('FAIL ' + m); };

async function login(page, base, u, p) {
  await page.goto(base + '/login', { waitUntil: 'domcontentloaded' });
  await page.type('input[name=username]', u);
  await page.type('input[name=password]', p);
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('button[type=submit]')]);
}
const flashText = (page) => page.evaluate(() => {
  const el = document.querySelector('.flash, .wq-alert, .alert, .banner');
  return el ? el.innerText.trim().slice(0, 120) : '';
});

(async () => {
  const h = await startHarness({ demo: true });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'], defaultViewport: { width: W, height: 900 } });
  try {
    // 1) login: wrong password
    let page = await browser.newPage();
    await login(page, h.base, 'qa_demo', 'wrongpass');
    let url = page.url();
    url.includes('flash=login_failed') ? ok('login wrong password shows error') : bad('login wrong password: ' + url);
    const t1 = await flashText(page);
    t1 ? ok('error text visible: ' + t1.slice(0, 60)) : bad('no error text visible on login failure');

    // 2) empty submit
    await page.goto(h.base + '/login', { waitUntil: 'domcontentloaded' });
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }).catch(() => {}), page.click('form button[type=submit]')]);
    page.url().includes('login') ? ok('empty login stays on login') : bad('empty login went to ' + page.url());

    // 3) teacher: new request, content mode without file
    await login(page, h.base, 'qa_demo', 'Teacher@2026');
    page.url().includes('/teacher') ? ok('teacher login lands on dashboard') : bad('teacher login landed on ' + page.url());
    await page.goto(h.base + '/teacher/new', { waitUntil: 'domcontentloaded' });
    await page.type('input[name=title]', 'امتحان واجهة');
    const dur = await page.$('input[name=duration_min]');
    if (dur) { await dur.click({ clickCount: 3 }); await dur.type('60'); }
    const mk = await page.$('input[name=total_marks]');
    if (mk) { await mk.click({ clickCount: 3 }); await mk.type('40'); }
    const counts = await page.$$('input[name^=count_]');
    if (counts.length) { await counts[0].click({ clickCount: 3 }); await counts[0].type('2'); }
    const submitForm = await page.$('#request-form button[type=submit]');
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }).catch(() => {}), submitForm.click()]);
    const t2 = await flashText(page);
    if (page.url().includes('flash=')) ok('content mode without file -> ' + page.url().split('flash=')[1] + ' | ' + t2.slice(0, 80));
    else bad('content mode without file: no flash, url=' + page.url());

    // 4) teacher: ready mode with text
    await page.goto(h.base + '/teacher/new', { waitUntil: 'domcontentloaded' });
    const ready = await page.$('input[value=ready]');
    if (ready) await ready.click();
    await page.type('input[name=title]', 'امتحان أسئلة جاهزة');
    const dur2 = await page.$('input[name=duration_min]');
    if (dur2) { await dur2.click({ clickCount: 3 }); await dur2.type('60'); }
    const mk2 = await page.$('input[name=total_marks]');
    if (mk2) { await mk2.click({ clickCount: 3 }); await mk2.type('40'); }
    const counts2 = await page.$$('input[name^=count_]');
    if (counts2.length) { await counts2[0].click({ clickCount: 3 }); await counts2[0].type('2'); }
    const rt = await page.$('textarea[name=ready_text]');
    if (rt) await rt.type('1) ما ناتج 2+2؟\nأ) 3\nب) 4\nج) 5\nد) 6');
    const submitForm2 = await page.$('#request-form button[type=submit]');
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }).catch(() => {}), submitForm2.click()]);
    if (/\/teacher\/requests\/\d+/.test(page.url())) ok('ready mode with text creates request: ' + page.url());
    else bad('ready mode with text: ' + page.url() + ' | ' + (await flashText(page)).slice(0, 80));

    // 5) admin: open newest request, add a question
    const admin = await browser.newPage();
    await login(admin, h.base, 'admin', 'Admin@2026');
    await admin.goto(h.base + '/admin?status=all', { waitUntil: 'domcontentloaded' });
    const href = await admin.evaluate(() => {
      const a = [...document.querySelectorAll('a[href^="/admin/requests/"]')].find(x => x.textContent.includes('جديد'));
      return (a || document.querySelector('a[href^="/admin/requests/"]')).getAttribute('href');
    });
    await admin.goto(h.base + href, { waitUntil: 'domcontentloaded' });
    ok('admin request detail opens ' + href);
    const before = await admin.evaluate(() => document.querySelectorAll('[data-qid], .q-card, .question').length);
    const addBtn = await admin.$('form[action$="/questions"] button[type=submit]');
    if (addBtn) {
      await addBtn.click();
      await new Promise(r => setTimeout(r, 800));
      const after = await admin.evaluate(() => document.querySelectorAll('[data-qid], .q-card, .question').length);
      after > before ? ok('add question increments count ' + before + '->' + after) : bad('add question: count ' + before + '->' + after + ' | ' + (await flashText(admin)).slice(0, 80));
    } else bad('no add-question form found on request detail');
  } finally {
    await browser.close();
    await h.stop();
  }
  console.log('FINDINGS ' + findings.length);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
