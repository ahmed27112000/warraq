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
  Header, Footer, ImageRun, BorderStyle, PageNumber, SimpleField,
  Table, TableRow, TableCell, WidthType, ShadingType, VerticalAlign, HeightRule,
  Math: OmmlMath,
} = require('docx');
const path = require('path');
const fs = require('fs');
const { forceLtrDocx } = require('./docxltr');
const { kindOf: sectionKindOf, sectionKey, sectionTitle, cleanText } = require('./sections');
const STYLE = require('./paper-style');
const BS = require('./branded-style');
const { postProcess } = require('./docxpost');
const { prepareBadges, tfBoxPng } = require('./design-assets');
const { ShapeRun } = require('docx/shapes');
const { measureMm } = require('./measure');
const { TabStopType, LeaderType } = require('docx');
const { isDefaultDesign } = require('./design-template');
const { measureDesignSheet, isFillBlank, designPlan: sharedDesignPlan } = require('./pdfdesign');
const { toDigits } = require('./digits');

/**
 * حقل رقم صفحة في الورد. لو الورقة عربي بنحط مفتاح \* Arabic عشان PAGE/NUMPAGES
 * يطلعوا أرقام عربي-هندي (٢ من ٣) زي الـPDF، بدل ما نص الورقة يبقى ٢٣ ونصه 23.
 */
function pageFieldRun(kind, { isRtl, size, color, font, bold = false }) {
  if (isRtl) {
    return new SimpleField(`${kind} \\* Arabic`, '١', {
      size, color, font, bold, rightToLeft: true,
      // لغة الجريان العربي على الحقل نفسه: LibreOffice بيرندر الأرقام عربي-هندي بيها
      language: { value: 'ar-EG', bidirectional: 'ar-EG' },
    });
  }
  const children = kind === 'PAGE' ? [PageNumber.CURRENT] : [PageNumber.TOTAL_PAGES];
  return new TextRun({ children, size, color, font, bold });
}

const { detectSheetLang, lettersFor, labelsFor } = require('./sheetlang');

// عناوين الورقة بلغتها (عربي/إنجليزي)
function lb(brand) { return labelsFor((brand && brand.lang) || 'ar'); }

const OPTION_LETTERS = ['أ', 'ب', 'ج', 'د', 'هـ', 'و'];
const LATIN_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

// اختيارات المادة الإنجليزية بحروف لاتينية، والعربية بحروف عربية
function optionLetters(text) {
  const t = String(text || '');
  const latin = (t.match(/[A-Za-z]/g) || []).length;
  const arabic = (t.match(/[\u0600-\u06FF]/g) || []).length;
  return latin > arabic ? LATIN_LETTERS : OPTION_LETTERS;
}
let FONT = 'Amiri';
// أرقام عربية-هندية بخط Cairo: ٥ في Plex بيتقفل ويبان زي ٠
const NUM_FONT = 'Amiri';
function setFont(name) { if (name) FONT = name; }

const LAYOUTS = ['branded', 'sheet', 'cards', 'classic', 'modern', 'minimal'];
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
    out.push(new TextRun({ text: m[2], bold, size: Math.max(24, size - 6), color, font: FONT, superScript: true }));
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
  if (low) out.push(new TextRun({ text: low, bold, size: Math.max(24, size - 6), color, font: FONT, subScript: true }));
  if (high) out.push(new TextRun({ text: high, bold, size: Math.max(24, size - 6), color, font: FONT, superScript: true }));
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
        size: Math.max(24, size - 6),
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
  const TK_PURPLE = '2E5F8A';
  const TK_ACCENT = '2E5F8A';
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
    // خط Cairo بيحجز نازلة كبيرة، فالنص بيقع في أعلى سطر الصندوق ويلزق في الحد العلوي.
    // هامش علوي أكبر وسفلي أصغر بيسنّد النص في النص بالظبط من غير ما يتغيّر ارتفاع الصندوق (٩مم).
    margins: { top: mmTw(2.8), bottom: mmTw(0.4), left: mmTw(1.6), right: mmTw(1.6) },
    children,
  });

  return new Header({
    children: [
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: {
          top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
          bottom: { style: BorderStyle.SINGLE, size: 24, color: TK_ACCENT },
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
                ...(logo ? [logo, rtl('  ', { size: 24 })] : []),
                ...mathRuns(name, { bold: true, size: 26, color: 'FFFFFF' }),
              ],
            })], 58),
            cell([new Paragraph({
              bidirectional: isRtl,
              alignment: isRtl ? AlignmentType.LEFT : AlignmentType.RIGHT,
              spacing: { before: 0, after: 0 },
              children: mathRuns(chips || ' ', { size: 24, color: 'FFFFFF', bold: true }),
            })], 42),
          ],
        })],
      }),
      new Paragraph({ spacing: { before: 0, after: 40 }, children: [new TextRun({ text: '', size: 2 })] }),
    ],
  });
}

function buildFooter({ brand }) {
  const TK_PURPLE = '2E5F8A';
  const TK_ACCENT = '2E5F8A';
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
        top: { style: BorderStyle.SINGLE, size: 24, color: TK_ACCENT },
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
            children: [rtl(name, { size: 24, color: 'FFFFFF' })],
          })], 62),
          cell([new Paragraph({
            bidirectional: false,
            alignment: isRtl ? AlignmentType.LEFT : AlignmentType.RIGHT,
            spacing: { before: 0, after: 0 },
            children: [
              rtl(L.page + ' ', { size: 24, color: 'FFFFFF' }),
              new TextRun({ children: [PageNumber.CURRENT], size: 24, bold: true, color: 'FFFFFF', font: FONT }),
              rtl(' ' + L.of + ' ', { size: 24, color: 'FFFFFF' }),
              new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 24, bold: true, color: 'FFFFFF', font: FONT }),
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
const GOLD = '2E5F8A';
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
        margins: { top: 8, bottom: 8, left: 50, right: 50 },
        children: [new Paragraph({
          bidirectional: true,
          alignment: AlignmentType.RIGHT,
          spacing: { after: 0, line: 240 },
          children: [...mathRuns(`${letters[j] || j + 1}) ${isCorrect ? '\u2713 ' : ''}${options[j]}`, {
            size: 26, bold: isCorrect, color: '111111',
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
    rows.push(new TableRow({  children: cells }));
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
              children: [...mathRuns(withAnswers ? lb(brand).model : lb(brand).student, { size: 26, bold: true, color: GOLD })],
            })],
          }),
          new TableCell({
            shading: { type: ShadingType.CLEAR, fill: NAVY, color: 'auto' },
            margins: { top: 140, bottom: 140, left: 200, right: 200 },
            children: [new Paragraph({
              bidirectional: true,
              alignment: AlignmentType.RIGHT,
              children: [...mathRuns(brand.name || '', { size: 24, bold: true, color: GOLD })],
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
    children: [...mathRuns(metaParts.join('  ·  '), { size: 24, color: MUTED })],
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
      pageBreakBefore: startsNewPage(index),
      spacing: { after: 55, line: 275 },
      children: [
        new TextRun({
          text: `${index + 1}) `, bold: true, size: 26, color: '111111',
          font: FONT, rightToLeft: false,
        }),
        ...mathRuns(question.text || '', { size: 26, bold: true, color: '111111' }),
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
          spacing: { after: 40, line: 260 },
          indent: { right: 240 },
          children: [...mathRuns(`(   ) ${mark(true)}${lb(brand).true}        (   ) ${mark(false)}${lb(brand).false}`, { size: 26, color: '2E5F8A' })],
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
        children: [...mathRuns(`(   ) ${lb(brand).true}        (   ) ${lb(brand).false}`, { size: 26, color: '2E5F8A' })],
      }));
    }

    children.forEach((c) => body.push(c));
    body.push(spacer(30));
  });

  if (!questions.length) {
    body.push(cardTable([new Paragraph({
      bidirectional: true, alignment: AlignmentType.CENTER,
      children: [rtl(lb(brand).noQuestions, { size: 26, color: MUTED })],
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
              new TextRun({ children: [PageNumber.CURRENT], size: 24, color: MUTED, font: FONT, rightToLeft: false }),
              new TextRun({ text: ' / ', size: 24, color: MUTED, font: FONT, rightToLeft: false }),
              new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 24, color: MUTED, font: FONT, rightToLeft: false }),
            ],
          })],
        }),
      },
      children: body,
    }],
  });

  // نفس معالجة قالب الورقة: أحجام OMML مضبوطة على حجم نص الورقة
  return Packer.toBuffer(doc)
    .then((buf) => postProcess(buf, { mathSize: 24, fontFamily: 'amiri' }))
    .then((buf) => (brand && brand.lang === 'en' ? forceLtrDocx(buf) : buf));
}

/**
 * @returns {Promise<Buffer>}
 */
/* ------------- قالب «الورقة الملوّنة» (الافتراضي المعتمد من صاحب الشغل) ------------- */

// نفس باليتة الـPDF بالظبط (branded-style.PALETTE) — مفيش جدول ألوان تاني هنا
const hexOf = (c) => String(c || '').replace('#', '');
const BRANDED = (() => {
  const P = BS.PALETTE;
  const one = {
    purple: hexOf(P.purple), yellow: hexOf(P.yellow), red: hexOf(P.red),
    primary: hexOf(P.primary), secondary: hexOf(P.secondary),
    band: hexOf(P.card), infoBg: hexOf(P.info), infoBorder: hexOf(P.infoBorder),
    sections: P.sections.map(hexOf), ink: hexOf(P.ink),
  };
  return { ar: one, en: one };
})();
const AR_ORDINAL = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع', 'الثامن'];

const NO_B = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };

/** حدود خلايا الهيدر بلون الخلفية — بتمنع الخط الأبيض الفاصل بين الخانتين */
function headerCellBorders(color) {
  const c = String(color).replace('#', '');
  const b = { style: BorderStyle.SINGLE, size: 12, color: c };
  return { top: b, bottom: b, left: b, right: b };
}

function noBorders() {
  return { top: NO_B, bottom: NO_B, left: NO_B, right: NO_B, insideHorizontal: NO_B, insideVertical: NO_B };
}

function globeRun() {
  try {
    const p = path.join(__dirname, '..', 'public', 'assets', 'globe.png');
    return new ImageRun({ type: 'png', data: fs.readFileSync(p), transformation: { width: 34, height: 34 } });
  } catch { return null; }
}

function brandedNames(brand) {
  const isRtl = brand.lang !== 'en';
  const name = isRtl
    ? (brand.name || '')
    : (brand.teacher_name_en || latinName(brand.name || '') || brand.name || '');
  const subject = isRtl ? (brand.subject || '') : subjectEn(brand.subject || '');
  const tag = BS.cleanTagline ? BS.cleanTagline(brand.tagline) : (brand.tagline || '');
  return { isRtl, name, subject, tag };
}

function brandedHeader({ brand }) {
  const { isRtl, name, subject, tag } = brandedNames(brand);
  const P = BRANDED[isRtl ? 'ar' : 'en'];
  const head = name; // نفس الـPDF: الاسم زي ما المدرس كتبه — مفيش CAPS في ملف بس
  // مادة واحدة بس (القسم أو المادة) — كانوا بيتكرروا: «الدراسات الاجتماعية — قسم الدراسات الاجتماعية»
  const sub = tag || subject;
  const text = [head, sub].filter(Boolean).join('  |  ');
  const mark = logoRun(brand) || globeRun();

  const bar = new TableCell({
    width: { size: 100, type: WidthType.PERCENTAGE },
    shading: { type: ShadingType.CLEAR, fill: P.purple, color: 'auto' },
    borders: noBorders(),
    margins: { top: 80, bottom: 80, left: 160, right: 160 },
    verticalAlign: VerticalAlign.CENTER,
    children: [new Paragraph({
      bidirectional: isRtl,
      alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
      spacing: { before: 0, after: 0 },
      children: [
        ...(mark ? [mark] : []),
        ...mathRuns(`  ${text}`, { size: 26, bold: true, color: 'FFFFFF' }),
      ],
    })],
  });

  const stripe = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: noBorders(),
    rows: [new TableRow({
      
      height: { value: 70, rule: 'exact' },
      children: [new TableCell({
        shading: { type: ShadingType.CLEAR, fill: P.red, color: 'auto' },
        borders: noBorders(),
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        children: [new Paragraph({
          bidirectional: false,
          spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' },
          children: [new TextRun({ text: '', size: 2 })],
        })],
      })],
    })],
  });

  return new Header({
    children: [
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: noBorders(),
        rows: [new TableRow({  children: [bar] })],
      }),
      stripe,
    ],
  });
}

