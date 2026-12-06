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
} = require('docx');

const OPTION_LETTERS = ['أ', 'ب', 'ج', 'د', 'هـ', 'و'];
const FONT = 'Arial';

const LAYOUTS = ['classic', 'modern', 'minimal'];

function cleanColor(value) {
  const hex = String(value || '').replace('#', '').trim();
  return /^[0-9a-fA-F]{6}$/.test(hex) ? hex : '1A73A7';
}

function rtl(text, { bold = false, size = 24, color = '0C2230', italics = false, underline = false } = {}) {
  return new TextRun({
    text: String(text ?? ''),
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
const MATH_TOKEN = /[0-9\u0660-\u0669A-Za-z+\-\u2212\u00d7\u00f7\u00b1=<>\u2264\u2265/\\^()\u221a\u03c0\u221e\u2248\u2260\u00b2\u00b3\u00b9\u2190-\u2193\u21d0-\u21d3\u2194]/;

function mathRuns(text, { size = 24, bold = false, color = '0C2230' } = {}) {
  const tokens = String(text ?? '').split(/(\s+)/);
  const runs = [];
  let buffer = [];

  const flush = () => {
    if (!buffer.length) return;
    runs.push(new TextRun({
      text: buffer.join(''),
      bold, size, color, font: FONT,
      rightToLeft: false,
    }));
    buffer = [];
  };

  tokens.forEach((token) => {
    if (!token) return;
    if (/^\s+$/.test(token)) {
      if (buffer.length) buffer.push(token);
      else runs.push(new TextRun({ text: token, size, color, font: FONT, rightToLeft: true }));
      return;
    }
    if (MATH_TOKEN.test(token)) {
      buffer.push(token);
      return;
    }
    flush();
    runs.push(rtl(token, { size, bold, color }));
  });
  flush();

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
  const color = cleanColor(brand.color);
  const name = brand.name || 'اسم المدرس';
  const tagline = brand.tagline || '';
  const subject = brand.subject || '';
  const logo = logoRun(brand.logo);

  const nameRuns = [];
  if (logo) nameRuns.push(logo, rtl('  ', { size: 20 }));
  nameRuns.push(rtl(name, { bold: true, size: template === 'minimal' ? 26 : 34, color }));

  const meta = [subject, brand.duration ? `الزمن: ${brand.duration} دقيقة` : '', brand.marks ? `الدرجة: ${brand.marks}` : '']
    .filter(Boolean).join('  ·  ');

  if (template === 'modern') {
    return new Header({
      children: [
        borderParagraph(nameRuns, { color, size: 36, side: 'left', spacing: 40, align: AlignmentType.RIGHT }),
        tagline ? line([rtl(tagline, { size: 18, color: '5A6B7A' })], { spacing: 40 }) : line([rtl(' ', { size: 8 })], { spacing: 0 }),
        meta ? line([rtl(meta, { size: 18, color: '5A6B7A' })], { spacing: 120 }) : line([rtl(' ', { size: 8 })], { spacing: 0 }),
      ],
    });
  }

  if (template === 'minimal') {
    return new Header({
      children: [
        line([...nameRuns, rtl(meta ? '   ' + meta : '', { size: 16, color: '7A8794' })], { spacing: 60 }),
        borderParagraph([rtl(' ', { size: 2 })], { color: 'D9E2EA', size: 4, spacing: 60 }),
      ],
    });
  }

  // classic
  return new Header({
    children: [
      new Paragraph({
        bidirectional: true,
        alignment: AlignmentType.CENTER,
        spacing: { after: 40 },
        children: nameRuns,
      }),
      tagline
        ? line([rtl(tagline, { size: 18, color: '5A6B7A' })], { align: AlignmentType.CENTER, spacing: 40 })
        : line([rtl(' ', { size: 8 })], { align: AlignmentType.CENTER, spacing: 0 }),
      borderParagraph(
        [rtl(meta || ' ', { size: 18, color })],
        { color, size: 10, align: AlignmentType.CENTER, spacing: 160 }
      ),
    ],
  });
}

function buildFooter({ brand }) {
  const color = cleanColor(brand.color);
  const name = brand.name || 'اسم المدرس';
  const subject = brand.subject || '';
  const right = subject ? `${name} — ${subject}` : name;

  return new Footer({
    children: [
      borderParagraph(
        [
          rtl(right, { size: 16, color: '5A6B7A' }),
          rtl('        ', { size: 16 }),
          rtl('صفحة ', { size: 16, color: '5A6B7A' }),
          new TextRun({ children: [PageNumber.CURRENT], size: 16, color: '5A6B7A', font: FONT }),
          rtl(' من ', { size: 16, color: '5A6B7A' }),
          new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16, color: '5A6B7A', font: FONT }),
        ],
        { color, size: 4, side: 'top', align: AlignmentType.CENTER, spacing: 0 }
      ),
    ],
  });
}

function answerText(question) {
  if (question.answer_kind === 'truefalse') {
    return question.model_answer === 'false' ? 'خطأ' : 'صح';
  }
  if (question.answer_kind === 'text') {
    return question.model_answer || '';
  }
  const options = Array.isArray(question.options) ? question.options : [];
  const idx = Number(question.correct_index);
  if (Number.isFinite(idx) && options[idx]) {
    return `${OPTION_LETTERS[idx] || idx + 1}) ${options[idx]}`;
  }
  return '';
}

/**
 * @returns {Promise<Buffer>}
 */
async function buildExamDocx({ request, brand = {}, questions = [], withAnswers = false, template = 'classic' }) {
  const color = cleanColor(brand.color);
  const safeTemplate = LAYOUTS.includes(template) ? template : 'classic';
  const head = { ...brand, duration: request && request.duration_min, marks: request && request.total_marks };

  const body = [];

  body.push(new Paragraph({
    bidirectional: true,
    alignment: AlignmentType.CENTER,
    spacing: { before: 120, after: 120 },
    children: [rtl(request && request.title ? request.title : 'امتحان', { bold: true, size: 30, color })],
  }));

  body.push(new Paragraph({
    bidirectional: true,
    alignment: AlignmentType.CENTER,
    spacing: { after: 240 },
    children: [rtl(withAnswers ? 'نموذج الإجابة' : 'نسخة الطالب', { size: 20, color: '5A6B7A' })],
  }));

  // تجميع الأسئلة حسب نوعها مع الحفاظ على الترتيب
  const groups = [];
  questions.forEach((question) => {
    const label = question.type_name || 'أسئلة';
    let group = groups.find((g) => g.label === label);
    if (!group) {
      group = { label, items: [] };
      groups.push(group);
    }
    group.items.push(question);
  });

  let counter = 0;
  groups.forEach((group) => {
    body.push(new Paragraph({
      bidirectional: true,
      alignment: AlignmentType.RIGHT,
      spacing: { before: 200, after: 100 },
      keepNext: true,
      children: [rtl(group.label, { bold: true, size: 26, color })],
    }));

    group.items.forEach((question) => {
      counter += 1;
      body.push(new Paragraph({
        bidirectional: true,
        alignment: AlignmentType.RIGHT,
        spacing: { after: 60, line: 340 },
        keepNext: true,
        children: [
          rtl(`${counter}) `, { bold: true, size: 24, color }),
          ...mathRuns(question.text || '', { size: 24 }),
          rtl(`   (${question.marks || 1} درجة)`, { size: 16, color: '7A8794' }),
        ],
      }));

      const options = Array.isArray(question.options) ? question.options : [];
      options.forEach((opt, i) => {
        const isCorrect = withAnswers && Number(question.correct_index) === i;
        body.push(new Paragraph({
          bidirectional: true,
          alignment: AlignmentType.RIGHT,
          spacing: { after: 40 },
          indent: { right: 360 },
          children: [
            rtl(`${OPTION_LETTERS[i] || i + 1}) `, {
              size: 22, bold: isCorrect, color: isCorrect ? color : '0C2230',
            }),
            ...mathRuns(opt, {
              size: 22, bold: isCorrect, color: isCorrect ? color : '0C2230',
            }),
          ],
        }));
      });

      if (withAnswers) {
        const answer = answerText(question);
        if (answer) {
          body.push(new Paragraph({
            bidirectional: true,
            alignment: AlignmentType.RIGHT,
            spacing: { after: 120 },
            indent: { right: 360 },
            children: [
              rtl('الإجابة: ', { size: 20, bold: true, color }),
              ...mathRuns(answer, { size: 20, color: '0C2230' }),
            ],
          }));
        } else {
          body.push(new Paragraph({ bidirectional: true, spacing: { after: 80 }, children: [rtl(' ', { size: 8 })] }));
        }
      }
    });
  });

  if (!questions.length) {
    body.push(line([rtl('مفيش أسئلة مسجلة على الطلب ده.', { size: 22, color: '7A8794' })]));
  }

  const doc = new Document({
    creator: brand.name || 'ورّاق',
    title: (request && request.title) || 'امتحان',
    styles: {
      default: {
        document: { run: { font: FONT, size: 24 } },
      },
    },
    sections: [{
      properties: {
        page: { margin: { top: 1400, right: 1100, bottom: 1200, left: 1100 } },
      },
      headers: { default: buildHeader({ brand: head, template: safeTemplate }) },
      footers: { default: buildFooter({ brand: head }) },
      children: body,
    }],
  });

  return Packer.toBuffer(doc);
}

module.exports = { buildExamDocx, cleanColor, answerText, LAYOUTS };
