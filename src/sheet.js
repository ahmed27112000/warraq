/**
 * تصميم «كلاسيكي مصري» — ورقة امتحان رسمية على مقاس A4.
 * الهيدر: سلوجان المدرس + مكان رسمة المادة (بيتحدد من برّه) + «نموذج الإجابة».
 */
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  WidthType, AlignmentType, BorderStyle, ShadingType, VerticalAlign,
  Header, Footer, PageNumber, TabStopType, TabStopPosition,
} = require('docx');

const AR_FONT = 'Tahoma';
const LAT_FONT = 'Arial';
const NAVY = '12243A';
const INK = '1B2A38';
const MUTED = '5C6B7A';
const GREEN = '1A7F4B';
const LINE = 'C9D3DD';

const RTL_CHAR = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LTR_CHAR = /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF\u0370-\u03FF0-9\u0660-\u0669\u06F0-\u06F9\u2212\u00b1\u00d7\u00f7\u221a\u222b\u2211\u220f\u221e\u03c0\u2260\u2264\u2265\u2248\u00b2\u00b3\u00b9\u2070-\u209f]/;

function segments(src) {
  const out = [];
  let buf = '';
  let cls = null;
  const push = () => { if (buf) { out.push({ text: buf, rtl: cls === 'rtl' }); buf = ''; } };
  for (const ch of String(src ?? '')) {
    const c = RTL_CHAR.test(ch) ? 'rtl' : (LTR_CHAR.test(ch) ? 'ltr' : null);
    if (c === null) { buf += ch; continue; }
    if (cls === null) { buf += ch; cls = c; continue; }
    if (c === cls) { buf += ch; continue; }
    push(); cls = c; buf = ch;
  }
  push();
  return out;
}

function runs(text, { size = 26, bold = false, color = INK } = {}) {
  const segs = segments(text);
  if (!segs.length) return [new TextRun({ text: ' ', size, font: AR_FONT })];
  return segs.map((s) => (s.rtl
    ? new TextRun({ text: s.text, bold, size, color, font: AR_FONT, rightToLeft: true })
    : new TextRun({ text: `\u2066${s.text}\u2069`, bold, size, color, font: LAT_FONT, rightToLeft: false })));
}

function latinDominant(text) {
  const t = String(text || '');
  const latin = (t.match(/[A-Za-z]/g) || []).length;
  const arabic = (t.match(/[\u0600-\u06FF]/g) || []).length;
  return latin > arabic;
}

const LETTERS_AR = ['أ', 'ب', 'ج', 'د', 'هـ', 'و'];
const LETTERS_EN = ['a', 'b', 'c', 'd', 'e', 'f'];
function lettersFor(text) { return latinDominant(text) ? LETTERS_EN : LETTERS_AR; }

function answerOf(q) {
  if (q.answer_kind === 'truefalse') return q.model_answer === 'false' ? 'خطأ' : 'صح';
  if (q.answer_kind === 'text') return q.model_answer || '';
  const opts = Array.isArray(q.options) ? q.options : [];
  const i = Number(q.correct_index);
  if (Number.isFinite(i) && opts[i]) {
    const L = lettersFor(q.text);
    return `${L[i] || i + 1}) ${opts[i]}`;
  }
  return '';
}

const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const noBorders = {
  top: NO_BORDER, bottom: NO_BORDER, left: NO_BORDER, right: NO_BORDER,
  insideHorizontal: NO_BORDER, insideVertical: NO_BORDER,
};
const hairBorders = {
  top: { style: BorderStyle.SINGLE, size: 4, color: LINE },
  bottom: { style: BorderStyle.SINGLE, size: 4, color: LINE },
  left: { style: BorderStyle.SINGLE, size: 4, color: LINE },
  right: { style: BorderStyle.SINGLE, size: 4, color: LINE },
  insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: LINE },
  insideVertical: { style: BorderStyle.SINGLE, size: 4, color: LINE },
};

function keepBlock(children) {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: noBorders,
    rows: [new TableRow({
      cantSplit: true,
      children: [new TableCell({
        borders: noBorders,
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        children,
      })],
    })],
  });
}

