'use strict';

/**
 * استخراج نص الملفات المرفوعة (PDF / Word) عشان نحدد لغة الورقة من المصدر نفسه
 * وكمان ننسخ الأسئلة الجاهزة بالحرف.
 *
 * مفيش أي خدمة مدفوعة: pdf-parse (مجاني) للـPDF، وقارئ zip الصغير بتاعنا للـdocx.
 * الصور والـdoc القديم: بنحاول بسرعة، ولو فشلنا بنرجّع ok:false عشان المسار
 * اللي فوق يعرف إن اللغة تقديرية.
 */

const path = require('node:path');
const { readZip } = require('./zipmini');

const AR_RE = /[\u0600-\u06FF]/g;
const LAT_RE = /[A-Za-z]/g;

function scriptCounts(text) {
  const t = String(text || '');
  return { ar: (t.match(AR_RE) || []).length, lat: (t.match(LAT_RE) || []).length };
}

/** لغة نص مستخرج: عربي/إنجليزي/مختلط/غير معروف. */
function langOfText(text) {
  const c = scriptCounts(text);
  const total = c.ar + c.lat;
  if (total < 20) return { lang: null, mixed: false, counts: c };
  const arShare = c.ar / total;
  if (arShare >= 0.65) return { lang: 'ar', mixed: false, counts: c };
  if (arShare <= 0.35) return { lang: 'en', mixed: false, counts: c };
  return { lang: arShare >= 0.5 ? 'ar' : 'en', mixed: true, counts: c };
}


