'use strict';

/**
 * عيب #5: النص المستخرج من PDF كان بيتخزن مقلوب.
 * الاختبار ده بيثبت إن الاتجاه بيتحدد صح في الحالتين:
 *   - ملف بيطلع بترتيب منطقي سليم → يفضل زي ما هو.
 *   - ملف بيطلع بترتيب بصري مقلوب → ينعكس لترتيب منطقي.
 */

const { normalizePdfText, visualToLogical } = require('../src/srcextract');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); } catch (err) { failed += 1; console.log(`  ✗ ${name} — ${err.message}`); }
}

const LOGICAL = [
  'مستر تجريبي | الدراسات',
  'السؤال الأول: اختر الإجابة الصحيحة فيما يأتي:',
  'أي العبارات التالية تصف بدقة العصر الذي شهد بناء الأهرامات؟',
  'الاسم: ......................الفصل: ......................الدرجة: ٤٠',
].join('\n');

const VISUAL = LOGICAL.split('\n').map((l) => visualToLogical(l)).join('\n');

check('النص السليم مايتقلبش', () => {
  const out = normalizePdfText(LOGICAL);
  if (out !== LOGICAL) throw new Error(`اتغير: ${out.slice(0, 60)}`);
});

check('النص المقلوب بيترجع منطقي', () => {
  const out = normalizePdfText(VISUAL);
  if (out !== LOGICAL) throw new Error(`طلع: ${out.slice(0, 60)}`);
});

check('سطر من غير عربي بيفضل زي ما هو', () => {
  const en = 'Question 1: choose the correct answer';
  if (normalizePdfText(en) !== en) throw new Error('اتغير نص إنجليزي');
});

console.log(`\n${passed} نجح · ${failed} فشل`);
if (failed) process.exit(1);