function metaCell(caption, value, { first = false } = {}) {
  return new TableCell({
    borders: hairBorders,
    width: { size: 16, type: WidthType.PERCENTAGE },
    shading: { type: ShadingType.CLEAR, fill: first ? 'EEF2F6' : 'F7F9FB', color: 'auto' },
    margins: { top: 60, bottom: 60, left: 55, right: 55 },
    verticalAlign: VerticalAlign.CENTER,
    children: [
      new Paragraph({
        bidirectional: true,
        alignment: AlignmentType.RIGHT,
        spacing: { after: 20 },
        children: [new TextRun({ text: caption, size: 14, color: MUTED, font: AR_FONT, rightToLeft: true })],
      }),
      new Paragraph({
        bidirectional: true,
        alignment: AlignmentType.RIGHT,
        spacing: { after: 0 },
        children: [...runs(value, { size: 18, bold: true, color: NAVY })],
      }),
    ],
  });
}

function buildSheetDoc({ request, brand = {}, questions = [], withAnswers = false }) {
  const subject = brand.subject || '';
  const totalMarks = (request && request.total_marks) || brand.marks || '';
  const duration = (request && request.duration_min) || brand.duration || '';
  const grade = (request && (request.grade || request.class_name)) || '';
  const slogan = brand.tagline || brand.name || 'اسم المدرس';
  const qCount = questions.length;
  // اتجاه الورقة كلها = لغة المادة (مش لغة كل سؤال)
  const isRtl = !latinDominant(subject || (request && request.title) || '');
  const AL = isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT;
  const IND = isRtl ? { right: 360 } : { left: 360 };
  const T = isRtl
    ? { subject: 'المادة', grade: 'الصف', time: 'الزمن', total: 'الدرجة الكلية', count: 'عدد الأسئلة', pages: 'عدد الصفحات', name: 'الاسم', klass: 'الفصل', seat: 'رقم الجلوس', score: 'الدرجة', model: 'نموذج الإجابة', student: 'نسخة الطالب', end: 'انتهت الأسئلة', page: 'صفحة', of: 'من' }
    : { subject: 'Subject', grade: 'Grade', time: 'Time', total: 'Total marks', count: 'Questions', pages: 'Pages', name: 'Name', klass: 'Class', seat: 'Seat No.', score: 'Score', model: 'Answer key', student: 'Student copy', end: 'End of questions', page: 'Page', of: 'of' };

  // ── الهيدر: أول صفحة بس ─────────────────────────────────────────────
  const firstHeader = new Header({
    children: [
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: noBorders,
        rows: [new TableRow({
          children: [
            new TableCell({
              borders: noBorders,
              width: { size: 68, type: WidthType.PERCENTAGE },
              verticalAlign: VerticalAlign.TOP,
              margins: { top: 0, bottom: 0, left: 0, right: 0 },
              children: [
                new Paragraph({
                  bidirectional: isRtl,
                  alignment: AL,
                  spacing: { after: 30 },
                  children: [...runs(slogan, { size: 34, bold: true, color: NAVY })],
                }),
                new Paragraph({
                  bidirectional: isRtl,
                  alignment: AL,
                  spacing: { after: 0 },
                  border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: NAVY, space: 3 } },
                  children: [...runs([subject, grade].filter(Boolean).join('  ·  ') || ' ', { size: 18, color: MUTED })],
                }),
              ],
            }),
            new TableCell({
              borders: noBorders,
              width: { size: 32, type: WidthType.PERCENTAGE },
              verticalAlign: VerticalAlign.TOP,
              margins: { top: 0, bottom: 0, left: 0, right: 0 },
              children: [new Paragraph({
                bidirectional: isRtl,
                alignment: isRtl ? AlignmentType.LEFT : AlignmentType.RIGHT,
                spacing: { after: 0 },
                children: [new TextRun({
                  text: withAnswers ? T.model : T.student,
                  size: 20, color: GREEN, bold: true, font: AR_FONT, rightToLeft: true,
                })],
              })],
            }),
          ],
        })],
      }),
      // مكان رسمة المادة — بيتحدد من برّه (SVG من الإدارة)
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: {
          top: { style: BorderStyle.DASHED, size: 4, color: 'D6DEE6' },
          bottom: { style: BorderStyle.DASHED, size: 4, color: 'D6DEE6' },
          left: { style: BorderStyle.DASHED, size: 4, color: 'D6DEE6' },
          right: { style: BorderStyle.DASHED, size: 4, color: 'D6DEE6' },
          insideHorizontal: NO_BORDER,
          insideVertical: NO_BORDER,
        },
        rows: [new TableRow({
          height: { value: 800, rule: 'atLeast' },
          children: [new TableCell({
            borders: {
              top: { style: BorderStyle.DASHED, size: 4, color: 'D6DEE6' },
              bottom: { style: BorderStyle.DASHED, size: 4, color: 'D6DEE6' },
              left: { style: BorderStyle.DASHED, size: 4, color: 'D6DEE6' },
              right: { style: BorderStyle.DASHED, size: 4, color: 'D6DEE6' },
            },
            verticalAlign: VerticalAlign.CENTER,
            children: [new Paragraph({
              bidirectional: isRtl,
              alignment: AlignmentType.CENTER,
              spacing: { before: 200, after: 200 },
              children: [new TextRun({ text: 'مكان رسمة المادة', size: 16, color: 'A9B6C2', font: AR_FONT, rightToLeft: true })],
            })],
          })],
        })],
      }),
      new Paragraph({ spacing: { after: 60 }, children: [] }),
    ],
  });

  const laterHeader = new Header({
    children: [new Paragraph({
      bidirectional: isRtl,
      alignment: AL,
      border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: LINE, space: 2 } },
      children: [...runs([subject, grade].filter(Boolean).join('  ·  ') || ' ', { size: 16, color: MUTED })],
    })],
  });

  // ── التذييل ─────────────────────────────────────────────────────────
  const footer = new Footer({
    children: [new Paragraph({
      bidirectional: false,
      alignment: AlignmentType.CENTER,
      border: { top: { style: BorderStyle.SINGLE, size: 4, color: LINE, space: 4 } },
      children: [
        new TextRun({ text: T.page + ' ', size: 16, color: MUTED, font: AR_FONT, rightToLeft: true }),
        new TextRun({ children: [PageNumber.CURRENT], size: 16, color: MUTED, font: LAT_FONT, rightToLeft: false }),
        new TextRun({ text: ' ' + T.of + ' ', size: 16, color: MUTED, font: AR_FONT, rightToLeft: true }),
        new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16, color: MUTED, font: LAT_FONT, rightToLeft: false }),
      ],
    })],
  });

  // ── الجسم ───────────────────────────────────────────────────────────
  const body = [];

  body.push(new Paragraph({
    bidirectional: isRtl,
    alignment: AL,
    spacing: { before: 60, after: 140 },
    children: [...runs((request && request.title) || 'امتحان', { size: 32, bold: true, color: NAVY })],
  }));

  body.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    visuallyRightToLeft: isRtl,
    borders: hairBorders,
    rows: [new TableRow({
      children: [
        metaCell(T.subject, subject || '—', { first: true }),
        metaCell(T.grade, grade || '—'),
        metaCell(T.time, duration ? String(duration) : '—'),
        metaCell(T.total, totalMarks ? String(totalMarks) : '—'),
        metaCell(T.count, String(qCount)),
        metaCell(T.pages, ' '),
      ],
    })],
  }));

  const nameCell = (label) => new TableCell({
    borders: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '8FA0B0' }, top: NO_BORDER, left: NO_BORDER, right: NO_BORDER },
    width: { size: 33, type: WidthType.PERCENTAGE },
    margins: { top: 40, bottom: 40, left: 60, right: 60 },
    children: [new Paragraph({
      bidirectional: isRtl,
      alignment: AL,
      spacing: { before: 120, after: 20 },
      children: [...runs(label, { size: 18, color: MUTED })],
    })],
  });

  body.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    visuallyRightToLeft: isRtl,
    borders: noBorders,
    rows: [new TableRow({
      children: [nameCell(`${T.name}:`), nameCell(`${T.klass}:`), nameCell(`${T.seat}:`)],
    })],
  }));

  body.push(new Paragraph({ spacing: { after: 120 }, children: [] }));

  body.push(new Table({
    width: { size: 40, type: WidthType.PERCENTAGE },
    alignment: isRtl ? AlignmentType.LEFT : AlignmentType.RIGHT,
    borders: hairBorders,
    rows: [new TableRow({
      children: [new TableCell({
        borders: hairBorders,
        margins: { top: 80, bottom: 80, left: 100, right: 100 },
        children: [new Paragraph({
          bidirectional: true,
          alignment: AlignmentType.CENTER,
          children: [...runs(`${T.score}:  ______  /  ${totalMarks || '—'}`, { size: 22, bold: true, color: NAVY })],
        })],
      })],
    })],
  }));

  // ── الأسئلة ─────────────────────────────────────────────────────────
  questions.forEach((q, index) => {
    const children = [];

    const qHead = new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      visuallyRightToLeft: isRtl,
      borders: noBorders,
      rows: [new TableRow({
        cantSplit: true,
        children: [
          new TableCell({
            borders: noBorders,
            width: { size: 7, type: WidthType.PERCENTAGE },
            verticalAlign: VerticalAlign.TOP,
            margins: { top: 0, bottom: 0, left: 0, right: 40 },
            children: [new Paragraph({
              bidirectional: false,
              alignment: AlignmentType.CENTER,
              spacing: { before: 10, after: 60 },
              keepNext: true,
              children: [new TextRun({
                text: ` ${index + 1} `, bold: true, size: 22, color: 'FFFFFF', font: LAT_FONT, rightToLeft: false,
                shading: { type: ShadingType.CLEAR, fill: NAVY, color: 'auto' },
              })],
            })],
          }),
          new TableCell({
            borders: noBorders,
            width: { size: 81, type: WidthType.PERCENTAGE },
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            children: [new Paragraph({
              bidirectional: isRtl,
              alignment: AL,
              spacing: { before: 0, after: 60, line: isRtl ? 340 : 300 },
              keepNext: true,
              children: [...runs(q.text || '', { size: 26, bold: true, color: INK })],
            })],
          }),
          new TableCell({
            borders: noBorders,
            width: { size: 12, type: WidthType.PERCENTAGE },
            verticalAlign: VerticalAlign.TOP,
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            children: [new Paragraph({
              bidirectional: false,
              alignment: isRtl ? AlignmentType.LEFT : AlignmentType.RIGHT,
              spacing: { before: 20, after: 60 },
              keepNext: true,
              children: [new TextRun({ text: q.marks ? `(${q.marks})` : '', size: 18, color: MUTED, font: LAT_FONT, rightToLeft: false })],
            })],
          }),
        ],
      })],
    });
    children.push(qHead);

    const options = Array.isArray(q.options) ? q.options : [];
    const L = lettersFor(q.text);
    options.forEach((opt, i) => {
      const correct = Number(q.correct_index) === i;
      children.push(new Paragraph({
        bidirectional: isRtl,
        alignment: AL,
        spacing: { after: 30, line: isRtl ? 320 : 280 },
        indent: IND,
        keepNext: true,
        children: [
          ...runs(`${correct ? '✓ ' : ''}⁦${L[i] || i + 1})⁩ ${opt}`, {
            size: 24, bold: correct, color: correct ? GREEN : INK,
          }),
        ],
      }));
    });

    if (q.answer_kind === 'truefalse') {
      children.push(new Paragraph({
        bidirectional: isRtl,
        alignment: AL,
        spacing: { after: 30 },
        indent: IND,
        children: [...runs('(   ) صح        (   ) خطأ', { size: 24, color: INK })],
      }));
    }

    if (withAnswers) {
      const ans = answerOf(q);
      if (ans) {
        children.push(new Paragraph({
          bidirectional: isRtl,
          alignment: AL,
          spacing: { before: 60, after: 0 },
          children: [...runs(`الإجابة الصحيحة: ${ans}`, { size: 20, bold: true, color: GREEN })],
        }));
      }
    }

    body.push(keepBlock(children));
    body.push(new Paragraph({ spacing: { after: 200 }, children: [] }));
  });

  body.push(new Paragraph({
    bidirectional: true,
    alignment: AlignmentType.CENTER,
    spacing: { before: 200, after: 0 },
    children: [...runs(T.end, { size: 22, bold: true, color: NAVY })],
  }));

  const doc = new Document({
    creator: brand.name || 'ورّاق',
    title: (request && request.title) || 'امتحان',
    styles: { default: { document: { run: { font: AR_FONT, size: 24 } } } },
    sections: [{
      properties: { titlePage: true, page: { margin: { top: 850, right: 850, bottom: 850, left: 850 } } },
      headers: { first: firstHeader, default: laterHeader },
      footers: { default: footer },
      children: body,
    }],
  });

  return Packer.toBuffer(doc);
}

module.exports = { buildSheetDoc, latinDominant, lettersFor, segments };
