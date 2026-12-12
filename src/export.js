'use strict';

/**
 * تصدير الامتحان كملف Word — نسختين من نفس الأسئلة:
 *   - بالحل (نموذج الإجابة بعد كل سؤال + صفحة إجابات في الآخر)
 *   - من غير الحل (نسخة الطالب)
 *
 * الهيدر والفوتر بيستخدموا هوية المدرس: الاسم، السلوجان، اللون، اللوغو،
 * والقالب. نفس القيم دي هي اللي بتتعرض في المعاينة جوه البرنامج.
 */

const {
  Document, Packer, Paragraph, TextRun, AlignmentType, PageBreak,
  Header, Footer, ImageRun, BorderStyle, PageNumber,
  Table, TableRow, TableCell, WidthType, ShadingType, VerticalAlign,
  Math: OmmlMath,
} = require('docx');
const { forceLtrDocx } = require('./docxltr');
const { postProcess } = require('./docxpost');

const { detectSheetLang, lettersFor, labelsFor } = require('./sheetlang');

// عناوين الورقة بلغتها (عربي/إنجليزي)
function lb(brand) { return labelsFor((brand && brand.lang) || 'ar'); }

const OPTION_LETTERS = ['أ', 'ب', 'ج', 'د', 'هـ', 'و'];
const LATIN_LETTERS = ['a', 'b', 'c', 'd', 'e', 'f'];

// اختيارات المادة الإنجليزية بحروف لاتينية، والعربية بحروف عربية
function optionLetters(text) {
  const t = String(text || '');
  const latin = (t.match(/[A-Za-z]/g) || []).length;
  const arabic = (t.match(/[\u0600-\u06FF]/g) || []).length;
  return latin > arabic ? LATIN_LETTERS : OPTION_LETTERS;
}
let FONT = 'Cairo';
function setFont(name) { if (name) FONT = name; }

const LAYOUTS = ['sheet', 'cards', 'classic', 'modern', 'minimal'];
const { buildSheetDoc } = require('./sheet');
const { latinName, subjectEn, titleForLang } = require('./sheetlang');
const { mathParts, mathSegments, setDigits: setMathDigits } = require('./mathomml');

function cleanColor(value) {
  const hex = String(value || '').replace('#', '').trim();
  return /^[0-9a-fA-F]{6}$/.test(hex) ? hex : '1A73A7';
}

// حروف التحكم المخفية (bidi isolates/علامات اتجاه) بتعمل فجوات في WPS وWord على
// الموبايل حوالين الأسس — والفقرات أصلاً محددة الاتجاه، فمش محتاجينها خالص.
const CTRL_RE = /[\u200B\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069\uFEFF]/g;
function clean(text) { return String(text ?? '').replace(CTRL_RE, ''); }

function rtl(text, { bold = false, size = 24, color = '0C2230', italics = false, underline = false } = {}) {
  return new TextRun({
    text: clean(text),
    bold, size, color, italics, underline: underline ? {} : undefined,
    rightToLeft: true, font: FONT,
  });
}

function line(children, { align = AlignmentType.RIGHT, spacing = 120, keep = false } = {}) {
  return new Paragraph({
    bidirectional: true,
    alignment: align,
    spacing: { after: spacing, line: 320 },
    keepNext: keep,
    children: Array.isArray(children) ? children : [rtl(children)],
  });
}

/** نفس عزل الاتجاه: مقاطع رياضية كـruns لاتينية عشان Word ميعكسهاش. */
const RTL_CHAR = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LTR_CHAR = /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF\u0370-\u03FF0-9\u0660-\u0669\u06F0-\u06F9]/;
const LRM = '\u200E';

/** فواصل محايدة (· | —) لازم تفضل برة الـisolate، وإلا بتطلع في المكان الغلط في سطر عربي. */
const SEP_CHAR = /[\u00B7\u2022|\u2014\u2013]/;

/** حروف صغيرة/كبيرة Unicode — بتتحول لـsup/sub حقيقي في Word (ارتفاع وحجم متساوي). */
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

