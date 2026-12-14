'use strict';
/* كل نوع سؤال في قسمه: التجميع على اسم النوع مش على شكل الإجابة. */
const { kindOf, sectionKey, sectionTitle, groupQuestions } = require('../src/sections');

const fails = [];
const ok = (m) => console.log('OK   ' + m);
const bad = (m) => { fails.push(m); console.log('FAIL ' + m); };
const check = (c, m) => (c ? ok(m) : bad(m));

// شكل السؤال من محتواه
check(kindOf({ answer_kind: 'options', options: ['أ', 'ب'] }) === 'options', 'اختيارات فعلية = options');
check(kindOf({ answer_kind: 'options', options: [] }) === 'text', 'answer_kind=options من غير اختيارات مايتحسبش MCQ');
check(kindOf({ answer_kind: 'options', options: ['', '  '] }) === 'text', 'اختيارات فاضية مايتحسبش MCQ');
check(kindOf({ answer_kind: 'truefalse' }) === 'truefalse', 'صح/خطأ = truefalse');

// القسم باسم النوع
const q = (type_name, extra = {}) => ({ type_name, answer_kind: 'text', options: [], ...extra });
check(sectionKey(q('علل')) === 'type:علل', 'مفتاح القسم = اسم النوع');
const groups = groupQuestions([
  q('اختيار من متعدد', { answer_kind: 'options', options: ['أ', 'ب'] }),
  q('اختيار من متعدد', { answer_kind: 'options', options: ['ج', 'د'] }),
  q('علل'),
  q('أكمل'),
]);
check(groups.length === 3, 'اختيار+علل+أكمل = 3 أقسام (طلعت ' + groups.length + ')');
check(groups[1].typeName === 'علل' && groups[1].kind === 'text', 'قسم علل منفصل ونوعه نص');

// العنوان
check(sectionTitle('options', 0, 'اختيار من متعدد', true).includes('اختر الإجابة الصحيحة'), 'عنوان MCQ زي ما هو');
check(sectionTitle('text', 1, 'علل', true) === 'السؤال الثاني: علل:', 'عنوان علل باسمه');
check(sectionTitle('text', 2, '', true) === 'السؤال الثالث: أجب عن الأسئلة الآتية:', 'نوع من غير اسم = عنوان عام');
check(sectionTitle('text', 1, 'علل', false) === 'Question 2: Answer the following:', 'الورقة الإنجليزية عنوان عام');

console.log('\nمشاكل: ' + fails.length);
process.exit(fails.length ? 1 : 0);
