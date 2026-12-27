'use strict';
/**
 * قياس عرض النص بنفس خطوط الورقة — بيستخدمه الـDOCX والـPDF عشان
 * الخط الذهبي تحت عنوان القسم يطلع بنفس العرض في الاتنين بالظبط.
 * pdfkit بيقيس بالمليمتر/البوينت بنفس محرّك الرسم، فالأرقام واحدة.
 */
const path = require('node:path');
const PDFDocument = require('pdfkit');

const FONT_DIR = path.join(__dirname, '..', 'public', 'assets', 'fonts');
const FILES = {
  'cairo-r': 'Cairo-Regular.ttf',
  'cairo-b': 'Cairo-Bold.ttf',
  'plex-r': 'IBMPlexSansArabic-Regular.ttf',
  'plex-b': 'IBMPlexSansArabic-Bold.ttf',
  'amiri-r': 'Amiri-Regular-sub.ttf',
  'amiri-b': 'Amiri-Bold-sub.ttf',
};

let doc = null;
const cache = new Map();

function ensure() {
  if (doc) return doc;
  doc = new PDFDocument({ size: 'A4' });
  Object.entries(FILES).forEach(([key, file]) => doc.registerFont(key, path.join(FONT_DIR, file)));
  return doc;
}

/** عرض النص بالبوينت (1pt = 1/72 بوصة = 0.3528 مم) */
function measurePt(text, { font = 'cairo-b', size = 13 } = {}) {
  const key = `${font}|${size}|${text}`;
  if (cache.has(key)) return cache.get(key);
  const d = ensure();
  d.font(font).fontSize(size);
  const w = d.widthOfString(String(text || ''));
  cache.set(key, w);
  return w;
}

function measureMm(text, opts) {
  return measurePt(text, opts) * 0.352778;
}

module.exports = { measurePt, measureMm };