/** تقسيم النص لمقاطع حسب اتجاه كل حرف (bidi لكل مقطع، مش لكل لغة). */
function segmentRuns(src) {
  const out = [];
  let buf = '';
  let cls = null;
  const push = () => { if (buf) { out.push({ text: buf, rtl: cls === 'rtl' }); buf = ''; } };
  for (const ch of String(src ?? '')) {
    if (SEP_CHAR.test(ch)) { push(); cls = null; out.push({ text: ch, sep: true }); continue; }
    let c = null;
    if (RTL_CHAR.test(ch)) c = 'rtl';
    else if (LTR_CHAR.test(ch)) c = 'ltr';
    if (c === null) { buf += ch; continue; }
    if (cls === null) { buf += ch; cls = c; continue; }
    if (c === cls) { buf += ch; continue; }
    push();
    cls = c;
    buf = ch;
  }
  push();
  return out;
}

/**
 * تقسيم النص لمقاطع عربي (RTL) وغير عربي (LTR معزول).
 * الأرقام والإنجليزي والرموز الرياضية بتتكتب LTR جوه فقرة عربية من غير ما تنعكس.
 */
const LEGACY_MATH = /[\u222b\u221a^]|\d\s*\/\s*\d|from\s+x\s*=|من\s+س\s*=/;

// سطر التقييم «[تعبير] من a إلى b»: أقواس نص عادي + حدود بـvertAlign —
// أضمن من m:d لأن WPS مش بيرندر m:sSup جوه m:d صح.
const EVAL_LIMITS = /\[([^\[\]]*)\]\s*(?:from\s+x\s*=\s*([^\s,;]+)\s+to\s+x\s*=\s*([^\s,;]+)|from\s+([^\s,;]+)\s+to\s+([^\s,;]+)|من\s+س\s*=\s*([^\s,;]+)\s+إلى\s+س\s*=\s*([^\s,;]+))/;

// أس مكتوب كأرقام عادية بعد حرف (x3 / 2x2): الحرف base والرقم run مرفوع
function vertRuns(text, { size = 24, bold = false, color = '0C2230' } = {}) {
  const out = [];
  const src = String(text ?? '');
  const re = /([A-Za-z\u0621-\u064A])(\d+)/g;
  let last = 0;
  let m;
  while ((m = re.exec(src))) {
    const base = src.slice(last, m.index + 1);
    if (base) out.push(new TextRun({ text: clean(base), bold, size, color, font: FONT, rightToLeft: RTL_CHAR.test(base) }));
    out.push(new TextRun({ text: m[2], bold, size: Math.max(12, size - 6), color, font: FONT, superScript: true }));
    last = m.index + m[0].length;
  }
  const tail = src.slice(last);
  if (tail) out.push(new TextRun({ text: clean(tail), bold, size, color, font: FONT, rightToLeft: RTL_CHAR.test(tail) }));
  return out;
}

function evalLimitRuns(text, { size = 24, bold = false, color = '0C2230' } = {}) {
  const m = String(text).match(EVAL_LIMITS);
  if (!m) return null;
  const low = m[2] || m[4] || m[6];
  const high = m[3] || m[5] || m[7];
  const inner = m[1];
  const before = String(text).slice(0, m.index);
  const after = String(text).slice(m.index + m[0].length);
  const out = [];
  if (before.trim()) out.push(...mathRuns(before, { size, bold, color }));
  out.push(new TextRun({ text: '[', bold, size, color, font: FONT }));
  out.push(...vertRuns(inner, { size, bold, color }));
  out.push(new TextRun({ text: ']', bold, size, color, font: FONT }));
  if (low) out.push(new TextRun({ text: low, bold, size: Math.max(12, size - 6), color, font: FONT, subScript: true }));
  if (high) out.push(new TextRun({ text: high, bold, size: Math.max(12, size - 6), color, font: FONT, superScript: true }));
  if (after.trim()) out.push(...mathRuns(after, { size, bold, color }));
  return out;
}

