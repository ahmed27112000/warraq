const { buildExamDocx } = require('./src/export');
const { renderBrandedPdf } = require('./src/pdfbranded');
const fs = require('fs');
const types = [
  ['علل', 'text'], ['اختيار من متعدد', 'options'], ['أكمل', 'text'],
  ['صح وخطأ', 'truefalse'], ['ما النتائج', 'text'], ['ماذا لو', 'text'],
];
const qs = types.map(([name, kind], i) => (kind === 'options'
  ? { position: i + 1, type_name: name, answer_kind: kind, text: `سؤال ${name}`, options: ['أ', 'ب', 'ج', 'د'], correct_index: 0, marks: 1 }
  : { position: i + 1, type_name: name, answer_kind: kind, text: `سؤال ${name}`, options: [], model_answer: kind === 'truefalse' ? 'true' : 'إجابة', marks: 1 }));
(async () => {
  const brand = { lang: 'ar', name: 'مستر طارق رمضان', tagline: 'الطارق', subject: 'الدراسات' };
  const buf = await buildExamDocx({ request: { title: 'ستة أنواع', duration_min: 60, total_marks: 10 }, brand, questions: qs, withAnswers: false, template: 'branded' });
  fs.writeFileSync('/tmp/six.docx', buf);
  const pdf = await renderBrandedPdf({ request: { title: 'ستة أنواع', duration_min: 60, total_marks: 10 }, brand, questions: qs, withAnswers: false });
  const pdfParse = require('pdf-parse');
  const t = (await pdfParse(pdf)).text;
  console.log('PDF sections:');
  t.split('\n').filter((l) => /السؤال (الأول|الثاني|الثالث|الرابع|الخامس|السادس):/.test(l)).forEach((l) => console.log('  ' + l.trim()));
})();