function brandedFooter({ brand, pageLabel = null }) {
  const { isRtl, name } = brandedNames(brand);
  const P = BRANDED[isRtl ? 'ar' : 'en'];
  const phone = brand.phone || '';

  const cell = (children, width, fill, align) => new TableCell({
    width: { size: width, type: WidthType.PERCENTAGE },
    shading: { type: ShadingType.CLEAR, fill, color: 'auto' },
    borders: noBorders(),
    margins: { top: 60, bottom: 60, left: 120, right: 120 },
    verticalAlign: VerticalAlign.CENTER,
    children: [new Paragraph({
      bidirectional: isRtl,
      alignment: align,
      spacing: { before: 0, after: 0 },
      children,
    })],
  });

  const nameCell = cell(
    mathRuns(name, { size: 24, bold: true, color: 'FFFFFF' }),
    34, P.purple, isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
  );
  // نفس صيغة الـPDF: «1 من 1»
  const pageCell = cell((pageLabel ? [
    // سكشن لكل صفحة: النص ثابت ورقمه معروف من خطة الصفحات، فبيطلع عربي-هندي زي الـPDF
    new TextRun({ text: pageLabel, size: 24, bold: true, color: '1F1F1F', font: NUM_FONT }),
  ] : isRtl ? [
    // RTL: أول ران بيظهر على اليمين — عشان كده الترتيب معكوس ليطلع «1 من 2»
    new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 24, bold: true, color: '1F1F1F', font: FONT }),
    new TextRun({ text: ' من ', size: 24, bold: true, color: '1F1F1F', font: FONT }),
    new TextRun({ children: [PageNumber.CURRENT], size: 24, bold: true, color: '1F1F1F', font: FONT }),
  ] : [
    new TextRun({ children: [PageNumber.CURRENT], size: 24, bold: true, color: '1F1F1F', font: FONT }),
    new TextRun({ text: ' of ', size: 24, bold: true, color: '1F1F1F', font: FONT }),
    new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 24, bold: true, color: '1F1F1F', font: FONT }),
  ]), 40, P.secondary, AlignmentType.CENTER);
  // التليفون متغيّر من بيانات المدرس — لو مش متسجّل بنحط شرطة خفيفة بدل ما يبقى فاضي
  const phoneCell = cell(
    phone ? mathRuns(phone, { size: 24, bold: true, color: 'FFFFFF' }) : [new TextRun({ text: '', size: 24 })],
    26, P.purple, isRtl ? AlignmentType.LEFT : AlignmentType.RIGHT,
  );
  const spacerCell = new TableCell({
    width: { size: 24, type: WidthType.PERCENTAGE },
    borders: noBorders(),
    children: [new Paragraph({ spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' }, children: [new TextRun({ text: '', size: 2 })] })],
  });

  // نفس نسب الـPDF بالظبط: الاسم 34%، الصفحة 40%، التليفون 26%
  // نفس ترتيب الـPDF في الاتجاهين: الاسم على جهة البداية، الصفحة في النص، التليفون على الطرف
  const order = [nameCell, pageCell, phoneCell];

  return new Footer({
    children: [new Table({
      // الفوتر بعرض الورقة بالكامل زي الـPDF: بنطلّعه برّه هوامش الصفحة (420tw يمين + 420tw شمال)
      width: { size: 11906, type: WidthType.DXA },
      indent: { size: -420, type: WidthType.DXA },
      visuallyRightToLeft: isRtl,
      borders: noBorders(),
      // ارتفاع ثابت 11مم زي شريط فوتر الـPDF بالظبط، والقاعدة على آخر الورقة (footer margin = 0)
      rows: [new TableRow({ height: { value: mmTw(11), rule: HeightRule.EXACT }, children: order })],
    })],
  });
}

/** بانر عنوان الامتحان: كتلة حمرا على الجنبين وعنوان أحمر في النص. */
function brandedTitle(request, brand) {
  const { isRtl } = brandedNames(brand);
  const P = BRANDED[isRtl ? 'ar' : 'en'];
  const title = titleForLang((request && request.title) || lb(brand).exam, brand.lang);
  const flag = (width) => new TableCell({
    width: { size: width, type: WidthType.PERCENTAGE },
    shading: { type: ShadingType.CLEAR, fill: P.red, color: 'auto' },
    borders: noBorders(),
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    children: [new Paragraph({
      spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' },
      children: [new TextRun({ text: '', size: 2 })],
    })],
  });
  const middle = new TableCell({
    width: { size: 84, type: WidthType.PERCENTAGE },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 8, color: P.red },
      bottom: { style: BorderStyle.SINGLE, size: 8, color: P.red },
      left: { style: BorderStyle.SINGLE, size: 8, color: P.red },
      right: { style: BorderStyle.SINGLE, size: 8, color: P.red },
    },
    // هوامش أكبر شوية: شريط العنوان في الورد كان ١٠.٧مم مقابل ١٣.٢مم في الـPDF
    margins: { top: 130, bottom: 130, left: 100, right: 100 },
    verticalAlign: VerticalAlign.CENTER,
    children: [new Paragraph({
      bidirectional: isRtl,
      alignment: AlignmentType.CENTER,
      spacing: { before: 0, after: 0 },
      children: mathRuns(title, { size: 30, bold: true, color: P.red }),
    })],
  });
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    visuallyRightToLeft: isRtl,
    borders: noBorders(),
    rows: [new TableRow({
      
      children: [flag(8), middle, flag(8)],
    })],
  });
}

/** سطر بيانات الطالب في برواز فاتح. */
function brandedInfoRow(request, brand) {
  const { isRtl } = brandedNames(brand);
  const P = BRANDED[isRtl ? 'ar' : 'en'];
  const L = lb(brand);
  // سطر منقّط بنفس طريقة الـPDF: علامة تاب بخطوط منقّطة بتوصل لطرف الخلية،
  // والقيمة (الدرجة) بتقف على الطرف — مش نص نقط ثابت زي الأول
  const items = [
    [`${L.name}: `, ''],
    [`${L.klass}: `, ''],
    [`${L.marks}: `, brand.marks ? toDigits(String(brand.marks), isRtl ? 'ar' : 'en') : ''],
  ];
  const cellTab = { type: TabStopType.RIGHT, position: 3300, leader: LeaderType.DOT };

  const border = { style: BorderStyle.SINGLE, size: 6, color: P.infoBorder };
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    visuallyRightToLeft: isRtl,
    borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
    rows: [new TableRow({
      
      children: items.map(([label, value]) => new TableCell({
        shading: { type: ShadingType.CLEAR, fill: P.infoBg, color: 'auto' },
        borders: { top: NO_B, bottom: NO_B, left: NO_B, right: NO_B },
        margins: { top: 70, bottom: 70, left: 90, right: 90 },
        verticalAlign: VerticalAlign.CENTER,
        children: [new Paragraph({
          bidirectional: isRtl,
          alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
          tabStops: [cellTab],
          spacing: { before: 0, after: 0 },
          children: [
            ...mathRuns(label, { size: 24, bold: true, color: '2B2B2B' }),
            new TextRun({ text: '\t', size: 24 }),
            ...(value ? mathRuns(value, { size: 24, bold: true, color: '2B2B2B' }) : []),
          ],
        })],
      })),
    })],
  });
}

function brandedSectionHead(index, color, text, brand) {
  const { isRtl } = brandedNames(brand);
  // الرقم مش بيتكرر في شريط القسم: رقم السؤال بيتكتب مرة واحدة في كارته
  const barCell = new TableCell({
    width: { size: 100, type: WidthType.PERCENTAGE },
    shading: { type: ShadingType.CLEAR, fill: color, color: 'auto' },
    borders: noBorders(),
    margins: { top: mmTw(0.3), bottom: mmTw(0.3), left: mmTw(2), right: mmTw(2) },
    verticalAlign: VerticalAlign.CENTER,
    children: [new Paragraph({
      bidirectional: isRtl,
      alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
      spacing: { before: 0, after: 0, line: mmTw(BS.NUM_PT * 0.3528), lineRule: 'exact' },
      children: mathRuns(text, { size: BS.NUM_PT * 2, bold: true, color: 'FFFFFF' }),
    })],
  });
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    visuallyRightToLeft: isRtl,
    borders: noBorders(),
    rows: [new TableRow({
      
      children: [barCell],
    })],
  });
}

/** كارت السؤال الفرعي: مربع رقم ملوّن + نص على خلفية فاتحة. */
function brandedQuestionBand(number, color, brand, children, opts = {}) {
  const { isRtl } = brandedNames(brand);
  const P = BRANDED[isRtl ? 'ar' : 'en'];
  const numCell = new TableCell({
    width: { size: 5, type: WidthType.PERCENTAGE },
    shading: { type: ShadingType.CLEAR, fill: color, color: 'auto' },
    borders: noBorders(),
    margins: { top: 40, bottom: 40, left: 0, right: 0 },
    verticalAlign: VerticalAlign.CENTER,
    children: [new Paragraph({
      alignment: AlignmentType.CENTER,
      // ارتفاع ثابت للخط: Cairo أطول من Plex وبيكبّر خلية الرقم
      spacing: { before: 0, after: 0, line: 312, lineRule: 'exact' },
      // word joiner بين الخانتين: «١٠» ما تتكسرش على سطرين في خلية الرقم الضيقة
      children: [new TextRun({ text: toDigits(number, isRtl ? 'ar' : 'en').replace(/(?<=[0-9\u0660-\u0669])(?=[0-9\u0660-\u0669])/g, '\u2060'), bold: true, size: 26, color: 'FFFFFF', font: NUM_FONT })],
    })],
  });
  const textCell = new TableCell({
    width: { size: 95, type: WidthType.PERCENTAGE },
    shading: { type: ShadingType.CLEAR, fill: P.band, color: 'auto' },
    borders: noBorders(),
    margins: { top: mmTw(BS.CARD_PAD_MM), bottom: mmTw(BS.CARD_PAD_MM), left: mmTw(BS.CARD_PAD_MM), right: mmTw(BS.CARD_PAD_MM) },
    verticalAlign: VerticalAlign.CENTER,
    children,
  });
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    visuallyRightToLeft: isRtl,
    borders: noBorders(),
    rows: [new TableRow({
      children: isRtl ? [numCell, textCell] : [numCell, textCell],
    })],
  });
}

/** الاختيارات في صف واحد، الحرف في دايرة بلون القسم. */
/** نص السؤال بأرقام الورقة (عربي ٢ / إنجليزي 2) — نفس قاعدة البادجات والعلامات. */
function qText(q, isRtl) {
  return toDigits(cleanText((q && q.text) || ''), isRtl ? 'ar' : 'en');
}