function mathRuns(text, { size = 24, bold = false, color = '0C2230' } = {}) {
  if (EVAL_LIMITS.test(String(text ?? ''))) {
    const runs = evalLimitRuns(String(text ?? ''), { size, bold, color });
    if (runs) return runs;
  }
  // أي مقطع فيه رياضيات حقيقية (∫ بحدود، كسور، أسس) بيتحول معادلة OMML،
  // والكلام العادي حواليه بيفضل نص حقيقي مش جوه المعادلة.
  if (LEGACY_MATH.test(String(text ?? ''))) {
    const segs = mathSegments(String(text ?? ''));
    if (segs.some((sg) => sg.t === 'parts')) {
      const out = [];
      segs.forEach((sg) => {
        if (sg.t === 'parts') { out.push(new OmmlMath({ children: sg.parts })); return; }
        const rtlSeg = RTL_CHAR.test(sg.v);
        out.push(new TextRun({ text: clean(sg.v), bold, size, color, font: FONT, rightToLeft: rtlSeg }));
      });
      return out;
    }
  }
  // نفصل الحروف الصغيرة/الكبيرة (x² / ⁻₂) الأول عشان تطلع sup/sub حقيقي في Word
  const parts = [];
  let buf = '';
  const flush = () => { if (buf) { parts.push({ text: buf, vert: null }); buf = ''; } };
  for (const ch of String(text ?? '')) {
    const vert = SUP_MAP[ch] ? 'sup' : (SUB_MAP[ch] ? 'sub' : null);
    if (!vert) { buf += ch; continue; }
    flush();
    const mapped = SUP_MAP[ch] || SUB_MAP[ch];
    const last = parts[parts.length - 1];
    if (last && last.vert === vert) last.text += mapped;
    else parts.push({ text: mapped, vert });
  }
  flush();

  const runs = [];
  parts.forEach((part) => {
    if (part.vert) {
      runs.push(new TextRun({
        text: clean(part.text),
        bold,
        size: Math.max(12, size - 6),
        color,
        font: FONT,
        superScript: part.vert === 'sup',
        subScript: part.vert === 'sub',
        rightToLeft: false,
      }));
      return;
    }
    segmentRuns(part.text).forEach((seg) => {
      if (seg.sep) {
        runs.push(new TextRun({ text: clean(seg.text), bold, size, color, font: FONT, rightToLeft: false }));
        return;
      }
      if (seg.rtl) {
        runs.push(new TextRun({ text: clean(seg.text), bold, size, color, font: FONT, rightToLeft: true }));
        return;
      }
      runs.push(new TextRun({
        text: clean(seg.text), bold, size, color, font: FONT, rightToLeft: false,
      }));
    });
  });
  return runs.length ? runs : [rtl(' ', { size, color })];
}

function borderParagraph(children, { color, size = 12, align = AlignmentType.RIGHT, side = 'bottom', spacing = 160 } = {}) {
  const border = { style: BorderStyle.SINGLE, size, color, space: 6 };
  return new Paragraph({
    bidirectional: true,
    alignment: align,
    spacing: { after: spacing, line: 320 },
    border: { [side]: border },
    children: Array.isArray(children) ? children : [rtl(children)],
  });
}

/** صورة اللوغو في الهيدر — docx 9 محتاج تحديد النوع. */
function logoRun(logo) {
  if (!logo || !logo.data || !logo.data.length) return null;
  const type = /png/i.test(logo.mime || '') ? 'png'
    : /gif/i.test(logo.mime || '') ? 'gif'
      : /bmp/i.test(logo.mime || '') ? 'bmp'
        : 'jpg';
  return new ImageRun({
    type,
    data: logo.data,
    transformation: { width: 54, height: 54 },
  });
}

