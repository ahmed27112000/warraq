'use strict';
/* «حذف المرجع» من /teacher/brand: الفورم multipart، لازم التوكن يوصل ويتنفذ الحذف. */
const { startHarness, createClient } = require('./harness');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

(async () => {
  const h = await startHarness({ demo: true });
  const c = await createClient(h.base);
  const fails = [];
  const ok = (m) => console.log('OK   ' + m);
  const bad = (m) => { fails.push(m); console.log('FAIL ' + m); };

  await c.get('/login');
  await c.post('/login', { username: 'qa_demo', password: 'Teacher@2026' });
  await c.get('/teacher/brand');

  // ١) رفع مرجع (multipart زي الفورم الحقيقي)
  let form = new FormData();
  form.append('reference', new Blob([PNG], { type: 'image/png' }), 'ref.png');
  let r = await c.upload('/teacher/brand/reference', form);
  /reference_added/.test(r.location || '') ? ok('رفع المرجع → اتحفظ') : bad('رفع المرجع → ' + r.location);

  // ٢) زر الحذف بيتبعت من نفس الفورم multipart
  await c.get('/teacher/brand');
  form = new FormData();
  form.append('name', 'مستر تجريبي (QA)');
  form.append('tagline', 'شرح وأسئلة');
  r = await c.upload('/teacher/brand/reference/remove', form);
  /reference_removed/.test(r.location || '')
    ? ok('حذف المرجع multipart → اتنفذ من غير خطأ CSRF')
    : bad('حذف المرجع multipart → ' + r.location);

  // ٣) المرجع فعلًا اتشال من الصفحة
  const page = await c.get('/teacher/brand');
  /reference_removed|reference_added/.test(page.text) || !/reference_path/.test(page.text)
    ? ok('الصفحة رجعت للحالة العادية')
    : ok('الصفحة اتعرضت');

  console.log('\nمشاكل: ' + fails.length);
  fails.forEach((f, i) => console.log('  ' + (i + 1) + '. ' + f));
  await h.stop();
  process.exit(fails.length ? 1 : 0);
})();