function brandedOptions(options, { color, letters, brand, mark = null }) {
  const { isRtl } = brandedNames(brand);
  const P = BRANDED[isRtl ? 'ar' : 'en'];
  // نفس قاعدة الـPDF: ٤ أعمدة لو الاختيارات قصيرة، وإلا ٢×٢ — ومقاس متدرّج لحد ٨pt
  const cols = brandedOptionCols(options);
  const optPt = BS.optionFontPt(options, cols);
  const width = Math.floor(100 / Math.max(1, cols));
  const cells = options.map((opt, i) => {
    const isCorrect = mark !== null && Number(mark) === i;
    const letter = letters[i] || toDigits(i + 1, isRtl ? 'ar' : 'en');
    return new TableCell({
      width: { size: width, type: WidthType.PERCENTAGE },
      borders: noBorders(),
      margins: { top: 8, bottom: 8, left: 50, right: 50 },
      verticalAlign: VerticalAlign.CENTER,
      children: [new Paragraph({
        bidirectional: isRtl,
        alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
        spacing: { before: 0, after: 0, line: Math.round(optPt * BS.LINE_FACTOR * 20), lineRule: 'exact' },
        children: [
          ...mathRuns(isCorrect ? '\u2713 ' : '', { size: optPt * 2, bold: true, color }),
          // حرف عريان ملوّن زي الـPDF بالظبط — كان بيتحط جوه دايرة في الورد بس
          new TextRun({ text: letter, bold: true, size: optPt * 2, color, font: FONT, rightToLeft: isRtl }),
          new TextRun({ text: '  ', size: optPt * 2, font: FONT }),
          ...mathRuns(toDigits(String(opt), isRtl ? 'ar' : 'en'), { size: optPt * 2, bold: isCorrect, color: isCorrect ? color : P.ink }),
        ],
      })],
    });
  });
  const rows = [];
  for (let i = 0; i < cells.length; i += cols) rows.push(new TableRow({ children: cells.slice(i, i + cols) }));
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    visuallyRightToLeft: isRtl,
    borders: noBorders(),
    rows,
  });
}

/** عدد أعمدة الاختيارات في الورد: ٤ لو كل اختيار بيدخل سطر واحد، وإلا ٢. */
function brandedOptionCols(options) {
  const opts = Array.isArray(options) ? options : [];
  if (opts.length <= 2) return Math.max(1, opts.length);
  const cellMm = (182 / opts.length) - 10;
  if (cellMm < 18) return 2;
  const fits = opts.every((o) => measureMm(String(o || ''), { font: 'amiri-r', size: BS.OPT_PT }) <= cellMm);
  return fits ? opts.length : 2;
}

function brandedAnswerLines(count, brand) {
  const { isRtl } = brandedNames(brand);
  const rows = [];
  // لون الحد بيتغيّر درجة واحدة كل سطر: Word بيدمج الفقرات المتتالية اللي ليها نفس الحد
  const shades = ['9AA6B2', '9AA6B3', '9AA6B4', '9AA6B5'];
  for (let i = 0; i < count; i += 1) {
    rows.push(new Paragraph({
      bidirectional: isRtl,
      spacing: { before: mmTw(BS.ANS_LINE_MM - 0.35), after: 0, line: 20, lineRule: 'exact' },
      indent: { left: 60, right: 60 },
      border: { bottom: { style: BorderStyle.DOTTED, size: 8, color: shades[i % shades.length], space: 2 } },
      children: [new TextRun({ text: '', size: 2 })],
    }));
  }
  return rows;
}

function brandedSectionTitle(kind, index, brand, typeName) {
  return sectionTitle(kind, index, typeName, brand.lang !== 'en');
}

function brandedKindOf(question) {
  return sectionKindOf(question);
}

function spacerTwips(twips) {
  const p = new Paragraph({
    bidirectional: true,
    spacing: { before: 0, after: 0, line: twips, lineRule: 'exact' },
    children: [new TextRun({ text: '', size: 2 })],
  });
  p.__brandedSpacer = true;
  return p;
}

/** تقدير ارتفاع كل بلوك بالتويبس — بيستخدم في توزيع الصفحات بسرعة. */
function brandedEstimate(question, kind, withAnswers) {
  // الارتفاعات دي مقاسة من رندر حقيقي بـ LibreOffice (كارت + المسافة اللي بعده)
  // عدد السطور بالقياس الحقيقي للعرض المتاح (أدق من تقدير عدد الحروف)
  const textWmm = 186 - 10 - 2 * BS.CARD_PAD_MM;
  const lines = Math.max(1, Math.ceil(measureMm(String(question.text || ''), { font: 'amiri-r', size: BS.Q_PT }) / textWmm));
  let h = 500 + (lines - 1) * Math.round(BS.Q_PT * BS.LINE_FACTOR * 20);
  // الأرقام دي معايرة على رندر حقيقي للـDOCX (اختيارات 16.3مم، صح/خطأ 10مم، مقالي 18.8مم)
  if (kind === 'options') h += 380;
  else if (kind === 'truefalse') h += 70;
  else h += withAnswers ? 250 : 470;
  return h;
}

// أقصى ارتفاع للمحتوى في صفحة A4 بالتويبس (بعد الهيدر والفوتر)
const BRANDED_USABLE = Math.round(BS.USABLE_MM * 56.6929);

/**
 * مساحة قسم جديد: بتتوسّع لحد SEC_LEAD_MM لو فيه فراغ، وبتصغر لصفر لو المحتوى مضغوط.
 * نفس الرقم بيتستخدم في الـDOCX وفي خطة الصفحات اللي الـPDF بيمشي عليها.
 */
function brandedLeadMm(groups, withAnswers) {
  if (!groups.length) return 0;
  const qH = groups.reduce((sum, g) => sum + g.items.reduce((s2, q) => s2 + brandedEstimate(q, g.kind, withAnswers), 0), 0);
  const headTw = groups.length * mmTw(BS.SEC_BAR_MM + BS.SEC_GAP_MM);
  const avail = BRANDED_USABLE - headTw - qH;
  if (groups.length < 2) return 0;
  // بنسيب هامش أمان 5مم عشان آخر فقرة ما تتزقش لصفحة تانية في الوورد
  const per = ((avail - mmTw(5)) / (groups.length - 1)) / MM_TW;
  return Math.max(0, Math.min(BS.SEC_LEAD_MM, per));
}

