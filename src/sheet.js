/**
 * تصميم «كلاسيكي مصري» — ورقة امتحان رسمية على مقاس A4.
 * الهيدر: سلوجان المدرس + مكان رسمة المادة (بيتحدد من برّه) + «نموذج الإجابة».
 */
const fs = require('fs');
const path = require('path');
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  WidthType, AlignmentType, BorderStyle, ShadingType, VerticalAlign,
  Header, Footer, PageNumber, TabStopType, TabStopPosition, ImageRun, UnderlineType,
} = require('docx');

// الخطوط بتتحدد لكل بناء؛ الافتراضي خط متاح على ويندوز وأوفيس عشان ما يتستبدلش
let AR_FONT = 'IBM Plex Sans Arabic';
let LAT_FONT = 'IBM Plex Sans Arabic';
const SHEET_FONTS = ['Cairo', 'IBM Plex Sans Arabic', 'Arial'];
function setFonts(name) {
  if (name) { AR_FONT = name; LAT_FONT = name; }
}

// رسمة المادة في الهيدر (PNG جاهزة من الـSVG — Word مش بيقرا SVG)
const ART_DIR = path.join(__dirname, '..', 'public', 'assets', 'subjects');
const ART_RULES = [
  [/رياض|حساب|جبر|هندسة|تفاضل|تكامل|إحصاء|math/i, 'math'],
  [/اجتماع|تاريخ|جغراف|دراسات/i, 'social'],
  [/كيمياء|chemistry/i, 'chemistry'],
  [/فيزياء|physics/i, 'physics'],
  [/علوم|science/i, 'science'],
  [/عرب|نحو|بلاغ|أدب|arabic/i, 'arabic'],
  [/انجليز|إنجليز|english/i, 'english'],
];

function artworkFor(subject) {
  const text = String(subject || '').trim();
  let name = 'general';
  for (const [re, key] of ART_RULES) { if (re.test(text)) { name = key; break; } }
  const file = path.join(ART_DIR, `${name}.png`);
  try {
    if (!fs.existsSync(file)) return null;
    return fs.readFileSync(file);
  } catch (_) {
    return null;
  }
}
const NAVY = '12243A';
const INK = '1B2A38';
const MUTED = '5C6B7A';
const GREEN = '1A7F4B';
const LINE = 'C9D3DD';

const { mathElement, mathSegments, Math: OmmlMath, setDigits } = require('./mathomml');
const { toDigits } = require('./digits');
let DL = null; // لغة أرقام الورقة الحالية
const { postProcess } = require('./docxpost');
const { forceLtrDocx } = require('./docxltr');

const RTL_CHAR = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LTR_CHAR = /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF\u0370-\u03FF0-9\u0660-\u0669\u06F0-\u06F9\u2212\u00b1\u00d7\u00f7\u221a\u222b\u2211\u220f\u221e\u03c0\u2260\u2264\u2265\u2248\u00b2\u00b3\u00b9\u2070-\u209f]/;

// فاصل محايد (· | —) ما ينفعش يقع جوه جزيرة LTR — وإلا بيطلع في المكان الغلط
const SEP_CHAR = /[\u00B7\u2022|\u2014\u2013]/;

// حروف صغيرة/كبيرة Unicode → sup/sub حقيقي في Word (نفس الحجم والارتفاع)
const SUP_MAP = {
  '\u2070': '0', '\u00B9': '1', '\u00B2': '2', '\u00B3': '3', '\u2074': '4',
  '\u2075': '5', '\u2076': '6', '\u2077': '7', '\u2078': '8', '\u2079': '9',
  '\u207A': '+', '\u207B': '\u2212', '\u207C': '=', '\u207D': '(', '\u207E': ')', '\u207F': 'n',
};
const SUB_MAP = {
  '\u2080': '0', '\u2081': '1', '\u2082': '2', '\u2083': '3', '\u2084': '4',
  '\u2085': '5', '\u2086': '6', '\u2087': '7', '\u2088': '8', '\u2089': '9',
  '\u208A': '+', '\u208B': '\u2212', '\u208C': '=', '\u208D': '(', '\u208E': ')',
};
const VERT_CHAR = /[\u2070-\u2079\u00B2\u00B3\u00B9\u207A-\u207F\u2080-\u208E]/;

