'use strict';

/**
 * سقف على توليد الملفات الثقيلة (Word / صور PDF) — مش على التسليم نفسه.
 *
 * التسليم والخصم بيفضلوا محميين بالترانزاكشن والقفل في قاعدة البيانات
 * (update شرطي + select ... for update)، فمفيش داعي لقفل عام عليهم.
 * اللي بيستهلك المعالج فعلاً هو بناء الـdocx ورندر صفحات الـPDF — بنسمح
 * بعدد محدود منهم في نفس الوقت والباقي يستنى في طابور، عشان 6 مدرسين
 * يسلّموا مع بعض ما يخنقوش السيرفر (الخطة المجانية على Render معالج واحد).
 *
 * الطابور في الذاكرة: السيرفر نسخة واحدة، ولو الملف اتبنى خلاص مش محتاجين
 * الطابور تاني — الحالة بتتفقد مع إعادة التشغيل وده مقبول.
 */

const LIMIT = Math.max(1, Number(process.env.RENDER_CONCURRENCY || 3));

const queue = [];          // { key, resolve }
const active = new Set();  // مفاتيح الطلبات اللي بتتولد دلوقتي
const waiting = new Set(); // مفاتيح مستنية دورها
const stats = { peakActive: 0, total: 0, waitedTotal: 0, lastWaitMs: 0 };

function stateFor(key) {
  if (key == null) return { generating: false, queued: false, active: active.size, waiting: waiting.size };
  return {
    generating: active.has(String(key)),
    queued: waiting.has(String(key)),
    active: active.size,
    waiting: waiting.size,
    limit: LIMIT,
  };
}

function snapshot() {
  return { limit: LIMIT, active: active.size, waiting: waiting.size, ...stats };
}

/**
 * ينفّذ دالة التوليد مع احترام السقف. بيرجّع نفس نتيجة الدالة.
 * لو السقف مليان، الطلب يستنى في الطابور بالترتيب (FIFO).
 */
async function enqueue(key, fn) {
  const k = key == null ? null : String(key);
  const startedAt = Date.now();
  if (active.size >= LIMIT) {
    stats.waitedTotal += 1;
    if (k) waiting.add(k);
    await new Promise((resolve) => queue.push({ key: k, resolve }));
    if (k) waiting.delete(k);
    stats.lastWaitMs = Date.now() - startedAt;
  }
  if (k) active.add(k);
  stats.total += 1;
  if (active.size > stats.peakActive) stats.peakActive = active.size;
  try {
    return await fn();
  } finally {
    if (k) active.delete(k);
    const next = queue.shift();
    if (next) next.resolve();
  }
}

module.exports = { enqueue, stateFor, snapshot, LIMIT };