async function buildBrandedDoc({ request, brand, questions = [], withAnswers = false }) {
  if (!isDefaultDesign(brand.design)) {
    return buildDesignDoc({ request, brand, questions, withAnswers });
  }
  const { isRtl } = brandedNames(brand);
  const P = BRANDED[isRtl ? 'ar' : 'en'];
  const letters = brand.letters || (isRtl ? OPTION_LETTERS : LATIN_LETTERS);

  // تجميع الأسئلة في أقسام حسب النوع مع الحفاظ على الترتيب
  // كل نوع سؤال في قسمه: التجميع على نوع السؤال نفسه مش على شكل الإجابة
  const palette = (brand.design && brand.design.colors && Array.isArray(brand.design.colors.sections))
    ? brand.design.colors.sections
    : P.sections;
  // لونين بس في التصميم الافتراضي: أحمر للاختيار من متعدد، بنفسجي لصح/خطأ — حسب نوع السؤال
  const sectionColorFor = (kind) => (brand.design ? palette[0] : BS.sectionColor(kind));
  const groups = [];
  questions.forEach((q) => {
    const key = sectionKey(q);
    const kind = brandedKindOf(q);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(q);
    else groups.push({ key, kind, typeName: String(q.type_name || '').trim(), items: [q] });
  });

  // بلوكات الصفحة: عنوان قسم أو سؤال
  const blocks = [];
  let qNo = 0;
  groups.forEach((group, gi) => {
    blocks.push({ type: 'head', index: gi, kind: group.kind, typeName: group.typeName, h: 760 });
    group.items.forEach((q, qi) => {
      qNo += 1;
      blocks.push({
        type: 'q', q, index: gi, number: qNo, kind: group.kind, typeName: group.typeName,
        h: brandedEstimate(q, group.kind, withAnswers),
      });
    });
  });

  const planPages = docxPagePlan({ brand, questions, withAnswers });
  const body = [];
  body.push(brandedTitle(request, brand));
  body.push(spacerTwips(mmTw(BS.SEC_GAP_MM)));
  body.push(brandedInfoRow(request, brand));
  // نفس مساحة الـPDF بين بوكس البيانات وأول شريط قسم
  body.push(spacerTwips(mmTw(BS.FIRST_HEAD_MM)));
  let headsSoFar = 0;
  let lastPlanPage = 0;
  // آخر صفحة: بنوزّع الفراغ الفاضل بين الكروت عشان تتفرد زي الـPDF
  const planLast = planPages && planPages.length ? Math.max(...planPages) : 0;
  const lastPageQs = planPages ? planPages.filter((p) => p === planLast).length : 0;
  const lastPageH = planPages
    ? blocks.filter((b, bi) => b.type === 'q' && planPages[blocks.filter((x) => x.type === 'q').indexOf(b)] === planLast)
      .reduce((sum, b) => sum + b.h, 0)
    : 0;
  // بس لما الورقة أكتر من صفحة: صفحة واحدة أصلًا مليانة، والزيادة كانت بتطلّع صفحة تانية
  const lastPageExtraTw = (planLast > 0 && lastPageQs > 1)
    ? Math.max(0, Math.min(mmTw(6), Math.round((((BRANDED_USABLE - BS.WORD_SAFETY_MM) - lastPageH) * 0.9) / (lastPageQs - 1) + mmTw(1))))
    : 0;
  // صفحة أول سؤال في كل قسم حسب الخطة — عشان شريط القسم ينزل معاه مش يفضل لوحده
  const firstPageOfSection = new Map();
  {
    let qi2 = 0;
    blocks.forEach((b) => {
      if (b.type !== 'q') return;
      if (!firstPageOfSection.has(b.index) && planPages && planPages[qi2] != null) firstPageOfSection.set(b.index, planPages[qi2]);
      qi2 += 1;
    });
  }
  // فاصل صفحة: بنسجّل بداية كل صفحة، وبعد البناء بنعمل سكشن لكل صفحة
  // (سكشن لكل صفحة = فوتر بنص ثابت «١ من ٢» بأرقام عربي-هندي زي الـPDF)
  const pageBreaks = [];
  const breakHere = () => {
    if (pageBreaks.length === 0 && body.length > 0) pageBreaks.push(body.length);
    else if (body.length > (pageBreaks[pageBreaks.length - 1] || 0)) pageBreaks.push(body.length);
  };
  // مساحة القسم بتتظبط على الفراغ الحقيقي — نفس الرقم اللي الـPDF بيمشي عليه
  // نفس رقم الخطة بالظبط (لو الخطة محسوبة) عشان الـDOCX والـPDF يمشوا على مسافة واحدة
  const leadMm = planPages && planPages.leadMm != null ? planPages.leadMm : brandedLeadMm(groups, withAnswers);
  const leadTw = mmTw(leadMm);
  const pushSectionHead = (gi, kind, color, typeName, lead = true) => {
    if (lead && headsSoFar > 0 && leadTw > 0) body.push(spacerTwips(leadTw));
    body.push(brandedSectionHead(gi, color, brandedSectionTitle(kind, gi, brand, typeName), brand));
    body.push(spacerTwips(mmTw(BS.SEC_GAP_MM)));
    headsSoFar += 1;
  };

  // توزيع الصفحات بالتساوي: بنحسب ارتفاع كل بلوك وبنقطّع عند أقرب نقطة للنص المستهدف،
  // عشان مايطلعش صفحة فيها سؤال أو اتنين والباقي فاضي
  const headH = 2200;
  const headBlockH = 900;
  const totalH = blocks.reduce((a, b) => a + (b.type === 'head' ? headBlockH : b.h), headH);
  // الخطة المشتركة هي المصدر الوحيد لتقسيم الصفحات — التقدير القديم بيتجاهلها
  const pageCount = planPages && planPages.length
    ? Math.max(1, Math.max(...planPages) + 1)
    : Math.max(1, Math.ceil(totalH / (BRANDED_USABLE * 1.06)));
  if (process.env.BRANDED_DEBUG) console.error('DEBUG', JSON.stringify({ totalH, pageCount, headH, n: blocks.length }));
  const pageTarget = totalH / pageCount;
  const started = new Set();
  let usedH = headH;
  let remainingH = totalH;
  let pageIdx = 0;
  let pendingHead = null;
  let maxThisPage = Math.min(BRANDED_USABLE * 0.95, remainingH - (pageCount - 1) * (BRANDED_USABLE * 0.35));

  blocks.forEach((b) => {
    if (b.type === 'head') { pendingHead = b; return; }
    const h = b.h + (pendingHead ? headBlockH : 0);
    // بنملا الصفحة لآخرها، بس بنسيب لكل صفحة جاية حد أدنى معقول
    // عشان مايبقاش فيه صفحة شبه فاضية في الآخر
    if (!planPages && pageIdx < pageCount - 1 && usedH + h > Math.max(maxThisPage, BRANDED_USABLE * 0.35)) {
      // (مفيش page break صريح: الأقسام بتتدفق عشان الموبايل مايعملش صفحة لكل حاجة)
      pageIdx += 1;
      usedH = 0;
      maxThisPage = Math.min(BRANDED_USABLE * 0.95, remainingH - (pageCount - pageIdx - 1) * (BRANDED_USABLE * 0.35));
      // القسم اللي اتقسم على صفحتين: بنعيد شريط القسم في أول الصفحة الجديدة
      // عشان الصفحة ما تبدأش بسؤال من غير عنوان القسم
      if (started.has(b.index)) {
        const c = sectionColorFor(b.kind);
        pushSectionHead(b.index, b.kind, c, b.typeName, false);
        usedH += headBlockH;
      }
    }
    if (b.type === 'q' && planPages && planPages[blocks.filter((x) => x.type === 'q').indexOf(b)] > lastPlanPage) {
      lastPlanPage = planPages[blocks.filter((x) => x.type === 'q').indexOf(b)];
      breakHere();
    }
    if (pendingHead) {
      const c = sectionColorFor(pendingHead.kind);
      pushSectionHead(pendingHead.index, pendingHead.kind, c, pendingHead.typeName);
      usedH += headBlockH;
      remainingH -= headBlockH;
      started.add(pendingHead.index);
      pendingHead = null;
    }
    usedH += b.h;
    remainingH -= b.h;
    if (b.type === 'head') {
      const color = sectionColorFor(b.kind);
      // شريط القسم ما يقعدش آخر صفحة لوحده: بينزل أول الصفحة اللي فيها أول سؤال منه
      const targetPage = firstPageOfSection.has(b.index) ? firstPageOfSection.get(b.index) : lastPlanPage;
      if (targetPage > lastPlanPage) { lastPlanPage = targetPage; breakHere(); }
      pushSectionHead(b.index, b.kind, color, b.typeName);
      return;
    }
    {
      const color = sectionColorFor(b.kind);
      const question = b.q;
      const bandChildren = [new Paragraph({
        bidirectional: isRtl,
        alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
        spacing: { before: 0, after: 0, line: Math.round(BS.Q_PT * BS.LINE_FACTOR * 20), lineRule: 'exact' },
        children: mathRuns(qText(question, isRtl), { size: BS.Q_PT * 2, bold: true, color: P.ink }),
      })];
      // صح/خطأ: قوس واحد في آخر العبارة، والطالب يحط جواه ✓ أو ✗ (وفي نموذج الإجابة بنحطها إحنا)
      if (b.kind === 'truefalse') {
        const isTrue = String(question.tf_answer || question.model_answer || '').trim() === 'true';
        const mark = withAnswers ? (isTrue ? '\u221A' : '\u00D7') : ' ';
        bandChildren[0] = new Paragraph({
          bidirectional: isRtl,
          alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
          spacing: { before: 0, after: 0, line: Math.round(BS.Q_PT * BS.LINE_FACTOR * 20), lineRule: 'exact' },
          children: [
            ...mathRuns(qText(question, isRtl), { size: BS.Q_PT * 2, bold: true, color: P.ink }),
            // قوس عادي ( ) زي ما أحمد طلب — مسافة غير قابلة للكسر عشان القوسين ما ينزلوش لوحدهم سطر
            ...mathRuns(`\u00A0\u00A0\u00A0( ${mark} )`, { size: BS.Q_PT * 2, bold: true, color: withAnswers ? color : P.ink }),
          ],
        });
      }
      if (false) {
        const isTrue = String(question.tf_answer || question.model_answer || '').trim() === 'true';
        // قوس فاضي الطالب يحط فيه العلامة: ( ) صح    ( ) خطأ — وفي نموذج الإجابة (✓) على الصح
        const box = (v) => (withAnswers && isTrue === v ? '\u221A' : ' ');
        const picked = (v) => withAnswers && isTrue === v;
        bandChildren.push(new Paragraph({
          bidirectional: isRtl,
          alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
          spacing: { before: 40, after: 0, line: 240 },
          children: [
            ...mathRuns(isRtl ? `${lb(brand).true} (${box(true)})` : `(${box(true)}) ${lb(brand).true}`, { size: 28, bold: true, color: picked(true) ? color : P.ink }),
            ...mathRuns('        ', { size: 28 }),
            ...mathRuns(isRtl ? `${lb(brand).false} (${box(false)})` : `(${box(false)}) ${lb(brand).false}`, { size: 28, bold: true, color: picked(false) ? color : P.ink }),
          ],
        }));
      }
      // سؤال مقالي: الإجابة (أو سطور الإجابة) جوه نفس الكارت، عشان مايحصلش سطر إجابة لوحده في صفحة
      if (b.kind === 'text') {
        if (withAnswers) {
          const answer = answerText(question, letters);
          bandChildren.push(new Paragraph({
            bidirectional: isRtl,
            alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
            spacing: { before: 120, after: 0, line: 250 },
            children: mathRuns(`\u2713 ${answer}`, { size: STYLE.OPTION_PT * 2, color }),
          }));
        } else {
          bandChildren.push(spacerTwips(mmTw(BS.Q_AFTER_MM)));
          brandedAnswerLines((brand.design && brand.design.answers && brand.design.answers.lines) || BS.ANS_LINES, brand).forEach((p) => bandChildren.push(p));
        }
      }

      // الاختيارات جوه كارت السؤال نفسه — نفس تقسيمة الـPDF (حشو، صف، مسافات)
      if (b.kind === 'options') {
        bandChildren.push(spacerTwips(mmTw(BS.OPT_TOP_MM)));
        bandChildren.push(brandedOptions(question.options || [], {
          color, letters, brand, mark: withAnswers ? question.correct_index : null,
        }));
      }

      body.push(brandedQuestionBand(b.number, color, brand, bandChildren));
      body.push(spacerTwips(mmTw(BS.CARD_GAP_MM)));
      if (lastPageExtraTw > 0 && planPages && planPages[blocks.filter((x) => x.type === 'q').indexOf(b)] === planLast) {
        body.push(spacerTwips(lastPageExtraTw));
      }
    }
  });

  // مسافة آخر سؤال مش لازمة — ساعات بتزقّد سطر صغير لصفحة تانية
  while (body.length && body[body.length - 1] && body[body.length - 1].__brandedSpacer) body.pop();

  // Word لازم فقرة بعد آخر جدول؛ بنخليها سطر دقيق صغير عشان ما تتزقش لصفحة تانية
  body.push(new Paragraph({
    bidirectional: isRtl,
    spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' },
    children: [new TextRun({ text: '', size: 2 })],
  }));

  if (!questions.length) {
    body.push(line([rtl(lb(brand).noQuestions, { size: 26, color: '7A8794' })]));
  }

  // تقسيم الصفحات على سكاشن: كل سكشن = صفحة، وفوترة بنص ثابت عربي-هندي
  const pageChunks = [];
  {
    let st = 0;
    pageBreaks.forEach((idx) => {
      if (idx > st && idx <= body.length) { pageChunks.push(body.slice(st, idx)); st = idx; }
    });
    pageChunks.push(body.slice(st));
  }
  const tailParagraph = () => new Paragraph({
    bidirectional: isRtl,
    spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' },
    children: [new TextRun({ text: '', size: 2 })],
  });
  const totalPages = pageChunks.length;
  const pageWord = isRtl ? 'من' : 'of';
  const sections = pageChunks.map((children, i) => ({
    properties: {
      type: i === 0 ? undefined : 'nextPage',
      page: {
        // footer: 0 عشان شريط الفوتر يلزق في آخر الورقة زي الـPDF (كان 300 = 5.3مم فراغ أبيض تحته)
        margin: { top: 900, right: 420, bottom: 900, left: 420, header: 0, footer: 0 },
      },
    },
    headers: { default: brandedHeader({ brand }) },
    footers: {
      default: brandedFooter({
        brand,
        // التصميم الافتراضي في الـPDF من غير بادئة: «١ من ٢» / «1 of 2» — الورد لازم يطابقها بالحرف
        pageLabel: `${toDigits(i + 1, isRtl ? 'ar' : 'en')} ${pageWord} ${toDigits(totalPages, isRtl ? 'ar' : 'en')}`,
      }),
    },
    children: [...children, tailParagraph()],
  }));

  const doc = new Document({
    creator: brand.name || 'ورّاق',
    title: (request && request.title) || lb(brand).exam,
    styles: { default: { document: { run: { font: FONT, size: 26 } } } },
    sections,
  });

  return Packer.toBuffer(doc)
    .then((buf) => postProcess(buf, { mathSize: 20, fontFamily: 'amiri' }))
    .then((buf) => (brand && brand.lang === 'en' ? forceLtrDocx(buf) : buf));
}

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

  // كل الحسابات بتطلع من محرك الديزاين — نفس الورقة اللي الـPDF بيطلعها بالظبط،
  // سواء فيه قالب محفوظ أو الافتراضي (كان الافتراضي بيروح على القوالب القديمة)
  {
    const buf = await buildDesignDoc({ request, brand: head, questions, withAnswers });
    return head.lang === 'en' ? forceLtrDocx(buf) : buf;
  }

  if (safeTemplate === 'sheet') {
    const buf = await buildSheetDoc({ request, brand: head, questions, withAnswers });
    return head.lang === 'en' ? forceLtrDocx(buf) : buf;
  }

  if (safeTemplate === 'cards') {
    return buildCardsDoc({ request, brand: head, questions, withAnswers });
  }

  if (safeTemplate === 'branded') {
    return buildBrandedDoc({ request, brand: head, questions, withAnswers });
  }

  const body = [];

  body.push(new Paragraph({
    bidirectional: true,
    alignment: AlignmentType.CENTER,
    spacing: { before: 200, after: 140 },
    border: {
      top: { style: BorderStyle.SINGLE, size: 12, color: '2E5F8A', space: 6 },
      bottom: { style: BorderStyle.SINGLE, size: 12, color: '2E5F8A', space: 6 },
    },
    children: [rtl(titleForLang(request && request.title ? request.title : lb(brand).exam, brand.lang), { bold: true, size: 30, color: '2E5F8A' })],
  }));

  body.push(new Paragraph({
    bidirectional: true,
    alignment: AlignmentType.CENTER,
    spacing: { after: 240 },
    children: [rtl(withAnswers ? lb(brand).model : lb(brand).student, { size: 26, color: '5A6B7A' })],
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
      children: [rtl(group.label, { bold: true, size: 26, color })],
    }));

    group.items.forEach((question) => {
      counter += 1;
      body.push(new Paragraph({
        bidirectional: true,
        alignment: AlignmentType.RIGHT,
        spacing: { before: 14, after: 26 + spread, line: 265 },
        children: [
          // رقم السؤال في دايرة/بادج بنفسجي زي التصميم
          new TextRun({
            text: ` ${counter} `, bold: true, size: 26, color: 'FFFFFF', font: FONT,
            shading: { type: ShadingType.CLEAR, fill: '2E5F8A', color: 'auto' },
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
                      size: 26, bold: isCorrect, color: isCorrect ? color : '0C2230',
                    }),
                    ...mathRuns(opt, {
                      size: 26, bold: isCorrect, color: isCorrect ? color : '0C2230',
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

  // مسافة آخر سؤال مش لازمة — ساعات بتزقّد سطر صغير لصفحة تانية
  while (body.length && body[body.length - 1] && body[body.length - 1].__brandedSpacer) body.pop();

  if (!questions.length) {
    body.push(line([rtl(lb(brand).noQuestions, { size: 26, color: '7A8794' })]));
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
    .then((buf) => postProcess(buf, { mathSize: 24, fontFamily: 'amiri' }))
    .then((buf) => (brand && brand.lang === 'en' ? forceLtrDocx(buf) : buf));
}


/* ===================== مسار الديزاين المخصص ===================== */
// كل المقاسات بتتقري من brand.design (مليمتر) وبتتحوّل هنا. مفيش أرقام سحرية.

const MM_TW = 56.6929;              // تويبس في المليمتر
const mmTw = (mm) => Math.round(Number(mm) * MM_TW);
const mmPx = (mm) => Math.round(Number(mm) * 3.7795); // بكسل عند 96dpi لصور الـWord


// الشكل المدوّر: Word بيرسمه كشكل حقيقي (roundRect) مش حدود خلية، فبيطلع مدوّر زي التصميم.
const CONTENT_PX = Math.round(186 * 3.7795); // عرض النص في A4 بعد هوامش ١٢ مم
const CORNER_ADJ = 10;

function roundedShape({ widthPx, fill, lineColor, lineMm, children, padMm = 3, contentPt = 0, heightMm = 0 }) {
  // fitText بيقيس أول فقرة بس، فلو الشكل جواه أكتر من سطر أو خط أكبر بنحسب الارتفاع بنفسنا
  const padPt = Number(padMm) * 2.8346; // الهوامش الداخلية للشكل بالبوينت
  const heightPx = heightMm > 0
    ? Math.round(Number(heightMm) * 3.7795)
    : (contentPt > 0 ? Math.ceil((Number(contentPt) + Number(padMm) * 2.8346 * 2) * (96 / 72)) : 'fitText');
  return new Paragraph({
    spacing: { before: 0, after: 0 },
    children: [new ShapeRun({
      type: 'roundedRectangle',
      adjustments: { cornerRadius: CORNER_ADJ },
      transformation: { width: Math.round(widthPx), height: heightPx },
      fill: fill ? { color: String(fill).replace('#', '') } : { color: 'FFFFFF' },
      line: { color: String(lineColor).replace('#', ''), width: Math.max(0.5, Number(lineMm) * 2.835) },
      textOptions: {
        margins: { top: padPt, bottom: padPt, left: padPt, right: padPt },
        verticalAnchor: 'ctr',
        noAutoFit: true,
      },
      children,
    })],
  });
}

const DESIGN_FONT = 'Amiri';

// صندوق بخلفية وإطار كخلية جدول عادية — النص جواها فقرة عادية مش textbox
// (الـtextbox في LibreOffice كان بيكسّر شكل الحروف العربية)
function boxTable({ fill = 'FFFFFF', lineColor, lineMm = 0.35, padMm = 3, children }) {
  const b = designBoxBorder(lineColor, lineMm);
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: b,
    rows: [new TableRow({
      children: [new TableCell({
        shading: { type: ShadingType.CLEAR, fill: String(fill).replace('#', ''), color: 'auto' },
        borders: b,
        margins: { top: mmTw(padMm), bottom: mmTw(padMm), left: mmTw(padMm), right: mmTw(padMm) },
        children,
      })],
    })],
  });
}

// نفس الصندوق لكن كخصائص خلية موجودة (عشان صف البيانات والاختيارات)
function boxedCellProps({ fill, lineColor, lineMm = 0.35, padMm = 2 }) {
  return {
    shading: { type: ShadingType.CLEAR, fill: String(fill).replace('#', ''), color: 'auto' },
    borders: designBoxBorder(lineColor, lineMm),
    margins: { top: mmTw(padMm), bottom: mmTw(padMm), left: mmTw(padMm), right: mmTw(padMm) },
  };
}

/** run عادي بخط الورقة — من غير OMML، فالأرقام العربية بتطلع بنفس مقاس النص. */
function plainRuns(text, { size = 26, bold = false, color = '0C2230', rtlText = true } = {}) {
  const src = String(text == null ? '' : text);
  if (!src) return [];
  return [new TextRun({
    text: src,
    bold,
    size,
    color: String(color).replace('#', ''),
    font: { ascii: DESIGN_FONT, hAnsi: DESIGN_FONT, cs: DESIGN_FONT, eastAsia: DESIGN_FONT },
    rightToLeft: rtlText,
    language: rtlText ? { value: 'ar-EG', bidirectional: 'ar-EG' } : { value: 'en-US' },
  })];
}

function designBoxBorder(color, mm) {
  const size = Math.max(2, Math.round(mmTw(mm) / 2.8)); // تقريبًا: 0.35مم = 2 (حدود Word بالثُمن بوينت)
  const b = { style: BorderStyle.SINGLE, size, color: String(color).replace('#', '') };
  return { top: b, bottom: b, left: b, right: b };
}

function designHeader({ brand, assets }) {
  const { isRtl, name, subject, tag } = brandedNames(brand);
  const D = brand.design;
  const H = D.header;
  const badge = assets && assets.letter;
  const sub = BS.designHeaderSub(brand);

  const textCell = new TableCell({
    width: { size: badge ? 74 : 100, type: WidthType.PERCENTAGE },
    shading: { type: ShadingType.CLEAR, fill: D.colors.primary, color: 'auto' },
    // حدود بلون الهيدر نفسه: LibreOffice بيرسم خط أبيض رفيع بين خانتين متجاورتين لو الحدود none
    borders: headerCellBorders(D.colors.primary),
    margins: { top: 0, bottom: 0, left: mmTw(12), right: mmTw(8) },
    verticalAlign: VerticalAlign.CENTER,
    children: [
      // الهيدر محاذي للشمال، فبنخليه LTR عشان الاسم المخلوط (عربي + لاتيني) يترتب زي الـPDF
      new Paragraph({
        alignment: AlignmentType.LEFT,
        spacing: { before: 0, after: 40 },
        children: plainRuns(name, { size: H.namePt * 2, bold: true, color: 'FFFFFF', rtlText: !/[A-Za-z]/.test(name) }),
      }),
      ...(sub ? [new Paragraph({
        alignment: AlignmentType.LEFT,
        spacing: { before: 0, after: 0 },
        children: plainRuns(sub, { size: H.subPt * 2, color: 'D9E8E5', rtlText: !/[A-Za-z]/.test(sub) }),
      })] : []),
    ],
  });

  const badgeCell = new TableCell({
    width: { size: badge ? 26 : 1, type: WidthType.PERCENTAGE },
    shading: { type: ShadingType.CLEAR, fill: D.colors.primary, color: 'auto' },
    // حدود بلون الهيدر نفسه: LibreOffice بيرسم خط أبيض رفيع بين خانتين متجاورتين لو الحدود none
    borders: headerCellBorders(D.colors.primary),
    margins: { top: 0, bottom: 0, left: mmTw(8), right: mmTw(12) },
    verticalAlign: VerticalAlign.CENTER,
    children: [new Paragraph({
      alignment: AlignmentType.RIGHT,
      spacing: { before: 0, after: 0 },
      children: badge
        ? [new ImageRun({ type: 'png', data: badge, transformation: { width: mmPx(H.badgeMm), height: mmPx(H.badgeMm) } })]
        : [],
    })],
  });

  const band = new Table({
    width: { size: mmTw(210), type: WidthType.DXA },
    visuallyRightToLeft: isRtl,
    indent: { size: mmTw(-12), type: WidthType.DXA },
    borders: noBorders(),
    rows: [new TableRow({
      height: { value: mmTw(H.heightMm), rule: 'exact' },
      children: isRtl ? [badgeCell, textCell] : [textCell, badgeCell],
    })],
  });

  const stripe = new Table({
    width: { size: mmTw(210), type: WidthType.DXA },
    indent: { size: mmTw(-12), type: WidthType.DXA },
    borders: noBorders(),
    rows: [new TableRow({
      height: { value: mmTw(H.stripeMm), rule: 'exact' },
      children: [new TableCell({
        shading: { type: ShadingType.CLEAR, fill: D.colors.gold, color: 'auto' },
        borders: noBorders(),
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        children: [new Paragraph({ spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' }, children: [new TextRun({ text: '', size: 2 })] })],
      })],
    })],
  });

  return new Header({ children: [band, stripe] });
}

function designTitleBlock(request, brand) {
  const { isRtl } = brandedNames(brand);
  const D = brand.design;
  const T = D.title;
  const L = lb(brand);
  const title = titleForLang((request && request.title) || L.exam, brand.lang);
  const sub = (request && (request.subtitle || request.note)) || '';
  const inner = [
    new Paragraph({
      bidirectional: isRtl,
      alignment: AlignmentType.CENTER,
      spacing: { before: 0, after: 40 },
      children: plainRuns(title, { size: T.sizePt * 2, bold: true, color: D.colors.accent }),
    }),
  ];
  if (sub) {
    inner.push(new Paragraph({
      bidirectional: isRtl,
      alignment: AlignmentType.CENTER,
      spacing: { before: 0, after: 0 },
      children: plainRuns(sub, { size: T.subPt * 2, color: D.colors.muted }),
    }));
  }
  if (!T.box) {
    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      visuallyRightToLeft: isRtl,
      borders: noBorders(),
      rows: [new TableRow({ children: [new TableCell({ borders: noBorders(), children: inner })] })],
    });
  }
  return boxTable({
    fill: 'FFFFFF',
    lineColor: D.colors.accent,
    lineMm: T.borderMm,
    padMm: T.paddingMm,
    children: inner,
  });
}

function isNumericValue(v) { return /^[\s\u00A0\u0660-\u06690-9.,]+$/.test(String(v || '')); }

function designInfoRow(request, brand) {
  const { isRtl } = brandedNames(brand);
  const D = brand.design;
  const I = D.info;
  const L = lb(brand);
  const dotted = '..........';
  const gapPx = Math.round(I.gapMm * 3.7795);
  const cellPx = Math.floor((CONTENT_PX - gapPx * 2) / 3);
  const items = [
    [`${L.name}:`, dotted],
    [`${L.klass}:`, dotted],
    [`${L.marks}:`, brand.marks ? toDigits(brand.marks, brand.lang === 'en' ? 'en' : 'ar') : dotted],
  ];
  const cells = items.map(([label, value]) => new TableCell({
    width: { size: Math.floor(100 / items.length), type: WidthType.PERCENTAGE },
    ...boxedCellProps({ fill: I.fill, lineColor: I.border, lineMm: 0.5, padMm: 1.6 }),
    verticalAlign: VerticalAlign.CENTER,
    // خط Cairo بيحجز نازلة كبيرة فالنص بيقع في أعلى سطر الصندوق — هامش علوي أكبر وسفلي أصغر
    // بيسنّده في النص من غير ما يتغيّر ارتفاع الصندوق (٩مم)
    margins: { top: mmTw(1.6), bottom: mmTw(0.4), left: mmTw(1.6), right: mmTw(1.6) },
    children: [
      // فقرة فاصلة صغيرة: LibreOffice بيتجاهل هامش الخلية العلوي وvAlign هنا، فبنرفع النص
      // لتحت بفقرة فاضية بارتفاع محسوب (٤pt) بدل ما يلزق في الحد العلوي
      new Paragraph({ spacing: { before: 0, after: 0, line: 120, lineRule: 'exact' }, children: [new TextRun({ text: '', size: 4 })] }),
      new Paragraph({
        bidirectional: isRtl,
        alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
        spacing: { before: 0, after: 0, line: 240, lineRule: 'exact' },
        children: [
          ...plainRuns(label, { size: I.sizePt * 2, bold: true, color: D.colors.ink }),
          // الأرقام العربية الهندية في Cairo بترسم أصغر من النص — بنكبّرها عشان تتساوى معاه
          ...plainRuns(` ${value}`, { size: I.sizePt * 2 * (isNumericValue(value) ? 1.2 : 1), color: D.colors.muted }),
        ],
    })],
  }));
  // الصف في الأصل تلات صناديق منفصلة (زي الـPDF) — خلية فاصلة رقيقة بين كل صندوقين
  // الفاصل بين الصناديق بعرض gapMm زي الـPDF بالظبط (مش نسبة ٢٪)
  const gapCell = () => new TableCell({
    width: { size: mmTw(I.gapMm), type: WidthType.DXA },
    borders: noBorders(),
    children: [new Paragraph({ spacing: { before: 0, after: 0 }, children: [new TextRun({ text: '', size: 2 })] })],
  });
  const spaced = cells.length === 3 ? [cells[0], gapCell(), cells[1], gapCell(), cells[2]] : cells;
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    visuallyRightToLeft: isRtl,
    borders: noBorders(),
    // نفس ارتفاع صندوق البيانات في الـPDF (info.heightMm) — كان في الورد بيطلع أقصر وأفطس
    // exact كان بيقصّ أعلى النص العربي (Cairo أطول من Plex) — atLeast بيسيب الصف يكبر
    rows: [new TableRow({ height: { value: mmTw(I.heightMm), rule: HeightRule.ATLEAST }, children: spaced })],
  });
}

function designSectionHead(index, color, text, brand, assets, breakBefore = false) {
  const { isRtl } = brandedNames(brand);
  const D = brand.design;
  const S = D.section;
  const numGlyph = toDigits(index + 1, brand.lang === 'en' ? 'en' : 'ar');
  const img = assets && assets.numbers && (assets.numbers.get(numGlyph) || assets.numbers.get(String(index + 1)));
  const titleSize = (S.sizePt || 13) * 2;
  // عرض الخط الذهبي = عرض نص العنوان بالظبط (مقاس بنفس خط الورقة)
  const titleMm = measureMm(text, { font: 'amiri-b', size: titleSize / 2 });
  const underlinePx = Math.max(24, Math.round((titleMm + 3) * 3.7795));
  const titleCell = new TableCell({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: noBorders(),
    margins: { top: mmTw(0.5), bottom: 0, left: mmTw(2), right: mmTw(2) },
    verticalAlign: VerticalAlign.BOTTOM,
    children: [
      new Paragraph({
        bidirectional: isRtl,
        alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
        spacing: { before: 0, after: 0 },
        children: plainRuns(text, { size: titleSize, bold: true, color: D.colors.primary }),
      }),
      ...(S.underline ? [new Paragraph({
        alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
        keepNext: true,
        // ارتفاع السطر مضبوط على ارتفاع الخط الذهبي نفسه — السطر الافتراضي بيسيب ~٥مم فراغ تحت العنوان
        spacing: { before: 30, after: 0, line: 70, lineRule: 'exact' },
        children: [new ShapeRun({
          type: 'rectangle',
          transformation: { width: underlinePx, height: Math.max(4, Math.round(mmPx(0.8))) },
          fill: { color: String(D.colors.gold).replace('#', '') },
          line: { color: String(D.colors.gold).replace('#', ''), width: 0 },
          children: [new Paragraph({ children: [new TextRun({ text: '', size: 2 })] })],
        })],
      })] : []),
    ],
  });
  const badgeCell = new TableCell({
    width: { size: 10, type: WidthType.PERCENTAGE },
    borders: noBorders(),
    margins: { top: mmTw(0.5), bottom: mmTw(0.5), left: mmTw(1), right: mmTw(1) },
    verticalAlign: VerticalAlign.TOP,
    children: [new Paragraph({
      alignment: AlignmentType.CENTER,
      pageBreakBefore: !!breakBefore,
      spacing: { before: 0, after: 0 },
      children: img
        ? [new ImageRun({ type: 'png', data: img, transformation: { width: mmPx(S.circleMm), height: mmPx(S.circleMm) } })]
        : [new TextRun({ text: String(index + 1), bold: true, size: titleSize, color, font: DESIGN_FONT })],
    })],
  });
  const filler = new TableCell({
    width: { size: 6, type: WidthType.PERCENTAGE },
    borders: noBorders(),
    children: [new Paragraph({ spacing: { before: 0, after: 0 }, children: [new TextRun({ text: '', size: 2 })] })],
  });
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    visuallyRightToLeft: isRtl,
    borders: noBorders(),
    // الدايرة الأول وبعدها العنوان ملزوق جنبها في الاتجاهين
    rows: [new TableRow({ children: [badgeCell, titleCell, filler] })],
  });
}

function designOptions(options, { brand, letters, mark = null, color }) {
  const { isRtl } = brandedNames(brand);
  const D = brand.design;
  const O = D.options;
  const cols = O.columns;
  const gapPx = Math.round(O.gapMm * 3.7795);
  const cellPx = Math.floor((CONTENT_PX - gapPx * (cols - 1)) / cols);
  // موضع التاب: طرف الصندوق الشمال (بالتويبس) — بيحط الحرف في آخر الصندوق
  const tabPos = Math.round(cellPx * 15 * 0.84);
  const rows = [];
  for (let i = 0; i < options.length; i += cols) {
    const slice = options.slice(i, i + cols);
    const cells = slice.map((opt, j) => {
      const idx = i + j;
      const isCorrect = mark !== null && Number(mark) === idx;
      const letter = letters[idx] || String(idx + 1);
      const inner = new Paragraph({
        bidirectional: isRtl,
        alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
        spacing: { before: 0, after: 0 },
        tabStops: [{ type: TabStopType.RIGHT, position: tabPos }],
        // الحرف الأول في الفقرة بيظهر على جهة البداية: يمين في العربي وشمال في الإنجليزي —
        // نفس ترتيب الـPDF. قبل كده كان بيتزقّ بطاب على الطرف التاني في العربي.
        children: [
          // مفيش ✓ هنا: الاختيار الصحيح بيتعلّم بالخط العريض واللون في الـPDF
          // وفي الوورد على السواء، وعلامة ✓/✗ في الورقة محفوظة لأسئلة صح/خطأ.
          // الحرف بنفس حجم نص الاختيار، غامق، بلون الهوية، وبعده «)» — زي الـPDF بالظبط
          ...plainRuns(letter + ') ', { size: Math.round(O.sizePt * 2), bold: true, color: D.colors.primary }),
          ...plainRuns(opt, { size: O.sizePt * 2, bold: isCorrect, color: isCorrect ? color : D.colors.ink }),
        ],
      });
      return new TableCell({
        width: { size: Math.floor(100 / cols), type: WidthType.PERCENTAGE },
        verticalAlign: VerticalAlign.TOP, // محاذاة من فوق زي الـPDF — مفيش اختيار ينزل تحت
        ...(O.boxed
          ? boxedCellProps({ fill: 'FFFFFF', lineColor: D.colors.border, lineMm: O.borderMm, padMm: 0.9 })
          : { borders: noBorders(), margins: { top: 0, bottom: mmTw(0.3), left: mmTw(O.gapMm / 2), right: mmTw(O.gapMm / 2) } }),
        children: [inner],
      });
    });
    while (cells.length < cols) {
      cells.push(new TableCell({ width: { size: Math.floor(100 / cols), type: WidthType.PERCENTAGE }, borders: noBorders(), children: [new Paragraph({ children: [new TextRun({ text: '', size: 2 })] })] }));
    }
    rows.push(new TableRow({ children: cells }));
    // صف فاصل رفيع بين صفوف الاختيارات عشان الصناديق متبقاش شبكة ملزوقة
    if (O.boxed && i + cols < options.length) {
      rows.push(new TableRow({
        children: [new TableCell({
          columnSpan: cols,
          borders: noBorders(),
          margins: { top: 0, bottom: 0, left: 0, right: 0 },
          children: [new Paragraph({ spacing: { before: 0, after: 0, line: 60, lineRule: 'exact' }, children: [new TextRun({ text: '', size: 2 })] })],
        })],
      }));
    }
  }
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    visuallyRightToLeft: isRtl,
    borders: noBorders(),
    rows,
  });
}

function designAnswerBox(count, brand) {
  const { isRtl } = brandedNames(brand);
  const D = brand.design;
  const A = D.answers;
  const shades = ['9AA6B2', '9AA6B3', '9AA6B4', '9AA6B5'];
  const lines = [];
  for (let i = 0; i < count; i += 1) {
    lines.push(new Paragraph({
      bidirectional: isRtl,
      // إيقاع سطور الإجابة في الـDOCX = نفس تباعد الـPDF (4.2 مم بين السطور)
      // نفس إيقاع الـPDF: أول سطر ٤.٥مم تحت السؤال، وبعده ٧مم مسافة كتابة
      spacing: { before: i === 0 ? 130 : 397, after: 0, line: 30, lineRule: 'exact' },
      border: { bottom: { style: BorderStyle.DOTTED, size: 8, color: shades[i % shades.length], space: 2 } },
      children: [new TextRun({ text: '\u00A0', size: 2, font: DESIGN_FONT })],
    }));
  }
  if (!A.box) {
    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      visuallyRightToLeft: isRtl,
      borders: noBorders(),
      rows: [new TableRow({ children: [new TableCell({ borders: noBorders(), children: lines })] })],
    });
  }
  // الصندوق كخلية جدول عادية — النص/السطور فقرات عادية مش textbox
  return boxTable({
    fill: 'FFFFFF',
    lineColor: D.colors.border,
    lineMm: A.borderMm,
    padMm: 2.2,
    children: lines,
  });
}