function segments(src) {
  const out = [];
  let buf = '';
  let cls = null;
  const push = () => { if (buf) { out.push({ text: buf, rtl: cls === 'rtl' }); buf = ''; } };
  for (const ch of String(src ?? '')) {
    if (SEP_CHAR.test(ch)) { push(); cls = null; out.push({ text: ch, sep: true }); continue; }
    const c = RTL_CHAR.test(ch) ? 'rtl' : (LTR_CHAR.test(ch) ? 'ltr' : null);
    if (c === null) { buf += ch; continue; }
    if (cls === null) { buf += ch; cls = c; continue; }
    if (c === cls) { buf += ch; continue; }
    push(); cls = c; buf = ch;
  }
  push();
  return out;
}

/** تقسيم النص لمقاطع sup/sub حقيقية + مقاطع اتجاه عادي. */
function vertParts(text) {
  const parts = [];
  let buf = '';
  const flush = () => { if (buf) { parts.push({ text: buf, vert: null }); buf = ''; } };
  // «3^n» و«3^(n−1)»: الأس بعلامة ^ يتحوّل superscript حقيقي زي باقي الورقة
  const src = String(text ?? '').replace(/\^\{([^}]*)\}/g, (m, g) => '^(' + g + ')');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '^' || ch === '_') {
      let tok = '';
      if (src[i + 1] === '(') {
        let j = i + 2;
        while (j < src.length && src[j] !== ')') { tok += src[j]; j += 1; }
        i = j;
      } else {
        let j = i + 1;
        while (j < src.length && /[\w\u0600-\u06FF+\u2212-]/.test(src[j])) { tok += src[j]; j += 1; }
        i = j - 1;
      }
      if (!tok) { buf += ch; continue; }
      flush();
      const vert = ch === '^' ? 'sup' : 'sub';
      const last = parts[parts.length - 1];
      if (last && last.vert === vert) last.text += tok;
      else parts.push({ text: tok, vert });
      continue;
    }
    const vert = SUP_MAP[ch] ? 'sup' : (SUB_MAP[ch] ? 'sub' : null);
    if (!vert) { buf += ch; continue; }
    flush();
    const mapped = SUP_MAP[ch] || SUB_MAP[ch];
    const last = parts[parts.length - 1];
    if (last && last.vert === vert) last.text += mapped;
    else parts.push({ text: mapped, vert });
  }
  flush();
  return parts;
}

const CTRL_RE = /[\u200B\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069\uFEFF]/g;
function clean(text) { return String(text ?? '').replace(CTRL_RE, ''); }

function runs(text, { size = 26, bold = false, color = INK } = {}) {
  const out = [];
  vertParts(text).forEach((part) => {
    if (part.vert) {
      // أس/ثابت سفلي لاتيني داخل ورقة عربية: isolate عشان ما يتقلبش ترتيبه
      const supTxt = toDigits(part.text, DL);
      out.push(new TextRun({
        text: clean(supTxt),
        bold, size: Math.max(12, size - 7), color, font: LAT_FONT,
        superScript: part.vert === 'sup', subScript: part.vert === 'sub', rightToLeft: false,
      }));
      return;
    }
    segments(part.text).forEach((s) => {
      if (s.sep) {
        out.push(new TextRun({ text: s.text, bold, size, color, font: LAT_FONT, rightToLeft: false }));
      } else if (s.rtl) {
        out.push(new TextRun({ text: s.text, bold, size, color, font: AR_FONT, rightToLeft: true }));
      } else {
        out.push(new TextRun({ text: clean(toDigits(s.text, DL)), bold, size, color, font: LAT_FONT, rightToLeft: false }));
      }
    });
  });
  if (!out.length) return [new TextRun({ text: ' ', size, font: AR_FONT })];
  return out;
}

