'use strict';
/* إشعار الطلب الجديد: مفيش قناة = مفيش حاجة، والفشل ما بيرميش خطأ. */
const { notifyNewRequest, payloadFor, emailBody } = require('../src/notify');

(async () => {
  const fails = [];
  const ok = (m) => console.log('OK   ' + m);
  const bad = (m) => { fails.push(m); console.log('FAIL ' + m); };

  const info = { requestId: 7, title: 'الدرس الأول', teacherName: 'مستر تجريبي', items: [{ type_name: 'اختيار', requested: 5 }], baseUrl: 'https://x' };
  const p = payloadFor(info);
  p.event === 'request.created' && p.request_id === 7 ? ok('الحمولة فيها نوع الحدث ورقم الطلب') : bad('الحمولة ناقصة');
  /طلب جديد #7/.test(emailBody(p)) ? ok('نص الإيميل فيه رقم الطلب') : bad('نص الإيميل مش فيه الرقم');

  delete process.env.NOTIFY_WEBHOOK_URL;
  delete process.env.RESEND_API_KEY;
  const r1 = await notifyNewRequest(info);
  r1 === false ? ok('من غير قناة مضبوطة: مفيش إرسال ومفيش خطأ') : bad('بعث حاجة من غير قناة');

  process.env.NOTIFY_WEBHOOK_URL = 'http://127.0.0.1:9/none';
  const r2 = await notifyNewRequest(info);
  r2 === false ? ok('قناة فاشلة: بيرجع false من غير ما يرمي') : bad('الفشل رمى أو رجّع نجاح');
  delete process.env.NOTIFY_WEBHOOK_URL;

  console.log('\nمشاكل: ' + fails.length);
  process.exit(fails.length ? 1 : 0);
})();
