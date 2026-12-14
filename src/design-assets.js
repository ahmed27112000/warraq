'use strict';
/**
 * صور الدواير (شعار الهيدر + أرقام الأقسام) للـDOCX.
 * Word ماعندوش دواير، فبنرسمها PDF صغير بمكتبة pdfkit (بتشكّل العربي صح)
 * وبعدين نحوّله PNG بـpdf-to-img — نفس المكتبة اللي المستخدمة في قراءة صفحات الـPDF،
 * يعني مفيش أي اعتماد جديد ولا خدمة مدفوعة.
 */
const fs = require('node:fs');
const path = require('node:path');
const PDFDocument = require('pdfkit');

const FONT_BOLD = path.join(__dirname, '..', 'public', 'assets', 'fonts', 'IBMPlexSansArabic-Bold.ttf');
const FONT_LATIN = path.join(__dirname, '..', 'public', 'assets', 'fonts', 'DejaVuSans-Bold.ttf');
const cache = new Map();

function onePagePdf({ color, glyph, size = 120, bg = '#FFFFFF' }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: [size, size], margin: 0 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const isArabic = /[\u0600-\u06FF]/.test(glyph);
    try {
      doc.registerFont('g', isArabic ? FONT_BOLD : FONT_LATIN);
    } catch {
      doc.registerFont('g', 'Helvetica-Bold');
    }
    doc.rect(0, 0, size, size).fill(bg);
    doc.circle(size / 2, size / 2, size / 2).fill(color);
    doc.font('g').fontSize(size * 0.52).fillColor('#FFFFFF');
    const w = doc.widthOfString(glyph, { lineBreak: false });
    const h = doc.heightOfString(glyph, { lineBreak: false });
    doc.text(glyph, (size - w) / 2, (size - h) / 2 + (isArabic ? size * 0.02 : 0), { lineBreak: false });
    doc.end();
  });
}

/** PNG مربّع فيه دايرة ملوّنة وحرف/رقم أبيض في النص. */
async function badgePng({ color = '#E0A526', glyph = '1', px = 240, bg = '#FFFFFF' }) {
  const key = `${String(color).toUpperCase()}-${glyph}-${px}-${bg}`;
  if (cache.has(key)) return cache.get(key);
  const promise = (async () => {
    const buf = await onePagePdf({ color, glyph, size: 120, bg });
    // eslint-disable-next-line global-require
    const { pdf } = require('pdf-to-img');
    const doc = await pdf(buf, { scale: px / 120 });
    for await (const page of doc) {
      return Buffer.from(page);
    }
    throw new Error('badge render produced no page');
  })();
  cache.set(key, promise);
  try {
    return await promise;
  } catch (err) {
    cache.delete(key);
    throw err;
  }
}

/** يولّد كل الدواير اللي الورقة محتاجاها قبل البناء (البناء نفسه متزامن). */
async function prepareBadges(design, { numbers = [], letter = '' } = {}) {
  const out = { numbers: new Map(), letter: null };
  const jobs = [];
  numbers.forEach((n) => {
    jobs.push(badgePng({ color: design.colors.primary, glyph: String(n), px: 240 })
      .then((buf) => out.numbers.set(String(n), buf))
      .catch(() => {}));
  });
  if (letter) {
    jobs.push(badgePng({ color: design.header.badgeColor || design.colors.gold, glyph: letter, px: 240, bg: design.colors.primary })
      .then((buf) => { out.letter = buf; })
      .catch(() => {}));
  }
  await Promise.all(jobs);
  return out;
}

module.exports = { badgePng, prepareBadges, FONT_DIR: path.dirname(FONT_BOLD) };