/** أي مقطع فيه رموز رياضية يتحوّل معادلة OMML بدل نص */
// معادلة OMML لما فيه بنية رياضية حقيقية بس (تكامل/جذر/أس بعلامة ^).
// الشرطة / مش علامة رياضة: «2/3» في سطر الإجابة كانت بتتحول معادلة و«)» تطلع غلط.
const MATH_HINT = /[\u222b\u221a^]|\d\s*\/\s*\d|from\s+x\s*=|من\s+س\s*=/;

/** يفصل الكلام العادي اللي قبل المعادلة (مثل «احسب» أو "Evaluate") عن المعادلة */
function splitLeadingMath(text) {
  const at = text.search(/[\u222b\u221a]/);
  if (at > 0) {
    const cut = text.lastIndexOf(' ', at);
    if (cut > 0) return [text.slice(0, cut + 1), text.slice(cut + 1)];
  }
  return ['', text];
}

function richRuns(text, opts = {}) {
  const out = [];
  // أس/ثابت سفلي بعلامة ^ أو _: لازم يتقسّم على vertParts قبل تقسيم الاتجاهات،
  // وإلا «٣^(ن−١)» بيتقطع نصين والعلامة تطلع حرف عادي.
  const whole = String(text ?? '');
  if (!/[\u222b\u221a]/.test(whole) && /[\^_]/.test(whole)) return runs(whole, opts);
  segments(text).forEach((seg) => {
    if (seg.sep) { out.push(...runs(seg.text, opts)); return; }
    if (seg.rtl) {
      // مقطع عربي فيه أس بعلامة ^ أو ثابت سفلي: يمر على runs عشان يطلع sup/sub حقيقي
      if (/[\^_]/.test(seg.text)) { out.push(...runs(seg.text, opts)); return; }
      out.push(new TextRun({ text: seg.text, bold: !!opts.bold, size: opts.size || 26, color: opts.color || INK, font: AR_FONT, rightToLeft: true }));
      return;
    }
    // مقطع فيه حروف صغيرة/كبيرة: sup/sub حقيقي — أدق من معادلة OMML نصها Unicode
    if (VERT_CHAR.test(seg.text)) { out.push(...runs(seg.text, opts)); return; }
    if (MATH_HINT.test(seg.text)) {
      // نص + رياضيات مع بعض: الرياضيات oMath والكلام نص حقيقي
      const segs = mathSegments(seg.text);
      if (segs.some((sg) => sg.t === 'parts')) {
        segs.forEach((sg) => {
          if (sg.t === 'parts') { out.push(new OmmlMath({ children: sg.parts })); return; }
          const rtlSeg = /[\u0600-\u06FF]/.test(sg.v);
          out.push(new TextRun({
            text: sg.v, bold: !!opts.bold, size: opts.size || 26, color: opts.color || INK,
            font: rtlSeg ? AR_FONT : LAT_FONT, rightToLeft: rtlSeg,
          }));
        });
        return;
      }
    }
    out.push(...runs(seg.text, opts));
  });
  return out;
}

function latinDominant(text) {
  const t = String(text || '');
  const latin = (t.match(/[A-Za-z]/g) || []).length;
  const arabic = (t.match(/[\u0600-\u06FF]/g) || []).length;
  return latin > arabic;
}

const { detectSheetLang, lettersFor: lettersForLang, latinName, subjectEn, titleForLang } = require('./sheetlang');