function buildHeader({ brand, template }) {
  // تصميم «الطارق»: شريط بنفسجي فيه اسم المدرس (أبيض) وشرائح المادة/الزمن/الدرجة
  // (ذهبي)، وتحته خط ذهبي. من غير اسم منصة أو وصف مادة.
  const TK_PURPLE = '4A1E6E';
  const TK_GOLD = 'D4A32C';
  const L = lb(brand);
  const name = brand.lang === 'en'
    ? (brand.teacher_name_en || latinName(brand.name || '') || brand.name || L.name)
    : (brand.name || L.name);
  const tagline = brand.tagline || '';
  const subject = brand.subject || '';
  const logo = logoRun(brand);
  const isRtl = brand.lang !== 'en';
  const align = isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT;

  const chips = [
    subject ? `${L.subject}: ${brand.lang === 'en' ? subjectEn(subject) : subject}` : '',
    brand.marks ? `${L.marks}: ${brand.marks}` : '',
  ].filter(Boolean).join('   •   ');

  const cell = (children, width) => new TableCell({
    width: { size: width, type: WidthType.PERCENTAGE },
    shading: { type: ShadingType.CLEAR, fill: TK_PURPLE, color: 'auto' },
    margins: { top: 90, bottom: 90, left: 140, right: 140 },
    verticalAlign: VerticalAlign.CENTER,
    children,
  });

  return new Header({
    children: [
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: {
          top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
          bottom: { style: BorderStyle.SINGLE, size: 18, color: TK_GOLD },
          left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
          right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
          insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
          insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
        },
        rows: [new TableRow({
          children: [
            cell([new Paragraph({
              bidirectional: isRtl,
              alignment: align,
              spacing: { before: 0, after: 0 },
              children: [
                ...(logo ? [logo, rtl('  ', { size: 18 })] : []),
                ...mathRuns(name, { bold: true, size: 26, color: 'FFFFFF' }),
                ...(tagline ? mathRuns('   ' + tagline, { size: 15, color: 'E7DBF5' }) : []),
              ],
            })], 58),
            cell([new Paragraph({
              bidirectional: isRtl,
              alignment: isRtl ? AlignmentType.LEFT : AlignmentType.RIGHT,
              spacing: { before: 0, after: 0 },
              children: mathRuns(chips || ' ', { size: 16, color: 'F2CE6B', bold: true }),
            })], 42),
          ],
        })],
      }),
      new Paragraph({ spacing: { before: 0, after: 40 }, children: [new TextRun({ text: '', size: 2 })] }),
    ],
  });
}

function buildFooter({ brand }) {
  const TK_PURPLE = '4A1E6E';
  const TK_GOLD = 'D4A32C';
  const L = lb(brand);
  const name = brand.lang === 'en'
    ? (brand.teacher_name_en || latinName(brand.name || '') || brand.name || L.name)
    : (brand.name || L.name);
  const isRtl = brand.lang !== 'en';
  const align = isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT;

  const cell = (children, width) => new TableCell({
    width: { size: width, type: WidthType.PERCENTAGE },
    shading: { type: ShadingType.CLEAR, fill: TK_PURPLE, color: 'auto' },
    margins: { top: 80, bottom: 80, left: 140, right: 140 },
    verticalAlign: VerticalAlign.CENTER,
    children,
  });

  return new Footer({
    children: [new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: {
        top: { style: BorderStyle.SINGLE, size: 14, color: TK_GOLD },
        bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
        left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
        right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
        insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
        insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      },
      rows: [new TableRow({
        children: [
          cell([new Paragraph({
            bidirectional: isRtl,
            alignment: align,
            spacing: { before: 0, after: 0 },
            children: [rtl(name, { size: 16, color: 'FFFFFF' })],
          })], 62),
          cell([new Paragraph({
            bidirectional: false,
            alignment: isRtl ? AlignmentType.LEFT : AlignmentType.RIGHT,
            spacing: { before: 0, after: 0 },
            children: [
              rtl(L.page + ' ', { size: 16, color: 'F2CE6B' }),
              new TextRun({ children: [PageNumber.CURRENT], size: 16, bold: true, color: 'F2CE6B', font: FONT }),
              rtl(' ' + L.of + ' ', { size: 16, color: 'F2CE6B' }),
              new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16, bold: true, color: 'F2CE6B', font: FONT }),
            ],
          })], 38),
        ],
      })],
    })],
  });
}

// حدود التكامل في الإجابة بتتكتب زي السؤال بالظبط: «from x = 1 to x = 3» مش «from 1 to 3».
// بيتم وقت التصدير بس — بيانات الطلب نفسه ما بتتغيرش.
const LIMITS_RE = /\bfrom\s+(−?-?\d+(?:\s*\/\s*\d+)?)\s+to\s+(−?-?\d+(?:\s*\/\s*\d+)?)/g;
function matchLimits(answer, questionText) {
  const q = String(questionText || '');
  if (!/from\s+x\s*=/.test(q)) return answer;
  return String(answer).replace(LIMITS_RE, (m, a, b) => `from x = ${a} to x = ${b}`);
}

