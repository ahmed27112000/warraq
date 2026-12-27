'use strict';
/**
 * قالب الديزاين: نفس القالب بيحرّك الـDOCX والـPDF مع بعض.
 * الافتراضي هو الشكل المعتمد الحالي؛ وأي ديزاين مرفوع بيتحوّل لقيم هنا.
 * قواعد المسافات والأحجام في paper-style.js تفضل حاكمة ومش جزء من القالب.
 *
 * كل المقاسات بالمليمتر (mm) — الاتنين بيقروا نفس الأرقام، فمفيش نسختين.
 */
const STYLE = require('./paper-style');

const DEFAULT_DESIGN = {
  id: 'default',
  name: 'القالب المعتمد',
  colors: {
    primary: '#2E5F8A',      // شريط الهيدر — أزرق هادي
    accent: '#2E5F8A',       // عنوان الورقة
    gold: '#2E5F8A',         // شريط تحت الهيدر
    ink: '#0C2230',
    band: '#EDF2F6',
    border: '#C9D3DC',
    muted: '#7A8B96',
    sections: ['#2E5F8A', '#6B7C8D'],
  },
  header: {
    style: 'band',           // band = شريط ملوّن بعرض الصفحة
    // هيدر صغير: نص الارتفاع (١٩مم بدل ٣٨) — بيكسب ~٥٠ نقطة في الصفحة لصالح الأسئلة
    heightMm: 19,
    stripeMm: 1.6,
    badgeMm: 11,             // دايرة الشعار
    badgeColor: '#6B7C8D',
    badgeText: '',           // حرف جوه الدايرة (فاضي = أول حرف من الاسم)
    namePt: 10,
    subPt: 6,
    showTagline: true,
    align: 'start',          // start = ناحية بداية السطر (شمال في العربي)
  },
  title: {
    box: true,               // برواز حوالين بلوك العنوان
    borderMm: 0.7,
    sizePt: 16,
    subPt: 10,
    paddingMm: 4,
  },
  info: {
    style: 'boxes',          // boxes = 3 صناديق منفصلة
    heightMm: 8,
    gapMm: 4,
    sizePt: 11,
    fill: '#F3F6F9',
    border: '#D3DDE5',
    fields: ['name', 'class', 'marks'],
  },
  section: {
    style: 'circle',         // circle = دايرة رقم + عنوان + خط ذهبي تحته
    circleMm: 8,
    sizePt: 13,
    underline: true,
    gapMm: 1.2,
  },
  question: { style: 'plain', sizePt: 13, gapMm: 0.6 },
  options: {
    columns: 4,              // الأربع اختيارات في سطر واحد — مش ٢×٢
    boxed: false,            // من غير إطار حوالين كل اختيار — الأعمدة تبان كسطر واحد
    borderMm: 0.4,
    heightMm: 4.6,
    gapMm: 1.4,
    sizePt: 12,
  },
  answers: { lines: 2, box: false, borderMm: 0.4, gapMm: 2.5 },
  footer: { style: 'line', pageNumbers: true, sizePt: 9 },
};

/** ديزاين «مدرسة النيل الخاصة» — متقاس من الصورة اللي أحمد رفعها. */
const NILE_DESIGN = {
  id: 'nile',
  name: 'مدرسة النيل الخاصة',
  colors: {
    primary: '#0B5D57',
    accent: '#0B5D57',
    gold: '#E0A526',
    ink: '#12242E',
    band: '#F4F8F8',
    border: '#CFD8DD',
    muted: '#7A8B96',
    sections: ['#0B5D57', '#0B5D57', '#0B5D57', '#0B5D57'],
  },
  header: {
    style: 'band',
    heightMm: 37.5,
    stripeMm: 2.8,
    badgeMm: 22,
    badgeColor: '#E0A526',
    badgeText: 'م',
    namePt: 20,
    subPt: 10,
    showTagline: true,
    align: 'start',
  },
  title: { box: true, borderMm: 0.7, sizePt: 17, subPt: 10, paddingMm: 4.5 },
  info: {
    style: 'boxes',
    heightMm: 9,
    gapMm: 4,
    sizePt: 11,
    fill: '#F4F8F8',
    border: '#D8E2E1',
    fields: ['name', 'class', 'marks'],
  },
  section: { style: 'circle', circleMm: 10, sizePt: 13, underline: true, gapMm: 2.5 },
  question: { style: 'plain', sizePt: 14, gapMm: 1.5 },
  options: { columns: 2, boxed: true, borderMm: 0.4, heightMm: 9, gapMm: 3, sizePt: 14 },
  answers: { lines: 4, box: true, borderMm: 0.4, gapMm: 4 },
  footer: { style: 'line', pageNumbers: true, sizePt: 9 },
};

function normalizeDesign(input) {
  const base = JSON.parse(JSON.stringify(DEFAULT_DESIGN));
  // العمود ممكن يرجع نص JSON لو نوعه text مش jsonb — بنفكّه الأول
  let src = input;
  if (typeof src === 'string') {
    try { src = JSON.parse(src); } catch { src = null; }
  }
  if (!src || typeof src !== 'object') return base;
  input = src;
  const out = { ...base, ...input };
  ['colors', 'header', 'title', 'info', 'section', 'question', 'options', 'answers', 'footer'].forEach((k) => {
    out[k] = { ...base[k], ...(input[k] || {}) };
  });
  if (!Array.isArray(out.colors.sections) || !out.colors.sections.length) out.colors.sections = base.colors.sections;
  out.answers.lines = Math.max(1, Math.min(8, Number(out.answers.lines) || STYLE.ANSWER_LINES));
  out.options.columns = Math.max(1, Math.min(4, Number(out.options.columns) || 2));
  return out;
}

/** هل القالب ده هو المعتمد القديم؟ (ساعتها بنمشي على المسار القديم بالحرف) */
function isDefaultDesign(design) {
  return !design || design.id === 'default';
}

module.exports = { DEFAULT_DESIGN, NILE_DESIGN, normalizeDesign, isDefaultDesign };