const LETTERS_AR = ['أ', 'ب', 'ج', 'د', 'هـ', 'و'];
const LETTERS_EN = ['A', 'B', 'C', 'D', 'E', 'F'];
// حروف الاختيارات بتاعة الورقة كلها (مش كل سؤال لوحده) — الرياضيات والإنجليزي
// لاتيني، والباقي عربي. نفس الحروف بتستخدم في المتن وفي سطر الإجابة.
function lettersForSheet(subject) { return lettersForLang(detectSheetLang({ brand: { subject } })); }
function lettersFor(text) { return latinDominant(text) ? LETTERS_EN : LETTERS_AR; }
function letterIndex(ch) {
  const c = String(ch || '').trim();
  const en = LETTERS_EN.indexOf(c.toUpperCase());
  if (en >= 0) return en;
  return LETTERS_AR.indexOf(c);
}
function answerHead(L, i) { return `${L[i] || i + 1}${L === LETTERS_AR ? ' - ' : ') '}`; }

function answerOf(q, L = LETTERS_AR) {
  if (q.answer_kind === 'truefalse') return q.model_answer === 'false' ? 'خطأ' : 'صح';
  const opts = Array.isArray(q.options) ? q.options : [];
  // لو فيه اختيارات وفيه إجابة صحيحة محددة، سطر الإجابة يتبعها بالظبط
  // (نفس اللي عليه علامة ✓) — مش حرف محفوظ في نص الإجابة
  const correct = Number(q.correct_index);
  if (opts.length >= 2 && Number.isFinite(correct) && opts[correct]) {
    return `${answerHead(L, correct)}${opts[correct]}`;
  }
  if (q.answer_kind === 'text') {
    // الإجابة المحفوظة ممكن تبدأ بحرف من طقم تاني (a) أو أ)) — بنحولها لحروف الورقة
    const raw = String(q.model_answer || '').trim();
    const m = raw.match(/^([A-Za-z]|[أ-ي])\s*([)\-.])\s*(.+)$/);
    if (m) {
      const idx = letterIndex(m[1]);
      if (idx >= 0) return `${answerHead(L, idx)}${m[3].trim()}`;
    }
    return raw;
  }
  const i = Number(q.correct_index);
  if (Number.isFinite(i) && opts[i]) return `${answerHead(L, i)}${opts[i]}`;
  return '';
}

const NO_BORDER = { style: BorderStyle.NONE, size: 24, color: 'FFFFFF' };
const noBorders = {
  top: NO_BORDER, bottom: NO_BORDER, left: NO_BORDER, right: NO_BORDER,
  insideHorizontal: NO_BORDER, insideVertical: NO_BORDER,
};
const hairBorders = {
  top: { style: BorderStyle.SINGLE, size: 24, color: LINE },
  bottom: { style: BorderStyle.SINGLE, size: 24, color: LINE },
  left: { style: BorderStyle.SINGLE, size: 24, color: LINE },
  right: { style: BorderStyle.SINGLE, size: 24, color: LINE },
  insideHorizontal: { style: BorderStyle.SINGLE, size: 24, color: LINE },
  insideVertical: { style: BorderStyle.SINGLE, size: 24, color: LINE },
};

function keepBlock(children) {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: noBorders,
    rows: [new TableRow({
      children: [new TableCell({
        borders: noBorders,
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        children,
      })],
    })],
  });
}

function metaCell(caption, value, { first = false, field = null } = {}) {
  return new TableCell({
    borders: hairBorders,
    width: { size: 24, type: WidthType.PERCENTAGE },
    shading: { type: ShadingType.CLEAR, fill: first ? 'EEF2F6' : 'F7F9FB', color: 'auto' },
    margins: { top: 18, bottom: 18, left: 40, right: 40 },
    verticalAlign: VerticalAlign.CENTER,
    children: [
      new Paragraph({
        bidirectional: true,
        alignment: AlignmentType.RIGHT,
        spacing: { after: 20 },
        children: [new TextRun({ text: caption, size: 24, color: MUTED, font: AR_FONT, rightToLeft: true })],
      }),
      new Paragraph({
        bidirectional: true,
        alignment: AlignmentType.RIGHT,
        spacing: { after: 0 },
        children: field
          ? [new TextRun({ children: [field], size: 24, bold: true, color: NAVY, font: LAT_FONT, rightToLeft: false })]
          : [...runs(value, { size: 24, bold: true, color: NAVY })],
      }),
    ],
  });
}