function answerText(question, letters) {
  const qText = question.text || '';
  if (question.answer_kind === 'truefalse') {
    return question.model_answer === 'false' ? 'خطأ' : 'صح';
  }
  if (question.answer_kind === 'text') {
    return matchLimits(question.model_answer || '', qText);
  }
  const options = Array.isArray(question.options) ? question.options : [];
  const idx = Number(question.correct_index);
  if (Number.isFinite(idx) && options[idx]) {
    const L = letters || OPTION_LETTERS;
    return matchLimits(`${L[idx] || idx + 1}) ${options[idx]}`, qText);
  }
  return '';
}

/* ------------------------- قالب «كروت» (الافتراضي) ------------------------- */

const CARD_BORDER = 'DCE4EC';
const NAVY = '12293F';
const GOLD = 'C9A227';
const GREEN = '0E7A4A';
const MUTED = '5A6B7A';

function cardTable(children, { shading = 'FFFFFF', border = CARD_BORDER } = {}) {
  children = [...children, new Paragraph({ bidirectional: true, spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' }, children: [rtl(' ', { size: 2 })] })];
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: border },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: border },
      left: { style: BorderStyle.SINGLE, size: 4, color: border },
      right: { style: BorderStyle.SINGLE, size: 4, color: border },
      insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    },
    rows: [
      new TableRow({
        cantSplit: true,
        children: [
          new TableCell({
            shading: { type: ShadingType.CLEAR, fill: shading, color: 'auto' },
            margins: { top: 6, bottom: 60, left: 110, right: 110 },
            children,
          }),
        ],
      }),
    ],
  });
}

const NONE_BORDER = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
function optionGrid(options, { letters, mark = null } = {}) {
  const rows = [];
  for (let i = 0; i < options.length; i += 2) {
    const cells = [];
    for (let j = i; j < Math.min(i + 2, options.length); j += 1) {
      const isCorrect = mark !== null && Number(mark) === j;
      cells.push(new TableCell({
        width: { size: 50, type: WidthType.PERCENTAGE },
        borders: { top: NONE_BORDER, bottom: NONE_BORDER, left: NONE_BORDER, right: NONE_BORDER },
        margins: { top: 20, bottom: 20, left: 60, right: 60 },
        children: [new Paragraph({
          bidirectional: true,
          alignment: AlignmentType.RIGHT,
          spacing: { after: 0, line: 240 },
          keepNext: true,
          children: [...mathRuns(`${letters[j] || j + 1}) ${isCorrect ? '\u2713 ' : ''}${options[j]}`, {
            size: 22, bold: isCorrect, color: '111111',
          })],
        })],
      }));
    }
    if (cells.length === 1) {
      cells.push(new TableCell({
        width: { size: 50, type: WidthType.PERCENTAGE },
        borders: { top: NONE_BORDER, bottom: NONE_BORDER, left: NONE_BORDER, right: NONE_BORDER },
        margins: { top: 0, bottom: 0, left: 30, right: 30 },
        children: [new Paragraph({ bidirectional: true, spacing: { after: 0 }, children: [rtl(' ', { size: 2 })] })],
      }));
    }
    rows.push(new TableRow({ cantSplit: true, children: cells }));
  }
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: NONE_BORDER, bottom: NONE_BORDER, left: NONE_BORDER, right: NONE_BORDER,
      insideHorizontal: NONE_BORDER, insideVertical: NONE_BORDER,
    },
    rows,
  });
}

function dashedRule() {
  return new Paragraph({
    bidirectional: true,
    spacing: { before: 60, after: 0, line: 24, lineRule: 'exact' },
    border: { bottom: { style: BorderStyle.DASHED, size: 6, color: 'C7D2DC', space: 1 } },
    children: [rtl(' ', { size: 2 })],
  });
}

function spacer(size = 160) {
  return new Paragraph({ bidirectional: true, spacing: { after: size }, children: [rtl(' ', { size: 2 })] });
}

