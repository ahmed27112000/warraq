'use strict';
/**
 * أقسام ورقة الأسئلة.
 *
 * القسم بيتحدد بنوع السؤال نفسه (اسمه) مش بنوع الإجابة بس: «علل» قسم لوحده،
 * «أكمل» قسم لوحده، «ما النتائج» قسم لوحده… إلخ. نوع الإجابة (اختيارات/صح-خطأ/
 * نص) بيحدد شكل السؤال جوه القسم بس.
 *
 * السبب: كان التجميع على نوع الإجابة، فأي نوع إجابته اتسجلت غلط (مثلاً «علل»
 * اتسجل اختيارات) كان بيتحط جوه قسم «اختر الإجابة الصحيحة» مع أسئلة MCQ.
 */

/** تنظيف نص السؤال من كيانات HTML اللي بتيجي من المعاينة (&nbsp; وغيرها). */
function cleanText(text) {
  return String(text == null ? '' : text)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const AR_ORD = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس',
  'السابع', 'الثامن', 'التاسع', 'العاشر', 'الحادي عشر', 'الثاني عشر'];

/** شكل السؤال: اختيارات / صح-خطأ / نص — من محتواه الفعلي. */
function kindOf(question = {}) {
  const options = Array.isArray(question.options) ? question.options : [];
  if (options.some((o) => String(o == null ? '' : o).trim())) return 'options';
  if (question.answer_kind === 'truefalse') return 'truefalse';
  return 'text';
}

/** مفتاح القسم: اسم نوع السؤال، وبالنوع المختصر لو الاسم ناقص. */
function sectionKey(question = {}) {
  const name = String(question.type_name || '').trim();
  return name ? `type:${name}` : `kind:${kindOf(question)}`;
}

/** هل السؤالين في نفس القسم؟ */
function sameSection(a, b) {
  return sectionKey(a) === sectionKey(b);
}

/** عنوان القسم: النوع بيظهر باسمه في الورقة العربية. */
function sectionTitle(kind, index, typeName, isRtl = true) {
  const n = index + 1;
  const name = String(typeName || '').trim();
  if (isRtl) {
    const ord = AR_ORD[index] || String(n);
    if (kind === 'options') return `السؤال ${ord}: اختر الإجابة الصحيحة فيما يأتي:`;
    if (kind === 'truefalse') return `السؤال ${ord}: ضع علامة (صح) أو (خطأ):`;
    if (name) return `السؤال ${ord}: ${name}:`;
    return `السؤال ${ord}: أجب عن الأسئلة الآتية:`;
  }
  if (kind === 'options') return `Question ${n}: Choose the correct answer:`;
  if (kind === 'truefalse') return `Question ${n}: Put a tick (✓) or a cross (✗):`;
  return `Question ${n}: Answer the following:`;
}

/** تقسيم الأسئلة لأقسام متتابعة: كل نوع سؤال في قسمه. */
function groupQuestions(questions = []) {
  const groups = [];
  questions.forEach((q) => {
    const key = sectionKey(q);
    const kind = kindOf(q);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(q);
    else groups.push({ key, kind, typeName: String(q.type_name || '').trim(), items: [q] });
  });
  return groups;
}

module.exports = {
  cleanText, AR_ORD, kindOf, sectionKey, sameSection, sectionTitle, groupQuestions };