function buildSheetDoc({ request, brand = {}, questions = [], withAnswers = false, font = null }) {
  setFonts(font);
  const subject = brand.subject || '';
  const totalMarks = (request && request.total_marks) || brand.marks || '';
  const duration = (request && request.duration_min) || brand.duration || '';
  const grade = (request && (request.grade || request.class_name || request.stage)) || brand.grade || '';
  // اسم المدرس هو العنوان الأساسي في الهيدر؛ السلوجان/التاجلاين تحته بس لو مختلف
  const rawName = brand.name || brand.slogan || 'اسم المدرس';
  const teacherName = detectSheetLang({ request, brand, questions }) === 'en'
    ? (brand.teacher_name_en || latinName(rawName) || rawName)
    : rawName;
  const tagline = brand.tagline && brand.tagline !== teacherName ? brand.tagline : '';
  // رسمة المادة اتشالت من الهيدر المضغوط (بقت خربشة) — سايبين خط فاصل رفيع
  const qCount = questions.length;
  // لغة الورقة من محتوى الطلب نفسه (الملف المرفوع/الملاحظات/الأسئلة) مش من اسم المادة
  const lang = detectSheetLang({ request, brand, questions });
  // اتجاه الورقة كلها = لغتها: إنجليزي = LTR كامل، عربي = RTL كامل
  const isRtl = lang === 'ar';
  const L = lettersForLang(lang);
  DL = lang; setDigits(lang);
  // أرقام الورقة بلغتها: نحوّل كل نص يتعرض قبل البناء
  const dg = (v) => toDigits(v, lang);
  questions = questions.map((q) => ({
    ...q,
    text: dg(q.text),
    options: Array.isArray(q.options) ? q.options.map(dg) : q.options,
    model_answer: dg(q.model_answer),
  }));
  request = request ? { ...request, title: dg(request.title), duration_min: dg(request.duration_min), total_marks: dg(request.total_marks) } : request;
  const AL = isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT;
  const IND = isRtl ? { right: 360 } : { left: 360 };
  const T = isRtl
    ? { subject: 'المادة', grade: 'الصف', time: 'الزمن', total: 'الدرجة الكلية', count: 'عدد الأسئلة', pages: 'عدد الصفحات', name: 'الاسم', klass: 'الفصل', seat: 'رقم الجلوس', score: 'الدرجة', model: 'نموذج الإجابة', student: 'نسخة الطالب', end: 'انتهت الأسئلة', page: 'صفحة', of: 'من', answer: 'الإجابة الصحيحة', tfTrue: 'صح', tfFalse: 'خطأ' }
    : { subject: 'Subject', grade: 'Grade', time: 'Time', total: 'Total marks', count: 'Questions', pages: 'Pages', name: 'Name', klass: 'Class', seat: 'Seat No.', score: 'Score', model: 'Answer key', student: 'Student copy', end: 'End of questions', page: 'Page', of: 'of', answer: 'Answer', tfTrue: 'True', tfFalse: 'False' };

  // ── الهيدر: أول صفحة بس ─────────────────────────────────────────────
  // نضيف: سطر اسم واحد، خط فاصل رفيع، عنوان، سطر بيانات نصي، سطر اسم الطالب.
  // مفيش جداول ولا خلايا ملوّنة ولا صناديق.
  // ── تصميم «الطارق»: شريط بنفسجي + خط ذهبي + شرائح المادة/الزمن/الدرجة ──
  const TK_PURPLE = '2E5F8A';
  const TK_GOLD = '6B7C8D';
  const chipBits = [
    subject ? `${T.subject}: ${isRtl ? subject : subjectEn(subject)}` : '',
    totalMarks ? `${T.total}: ${dg(String(totalMarks))}` : '',
  ].filter(Boolean).join('   •   ');

  const barCell = (children, { width = 60, fill = TK_PURPLE, align = AL } = {}) => new TableCell({
    width: { size: width, type: WidthType.PERCENTAGE },
    shading: { type: ShadingType.CLEAR, fill, color: 'auto' },
    margins: { top: 90, bottom: 90, left: 140, right: 140 },
    verticalAlign: VerticalAlign.CENTER,
    children,
  });

  const firstHeader = new Header({
    children: [
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: {
          top: { style: BorderStyle.NONE, size: 24, color: 'FFFFFF' },
          bottom: { style: BorderStyle.SINGLE, size: 24, color: TK_GOLD },
          left: { style: BorderStyle.NONE, size: 24, color: 'FFFFFF' },
          right: { style: BorderStyle.NONE, size: 24, color: 'FFFFFF' },
          insideHorizontal: { style: BorderStyle.NONE, size: 24, color: 'FFFFFF' },
          insideVertical: { style: BorderStyle.NONE, size: 24, color: 'FFFFFF' },
        },
        rows: [new TableRow({
          children: [
            barCell([new Paragraph({
              bidirectional: isRtl,
              alignment: AL,
              spacing: { before: 0, after: 0 },
              children: [
                ...runs(teacherName, { size: 26, bold: true, color: 'FFFFFF' }),
                ...(tagline ? [...runs(`   ${tagline}`, { size: 24, color: 'E7DBF5' })] : []),
              ],
            })], { width: 58 }),
            barCell([new Paragraph({
              bidirectional: isRtl,
              alignment: isRtl ? AlignmentType.LEFT : AlignmentType.RIGHT,
              spacing: { before: 0, after: 0 },
              children: [...runs(chipBits || (withAnswers ? T.model : T.student), { size: 24, color: 'FFFFFF', bold: true })],
            })], { width: 42 }),
          ],
        })],
      }),
      new Paragraph({
        spacing: { before: 0, after: 60 },
        children: [new TextRun({ text: '', size: 24 })],
      }),
    ],
  });

  const laterHeader = new Header({
    children: [new Paragraph({
      bidirectional: isRtl,
      alignment: AL,
      border: { bottom: { style: BorderStyle.SINGLE, size: 24, color: LINE, space: 2 } },
      children: [...runs([teacherName, subject].filter(Boolean).join('  ·  ') || ' ', { size: 24, color: MUTED })],
    })],
  });

  // ── التذييل ─────────────────────────────────────────────────────────
  const footer = new Footer({
    children: [new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: {
        top: { style: BorderStyle.SINGLE, size: 24, color: TK_GOLD },
        bottom: { style: BorderStyle.NONE, size: 24, color: 'FFFFFF' },
        left: { style: BorderStyle.NONE, size: 24, color: 'FFFFFF' },
        right: { style: BorderStyle.NONE, size: 24, color: 'FFFFFF' },
        insideHorizontal: { style: BorderStyle.NONE, size: 24, color: 'FFFFFF' },
        insideVertical: { style: BorderStyle.NONE, size: 24, color: 'FFFFFF' },
      },
      rows: [new TableRow({
        children: [
          barCell([new Paragraph({
            bidirectional: isRtl,
            alignment: AL,
            spacing: { before: 0, after: 0 },
            children: [...runs(teacherName, { size: 24, color: 'FFFFFF' })],
          })], { width: 62 }),
          barCell([new Paragraph({
            bidirectional: false,
            alignment: isRtl ? AlignmentType.LEFT : AlignmentType.RIGHT,
            spacing: { before: 0, after: 0 },
            children: [
              new TextRun({ text: T.page + ' ', size: 24, color: 'FFFFFF', font: AR_FONT, rightToLeft: true }),
              new TextRun({ children: [PageNumber.CURRENT], size: 24, bold: true, color: 'FFFFFF', font: LAT_FONT, rightToLeft: false }),
              new TextRun({ text: ' ' + T.of + ' ', size: 24, color: 'FFFFFF', font: AR_FONT, rightToLeft: true }),
              new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 24, bold: true, color: 'FFFFFF', font: LAT_FONT, rightToLeft: false }),
            ],
          })], { width: 38 }),
        ],
      })],
    })],
  });

  // ── الجسم ───────────────────────────────────────────────────────────
  const body = [];
  // توزيع المسافات للورق القصير: المحتوى ينزل لحد الفوتر بدل ما يتراكم فوق
  const spread = qCount <= 8 ? Math.round(Math.min(380, 2200 / Math.max(1, qCount))) : 0;

  body.push(new Paragraph({
    bidirectional: isRtl,
    alignment: AlignmentType.CENTER,
    spacing: { before: 160, after: 80 },
    border: {
      top: { style: BorderStyle.SINGLE, size: 24, color: TK_PURPLE, space: 6 },
      bottom: { style: BorderStyle.SINGLE, size: 24, color: TK_PURPLE, space: 6 },
    },
    children: [...runs(titleForLang((request && request.title) || 'امتحان', lang), { size: 30, bold: true, color: TK_PURPLE })],
  }));

  const metaBits = [
    subject ? `${T.subject}: ${subject}` : '',
    grade ? `${T.grade}: ${grade}` : '',
    totalMarks ? `${T.total}: ${dg(String(totalMarks))}` : '',
    `${T.count}: ${dg(String(qCount))}`,
  ].filter(Boolean);
  body.push(new Paragraph({
    bidirectional: isRtl,
    alignment: AlignmentType.CENTER,
    spacing: { before: 0, after: 120 },
    children: [...runs(metaBits.join('   •   '), { size: 24, color: MUTED })],
  }));

  const blank = (label) => [
    ...runs(`${label}: `, { size: 24, color: MUTED }),
    new TextRun({
      text: '\u00a0'.repeat(14), size: 24, color: MUTED, font: AR_FONT, rightToLeft: true,
      underline: { type: UnderlineType.SINGLE, color: 'A9B6C2' },
    }),
    new TextRun({ text: '    ', size: 24 }),
  ];
  body.push(new Paragraph({
    bidirectional: isRtl,
    alignment: AlignmentType.CENTER,
    spacing: { before: 0, after: 260 },
    children: [...blank(T.name), ...blank(T.klass), ...blank(T.seat)],
  }));

  // ── الأسئلة ─────────────────────────────────────────────────────────
  questions.forEach((q, index) => {
    const children = [];

    const numCell = new TableCell({
            borders: noBorders,
            width: { size: 24, type: WidthType.PERCENTAGE },
            verticalAlign: VerticalAlign.TOP,
            margins: { top: 0, bottom: 0, left: 0, right: 60 },
            children: [new Paragraph({
              bidirectional: false,
              alignment: AlignmentType.CENTER,
              spacing: { before: 10, after: 60 },
              children: [new TextRun({
                text: ` ${toDigits(index + 1, lang)} `, bold: true, size: 24, color: 'FFFFFF', font: LAT_FONT, rightToLeft: false,
                shading: { type: ShadingType.CLEAR, fill: '2E5F8A', color: 'auto' },
              })],
            })],
          });

    const textCell = new TableCell({
            borders: noBorders,
            width: { size: 94, type: WidthType.PERCENTAGE },
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            children: [new Paragraph({
              bidirectional: isRtl,
              alignment: AL,
              spacing: { before: 60, after: 200 + spread, line: 380 },
              children: [...richRuns(q.text || '', { size: 28, bold: true, color: INK })],
            })],
          });

    const qHead = new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      visuallyRightToLeft: isRtl,
      borders: noBorders,
      rows: [new TableRow({
        // رقم السؤال وبعده النص على طول — مفيش درجة جنب السؤال (الدرجة الكلية في الهيدر).
        // عربي: الرقم يمين والنص بعده شمال. إنجليزي: الرقم شمال والنص بعده يمين.
        children: [numCell, textCell],
      })],
    });
    children.push(qHead);

    const options = Array.isArray(q.options) ? q.options : [];
    if (options.length) {
      // الخيارات في سطر أفقي واحد زي الكتاب (أ) … ب) … ج) … د)
      const NONE_B = { style: BorderStyle.NONE, size: 24, color: 'FFFFFF' };
      children.push(new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        visuallyRightToLeft: isRtl,
        borders: {
          top: NONE_B, bottom: NONE_B, left: NONE_B, right: NONE_B,
          insideHorizontal: NONE_B, insideVertical: NONE_B,
        },
        rows: [new TableRow({
          children: options.map((opt, i) => {
            const correct = Number(q.correct_index) === i;
            const marked = withAnswers && correct;
            const letter = L[i] || String(i + 1);
            const head = L === LETTERS_AR ? `${letter}- ` : `${letter}) `;
            return new TableCell({
              borders: NONE_B,
              width: { size: Math.floor(100 / options.length), type: WidthType.PERCENTAGE },
              margins: { top: 40, bottom: 40, left: 40, right: 40 },
              verticalAlign: VerticalAlign.CENTER,
              children: [new Paragraph({
                bidirectional: isRtl,
                alignment: AL,
                spacing: { before: 0, after: 0, line: 400 },
                children: [
                  // الاختيار الصحيح بيتعلّم بنفس الطريقة في الوورد وفي الـPDF:
                  // خط عريض ولون. مفيش ✓ هنا، لأن خط الورقة (Cairo) مفيهوش
                  // الرمز، والـPDF كان بيطلّع الاختيار عريض بس — فالاتنين بقوا
                  // زي بعض. علامة ✓/✗ في الورقة محفوظة لأسئلة صح/خطأ.
                  ...runs(`${head}${opt}`, {
                    size: 28, bold: marked, color: marked ? GREEN : INK,
                  }),
                ],
              })],
            });
          }),
        })],
      }));
    }

    if (q.answer_kind === 'truefalse') {
      children.push(new Paragraph({
        bidirectional: isRtl,
        alignment: AL,
        spacing: { after: 30 },
        indent: IND,
        children: [...runs(`(   ) ${T.tfTrue}        (   ) ${T.tfFalse}`, { size: 28, color: INK })],
      }));
    }

    if (withAnswers) {
      const ans = answerOf(q, L);
      if (ans) {
        children.push(new Paragraph({
          bidirectional: isRtl,
          alignment: AL,
          spacing: { before: 60, after: 0 },
          children: [...richRuns(`${T.answer}: ${ans}`, {
            size: String(ans).length > 30 ? 20 : 24, bold: true, color: GREEN,
          })],
        }));
      }
    }

    body.push(keepBlock(children));
    body.push(new Paragraph({ spacing: { line: 40, lineRule: 'exact', after: 170 }, children: [] }));
  });

  body.push(new Paragraph({
    bidirectional: true,
    alignment: AlignmentType.CENTER,
    spacing: { before: 200, after: 0 },
    children: [...runs(T.end, { size: 24, bold: true, color: NAVY })],
  }));

  const doc = new Document({
    creator: brand.name || 'ورّاق',
    title: (request && request.title) || 'امتحان',
    styles: { default: { document: { run: { font: AR_FONT, size: 28 } } } },
    sections: [{
      properties: { titlePage: true, page: { margin: { top: 850, right: 850, bottom: 850, left: 850 } } },
      headers: { first: firstHeader, default: laterHeader },
      footers: { default: footer },
      children: body,
    }],
  });

  return Packer.toBuffer(doc).then((buf) => {
    const out = postProcess(buf, { mathSize: 24 });
    return lang === 'en' ? forceLtrDocx(out) : out;
  });
}

module.exports = { buildSheetDoc, latinDominant, lettersFor, lettersForSheet, segments };
