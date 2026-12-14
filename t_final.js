const { buildExamDocx } = require('./src/export');
const { renderBrandedPdf } = require('./src/pdfbranded');
const fs = require('fs');
const types = [
  ['علل', 'text'], ['اختيار من متعدد', 'options'], ['أكمل', 'text'],
  ['صح وخطأ', 'truefalse'], ['ما النتائج', 'text'], ['ماذا لو', 'text'],
];
const qs = [];
types.forEach(([name, kind], i) => {
  for (let k = 1; k <= (i < 4 ? 2 : 1); k += 1) {
    qs.push(kind === 'options'
      ? { position: qs.length + 1, type_name: name, answer_kind: kind, text: `سؤال ${i + 1}.${k}: أي مما يأتي صحيح في درس الزراعة؟`, options: ['الأول', 'الثاني', 'الثالث', 'الرابع'], correct_index: 0, marks: 1 }
      : { position: qs.length + 1, type_name: name, answer_kind: kind, text: `سؤال ${i + 1}.${k}: ${name} — أهمية الزراعة في الاقتصاد المصري`, options: [], model_answer: kind === 'truefalse' ? 'true' : 'لأنها توفر الغذاء والفرص', marks: 2 });
  }
});
const brand = { lang: 'ar', name: 'مستر طارق رمضان', tagline: 'الطارق', subject: 'الدراسات' };
(async () => {
  const req = { title: 'امتحان الدراسات — ستة أنواع', duration_min: 60, total_marks: 20 };
  fs.writeFileSync('/tmp/final.docx', await buildExamDocx({ request: req, brand, questions: qs, withAnswers: false, template: 'branded' }));
  fs.writeFileSync('/tmp/final.pdf', await renderBrandedPdf({ request: req, brand, questions: qs, withAnswers: false }));
  console.log('built', qs.length, 'questions');
})();
