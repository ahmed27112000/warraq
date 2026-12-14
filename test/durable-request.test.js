'use strict';

/**
 * بند 27: الطلب لازم يتحفظ قبل رفع أي ملف.
 * الاختبار ده بيفشّل الرفع نفسه (500 من التخزين في نص الرفع) ويتأكد إن:
 *   1) الطلب موجود في قاعدة البيانات (مش ضايع).
 *   2) حالته failed (مش عالق draft ولا in_progress).
 *   3) الحجز اتفك — رصيد المدرس المتاح زي ما كان.
 * من غير الإصلاح ده، الرفع الفاشل كان بيسيب صفر صفوف: شغل المدرس يضيع.
 */

const { startHarness, createClient } = require('./harness');
const { makePdf } = require('../src/pdf');

let passed = 0;
let failed = 0;
const failures = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); } catch (err) { failed += 1; failures.push(`${name}: ${err.message}`); console.log(`  ✗ ${name} — ${err.message}`); }
}
function eq(actual, expected, what) {
  if (actual !== expected) throw new Error(`${what}: متوقع ${expected}، طلع ${actual}`);
}

function pdfFile() {
  return new File([makePdf('ورقة الدرس')], 'lesson.pdf', { type: 'application/pdf' });
}

(async () => {
  const harness = await startHarness({ demo: true });
  try {
    const teacher = createClient(harness.base);
    await teacher.get('/login');
    await teacher.post('/login', { username: 'qa_demo', password: 'Teacher@2026' });

    const before = await harness.pglite.query('select credits, reserved_credits from users where username = $1', ['qa_demo']);
    const balanceBefore = Number(before.rows[0].credits) - Number(before.rows[0].reserved_credits || 0);

    const newPage = await teacher.get('/teacher/new');
    const typeIds = [...newPage.text.matchAll(/name="count_(\d+)"/g)].map((m) => Number(m[1]));
    if (!typeIds.length) throw new Error('مفيش أنواع أسئلة في صفحة الطلب');

    // نفشّل كل كتابة على مسار lessons — يعني الرفع بيفشل بعد ما الصف اتحفظ
    const failRes = await fetch(`${harness.env.SUPABASE_URL}/__fail`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pattern: 'lessons' }),
    });
    if (!failRes.ok) throw new Error('مش قادر أفشّل التخزين');

    const form = new FormData();
    form.append('title', 'اختبار انهيار الرفع');
    form.append('duration_min', '60');
    form.append('total_marks', '40');
    typeIds.forEach((id, i) => form.append(`count_${id}`, i === 0 ? '2' : '0'));
    form.append('lessons', pdfFile());
    const res = await teacher.upload('/teacher/requests', form);

    check('الرفع الفاشل بيرجّع رسالة مفهومة', () => {
      const loc = res.location || '';
      if (!loc.includes('upload_failed')) throw new Error(`التحويل كان: ${loc}`);
    });

    const row = await harness.pglite.query(
      "select id, status, credits_reserved from requests where title = $1 order by id desc limit 1",
      ['اختبار انهيار الرفع']
    );
    check('الطلب اتحفظ فعلًا (صف موجود)', () => eq(row.rows.length, 1, 'عدد الصفوف'));
    check('حالة الطلب failed', () => eq(row.rows[0].status, 'failed', 'الحالة'));
    check('الحجز اتفك من الطلب', () => eq(Number(row.rows[0].credits_reserved), 0, 'credits_reserved'));

    const after = await harness.pglite.query('select credits, reserved_credits from users where username = $1', ['qa_demo']);
    const balanceAfter = Number(after.rows[0].credits) - Number(after.rows[0].reserved_credits || 0);
    check('رصيد المدرس المتاح زي ما كان', () => eq(balanceAfter, balanceBefore, 'المتاح'));
  } finally {
    await harness.stop();
  }

  console.log(`\n${passed} نجح · ${failed} فشل`);
  if (failed) { failures.forEach((f) => console.error(' - ' + f)); process.exit(1); }
})().catch((err) => { console.error('انهيار الاختبار:', err); process.exit(1); });
