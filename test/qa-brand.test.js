'use strict';
/* هوية المدرس: الفاضي يترفض، والصح يتسجل ويظهر. */
const { startHarness, createClient } = require('./harness');

(async () => {
  const h = await startHarness({ demo: true });
  const c = await createClient(h.base);
  const fails = [];
  const ok = (m) => console.log('OK   ' + m);
  const bad = (m) => { fails.push(m); console.log('FAIL ' + m); };

  await c.get('/login');
  await c.post('/login', { username: 'qa_demo', password: 'Teacher@2026' });
  const page = await c.get('/teacher/brand');
  const canEdit = /name="name"/.test(page.text);
  console.log('الصفحة فيها فورم هوية: ' + (canEdit ? 'أيوه' : 'لأ'));

  if (canEdit) {
    let r = await c.post('/teacher/brand', {});
    /invalid_input/.test(r.location || '') ? ok('حفظ هوية فاضي → مرفوض') : bad('حفظ هوية فاضي → ' + r.location);

    r = await c.post('/teacher/brand', { name: 'مستر تجريبي (QA)', tagline: '', brand_color: 'zzz' });
    /invalid_input/.test(r.location || '') ? ok('لون غير صحيح → مرفوض') : bad('لون غير صحيح → ' + r.location);

    r = await c.post('/teacher/brand', { name: 'مستر تجريبي (QA)', tagline: 'شرح وأسئلة', brand_color: '#123456' });
    /brand_saved/.test(r.location || '') ? ok('حفظ هوية صح → اتحفظ') : bad('حفظ هوية صح → ' + r.location);
    const after = await c.get('/teacher/brand');
    /name="tagline"[^>]*value="شرح وأسئلة"/.test(after.text) ? ok('الوصف الجديد ظاهر في الخانة') : bad('الوصف الجديد مش ظاهر في الخانة');
    /#123456/.test(after.text) ? ok('اللون الجديد ظاهر') : bad('اللون الجديد مش ظاهر');

    // تفريغ الوصف عمدًا (المستخدم بيمسحه) لازم يشتغل
    r = await c.post('/teacher/brand', { name: 'مستر تجريبي (QA)', tagline: '', brand_color: '#123456' });
    /brand_saved/.test(r.location || '') ? ok('تفريغ الوصف عمدًا → اتحفظ') : bad('تفريغ الوصف → ' + r.location);
    const after2 = await c.get('/teacher/brand');
    /name="tagline"[^>]*value=""/.test(after2.text) ? ok('الوصف اتشال من الخانة') : bad('الوصف لسه في الخانة بعد التفريغ');
  }

  console.log('\nمشاكل: ' + fails.length);
  fails.forEach((f, i) => console.log('  ' + (i + 1) + '. ' + f));
  await h.stop();
  process.exit(fails.length ? 1 : 0);
})();
