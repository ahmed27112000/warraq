'use strict';

/**
 * سجل مهام التسليم الجاري تنفيذها في الخلفية.
 *
 * التسليم بقى غير متزامن: المسار بيرجّع للمدرس/الأدمن فورًا والملفات بتتولد
 * في الخلفية. السجل ده في الذاكرة لأن السيرفر نسخة واحدة، وبيستخدم لسببين:
 *  1) منع تشغيل تسليمين لنفس الطلب في نفس اللحظة.
 *  2) خلينا الاختبارات (والحارس) يقدروا يستنّوا المهمة تخلص بدل ما يخمّنوا وقت.
 *
 * الحالة الحقيقية بتتسجل في قاعدة البيانات (requests.deliver_state) عشان
 * لو العملية ماتت في نص التوليد، الحارس يلاقي الطلب ويعيده أو يعلّمه فاشل.
 */

const jobs = new Map(); // requestId -> Promise

function isRunning(requestId) {
  return jobs.has(String(requestId));
}

function whenDone(requestId) {
  return jobs.get(String(requestId)) || Promise.resolve({ skipped: true });
}

/** يبدأ مهمة للطلب لو مفيش مهمة شغالة له. بيرجّع { started, promise }. */
function run(requestId, task) {
  const key = String(requestId);
  if (jobs.has(key)) return { started: false, promise: jobs.get(key) };
  const promise = (async () => {
    try {
      const out = await task();
      return { ok: true, result: out };
    } catch (err) {
      return { ok: false, error: (err && (err.code || err.message)) || 'delivery_failed' };
    } finally {
      jobs.delete(key);
    }
  })();
  jobs.set(key, promise);
  return { started: true, promise };
}

function stats() {
  return { running: jobs.size, ids: [...jobs.keys()] };
}

module.exports = { run, isRunning, whenDone, stats };
