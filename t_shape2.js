const { Document, Packer, Paragraph, TextRun, AlignmentType, TabStopType } = require('docx');
const { ShapeRun } = require('docx/shapes');
const fs = require('fs');
const F = { ascii: 'Cairo', hAnsi: 'Cairo', cs: 'Cairo', eastAsia: 'Cairo' };
const r = (t, size = 26, color = '12242E') => new TextRun({ text: t, size, color, font: F, rightToLeft: true, language: { value: 'ar-EG', bidirectional: 'ar-EG' } });
const T1 = 'تحتمس الثالث';
const T2 = 'أستراليا';
const kids = [
  new Paragraph({ bidirectional: true, alignment: AlignmentType.RIGHT, children: [r('أ) نص عادي: ' + T1 + ' — ' + T2)] }),
  new Paragraph({ bidirectional: true, alignment: AlignmentType.RIGHT, tabStops: [{ type: TabStopType.RIGHT, position: 6000 }], children: [r('ب) مع تاب: ' + T1 + ' — ' + T2), new TextRun({ text: '\t', font: F, size: 26 }), r('أ', 26, 'E0A526')] }),
  new Paragraph({ bidirectional: true, alignment: AlignmentType.RIGHT, children: [r(T1 + ' — ' + T2, 26)] }),
];
Packer.toBuffer(new Document({ sections: [{ children: kids }] })).then(b => { fs.writeFileSync('/tmp/shape2.docx', b); console.log('built'); });
