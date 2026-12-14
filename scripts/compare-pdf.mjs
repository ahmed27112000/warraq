#!/usr/bin/env node
/**
 * مقارنة آلية بين ملف PDF أصلي وملف Word محوّل لنفس الصفحات.
 * بتطلع تقرير: عدد الصفحات، الكلمات المختلفة، وأي كلمة إحداثياتها اتزحزحت أكتر من 0.5مم.
 * الاستخدام: node scripts/compare-pdf.mjs <native.pdf> <docx.pdf> [--page N] [--tol 0.5]
 */
import { execFileSync } from 'node:child_process';

const PT_TO_MM = 25.4 / 72;

function words(pdf, page) {
  const args = ['-bbox-layout', '-q'];
  if (page) args.push('-f', String(page), '-l', String(page));
  args.push(pdf, '-');
  const xml = execFileSync('pdftotext', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
  const pages = xml.split('<page ').slice(1).map((chunk) => {
    const out = [];
    const re = /<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([\s\S]*?)<\/word>/g;
    let m;
    while ((m = re.exec(chunk))) {
      out.push({
        x: Number(m[1]) * PT_TO_MM,
        y: Number(m[2]) * PT_TO_MM,
        x2: Number(m[3]) * PT_TO_MM,
        y2: Number(m[4]) * PT_TO_MM,
        t: m[5].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"'),
      });
    }
    return out;
  });
  return pages;
}

const norm = (s) => String(s).normalize('NFKC').replace(/[\u200e\u200f\u202a-\u202e\u00a0]/g, '').trim();
// pdftotext بيرجّع العربي في ملف بترتيب منطقي وفي التاني بصري (مقلوب)، فبنوحّد الشكل
// بالمقارنة بين الكلمة ومعكوسها — عشان التقرير ما يبقاش ضوضاء
const canon = (w) => {
  const r = [...w].reverse().join('');
  return w <= r ? w : r;
};

const [nativePath, docxPath] = process.argv.slice(2);
const pageArg = process.argv.includes('--page') ? Number(process.argv[process.argv.indexOf('--page') + 1]) : 0;
const tol = process.argv.includes('--tol') ? Number(process.argv[process.argv.indexOf('--tol') + 1]) : 0.5;
if (!nativePath || !docxPath) {
  console.error('usage: node scripts/compare-pdf.mjs <native.pdf> <docx.pdf> [--page N] [--tol mm]');
  process.exit(2);
}

const A = words(nativePath, pageArg);
const B = words(docxPath, pageArg);
const report = { pages: { pdf: A.length, docx: B.length }, diffs: [], shifts: [] };

if (A.length !== B.length) {
  report.diffs.push({ kind: 'page-count', pdf: A.length, docx: B.length });
}

const pages = Math.min(A.length, B.length);
for (let p = 0; p < pages; p += 1) {
  const wa = A[p].map((w) => norm(w.t)).filter(Boolean);
  const wb = B[p].map((w) => norm(w.t)).filter(Boolean);
  // مقارنة على مستوى الحروف لكل صفحة: ترتيب الكلمات بيتغير بين الملفين (bidi) لكن
  // مجموعة الحروف لازم تكون واحدة — أي حرف ناقص أو زايد معناه نص مختلف فعلًا
  const charsA = new Map();
  const charsB = new Map();
  const bump = (map, str) => { for (const ch of str) if (!/\s/.test(ch)) map.set(ch, (map.get(ch) || 0) + 1); };
  wa.forEach((w) => bump(charsA, w));
  wb.forEach((w) => bump(charsB, w));
  for (const [ch, n] of charsA) {
    const m = charsB.get(ch) || 0;
    if (m !== n) report.diffs.push({ kind: 'char', page: p + 1, char: ch, pdf: n, docx: m });
  }
  for (const [ch, n] of charsB) {
    if (!charsA.has(ch)) report.diffs.push({ kind: 'char', page: p + 1, char: ch, pdf: 0, docx: n });
  }
  // إزاحة: بنطابق الكلمات بنفس الترتيب (بعد التنظيف) ونقيس الفرق في الإحداثيات
  const len = Math.min(wa.length, wb.length);
  let worst = null;
  for (let i = 0; i < len; i += 1) {
    if (canon(wa[i]) !== canon(wb[i])) continue;
    const a = A[p][i];
    const b = B[p][i];
    const dx = Math.abs(a.x - b.x);
    const dy = Math.abs(a.y - b.y);
    if (Math.max(dx, dy) > tol && (!worst || Math.max(dx, dy) > Math.max(worst.dx, worst.dy))) {
      worst = { page: p + 1, word: wa[i], dx: +dx.toFixed(2), dy: +dy.toFixed(2) };
    }
  }
  if (worst) report.shifts.push(worst);
}

console.log(JSON.stringify(report, null, 2));
const bad = report.diffs.length + report.shifts.length + (A.length !== B.length ? 1 : 0);
process.exit(bad ? 1 : 0);
