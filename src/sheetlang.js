'use strict';

/**
 * لغة الورقة: عربي ('ar') أو إنجليزي ('en').
 *
 * الترتيب: ملاحظات المدرس في الطلب (لو حدد لغة) ← نص الأسئلة والعنوان
 * (الغالب في المحتوى الفعلي) ← اسم المادة كآخر حل.
 * مش بنعتمد على اسم المادة نفسه: رياضة مرفوعة إنجليزي تطلع ورقة إنجليزي.
 */

const AR_RE = /[\u0600-\u06FF]/g;
const LAT_RE = /[A-Za-z]/g;

function scriptCounts(text) {
  const t = String(text || '');
  return { ar: (t.match(AR_RE) || []).length, lat: (t.match(LAT_RE) || []).length };
}

function langFromNotes(notes) {
  const t = String(notes || '');
  if (!t) return null;
  if (/english|إنجليزي|انجليزي|انجلش|بالإنجليزي/i.test(t)) return 'en';
  if (/عربي|عربية|arabic|بالعربي/i.test(t)) return 'ar';
  return null;
}

function detectSheetLang({ request = {}, questions = [], brand = {} } = {}) {
  const fromNotes = langFromNotes(request.notes);
  if (fromNotes) return fromNotes;

  const content = [
    request.title || '',
    ...(questions || []).map((q) => [
      q.text || '',
      Array.isArray(q.options) ? q.options.join(' ') : '',
      q.model_answer || '',
    ].join(' ')),
  ].join(' ');
  const c = scriptCounts(content);
  if (c.ar || c.lat) return c.ar >= c.lat ? 'ar' : 'en';

  const s = scriptCounts(brand.subject || request.subject_name || '');
  if (s.ar || s.lat) return s.ar >= s.lat ? 'ar' : 'en';
  return 'ar';
}

const LETTERS = { ar: ['أ', 'ب', 'ج', 'د', 'هـ', 'و'], en: ['A', 'B', 'C', 'D', 'E', 'F'] };
function lettersFor(lang) { return LETTERS[lang] || LETTERS.ar; }

const LABELS = {
  ar: {
    answer: 'الإجابة', model: 'نموذج الإجابة', student: 'نسخة الطالب', end: 'انتهت الأسئلة',
    score: 'الدرجة النهائية', sign: 'توقيع المصحح', page: 'صفحة', of: 'من',
    time: 'الزمن', marks: 'الدرجة', total: 'الدرجة الكلية', subject: 'المادة',
    grade: 'الصف', count: 'عدد الأسئلة', pages: 'عدد الصفحات', name: 'الاسم',
    klass: 'الفصل', seat: 'رقم الجلوس', preparing: 'جاري تجهيز صفحة',
    choices: 'الاختيارات', true: 'صح', false: 'خطأ',
    marksOf: (n) => `(${n} درجة)`,
  },
  en: {
    answer: 'Answer', model: 'Answer key', student: 'Student copy', end: 'End of questions',
    score: 'Score', sign: 'Examiner signature', page: 'Page', of: 'of',
    time: 'Time', marks: 'Marks', total: 'Total marks', subject: 'Subject',
    grade: 'Grade', count: 'Questions', pages: 'Pages', name: 'Name',
    klass: 'Class', seat: 'Seat No.', preparing: 'Preparing page',
    choices: 'Options', true: 'True', false: 'False',
    marksOf: (n) => `(${n} mark${Number(n) === 1 ? '' : 's'})`,
  },
};
function labelsFor(lang) { return LABELS[lang] || LABELS.ar; }

module.exports = { detectSheetLang, lettersFor, labelsFor, scriptCounts, langFromNotes };