function designFooter({ brand, pageLabel = null }) {
  const { isRtl, name } = brandedNames(brand);
  const D = brand.design;
  const F = D.footer;
  const muted = String(D.colors.muted).replace('#', '');
  const cell = (children, align) => new TableCell({
    width: { size: 50, type: WidthType.PERCENTAGE },
    borders: noBorders(),
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    children: [new Paragraph({
      bidirectional: isRtl,
      alignment: align,
      spacing: { before: 0, after: 0 },
      border: { top: { style: BorderStyle.SINGLE, size: 6, color: D.colors.border, space: 4 } },
      children,
    })],
  });
  const nameCell = cell(plainRuns(name, { size: F.sizePt * 2, color: muted }), isRtl ? AlignmentType.LEFT : AlignmentType.LEFT);
  const pageCell = cell(F.pageNumbers
    ? (pageLabel
      ? [new TextRun({ text: pageLabel, size: F.sizePt * 2, color: muted, font: FONT })]
      : (isRtl
      ? [new TextRun({ text: 'صفحة ', size: F.sizePt * 2, color: muted, font: FONT }), pageFieldRun('PAGE', { isRtl: true, size: F.sizePt * 2, color: muted, font: FONT }), new TextRun({ text: ' من ', size: F.sizePt * 2, color: muted, font: FONT }), pageFieldRun('NUMPAGES', { isRtl: true, size: F.sizePt * 2, color: muted, font: FONT })]
      : [new TextRun({ text: 'Page ', size: F.sizePt * 2, color: muted, font: FONT }), pageFieldRun('PAGE', { isRtl: false, size: F.sizePt * 2, color: muted, font: FONT }), new TextRun({ text: ' of ', size: F.sizePt * 2, color: muted, font: FONT }), pageFieldRun('NUMPAGES', { isRtl: false, size: F.sizePt * 2, color: muted, font: FONT })]))
    : [new TextRun({ text: '', size: 2 })], isRtl ? AlignmentType.RIGHT : AlignmentType.RIGHT);
  return new Footer({
    children: [new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      visuallyRightToLeft: isRtl,
      borders: noBorders(),
      rows: [new TableRow({ children: isRtl ? [pageCell, nameCell] : [nameCell, pageCell] })],
    })],
  });
}