async function buildCardsDoc({ request, brand, questions = [], withAnswers = false }) {
  const color = cleanColor(brand.color);
  const body = [];

  // شريط علوي بلون كحلي ونص ذهبي
  body.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    },
    rows: [
      new TableRow({
        children: [
          new TableCell({
            shading: { type: ShadingType.CLEAR, fill: NAVY, color: 'auto' },
            margins: { top: 140, bottom: 140, left: 200, right: 200 },
            children: [new Paragraph({
              bidirectional: true,
              alignment: AlignmentType.LEFT,
              children: [...mathRuns(withAnswers ? lb(brand).model : lb(brand).student, { size: 22, bold: true, color: GOLD })],
            })],
          }),
          new TableCell({
            shading: { type: ShadingType.CLEAR, fill: NAVY, color: 'auto' },
            margins: { top: 140, bottom: 140, left: 200, right: 200 },
            children: [new Paragraph({
              bidirectional: true,
              alignment: AlignmentType.RIGHT,
              children: [...mathRuns(brand.name || 'ورّاق', { size: 24, bold: true, color: GOLD })],
            })],
          }),
        ],
      }),
    ],
  }));
  body.push(spacer(30));

  // كارت العنوان
  const metaParts = [];
  if (brand.subject) metaParts.push(brand.subject);
  if (brand.marks) metaParts.push(`${lb(brand).marks}: ${brand.marks}`);
  metaParts.push(`${lb(brand).count}: ${questions.length}`);

  body.push(new Paragraph({
    bidirectional: true,
    alignment: AlignmentType.CENTER,
    spacing: { before: 0, after: 30 },
    children: [...mathRuns((request && request.title) || lb(brand).exam, { size: 26, bold: true, color: NAVY })],
  }));
  body.push(new Paragraph({
    bidirectional: true,
    alignment: AlignmentType.CENTER,
    spacing: { before: 0, after: 40 },
    children: [...mathRuns(metaParts.join('  ·  '), { size: 16, color: MUTED })],
  }));

  // توزيع بعدد ثابت: الطالب 10/10، ونموذج الإجابة 7/7/6 —
  // فاصل صفحة قبل أول سؤال في كل صفحة، ومفيش سؤال بيتقسم.
  const startsNewPage = () => false;

  // كارت لكل سؤال
  questions.forEach((question, index) => {
    if (startsNewPage(index)) {
      body.push(new Paragraph({ pageBreakBefore: true, bidirectional: true, spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' }, children: [rtl(' ', { size: 2 })] }));
    }
    const children = [];
    children.push(new Paragraph({
      bidirectional: true,
      alignment: AlignmentType.RIGHT,
      keepNext: true,
      pageBreakBefore: startsNewPage(index),
      spacing: { after: 55, line: 275 },
      children: [
        new TextRun({
          text: `${index + 1}) `, bold: true, size: 23, color: '111111',
          font: FONT, rightToLeft: false,
        }),
        ...mathRuns(question.text || '', { size: 23, bold: true, color: '111111' }),
      ],
    }));

    const options = Array.isArray(question.options) ? question.options : [];
    const isChoice = options.length > 0 || question.answer_kind === 'truefalse';
    if (!withAnswers && !isChoice) children.push(dashedRule());
    if (withAnswers) {
      const letters = brand.letters || OPTION_LETTERS;
      if (options.length) {
        children.push(optionGrid(options, { letters, mark: question.correct_index }));
      } else if (question.answer_kind === 'truefalse') {
        const isTrue = String(question.tf_answer || question.model_answer || '').trim() === 'true';
        const mark = (v) => (isTrue === v ? '\u2713 ' : '');
        children.push(new Paragraph({
          bidirectional: true,
          alignment: AlignmentType.RIGHT,
          keepNext: true,
          spacing: { after: 40, line: 260 },
          indent: { right: 240 },
          children: [...mathRuns(`(   ) ${mark(true)}${lb(brand).true}        (   ) ${mark(false)}${lb(brand).false}`, { size: 22, color: '111111' })],
        }));
      }
    } else if (options.length) {
      const letters = brand.letters || OPTION_LETTERS;
      children.push(optionGrid(options, { letters }));
    } else if (question.answer_kind === 'truefalse') {
      children.push(new Paragraph({
        bidirectional: true,
        alignment: AlignmentType.RIGHT,
        spacing: { after: 40 },
        indent: { right: 240 },
        children: [...mathRuns(`(   ) ${lb(brand).true}        (   ) ${lb(brand).false}`, { size: 22, color: '243447' })],
      }));
    }

    children.forEach((c) => body.push(c));
    body.push(spacer(30));
  });

  if (!questions.length) {
    body.push(cardTable([new Paragraph({
      bidirectional: true, alignment: AlignmentType.CENTER,
      children: [rtl(lb(brand).noQuestions, { size: 22, color: MUTED })],
    })]));
  }

  const doc = new Document({
    creator: brand.name || 'ورّاق',
    title: (request && request.title) || lb(brand).exam,
    styles: { default: { document: { run: { font: FONT, size: 24 } } } },
    sections: [{
      properties: { page: { margin: { top: 300, right: 560, bottom: 260, left: 560 } } },
      footers: {
        default: new Footer({
          children: [new Paragraph({
            bidirectional: false,
            alignment: AlignmentType.CENTER,
            children: [
              new TextRun({ children: [PageNumber.CURRENT], size: 18, color: MUTED, font: FONT, rightToLeft: false }),
              new TextRun({ text: ' / ', size: 18, color: MUTED, font: FONT, rightToLeft: false }),
              new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 18, color: MUTED, font: FONT, rightToLeft: false }),
            ],
          })],
        }),
      },
      children: body,
    }],
  });

  // نفس معالجة قالب الورقة: أحجام OMML مضبوطة على حجم نص الورقة
  return Packer.toBuffer(doc)
    .then((buf) => postProcess(buf, { mathSize: 24 }))
    .then((buf) => (brand && brand.lang === 'en' ? forceLtrDocx(buf) : buf));
}

