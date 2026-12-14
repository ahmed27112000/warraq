const { Document, Packer, Paragraph, TextRun, AlignmentType } = require('docx');
const { ShapeRun } = require('docx/shapes');
const fs = require('fs');
const T = 'تحتمس الثالث — أستراليا — رمسيس الثاني';
const runs = (t) => [new TextRun({ text: t, size: 28, font: { ascii: 'Cairo', hAnsi: 'Cairo', cs: 'Cairo', eastAsia: 'Cairo' }, rightToLeft: true, language: { value: 'ar-EG', bidirectional: 'ar-EG' } })];
const kids = [
  new Paragraph({ bidirectional: true, alignment: AlignmentType.RIGHT, children: runs('نص عادي: ' + T) }),
  new Paragraph({ spacing: { before: 0, after: 0 }, children: [new ShapeRun({
    type: 'roundedRectangle',
    transformation: { width: 600, height: 40 },
    fill: { color: 'FFFFFF' }, line: { color: '999999', width: 1 },
    textOptions: { margins: { top: 2, bottom: 2, left: 2, right: 2 }, verticalAnchor: 'ctr' },
    children: [new Paragraph({ bidirectional: true, alignment: AlignmentType.RIGHT, spacing: { before: 0, after: 0 }, children: runs('داخل الشكل: ' + T) })],
  })] }),
];
Packer.toBuffer(new Document({ sections: [{ children: kids }] })).then(b => { fs.writeFileSync('/tmp/shape-test.docx', b); console.log('built'); });
