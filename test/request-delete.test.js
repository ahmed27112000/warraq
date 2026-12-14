'use strict';

/**
 * بند 30: حذف الطلب نهائيًا.
 * بيتأكد من تلات حاجات: الصفوف اختفت، ملفات التخزين اختفت فعلًا (مش يتيمة)،
 * والسجل فيه مين حذف إيه وإمتى. وكمان إن الحذف من غير تأكيد مرفوض.
 */

const { startHarness, createClient } = require('./harness');
const { makePdf } = require('../src/pdf');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); } catch (err) { failed += 1; console.log(`  ✗ ${name} — ${err.message}`); }
}

(async () => {
  const harness = await startHarness({ demo: true });
  try {
    const admin = createClient(harness.base);
    const teacher = createClient(harness.base);
    await admin.get('/login');
    await admin.post('/login', { username: 'admin', password: 'Admin@2026' });
    await teacher.get('/login');
    await teacher.post('/login', { username: 'qa_demo', password: 'Teacher@2026' });

    const page = await teacher.get('/teacher/new');
    const typeIds = [...page.text.matchAll(/name="count_(\d+)"/g)].map((m) => Number(m[1]));
    const form = new FormData();
    form.append('title', 'طلب للحذف النهائي');
    form.append('duration_min', '60');
    form.append('total_marks', '40');
    typeIds.forEach((id, i) => form.append(`count_${id}`, i === 0 ? '2' : '0'));
    form.append('lessons', new File([makePdf('ورقة')], 'lesson.pdf', { type: 'application/pdf' }));
    const up = await teacher.upload('/teacher/requests', form);
    const id = Number((up.location || '').match(/requests\/(\d+)/)?.[1]);
    if (!id) throw new Error('الطلب ماتعملش');

    const before = await (await fetch(`${harness.env.SUPABASE_URL}/_objects`)).json();
    check('الملفات اترفعت للتخزين', () => { if (!before.count) throw new Error('مفيش ملفات'); });

    // لازم نقرا صفحة الطلب الأول عشان توكن الـCSRF
    await admin.get(`/admin/requests/${id}`);

    // حذف من غير تأكيد → مرفوض
    const noConfirm = await admin.post(`/admin/requests/${id}/delete`, {});
    const stillThere = await harness.pglite.query('select id from requests where id = $1', [id]);
    check('حذف من غير تأكيد مرفوض والطلب لسه موجود', () => {
      if (!(noConfirm.location || '').includes('delete_confirm_required')) throw new Error(`التحويل: ${noConfirm.location}`);
      if (!stillThere.rows.length) throw new Error('الطلب اتحذف من غير تأكيد');
    });

    const res = await admin.post(`/admin/requests/${id}/delete`, { confirm: String(id) });
    check('الحذف نجح', () => {
      if (!(res.location || '').includes('request_deleted')) throw new Error(`التحويل: ${res.location}`);
    });

    const row = await harness.pglite.query('select id from requests where id = $1', [id]);
    check('صف الطلب اختفى', () => { if (row.rows.length) throw new Error('الصف لسه موجود'); });

    const fileRows = await harness.pglite.query('select id from files where request_id = $1', [id]);
    check('صفوف الملفات اختفت', () => { if (fileRows.rows.length) throw new Error(`${fileRows.rows.length} صف باقي`); });

    const after = await (await fetch(`${harness.env.SUPABASE_URL}/_objects`)).json();
    check('ملفات التخزين اتمسحت فعلًا', () => {
      const left = after.keys.filter((k) => k.includes(`requests/${id}/`));
      if (left.length) throw new Error(`باقي: ${left.join(', ')}`);
    });

    const audit = await harness.pglite.query('select request_id, title, deleted_by, files_removed from request_deletions where request_id = $1', [id]);
    check('السجل فيه الحذف', () => {
      if (!audit.rows.length) throw new Error('مفيش سجل');
      if (!audit.rows[0].deleted_by) throw new Error('مفيش مين حذف');
    });
  } finally {
    await harness.stop();
  }
  console.log(`\n${passed} نجح · ${failed} فشل`);
  if (failed) process.exit(1);
})().catch((err) => { console.error('انهيار الاختبار:', err); process.exit(1); });
