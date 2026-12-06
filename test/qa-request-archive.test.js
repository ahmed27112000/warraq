'use strict';
/* أرشفة الطلب: يختفي من قوايم الأدمن، يظهر في الأرشيف، الكريديت مايتلمسش، والمدرس لسه شايفه، والاسترجاع بيرجّعه. */
const { startHarness, createClient } = require('./harness');

(async () => {
  const h = await startHarness({ demo: true });
  const fails = [];
  const ok = (m) => console.log('OK   ' + m);
  const bad = (m) => { fails.push(m); console.log('FAIL ' + m); };

  const admin = await createClient(h.base);
  const teacher = await createClient(h.base);
  await admin.get('/login'); await admin.post('/login', { username: 'admin', password: 'Admin@2026' });
  await teacher.get('/login'); await teacher.post('/login', { username: 'qa_demo', password: 'Teacher@2026' });

  const newPage = await teacher.get('/teacher/new');
  const typeId = (newPage.text.match(/name="count_(\d+)"/) || [])[1];
  const cr = await teacher.post('/teacher/requests', {
    source_mode: 'content', title: 'طلب أرشفة', lesson_text: 'محتوى للتجربة.', duration_min: '60', total_marks: '40',
    ['type_' + typeId]: '1', ['count_' + typeId]: '1',
  });
  const rid = (cr.location || '').match(/requests\/(\d+)/);
  const id = rid ? rid[1] : '';
  id ? ok('الطلب اتعمل: ' + id) : bad('الطلب ماتعملش: ' + cr.location);

  const before = await admin.get('/admin/teachers/' + (await admin.get('/admin/teachers')).text.match(/href="\/admin\/teachers\/(\d+)"/)[1]);
  const creditsBefore = (before.text.match(/الرصيد[\s\S]{0,120}?(\d+)/) || [])[1];

  let r = await admin.post('/admin/requests/' + id + '/archive', {});
  /request_archived/.test(r.location || '') ? ok('أرشفة: ' + r.location) : bad('أرشفة: ' + r.location);

  const list = await admin.get('/admin?status=all');
  new RegExp('/admin/requests/' + id + '(?!\\d)').test(list.text) ? bad('الطلب المؤرشف لسه في القائمة الرئيسية') : ok('اختفى من القائمة الرئيسية');

  const arch = await admin.get('/admin?show=archived');
  new RegExp('/admin/requests/' + id + '(?!\\d)').test(arch.text) ? ok('ظاهر في الأرشيف') : bad('مش ظاهر في الأرشيف');

  const detail = await admin.get('/admin/requests/' + id);
  /مؤرشف/.test(detail.text) ? ok('صفحة الطلب بتقول مؤرشف') : bad('صفحة الطلب مش بتقول مؤرشف');
  /استرجاع من الأرشيف/.test(detail.text) ? ok('زرار الاسترجاع موجود') : bad('مفيش زرار استرجاع');

  const tPage = await teacher.get('/teacher/requests/' + id);
  /طلب أرشفة/.test(tPage.text) ? ok('المدرس لسه شايف طلبه') : bad('الطلب اختفى من عند المدرس');

  const afterCredits = (await admin.get('/admin/teachers')).text.match(/الرصيد[\s\S]{0,200}/);
  const after = await admin.get('/admin/teachers/' + (await admin.get('/admin/teachers')).text.match(/href="\/admin\/teachers\/(\d+)"/)[1]);
  const creditsAfter = (after.text.match(/الرصيد[\s\S]{0,120}?(\d+)/) || [])[1];
  creditsBefore === creditsAfter ? ok('الرصيد ما اتغيّرش (' + creditsAfter + ')') : bad('الرصيد اتغيّر: ' + creditsBefore + ' → ' + creditsAfter);

  r = await admin.post('/admin/requests/' + id + '/restore', {});
  /request_restored/.test(r.location || '') ? ok('استرجاع: ' + r.location) : bad('استرجاع: ' + r.location);
  const list2 = await admin.get('/admin?status=all');
  new RegExp('/admin/requests/' + id + '(?!\\d)').test(list2.text) ? ok('رجع للقائمة الرئيسية') : bad('مرجعش للقائمة');

  console.log('\nمشاكل: ' + fails.length);
  fails.forEach((f, i) => console.log('  ' + (i + 1) + '. ' + f));
  await h.stop();
  process.exit(fails.length ? 1 : 0);
})();