// ---------------------------------------------------------------------------
// ترتيب النص العربي الخارج من PDF
// مكتبة pdf-parse بترجّع العربي بترتيب الشاشة (visual) — يعني الحروف والكلمات
// مقلوبة، وده اللي كان بيخلي النص المخزّن غير مقروء. الدالة دي بتحوّله لترتيب
// منطقي (logical): بتعكس السطر، وبترجّع الأرقام والكلمات اللاتينية لترتيبها،
// وبتعدّل الأقواس المعكوسة.
// ---------------------------------------------------------------------------
const AR_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const MIRROR = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<' };
const ASCII_RUN_RE = /[A-Za-z0-9.,:;%+\-/=@_&*#"'!?\\|~^$<>]/;

function visualToLogicalLine(line) {
  if (!AR_CHAR_RE.test(line)) return line;
  const chars = Array.from(line).reverse();
  for (let i = 0; i < chars.length; i += 1) {
    if (MIRROR[chars[i]]) chars[i] = MIRROR[chars[i]];
  }
  let out = '';
  let i = 0;
  while (i < chars.length) {
    if (ASCII_RUN_RE.test(chars[i])) {
      let j = i;
      while (j < chars.length && ASCII_RUN_RE.test(chars[j])) j += 1;
      out += chars.slice(i, j).reverse().join('');
      i = j;
    } else {
      out += chars[i];
      i += 1;
    }
  }
  return out;
}

/** نص PDF بترتيب منطقي مقروء (سطر سطر). */
function visualToLogical(text) {
  return String(text || '').split('\n').map(visualToLogicalLine).join('\n');
}


// ---------------------------------------------------------------------------
// كشف اتجاه نص الـPDF: بعض الملفات بتطلع من pdf-parse بترتيب منطقي سليم،
// وبعضها (ملفات قديمة/بدون خريطة يونيكود) بيطلع بترتيب بصري مقلوب. قبل كده
// كنا بنعكس كل حاجة → النص السليم كان بيتخرب (عيب #5: محتوى المدرس يطلع مقلوب).
// بنقيس أي النسختين أقرب لعربي سليم ونمشي عليها.
// ---------------------------------------------------------------------------
const COMMON_AR = new Set([
  'من', 'في', 'على', 'إلى', 'عن', 'أن', 'إن', 'هذا', 'هذه', 'التي', 'الذي', 'كان', 'مع', 'ما', 'لا',
  'هو', 'هي', 'بين', 'بعد', 'قبل', 'كل', 'عند', 'حتى', 'أو', 'ثم', 'قد', 'كما', 'لكن', 'بها', 'به',
  'له', 'لها', 'يوم', 'عام', 'مصر', 'درس', 'سؤال', 'اختر', 'أكمل', 'الدرجة', 'الاسم', 'الفصل',
  'الطلاب', 'مستر', 'الدراسات', 'العلوم', 'التاريخ', 'اللغة', 'العربية', 'الصف', 'المادة',
]);

/** درجة «عربي سليم» لنص: كلمات شائعة + بادئة ال + طول معقول للكلمة. */
function arabicScore(text) {
  const tokens = String(text || '').split(/[^\u0600-\u06FF]+/).filter(Boolean);
  if (!tokens.length) return 0;
  let sum = 0;
  tokens.forEach((t) => {
    if (COMMON_AR.has(t)) sum += 3;
    else if (t.startsWith('ال') && t.length > 3) sum += 2;
    else if (t.length >= 2 && t.length <= 9) sum += 0.3;
    if (t.length > 14) sum -= 1.5;
  });
  return sum / tokens.length;
}

/** نص PDF بترتيب منطقي: بنعكسه بس لو ده اللي بيخليه عربي سليم. */
function normalizePdfText(text) {
  const raw = String(text || '');
  if (!AR_CHAR_RE.test(raw)) return raw;
  const flipped = visualToLogical(raw);
  return arabicScore(flipped) > arabicScore(raw) ? flipped : raw;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function xmlToText(xml) {
  return String(xml)
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, e) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : '';
      }
      return ENTITIES[e] != null ? ENTITIES[e] : m;
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function docxText(buffer) {
  const entries = readZip(buffer);
  const doc = entries.find((e) => e.name === 'word/document.xml');
  if (!doc) throw new Error('docx: document.xml مش موجود');
  return xmlToText(doc.data.toString('utf8'));
}

function docText(buffer) {
  // .doc قديم: مفيش بارسر مجاني موثوق — بنلمّ السلاسل النصية بس (تقديري).
  const chunks = [];
  const buf = Buffer.from(buffer);
  for (let i = 0; i + 1 < buf.length; i += 2) {
    const code = buf.readUInt16LE(i);
    if (code >= 0x20 && code < 0xd800) chunks.push(String.fromCharCode(code));
    else if (code >= 0x0600 && code <= 0x06ff) chunks.push(String.fromCharCode(code));
  }
  const utf16 = chunks.join('').replace(/\s{2,}/g, ' ');
  if (scriptCounts(utf16).ar + scriptCounts(utf16).lat >= 20) return utf16;
  return buf.toString('latin1').replace(/[^\x20-\x7e\u0600-\u06ff\s]+/g, ' ').trim();
}

async function pdfText(buffer) {
  // pdf-parse بيتنادى هنا جوه الدالة عشان ما يتقلش وقت تشغيل السيرفر لو مش مستخدم
  // eslint-disable-next-line global-require
  const pdfParse = require('pdf-parse');
  const out = await pdfParse(buffer);
  return String(out.text || '');
}

/** يرجّع { ok, text, kind, lang, mixed, counts, reason } */
async function extractText(buffer, mime, name = '') {
  const m = String(mime || '');
  const ext = path.extname(String(name || '')).toLowerCase();
  const kind = m.includes('pdf') || ext === '.pdf' ? 'pdf'
    : (m.includes('wordprocessingml') || ext === '.docx') ? 'docx'
      : (m === 'application/msword' || ext === '.doc') ? 'doc' : 'other';

  try {
    let text = '';
    if (kind === 'pdf') text = normalizePdfText(await pdfText(buffer));
    else if (kind === 'docx') text = docxText(buffer);
    else if (kind === 'doc') text = docText(buffer);
    else return { ok: false, text: '', kind, lang: null, mixed: false, counts: { ar: 0, lat: 0 }, reason: 'unsupported_type' };

    text = String(text || '').replace(/\u0000/g, '').trim();
    const info = langOfText(text);
    if (!info.lang) {
      return { ok: false, text, kind, lang: null, mixed: false, counts: info.counts, reason: 'no_text' };
    }
    return { ok: true, text, kind, lang: info.lang, mixed: info.mixed, counts: info.counts, reason: 'ok' };
  } catch (err) {
    return { ok: false, text: '', kind, lang: null, mixed: false, counts: { ar: 0, lat: 0 }, reason: `error:${err.message}` };
  }
}

/** لغة مجموعة ملفات: الأغلبية على عدد الحروف، والمختلط بيتسجّل. */
async function extractBundleLang(files = []) {
  let ar = 0;
  let lat = 0;
  let okCount = 0;
  const texts = [];
  const details = [];
  for (const f of files) {
    // eslint-disable-next-line no-await-in-loop
    const r = await extractText(f.buffer, f.mime, f.originalname || f.name);
    details.push({ name: f.originalname || f.name || '', kind: r.kind, ok: r.ok, lang: r.lang, reason: r.reason });
    if (r.ok) {
      okCount += 1;
      ar += r.counts.ar;
      lat += r.counts.lat;
      texts.push(r.text);
    }
  }
  const total = ar + lat;
  let lang = null;
  let mixed = false;
  if (okCount && total >= 20) {
    const share = ar / total;
    mixed = share > 0.35 && share < 0.65;
    lang = share >= 0.5 ? 'ar' : 'en';
  }
  return { lang, mixed, ok: okCount > 0, okCount, files: details, text: texts.join('\n\n').slice(0, 200000), counts: { ar, lat } };
}

module.exports = { extractText, extractBundleLang, langOfText, scriptCounts, docxText, xmlToText, visualToLogical, normalizePdfText };