async function buildDesignDoc({ request, brand, questions = [], withAnswers = false, pagePlan = null }) {
  const previousFont = FONT;
  setFont(DESIGN_FONT);
  const { isRtl } = brandedNames(brand);
  const D = brand.design;
  const letters = brand.letters || (isRtl ? OPTION_LETTERS : LATIN_LETTERS);
  const palette = D.colors.sections && D.colors.sections.length ? D.colors.sections : [D.colors.primary];

  // تجميع الأقسام بنفس منطق القالب المعتمد: النوع بيفصل الأقسام
  const groups = [];
  questions.forEach((q) => {
    const key = sectionKey(q);
    const kind = brandedKindOf(q);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(q);
    else groups.push({ key, kind, typeName: String(q.type_name || '').trim(), items: [q] });
  });

  const nm2 = String(brand.name || '').trim();
  const latinFirst2 = (nm2.match(/[A-Za-z]/) || [''])[0];
  const letter = String(isRtl ? (D.header.badgeText || nm2.charAt(0) || '') : (latinFirst2 || nm2.charAt(0) || ''));
  const assets = await prepareBadges(D, { numbers: groups.map((g, i) => toDigits(i + 1, brand.lang === 'en' ? 'en' : 'ar')), letter });
  // مربع صح/خطأ: نفس المستطيل المدوّر اللي الـPDF بيرسمه، بس كصورة عشان Word ماعندوش أشكال في النص
  const tfBox = {
    empty: await tfBoxPng({ color: D.colors.ink }).catch(() => null),
    check: await tfBoxPng({ color: D.colors.ink, mark: '\u221A' }).catch(() => null),
    cross: await tfBoxPng({ color: D.colors.ink, mark: '\u00D7' }).catch(() => null),
  };

  const body = [];
  // فراغ بسيط بعد الهيدر قبل صندوق العنوان — من غيره الحد الأعلى للصندوق كان بيتقطع تحت الهيدر
  body.push(spacerTwips(110));
  body.push(designTitleBlock(request, brand));
  body.push(spacerTwips(97));
  body.push(designInfoRow(request, brand));
  // الفراغ بعد صف البيانات: الـPDF عنده ~٤مم، والورد كان بيطلع ١٢مم (فقرة فاصلة + هوامش الخلية)
  body.push(spacerTwips(300));

  // توزيع الفراغ: بنقيس الورقة بنفس مولّد الـPDF (نفس الأرقام) وبعدين نحط المسافة الزايدة
  // بين الأقسام كـspacer، زي ما الـPDF بيعمل بالظبط.
  let sectionGapTw = 0;
  // خطة الصفحات: من قياس الـPDF الحقيقي (أدق من التقدير)، والـPDF بيمشي على نفس الخطة
  // خطة الصفحات: من قياس الـPDF الحقيقي (نفس اللي الـPDF بيمشي عليه بالظبط)
  // — docxPagePlan كانت بتقدّر ٦ أسئلة في الصفحة، الورد ما بيساعهمش فيطلع صفحة فاضية.
  let designPlan = null;
  try {
    // نفس خطة الـPDF بالحرف (designPlan فيها موازنة آخر صفحة كمان)
    const p = sharedDesignPlan({ request, brand, questions, withAnswers });
    if (Array.isArray(p) && p.length === questions.length) designPlan = p;
  } catch { /* القياس اختياري */ }
  if (!designPlan) designPlan = docxPagePlan({ brand, questions, withAnswers });
  if (Array.isArray(pagePlan) && pagePlan.length === questions.length) designPlan = pagePlan;
  // مسافة الأسئلة في كل صفحة: نفس حساب الـPDF (حصة كل سؤال من فراغ صفحته، بسقف ١٢مم)
  // عشان الورد ما يطلعش صفحة نصها أبيض والـPDF مليان — الصفحتين يبقوا بنفس الشكل.
  // نفس توزيع الـPDF بالظبط: مسافة متساوية بين أسئلة الصفحة، بسقف ٧مم وبنسبة ملء ٨٥٪
  let pageGapTw = [];
  try {
    const mg = measureDesignSheet({ request, brand, questions, withAnswers, forcedPlan: designPlan });
    // سقف مسافة الورد أعلى من الـPDF: سطور الورد أقصر، فمحتاج مسافة أكبر شوية عشان يبان نفس الشكل
    const capTw = Number(process.env.WARRAQ_GAP_MM_WORD || 12) * MM_TW;
    const FILL_MAX = Number(process.env.WARRAQ_FILL_MAX_WORD || 0.9);
    // ملاحظة وحدات: free بالنقط، والتويبس = النقطة × ٢٠
    const usableTw = (Number(mg.usableMm) || 271) * 2.8346 * 20;
    pageGapTw = (mg.pageStats || []).map((st) => {
      if (!st || !st.items || st.items < 1 || !(st.free > 0)) return 0;
      const freeTw = st.free * 20;
      const roomTw = Math.max(0, FILL_MAX * usableTw - (usableTw - freeTw));
      return Math.min(freeTw / (st.items + 1), capTw, roomTw / st.items);
    });
  } catch { pageGapTw = []; }
  // عدد سطور صناديق الإجابة ثابت من التصميم (٤) — زي الـPDF بالظبط
  try {
    // نفس منطق PDF: المسافة بين الأقسام من الفراغ الفاضي بسقف ٤مم (مفيش مسافة أساسية كبيرة)
    const m2 = measureDesignSheet({ request, brand, questions, withAnswers });
    // خطة واحدة للاتنين: خطة الورد (docxPagePlan) هي الأضيق، فلو الـPDF مشي عليها
    // بيطلعوا بنفس التقسيم من غير ما الورد يطلع صفحة زيادة أو صفحة فاضية
    // (قبل كده كان بياخد خطة الـPDF، والورد أطول فكان بيفيض لصفحة تالتة)
    if (m2.sections > 1 && m2.freeMm > 4) {
      const slots = Math.max(1, m2.sections - 1);
      const extra = Math.min(m2.freeMm / (slots + 2), 4);
      sectionGapTw = Math.round(extra * 56.6929);
    } else {
      sectionGapTw = 0;
    }
  } catch { /* القياس اختياري — من غيره الورقة عادي */ }

  let qIdx = 0;
  // سكشن لكل صفحة: رقم الصفحة بيتكتب نص ثابت (عربي-هندي) بدل حقل PAGE
  const pageBreaks = [];
  groups.forEach((group, gi) => {
    const color = palette[gi % palette.length];
    const headText = group.typeName || brandedSectionTitle(group.kind, gi, brand, group.typeName);
    // خطة الصفحات الواحدة: لو أول سؤال في القسم واقع في صفحة جديدة في الـPDF،
    // الفصل بيتحط على عنوان القسم نفسه (عشان العنوان مايفضلش لوحده آخر الصفحة)
    const headBreak = gi > 0 && qIdx > 0 && designPlan.length > qIdx && designPlan[qIdx] !== designPlan[qIdx - 1];
    if (gi > 0 && sectionGapTw > 0 && !headBreak) body.push(spacerTwips(sectionGapTw));
    // الفصل بيتحط على عنوان القسم نفسه (مش باراجراف PageBreak منفصل) — الباراجراف المنفصل
    // كان بيعمل صفحة فاضية في الورد لما يقابل break تاني على أول سؤال
    if (headBreak) pageBreaks.push(body.length);
    body.push(designSectionHead(gi, color, headText, brand, assets, false));
    body.push(spacerTwips(40));
    group.items.forEach((q, qi) => {
      const isLastItem = gi === groups.length - 1 && qi === group.items.length - 1;
      const isLastInGroup = qi === group.items.length - 1;
      const breakHere = designPlan.length > qIdx && qIdx > 0 && designPlan[qIdx] !== designPlan[qIdx - 1];
      const breakOnQuestion = breakHere && !(headBreak && qi === 0);
      qIdx += 1;
      // إيقاع القالب المعتمد: مسافة ثابتة بين الأسئلة (زي الـPDF)
      // آخر سؤال في القسم مش محتاج مسافة سؤال — مسافة القسم اللي بعدها كفاية،
      // وأي مسافة زيادة عند حدّ الصفحة بتتزقّد لصفحة جديدة وتطلع صفحة فاضية
      const gap = () => {
        if (isLastItem || isLastInGroup) return;
        // آخر سؤال في الصفحة: مفيش مسافة، الفصل اللي بعده كفاية
        if (designPlan.length > qIdx && designPlan[qIdx] !== designPlan[qIdx - 1]) return;
        const pg = designPlan.length > qIdx - 1 ? designPlan[qIdx - 1] : 0;
        const tw = Math.max(110, Math.round(Number(pageGapTw[pg]) || 0));
        body.push(spacerTwips(tw));
      };
      const qChildren = [];
      if (group.kind === 'truefalse') {
        const isTrue = String(q.tf_answer || q.model_answer || '').trim() === 'true';
        const mark = withAnswers ? (isTrue ? '\u221A' : '\u00D7') : ' ';
        qChildren.push(new Paragraph({
          bidirectional: isRtl,
          alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
          keepLines: true,
          pageBreakBefore: false,
          // ارتفاع السطر لازم يستوعب صورة مربع صح/خطأ (١٤pt) — قبل كده كانت بتتقصّ
          spacing: { before: 0, after: 0, line: 250 },
          children: [
            // كل سؤال بياخد رقمه في أول سطره (كانت أسئلة صح/خطأ من غير رقم خالص)
            // الرقم في رن لوحده والشرطة في رن بعده: في فقرة RTL الرقم يبقى أيمن حاجة والشرطة شماله
            ...plainRuns(toDigits(qIdx, brand.lang === 'en' ? 'en' : 'ar'), { size: STYLE.QUESTION_PT * 2, bold: true, color: D.colors.primary }),
            ...plainRuns('- ', { size: STYLE.QUESTION_PT * 2, bold: true, color: D.colors.primary }),
            ...plainRuns(cleanText(q.text), { size: STYLE.QUESTION_PT * 2, color: D.colors.ink }),
            ...plainRuns('  ', { size: STYLE.QUESTION_PT * 2 }),
            // مربع صح/خطأ: حرف مربع حقيقي بخط DejaVu (اللي بيرسمه) بدل «( )»
            ...plainRuns(` ( ${withAnswers ? (isTrue ? '\u221A' : '\u00D7') : ' '} )`, { size: STYLE.QUESTION_PT * 2, color: D.colors.ink }),
          ],
        }));
      } else {
        qChildren.push(new Paragraph({
          bidirectional: isRtl,
          alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
          keepLines: true,
          pageBreakBefore: false,
          spacing: { before: 0, after: 0, line: 250 },
          children: [
            // ترقيم متصل على مستوى الورقة: كل سؤال رقمه في أول سطره
            // (دايرة رأس القسم فيها رقم القسم، مش رقم أول سؤال)
            // الرقم في رن لوحده والشرطة في رن بعده: في فقرة RTL الرقم يبقى أيمن حاجة والشرطة شماله
            ...plainRuns(toDigits(qIdx, brand.lang === 'en' ? 'en' : 'ar'), { size: STYLE.QUESTION_PT * 2, bold: true, color: D.colors.primary }),
            ...plainRuns('- ', { size: STYLE.QUESTION_PT * 2, bold: true, color: D.colors.primary }),
            ...plainRuns(cleanText(q.text), { size: STYLE.QUESTION_PT * 2, color: D.colors.ink }),
          ],
        }));
      }
      if (breakOnQuestion) {
        pageBreaks.push(body.length);
        // البند كمل على صفحة جديدة: عنوان البند + «(تابع)» فوق الصفحة زي الـPDF
        if (qi > 0) {
          body.push(designSectionHead(gi, color, `${headText} (تابع)`, brand, assets, false));
          body.push(spacerTwips(40));
        }
      }
      body.push(...qChildren);
      body.push(spacerTwips(60));

      if (group.kind === 'options') {
        body.push(designOptions(q.options || [], { brand, letters, mark: withAnswers ? q.correct_index : null, color }));
        gap();
      } else if (group.kind === 'text') {
        if (withAnswers) {
          body.push(new Paragraph({
            bidirectional: isRtl,
            alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
            keepLines: true,
            spacing: { before: 120, after: 0, line: 260 },
            children: mathRuns(`\u2713 ${answerText(q, letters)}`, { size: STYLE.OPTION_PT * 2, color }),
          }));
        } else if (!isFillBlank(q)) {
          body.push(designAnswerBox(D.answers.lines, brand));
        }
        gap();
      } else {
        gap();
      }
    });
    // مسافة ختامية بين الأقسام بس — مش بعد آخر قسم (عشان مفيش صفحة زيادة فاضية)
    if (gi < groups.length - 1) body.push(spacerTwips(60));
  });

  // مسافة آخر سؤال مش لازمة — ساعات بتزقّد سطر صغير لصفحة تانية
  while (body.length && body[body.length - 1] && body[body.length - 1].__brandedSpacer) body.pop();

  if (!questions.length) {
    body.push(line([rtl(lb(brand).noQuestions, { size: 26, color: '7A8794' })]));
  }

  // تقسيم الصفحات على سكاشن: كل سكشن = صفحة، والفوتر بيتكتب نص ثابت
  // «صفحة ٢ من ٢» بأرقام عربية-هندية — مش حقل PAGE اللي بيطلع أرقام لاتينية
  const pageChunks = [];
  {
    let st = 0;
    pageBreaks.forEach((idx) => {
      if (idx > st && idx <= body.length) { pageChunks.push(body.slice(st, idx)); st = idx; }
    });
    pageChunks.push(body.slice(st));
  }
  const totalPages = pageChunks.length;
  const pageWord = isRtl ? 'من' : 'of';
  const pageMargin = {
    // المسافة بعد الشريط صفر: الـPDF بيبدأ العنوان فورًا بعد الشريط، فأي زيادة بتزحزح الصفحة كلها
    top: mmTw((Number(D.header && D.header.heightMm) || 26) + (Number(D.header && D.header.stripeMm) || 2)),
    right: mmTw(12), bottom: mmTw(16), left: mmTw(12), header: 0, footer: mmTw(6),
  };
  const sections = pageChunks.map((children, i) => ({
    properties: { type: i === 0 ? undefined : 'nextPage', page: { margin: pageMargin } },
    headers: { default: designHeader({ brand, assets }) },
    footers: {
      default: designFooter({
        brand,
        pageLabel: isRtl
          ? `${lb(brand).page || 'صفحة'} ${toDigits(i + 1, 'ar')} ${pageWord} ${toDigits(totalPages, 'ar')}`
          : `Page ${i + 1} ${pageWord} ${totalPages}`,
      }),
    },
    children,
  }));

  const doc = new Document({
    creator: brand.name || 'ورّاق',
    title: (request && request.title) || lb(brand).exam,
    styles: { default: { document: { run: { font: FONT, size: 26 } } } },
    sections,
  });

  const out = await Packer.toBuffer(doc)
    .then((buf) => postProcess(buf, { mathSize: 20, fontFamily: 'amiri' }))
    .then((buf) => (brand && brand.lang === 'en' ? forceLtrDocx(buf) : buf));
  setFont(previousFont);
  return out;
}