/**
 * @returns {Promise<Buffer>}
 */
async function buildExamDocx({ request, brand = {}, questions = [], withAnswers = false, template = 'sheet' }) {
  const color = cleanColor(brand.color);
  const safeTemplate = LAYOUTS.includes(template) ? template : 'sheet';
  // لغة الورقة من محتوى الطلب (الأسئلة/العنوان/ملاحظات المدرس) — بتتوارث لكل الـlayouts
  const lang = detectSheetLang({ request, brand, questions });
  const head = {
    ...brand,
    lang,
    letters: lettersFor(lang),
    duration: request && request.duration_min,
    marks: request && request.total_marks,
  };
  brand = head; // الـlayouts القديمة بتبني من brand مباشرة

  if (safeTemplate === 'sheet') {
    const buf = await buildSheetDoc({ request, brand: head, questions, withAnswers });
    return head.lang === 'en' ? forceLtrDocx(buf) : buf;
  }

  if (safeTemplate === 'cards') {
    return buildCardsDoc({ request, brand: head, questions, withAnswers });
  }

  const body = [];

  body.push(new Paragraph({
    bidirectional: true,
    alignment: AlignmentType.CENTER,
    spacing: { before: 200, after: 140 },
    border: {
      top: { style: BorderStyle.SINGLE, size: 12, color: '4A1E6E', space: 6 },
      bottom: { style: BorderStyle.SINGLE, size: 12, color: '4A1E6E', space: 6 },
    },
    children: [rtl(titleForLang(request && request.title ? request.title : lb(brand).exam, brand.lang), { bold: true, size: 30, color: '4A1E6E' })],
  }));

  body.push(new Paragraph({
    bidirectional: true,
    alignment: AlignmentType.CENTER,
    spacing: { after: 240 },
    children: [rtl(withAnswers ? lb(brand).model : lb(brand).student, { size: 20, color: '5A6B7A' })],
  }));

  // تجميع الأسئلة حسب نوعها مع الحفاظ على الترتيب
  const groups = [];
  questions.forEach((question) => {
    // على ورقة إنجليزية ما ينفعش يطلع اسم نوع عربي — بنستبدله بكلمة إنجليزي
    const typeName = String(question.type_name || '');
    const label = (brand.lang === 'en' && /[\u0600-\u06FF]/.test(typeName))
      ? lb(brand).questions
      : (typeName || lb(brand).questions);
    let group = groups.find((g) => g.label === label);
    if (!group) {
      group = { label, items: [] };
      groups.push(group);
    }
    group.items.push(question);
  });

  // توزيع المسافات: الورق القصير بس بياخد مسافة زيادة عشان المحتوى ينزل لحد الفوتر
  const spread = questions.length <= 8 ? Math.round(Math.min(380, 2200 / Math.max(1, questions.length))) : 0;

  let counter = 0;
  groups.forEach((group) => {
    body.push(new Paragraph({
      bidirectional: true,
      alignment: AlignmentType.RIGHT,
      spacing: { before: 120, after: 40 },
      keepNext: true,
      children: [rtl(group.label, { bold: true, size: 26, color })],
    }));

    group.items.forEach((question) => {
      counter += 1;
      body.push(new Paragraph({
        bidirectional: true,
        alignment: AlignmentType.RIGHT,
        spacing: { before: 14, after: 26 + spread, line: 265 },
        keepNext: true,
        children: [
          // رقم السؤال في دايرة/بادج بنفسجي زي التصميم
          new TextRun({
            text: ` ${counter} `, bold: true, size: 22, color: 'FFFFFF', font: FONT,
            shading: { type: ShadingType.CLEAR, fill: '4A1E6E', color: 'auto' },
          }),
          rtl('  ', { size: 12 }),
          ...mathRuns(question.text || '', { size: 24 }),
        ],
      }));

      const options = Array.isArray(question.options) ? question.options : [];
      const isChoice = options.length > 0 || question.answer_kind === 'truefalse';
      if (!withAnswers && !isChoice) body.push(dashedRule());
      if (options.length) {
        // الخيارات في سطر أفقي واحد زي الكتاب: جدول صف واحد بلا حدود
        const NONE_B = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
        body.push(new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          borders: {
            top: NONE_B, bottom: NONE_B, left: NONE_B, right: NONE_B,
            insideHorizontal: NONE_B, insideVertical: NONE_B,
          },
          rows: [new TableRow({
            cantSplit: true,
            children: options.map((opt, i) => {
              const isCorrect = withAnswers && Number(question.correct_index) === i;
              return new TableCell({
                width: { size: Math.floor(100 / options.length), type: WidthType.PERCENTAGE },
                margins: { top: 0, bottom: 0, left: 30, right: 30 },
                verticalAlign: VerticalAlign.CENTER,
                children: [new Paragraph({
                  bidirectional: true,
                  alignment: brand.lang === 'en' ? AlignmentType.LEFT : AlignmentType.RIGHT,
                  spacing: { before: 0, after: 0, line: 265 },
                  children: [
                    rtl(`${(brand.letters || OPTION_LETTERS)[i] || i + 1}) `, {
                      size: 22, bold: isCorrect, color: isCorrect ? color : '0C2230',
                    }),
                    ...mathRuns(opt, {
                      size: 22, bold: isCorrect, color: isCorrect ? color : '0C2230',
                    }),
                  ],
                })],
              });
            }),
          })],
        }));
      }

      if (withAnswers) {
        const answer = answerText(question, brand.letters);
        if (answer) {
          body.push(new Paragraph({
            bidirectional: true,
            alignment: AlignmentType.RIGHT,
            spacing: { after: 34 },
            indent: { right: 360 },
            children: [
              rtl(lb(brand).answer + ': ', { size: 24, bold: true, color }),
              ...mathRuns(answer, { size: 24, color: '0C2230' }),
            ],
          }));
        } else {
          body.push(new Paragraph({ bidirectional: true, spacing: { after: 80 }, children: [rtl(' ', { size: 8 })] }));
        }
      }
    });
  });

  if (!questions.length) {
    body.push(line([rtl(lb(brand).noQuestions, { size: 22, color: '7A8794' })]));
  }

  const doc = new Document({
    creator: brand.name || 'ورّاق',
    title: (request && request.title) || lb(brand).exam,
    styles: {
      default: {
        document: { run: { font: FONT, size: 24 } },
      },
    },
    sections: [{
      properties: {
        page: { margin: { top: 560, right: 640, bottom: 480, left: 640 } },
      },
      headers: { default: buildHeader({ brand: head, template: safeTemplate }) },
      footers: { default: buildFooter({ brand: head }) },
      children: body,
    }],
  });

  // نفس معالجة قالب الورقة: أحجام OMML مضبوطة على حجم نص الورقة
  return Packer.toBuffer(doc)
    .then((buf) => postProcess(buf, { mathSize: 24 }))
    .then((buf) => (brand && brand.lang === 'en' ? forceLtrDocx(buf) : buf));
}

module.exports = { buildExamDocx, cleanColor, answerText, LAYOUTS };
