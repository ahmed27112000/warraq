'use strict';
/* فورمات الإعدادات: فاضي لازم يترفض، وصح لازم يتسجل. */
const { startHarness, createClient } = require('./harness');

(async () => {
  const h = await startHarness({ demo: true });
  const c = await createClient(h.base);
  const fails = [];
  const ok = (m) => console.log('OK   ' + m);
  const bad = (m) => { fails.push(m); console.log('FAIL ' + m); };

  await c.get('/login');
  await c.post('/login', { username: 'admin', password: 'Admin@2026' });

  const settings = await c.get('/admin/settings');
  const price = (settings.text.match(/name="min_exam_price"[^>]*value="(\d+)"/) || [])[1];
  const typePrice = (settings.text.match(/name="price"[^>]*value="(\d+)"/) || [])[1];
  console.log('السعر الحالي: ' + price + ' | سعر أول نوع: ' + typePrice);

  // أقل سعر: فاضي
  let r = await c.post('/admin/settings/min-price', { min_exam_price: '' });
  /invalid_input/.test(r.location || '') ? ok('أقل سعر فاضي → مرفوض') : bad('أقل سعر فاضي → ' + r.location);
  let after = await c.get('/admin/settings');
  const price2 = (after.text.match(/name="min_exam_price"[^>]*value="(\d+)"/) || [])[1];
  price2 === price ? ok('أقل سعر ما اتغيّرش بعد التسجيل الفاضي (' + price2 + ')') : bad('أقل سعر اتغيّر لـ ' + price2);

  // أقل سعر: نص مش رقم
  r = await c.post('/admin/settings/min-price', { min_exam_price: 'abc' });
  /invalid_input/.test(r.location || '') ? ok('أقل سعر «abc» → مرفوض') : bad('أقل سعر «abc» → ' + r.location);

  // أقل سعر: صح
  r = await c.post('/admin/settings/min-price', { min_exam_price: '7' });
  /settings_saved/.test(r.location || '') ? ok('أقل سعر 7 → اتحفظ') : bad('أقل سعر 7 → ' + r.location);
  after = await c.get('/admin/settings');
  /name="min_exam_price"[^>]*value="7"/.test(after.text) ? ok('أقل سعر 7 ظاهر في الصفحة') : bad('أقل سعر 7 مش ظاهر');
  await c.post('/admin/settings/min-price', { min_exam_price: price || '10' });

  // نوع سؤال: تعديل فاضي
  const tid = (settings.text.match(/action="\/admin\/question-types\/(\d+)"/) || [])[1];
  r = await c.post('/admin/question-types/' + tid, {});
  /type_saved/.test(r.location || '') ? ok('تعديل نوع سؤال فاضي → محفوظ (الاسم والسعر زي ما هما)') : bad('تعديل نوع فاضي → ' + r.location);
  after = await c.get('/admin/settings?subject=' + ((r.location || '').match(/subject=(\d+)/) || [])[1]);
  const typePrice2 = (after.text.match(/name="price"[^>]*value="(\d+)"/) || [])[1];
  typePrice2 === typePrice ? ok('سعر النوع ما بقاش صفر بعد التعديل الفاضي (' + typePrice2 + ')') : bad('سعر النوع اتغيّر لـ ' + typePrice2);

  // نوع سؤال: اسم فاضي
  r = await c.post('/admin/question-types/' + tid, { name: '   ', price: '3' });
  /invalid_input/.test(r.location || '') ? ok('اسم نوع فاضي → مرفوض') : bad('اسم نوع فاضي → ' + r.location);

  // نوع سؤال: سعر مش رقم
  r = await c.post('/admin/question-types/' + tid, { name: 'اختيار من متعدد', price: 'xx' });
  /invalid_input/.test(r.location || '') ? ok('سعر نوع مش رقم → مرفوض') : bad('سعر نوع مش رقم → ' + r.location);

  // مفتاح الاستقبال: قيمة غلط
  const before = await c.get('/admin/settings');
  const wasOn = /الاستقبال شغّال/.test(before.text);
  r = await c.post('/admin/settings/kill-switch', { value: '' });
  /invalid_input/.test(r.location || '') ? ok('مفتاح الاستقبال بقيمة فاضية → مرفوض') : bad('مفتاح الاستقبال فاضي → ' + r.location);
  const still = await c.get('/admin/settings');
  (/الاستقبال شغّال/.test(still.text)) === wasOn ? ok('حالة الاستقبال ما اتغيّرتش') : bad('حالة الاستقبال اتغيّرت من تسجيل فاضي');

  // المفتاح: قيمة صح (إيقاف ثم رجوع)
  r = await c.post('/admin/settings/kill-switch', { value: '0' });
  /global_off/.test(r.location || '') ? ok('إيقاف الاستقبال → اشتغل') : bad('إيقاف الاستقبال → ' + r.location);
  r = await c.post('/admin/settings/kill-switch', { value: '1' });
  /global_on/.test(r.location || '') ? ok('تشغيل الاستقبال → اشتغل') : bad('تشغيل الاستقبال → ' + r.location);

  console.log('\nمشاكل: ' + fails.length);
  fails.forEach((f, i) => console.log('  ' + (i + 1) + '. ' + f));
  await h.stop();
  process.exit(fails.length ? 1 : 0);
})();