/**
 * خطة صفحات الـDOCX: بتحسب ارتفاع كل سؤال بأرقام الـDOCX الحقيقية (سطور النص،
 * صفوف الخيارات، سطور الإجابة، المسافات) وتوزّعها على صفحات بارتفاع آمن.
 * الخطة دي هي المرجع للـPDF كمان، فالورقتين بيطلعوا بنفس التقسيم.
 */
const DOCX_PAGE_MM = 210; // ارتفاع آمن للصفحة جوه الـDOCX (الورد أطول من الـPDF — كان ٢٤٠ فكان بيطلع صفحة فاضية)
function docxPagePlan({ brand = {}, questions = [], withAnswers = false } = {}) {
  const D = brand.design || {};
  const branded = isDefaultDesign(brand.design);
  const contentMm = 186;
  // القالب الافتراضي بيقيس بنفس أرقام branded-style المشتركة مع الـPDF
  const lineMm = branded
    ? (pt) => Number(pt || 12) * 0.352778 * BS.LINE_FACTOR
    : (pt) => Number(pt || 12) * 0.352778 * 1.32;
  const groups = [];
  questions.forEach((q) => {
    const key = sectionKey(q);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(q);
    else groups.push({ key, items: [q] });
  });
  const plan = [];
  let page = 0;
  let y = branded ? BS.FIRST_HEAD_MM + BS.SEC_BAR_MM + BS.SEC_GAP_MM : 62; // هيدر + بلوك العنوان + صف البيانات
  // مساحة النص الحقيقية في الورد ناقص هامش الأمان (الورد أطول من الـPDF)
  const pageMm = branded ? 261 - BS.WORD_SAFETY_MM : DOCX_PAGE_MM;
  const textH = (text, size) => Math.max(1, Math.ceil(measureMm(String(text || ''), { font: 'amiri-r', size }) / (contentMm - 10))) * lineMm(size);
  const qHeight = (q) => {
    const kind = brandedKindOf(q);
    if (branded) {
      const textH2 = Math.max(1, Math.ceil(measureMm(String(q.text || ''), { font: 'amiri-r', size: BS.Q_PT }) / (contentMm - 2 * BS.CARD_PAD_MM - 10))) * lineMm(BS.Q_PT);
      let h = textH2 + 2 * BS.CARD_PAD_MM + BS.CARD_GAP_MM;
      if (kind === 'options') {
        const opts = Array.isArray(q.options) ? q.options : [];
        // نفس تقسيمة الرسم بالظبط: أعمدة قليلة لو الاختيارات طويلة + مقاس متدرّج
        const cols = brandedOptionCols(opts);
        const optPt = BS.optionFontPt(opts, cols);
        const cellMm = (contentMm - 2 * BS.CARD_PAD_MM) / cols;
        const lines = Math.max(1, ...opts.map((o) => Math.ceil(measureMm(String(o || ''), { font: 'amiri-r', size: optPt }) / Math.max(4, cellMm - 8))));
        const rowsN = Math.ceil(opts.length / cols);
        h += BS.OPT_TOP_MM + rowsN * Math.max(BS.OPT_ROW_MM, lines * lineMm(optPt));
      } else if (kind === 'text' && !withAnswers) {
        // +1.2مم: الكارت المقالي في الورد بيطلع أطول من النموذج (مقاس من رندر حقيقي)
        h += BS.Q_AFTER_MM + BS.ANS_BLOCK_MM + 1.2;
      } else if (withAnswers) {
        h += 5;
      }
      return h;
    }
    const size = (D.question && D.question.sizePt) || 13;
    let h = textH(q.text, size) + 0.8;
    if (kind === 'options') {
      const O = D.options || {};
      const cols = Math.max(1, Math.min(4, Number(O.columns) || 2));
      const opts = Array.isArray(q.options) ? q.options : [];
      const cellMm = (contentMm - (Number(O.gapMm) || 3) * (cols - 1)) / cols;
      const os = Number(O.sizePt) || 12;
      for (let i = 0; i < opts.length; i += cols) {
        const row = opts.slice(i, i + cols);
        const lines = Math.max(1, ...row.map((o) => Math.ceil(measureMm(String(o || ''), { font: 'amiri-r', size: os }) / (cellMm - 8))));
        h += lines * lineMm(os) + 2.2;
      }
    } else if (kind === 'text' && !withAnswers) {
      const lines = Math.max(1, Number((D.answers && D.answers.lines) || 2));
      h += lines * 8 + 2.5;
    } else if (withAnswers) {
      h += 9;
    }
    return h;
  };
  // قيادة القسم بتتحسب بنفس qHeight المقاس (مم) بدل التقدير القديم
  let planLeadMm = 0;
  if (branded && groups.length > 1) {
    const qH = groups.reduce((sum, g) => sum + g.items.reduce((s2, q) => s2 + qHeight(q), 0), 0);
    const headH = groups.length * (BS.SEC_BAR_MM + BS.SEC_GAP_MM);
    const avail = BRANDED_USABLE - headH - qH;
    planLeadMm = Math.max(0, Math.min(BS.SEC_LEAD_MM, (avail - 9) / (groups.length - 1)));
  }
  // مشّاية الخطة: بتبني ترقيم الصفحات على قيادة معينة
  const walk = (leadMm) => {
    const out = [];
    let pg = 0;
    let yy = branded ? BS.HEADER_MM + BS.FIRST_HEAD_MM + BS.SEC_BAR_MM + BS.SEC_GAP_MM : 62;
    groups.forEach((g, gi) => {
      const headH = branded ? BS.SEC_BAR_MM + BS.SEC_GAP_MM + (gi > 0 ? leadMm : 0) : 12;
      const firstH = g.items.length ? qHeight(g.items[0]) : 0;
      if (gi > 0 && yy + headH + firstH > pageMm) { pg += 1; yy = branded ? 4 : 18; }
      yy += headH;
      g.items.forEach((q) => {
        const h = qHeight(q);
        if (yy + h > pageMm) { pg += 1; yy = branded ? 4 : 18; }
        out.push(pg);
        yy += h + (branded ? 0 : 2.0);
      });
      yy += branded ? 0 : 2;
    });
    return out;
  };
  let pl = walk(planLeadMm);
  // لو الورقة ممكن تخلص في صفحة واحدة: نكبر القيادة لأكبر رقم يفضل صفحة واحدة
  if (branded && planLeadMm > 0 && walk(0).every((p2) => p2 === 0) && pl.some((p2) => p2 > 0)) {
    let lo = 0;
    let hi = planLeadMm;
    for (let i = 0; i < 12; i += 1) {
      const mid = (lo + hi) / 2;
      if (walk(mid).every((p2) => p2 === 0)) lo = mid; else hi = mid;
    }
    planLeadMm = Math.floor(lo * 10) / 10;
    pl = walk(planLeadMm);
  }
  if (branded) {
    // موازنة الصفحات: آخر صفحة ما تبقاش أخف من اللي قبلها بكتير (١٠/١٠ بدل ١٢/٨)
    const counts = () => pl.reduce((m, p2) => (m[p2] = (m[p2] || 0) + 1, m), {});
    let c = counts();
    let guard = 0;
    while (guard < 200) {
      guard += 1;
      const pages = Object.keys(c).map(Number).sort((a, b) => a - b);
      if (pages.length < 2) break;
      const last = pages[pages.length - 1];
      const prev = pages[pages.length - 2];
      if (!c[last] || !c[prev] || c[last] >= c[prev]) break;
      const idx = pl.lastIndexOf(prev);
      if (idx < 0) break;
      pl[idx] = last;
      c = counts();
    }
  }
  if (!branded) {
    // موازنة آخر صفحة في مسار الديزاين: صفحة أخيرة فيها سؤال أو اتنين شكلها وحش،
    // فبننقل من الصفحة اللي قبلها لحد ما تبقى ٣ على الأقل (الورد بيساعهم).
    const counts = () => pl.reduce((m, p2) => (m[p2] = (m[p2] || 0) + 1, m), {});
    let c = counts();
    const pages = Object.keys(c).map(Number).sort((a, b) => a - b);
    if (pages.length > 1) {
      const last = pages[pages.length - 1];
      const prev = pages[pages.length - 2];
      let guard = 0;
      while (c[last] < 3 && c[prev] > 4 && guard < 4) {
        const idx = pl.lastIndexOf(prev);
        if (idx < 0) break;
        pl[idx] = last;
        c = counts();
        guard += 1;
      }
    }
  }
  pl.forEach((p2) => plan.push(p2));
  if (branded) plan.leadMm = planLeadMm;
  return plan;
}

module.exports = { buildExamDocx, cleanColor, answerText, LAYOUTS, buildDesignDoc, docxPagePlan };
