'use strict';

/**
 * لغة الورقة: عربي ('ar') أو إنجليزي ('en').
 *
 * الترتيب: ملاحظات المدرس في الطلب (لو حدد لغة) ← لغة الملف المرفوع
 * (source_lang المحفوظة على الطلب) ← نص الأسئلة والعنوان ← اسم المادة كآخر حل.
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

  // لغة الملف اللي المدرس رفعه (اتحسبت وقت استلام الطلب من نص الملف نفسه)
  const fromSource = request.source_lang === 'en' || request.source_lang === 'ar' ? request.source_lang : null;
  if (fromSource) return fromSource;

  const content = [
    request.source_text || '',
    request.ready_text || '',
    request.lesson_text || '',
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
    noQuestions: 'مفيش أسئلة مسجلة على الطلب ده.', exam: 'امتحان', questions: 'أسئلة',
    marksOf: (n) => `(${n} درجة)`,
  },
  en: {
    answer: 'Answer', model: 'Answer key', student: 'Student copy', end: 'End of questions',
    score: 'Score', sign: 'Examiner signature', page: 'Page', of: 'of',
    time: 'Time', marks: 'Marks', total: 'Total marks', subject: 'Subject',
    grade: 'Grade', count: 'Questions', pages: 'Pages', name: 'Name',
    klass: 'Class', seat: 'Seat No.', preparing: 'Preparing page',
    choices: 'Options', true: 'True', false: 'False',
    noQuestions: 'No questions recorded on this request.', exam: 'Exam', questions: 'Questions',
    marksOf: (n) => `(${n} mark${Number(n) === 1 ? '' : 's'})`,
  },
};
function labelsFor(lang) { return LABELS[lang] || LABELS.ar; }


// اسم المدرس في ورقة إنجليزي: بنستخدم «الاسم بالإنجليزي» من الإعدادات لو موجود،
// وإلا نقل حرفي تلقائي من العربي (مش ترجمة — مجرد كتابة الاسم بحروف لاتينية).
const AR2LAT = {
  'ا': 'a', 'أ': 'a', 'إ': 'e', 'آ': 'a', 'ب': 'b', 'ت': 't', 'ث': 'th', 'ج': 'g',
  'ح': 'h', 'خ': 'kh', 'د': 'd', 'ذ': 'z', 'ر': 'r', 'ز': 'z', 'س': 's', 'ش': 'sh',
  'ص': 's', 'ض': 'd', 'ط': 't', 'ظ': 'z', 'ع': 'a', 'غ': 'gh', 'ف': 'f', 'ق': 'q',
  'ك': 'k', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ه': 'h', 'و': 'w', 'ي': 'y', 'ى': 'a',
  'ة': 'a', 'ء': '', 'ئ': 'e', 'ؤ': 'o', 'ـ': '',
};
function latinName(name) {
  const src = String(name || '').trim();
  if (!src) return '';
  // «مستر» لقب مصري — بيطلع Mr. في الإنجليزي
  const stripped = src.replace(/^\s*(?:ال)?مستر\s+/, '');
  // أسماء شائعة بنكتبها بالطريقة المتعارف عليها بدل النقل الحرفي
  const DICT = {
    'عبد': 'Abdel', 'الرحيم': 'Rahim', 'رحيم': 'Rahim', 'طه': 'Taha', 'أحمد': 'Ahmed',
    'محمد': 'Mohamed', 'محمود': 'Mahmoud', 'مصطفى': 'Mostafa', 'علي': 'Ali',
    'حسن': 'Hassan', 'حسين': 'Hussein', 'إبراهيم': 'Ibrahim', 'يوسف': 'Youssef',
    'خالد': 'Khaled', 'عمر': 'Omar', 'سيد': 'Sayed', 'رمضان': 'Ramadan',
    'عبدالرحيم': 'Abdelrahim', 'عبدالرحمن': 'Abdelrahman', 'عبدالله': 'Abdullah',
    'فتحي': 'Fathy', 'سامي': 'Samy', 'هاني': 'Hany', 'وليد': 'Walid', 'ياسر': 'Yasser',
  };
  const mapped = stripped.split(/\s+/).filter(Boolean).map((w) => DICT[w] || w).join(' ');
  const latinOnly = /^[A-Za-z .'-]+$/.test(mapped);
  const words = mapped.split(/\s+/).filter(Boolean).map((w) => {
    if (latinOnly) return w;
    const letters = w.split('').map((ch) => (AR2LAT[ch] !== undefined ? AR2LAT[ch] : ch)).join('');
    return letters ? letters.charAt(0).toUpperCase() + letters.slice(1) : '';
  }).filter(Boolean);
  const out = words.join(' ');
  return /^\s*(?:ال)?مستر/.test(src) ? `Mr. ${out}` : out;
}


// اسم المادة في ورقة إنجليزي: قاموس للمواد الشائعة، وغير المعروف بيفضل زي ما المدرس كتبه
const SUBJECT_EN = {
  'الرياضيات': 'Mathematics', 'رياضيات': 'Mathematics', 'الرياضة': 'Mathematics', 'رياضة': 'Mathematics',
  'الفيزياء': 'Physics', 'فيزياء': 'Physics', 'الكيمياء': 'Chemistry', 'كيمياء': 'Chemistry',
  'الأحياء': 'Biology', 'أحياء': 'Biology', 'العلوم': 'Science', 'علوم': 'Science',
  'الدراسات الاجتماعية': 'Social Studies', 'دراسات اجتماعية': 'Social Studies',
  'اللغة العربية': 'Arabic', 'لغة عربية': 'Arabic', 'عربي': 'Arabic',
  'اللغة الإنجليزية': 'English', 'لغة إنجليزية': 'English', 'إنجليزي': 'English',
  'التاريخ': 'History', 'تاريخ': 'History', 'الجغرافيا': 'Geography', 'جغرافيا': 'Geography',
  'الجبر': 'Algebra', 'جبر': 'Algebra', 'الهندسة': 'Geometry', 'هندسة': 'Geometry',
  'التفاضل والتكامل': 'Calculus', 'الميكانيكا': 'Mechanics', 'الإحصاء': 'Statistics',
};
function subjectEn(name) {
  const src = String(name || '').trim();
  if (!src) return '';
  const key = src.replace(/\s+/g, ' ');
  return SUBJECT_EN[key] || SUBJECT_EN[key.replace(/^ال/, '')] || src;
}


// عنوان الورقة بلغة الورقة: «الدرس الأول» في ورقة إنجليزي = "Lesson 1".
// بنترجم الأنماط المعروفة بس (درس/وحدة/فصل/مراجعة/امتحان + الترتيب)، وأي عنوان
// مش معروف بيفضل زي ما المدرس كتبه — مفيش تخمين.
const AR_ORD = {
  'الاول': 1, 'الأول': 1, 'الثاني': 2, 'الثالث': 3, 'الرابع': 4, 'الخامس': 5,
  'السادس': 6, 'السابع': 7, 'الثامن': 8, 'التاسع': 9, 'العاشر': 10, 'الحادي عشر': 11,
  'الثاني عشر': 12,
  'الثانية': 2, 'الثالثة': 3, 'الرابعة': 4, 'الخامسة': 5, 'السادسة': 6,
  'السابعة': 7, 'الثامنة': 8, 'التاسعة': 9, 'العاشرة': 10, 'الأولى': 1, 'الاولي': 1,
};
const AR_NUM = { '١': 1, '٢': 2, '٣': 3, '٤': 4, '٥': 5, '٦': 6, '٧': 7, '٨': 8, '٩': 9, '١٠': 10 };
const TITLE_WORDS = {
  'الدرس': 'Lesson', 'درس': 'Lesson', 'الوحدة': 'Unit', 'وحدة': 'Unit',
  'الفصل': 'Chapter', 'فصل': 'Chapter', 'مراجعة': 'Review', 'المراجعة': 'Review',
  'امتحان': 'Exam', 'الامتحان': 'Exam', 'تدريبات': 'Exercises', 'التدريبات': 'Exercises',
  'اختبار': 'Test', 'الاختبار': 'Test', 'ملخص': 'Summary', 'الملخص': 'Summary',
};
function titleForLang(title, lang) {
  const src = String(title || '').trim();
  if (lang !== 'en' || !src) return src;
  const words = src.split(/\s+/);
  const out = [];
  let matched = false;
  words.forEach((w) => {
    const key = w.replace(/[«»"]/g, '');
    if (TITLE_WORDS[key]) { out.push(TITLE_WORDS[key]); matched = true; return; }
    if (AR_ORD[key]) { out.push(String(AR_ORD[key])); matched = true; return; }
    if (AR_NUM[key]) { out.push(String(AR_NUM[key])); matched = true; return; }
    if (/^[0-9]+$/.test(key)) { out.push(key); return; }
    out.push(w);
  });
  const res = out.join(' ').trim();
  // لو فيه كلمات عربية لسه، منرجّعش نص مختلط — بنسيب العنوان الأصلي
  return matched && !/[\u0600-\u06FF]/.test(res) ? res : src;
}

module.exports = { latinName, subjectEn, titleForLang, detectSheetLang, lettersFor, labelsFor, scriptCounts, langFromNotes, langOfSourceText: (t) => { const c = scriptCounts(t); if (!c.ar && !c.lat) return null; return c.ar >= c.lat ? 'ar' : 'en'; } };
