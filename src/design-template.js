'use strict';
/**
 * قالب الديزاين: نفس القالب بيحرّك الـDOCX والـPDF مع بعض.
 * الافتراضي هو الشكل المعتمد الحالي؛ وأي ديزاين مرفوع بيتحوّل لقيم هنا.
 * قواعد المسافات والأحجام في paper-style.js تفضل حاكمة ومش جزء من القالب.
 */
const STYLE = require('./paper-style');

const DEFAULT_DESIGN = {
  id: 'default',
  name: 'القالب المعتمد',
  colors: {
    primary: '#6B2D8E',      // شريط الهيدر
    accent: '#C8102E',       // عنوان الورقة
    ink: '#0C2230',
    band: '#F7EFE7',
    sections: ['#C8102E', '#1F6FB2', '#1E8449', '#B8860B'],
  },
  header: { showLogo: true, showTagline: true, nameFirst: true },
  info: { fields: ['name', 'class', 'marks'] },
  section: { style: 'bar', numbered: true },
  options: { columns: 4, letters: 'circle' },
  answers: { lines: STYLE.ANSWER_LINES },
  footer: { pageNumbers: true },
};

function normalizeDesign(input) {
  const base = JSON.parse(JSON.stringify(DEFAULT_DESIGN));
  if (!input || typeof input !== 'object') return base;
  const out = { ...base, ...input };
  out.colors = { ...base.colors, ...(input.colors || {}) };
  out.header = { ...base.header, ...(input.header || {}) };
  out.info = { ...base.info, ...(input.info || {}) };
  out.section = { ...base.section, ...(input.section || {}) };
  out.options = { ...base.options, ...(input.options || {}) };
  out.answers = { ...base.answers, ...(input.answers || {}) };
  out.footer = { ...base.footer, ...(input.footer || {}) };
  if (!Array.isArray(out.colors.sections) || !out.colors.sections.length) out.colors.sections = base.colors.sections;
  out.answers.lines = Math.max(1, Math.min(8, Number(out.answers.lines) || STYLE.ANSWER_LINES));
  return out;
}

module.exports = { DEFAULT_DESIGN, normalizeDesign };
