'use strict';
/**
 * إشعار لحظة إنشاء الطلب.
 *
 * الهدف: الوكيل المسؤول عن التوليد والتسليم يقوم على الطلب في ثواني بدل ما
 * يستنى دورة الـpoll. الإشعار بيتبعت من هنا كـ«أطلق وانسى»: أي فشل بيتسجل في
 * اللوج وبس — إنشاء الطلب نفسه ما بيتأثرش أبدًا.
 *
 * القنوات (كلها اختيارية، وبتتقرأ من متغيرات البيئة):
 *   1) NOTIFY_WEBHOOK_URL  — POST JSON على أي خدمة استقبال.
 *   2) RESEND_API_KEY + NOTIFY_EMAIL_TO (+ NOTIFY_EMAIL_FROM) — إيميل عبر Resend
 *      (طلب HTTPS واحد، مفيش أي مكتبة زيادة).
 * لو مفيش أي قناة مضبوطة، الدالة بترجع من غير ما تعمل حاجة.
 */

const TIMEOUT_MS = 5000;

function payloadFor(info) {
  return {
    event: 'request.created',
    request_id: info.requestId,
    status: info.status || 'in_progress',
    title: info.title || '',
    teacher: info.teacherName || '',
    subject: info.subject || '',
    duration_min: info.duration || null,
    total_marks: info.marks || null,
    items: info.items || [],
    url: `${info.baseUrl || ''}/admin/requests/${info.requestId}`,
    created_at: new Date().toISOString(),
  };
}

function emailBody(p) {
  const lines = [
    `طلب جديد #${p.request_id}`,
    `المدرس: ${p.teacher}`,
    `العنوان: ${p.title}`,
    p.subject ? `المادة: ${p.subject}` : '',
    p.duration_min ? `الزمن: ${p.duration_min}` : '',
    p.total_marks ? `الدرجات: ${p.total_marks}` : '',
    p.items.length ? `البنود: ${p.items.map((i) => `${i.type_name} ×${i.requested}`).join(' / ')}` : '',
    'الحالة: جاري التنفيذ — الطلب متسجّل باسم العامل من أول لحظة، ولسه محدش استلمه. ابدأ عليه فورًا.',
    p.url,
  ].filter(Boolean);
  return lines.join('\n');
}

async function postJson(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return true;
}

async function sendEmail(p) {
  const key = process.env.RESEND_API_KEY;
  const to = process.env.NOTIFY_EMAIL_TO;
  if (!key || !to) return false;
  const from = process.env.NOTIFY_EMAIL_FROM || 'Warraq <onboarding@resend.dev>';
  await postJson('https://api.resend.com/emails', {
    from,
    to: [to],
    subject: `[ورّاق] طلب جديد #${p.request_id} — ${p.title || 'بدون عنوان'}`,
    text: emailBody(p),
  }, { authorization: `Bearer ${key}` });
  return true;
}

/** إشعار إنشاء طلب — بيتبعت في الخلفية ومش بيرمي أخطاء. */
function notifyNewRequest(info) {
  const p = payloadFor(info);
  const hook = process.env.NOTIFY_WEBHOOK_URL;
  if (!hook && !(process.env.RESEND_API_KEY && process.env.NOTIFY_EMAIL_TO)) return Promise.resolve(false);
  return Promise.resolve()
    .then(async () => {
      if (hook) await postJson(hook, p);
      else await sendEmail(p);
      return true;
    })
    .catch((err) => {
      console.warn('[notify] فشل إشعار الطلب %s: %s', info.requestId, err.message);
      return false;
    });
}

/** إشعار فشل فحص الملفات بعد التوليد — للمشرف، والطلب مايتسلّمش. */
function notifyQaFailure(info) {
  const p = {
    event: 'request.qa_failed',
    request_id: info.requestId,
    title: info.title || '',
    problems: info.problems || [],
    url: `${info.baseUrl || ''}/admin/requests/${info.requestId}`,
  };
  const hook = process.env.NOTIFY_WEBHOOK_URL;
  if (!hook && !(process.env.RESEND_API_KEY && process.env.NOTIFY_EMAIL_TO)) return Promise.resolve(false);
  return Promise.resolve()
    .then(async () => {
      if (hook) { await postJson(hook, p); return true; }
      const key = process.env.RESEND_API_KEY;
      const to = process.env.NOTIFY_EMAIL_TO;
      const from = process.env.NOTIFY_EMAIL_FROM || 'Warraq <onboarding@resend.dev>';
      await postJson('https://api.resend.com/emails', {
        from,
        to: [to],
        subject: `[ورّاق] فحص الملفات فشل — طلب #${p.request_id} — ${p.title || ''}`,
        text: [
          `الطلب #${p.request_id} مااتسلّمش لأن الملفات مانجحتش الفحص:`,
          ...p.problems.map((x) => `- ${x}`),
          p.url,
        ].join('\n'),
      }, { authorization: `Bearer ${key}` });
      return true;
    })
    .catch((err) => {
      console.warn('[notify] فشل إشعار فحص الطلب %s: %s', info.requestId, err.message);
      return false;
    });
}

/** إشعار استبدال تلقائي لملفات طلب قديم مش مطابق للبصمة. */
function notifyQaReplaced(info) {
  const hook = process.env.NOTIFY_WEBHOOK_URL;
  if (!hook && !(process.env.RESEND_API_KEY && process.env.NOTIFY_EMAIL_TO)) return Promise.resolve(false);
  const p = {
    event: 'request.qa_replaced',
    request_id: info.requestId,
    title: info.title || '',
    url: `${info.baseUrl || ''}/admin/requests/${info.requestId}`,
  };
  return Promise.resolve()
    .then(async () => {
      if (hook) { await postJson(hook, p); return true; }
      await postJson('https://api.resend.com/emails', {
        from: process.env.NOTIFY_EMAIL_FROM || 'Warraq <onboarding@resend.dev>',
        to: [process.env.NOTIFY_EMAIL_TO],
        subject: `[ورّاق] أعيد توليد ملفات الطلب #${p.request_id} تلقائيًا`,
        text: [
          `ملفات الطلب #${p.request_id} (${p.title}) كانت مش مطابقة للشكل المعتمد،`,
          'فاتولدت من جديد واتستبدلت تلقائيًا.',
          p.url,
        ].join('\n'),
      }, { authorization: `Bearer ${process.env.RESEND_API_KEY}` });
      return true;
    })
    .catch((err) => { console.warn('[notify] فشل إشعار الاستبدال %s: %s', info.requestId, err.message); return false; });
}

module.exports = { notifyNewRequest, notifyQaFailure, notifyQaReplaced, payloadFor, emailBody };
