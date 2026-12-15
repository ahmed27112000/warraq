'use strict';
/**
 * أرقام القالب الافتراضي (البراندد) — مصدر واحد للـPDF والـDOCX.
 * أي تعديل هنا لازم يظهر في المولّدين بنفس الشكل، عشان الوورد يطلع زي الـPDF بالظبط.
 * كل الأطوال بالمليمتر، والمقاسات بالنقط (pt).
 */
const { measureMm } = require('./measure');

module.exports = {
  CARD_PAD_MM: 1.2,      // حشو كارت السؤال من كل ناحية
  Q_PT: 14,              // مقاس نص السؤال
  OPT_PT: 12,            // مقاس نص الاختيار
  NUM_PT: 11,            // رقم السؤال/القسم جوه المربع
  Q_AFTER_MM: 1.4,       // بعد نص السؤال جوه الكارت
  OPT_TOP_MM: 2.0,       // المسافة بين نص السؤال وأول صف اختيارات
  OPT_ROW_MM: 3.4,       // ارتفاع صف الاختيارات
  CARD_GAP_MM: 0.6,      // المسافة بين كارت والتاني
  SEC_BAR_MM: 5.0,       // ارتفاع شريط القسم
  SEC_TEXT_MM: 4.2,      // ارتفاع سطر نص شريط القسم
  SEC_GAP_MM: 0.6,       // المسافة بعد شريط القسم
  SEC_LEAD_MM: 6.0,      // مساحة قبل شريط قسم جديد (زي توزيع الفراغ في الـPDF)
  FIRST_HEAD_MM: 4.2,   // المسافة بين صف البيانات وأول شريط قسم — نفس مسافة الـPDF المقيسة (كانت ١١.٨ فالورد كان بيسيب فراغ ميت)
  HEADER_MM: 21.6,        // بلوك العنوان + بوكس البيانات في الورد (مقاس من رندر حقيقي)   // من بوكس البيانات لأول شريط قسم
  ANS_LINE_MM: 3.3,      // سطر إجابة واحد
  ANS_LINES: 2,          // عدد سطور الإجابة في السؤال المقالي
  ANS_BLOCK_MM: 6.6,     // إجمالي مساحة سطور الإجابة
  LINE_FACTOR: 1.2,      // نسبة ارتفاع السطر للخط (زي pdfkit)
  USABLE_MM: 210,        // ارتفاع المحتوى المتاح في الصفحة (بعد الهيدر والفوتر)
  WORD_SAFETY_MM: 13,    // هامش أمان: الورد بيطلع أطول من الـPDF بـ~4%
};

// شعار المدرس: لو الشعار مجرد لافتة فاضية ("الطالب" / "الطالبة") مش بنطبعه
const TAG_LABEL = /^الطالب(ة)?\s*:?\s*$/;
function cleanTagline(t) {
  const v = String(t || '').trim();
  return TAG_LABEL.test(v) ? '' : v;
}
module.exports.cleanTagline = cleanTagline;

/**
 * السطر التاني في هيدر الديزاين — مصدر واحد للـPDF والورد.
 * لو المدرس معندوش سلوجان حقيقي (أو سلوجانه «الطالب» الافتراضي) بنعرض المادة،
 * ولو مفيش مادة كمان بنخفي السطر خالص. قبل كده الـPDF كان بيطبع السلوجان الخام
 * والورد بينضّفه، فالسطر كان بيختلف نصًا بين الملفين.
 */
function designHeaderSub(brand) {
  const b = brand || {};
  const H = (b.design && b.design.header) || {};
  const tag = cleanTagline(b.tagline);
  const subject = b.subject ? String(b.subject).trim() : '';
  if (H.showTagline !== false && tag) return tag;
  return subject;
}
module.exports.designHeaderSub = designHeaderSub;

/** مقاس خط الاختيارات: بيصغر لحد ٨pt عشان كل اختيار يدخل سطر واحد في عموده. */
function optionFontPt(options, cols, usableMm = 182) {
  const opts = Array.isArray(options) ? options : [];
  if (!opts.length) return 12;
  const cellMm = usableMm / Math.max(1, cols) - 10;
  const widest = (pt) => opts.reduce((m, o) => Math.max(m, measureMm(String(o || ''), { font: 'cairo-r', size: pt })), 0);
  let pt = 12;
  while (pt > 10 && widest(pt) > cellMm) pt -= 0.5;
  return Math.max(10, Math.round(pt * 2) / 2);
}
module.exports.optionFontPt = optionFontPt;
/**
 * باليتة القالب الأساسي — مصدر واحد للـPDF والورد.
 * قبل كده كان لكل مسار جدول ألوان خاص، فالأشرطة وخلفية الكارت والفوتر كانوا
 * مختلفين بين الملفين. أي لون جديد يتضاف هنا بس.
 */
const PALETTE = {
  purple: '#6B2D8E',
  yellow: '#F2B233',
  red: '#C8102E',
  blue: '#1F6FB2',
  green: '#1E8449',
  gold: '#B8860B',
  // لونين بس: أحمر للاختيار من متعدد وبنفسجي لصح/خطأ — اللون بقى له معنى مش زينة
  sections: ['#C8102E', '#6B2D8E'],
  card: '#FBEDE8',
  info: '#F4EFF8',
  infoBorder: '#B9A7CB',
  ink: '#111111',
  muted: '#9A93A8',
};
/** لون شريط السؤال حسب نوعه: أحمر للاختيار من متعدد، بنفسجي لصح/خطأ والمقالي. */
function sectionColor(kind) {
  return kind === 'truefalse' ? PALETTE.purple : PALETTE.red;
}
module.exports.PALETTE = PALETTE;
module.exports.sectionColor = sectionColor;

