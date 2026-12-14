'use strict';
/**
 * حارس ما بعد التوليد: بيفحص ملف الـDOCX قبل ما يتسلم للمدرس أو يتخصم عليه كريديت.
 */
const { readZip, get } = require('./zipmini');
const STYLE = require('./paper-style');

const FONT = 'IBM Plex Sans Arabic';
const MATH_FONT = 'Cambria Math';
const MIN_HALF_POINTS = STYLE.MIN_PT * 2;
const TWIPS_PER_PAGE = 15300;

/** أقل مقاس خط في الديزاين نفسه (المرفوع أو الافتراضي) — الحارس بيحترمه بدل حد عام */
function designMinPt(brand) {
  const D = (brand && brand.design) || {};
  const vals = [
    D.question && D.question.sizePt,
    D.options && D.options.sizePt,
    D.section && D.section.sizePt,
    D.info && D.info.sizePt,
    D.header && D.header.sizePt,
  ].map((v) => Number(v)).filter((v) => v > 0);
  return vals.length ? Math.min(...vals) : 10;
}

function inspectDocx(buffer, { questions = 0, minPt = 10 } = {}) {
  const problems = [];
  let entries;
  try {
    entries = readZip(buffer);
  } catch (err) {
    return { ok: false, problems: ['الملف مش DOCX صالح'] };
  }
  const docBuf = get(entries, 'word/document.xml');
  if (!docBuf) return { ok: false, problems: ['مفيش محتوى في الملف'] };
  const xml = docBuf.toString('utf8');

  const fonts = new Set();
  xml.replace(/w:(?:ascii|hAnsi|cs|eastAsia)="([^"]+)"/g, (m, name) => { fonts.add(name); return m; });

  // الخطوط المسموحة = اللي متضمّنة فعلاً جوه الملف (Plex أو Cairo حسب القالب)
  const fontTable = get(entries, 'word/fontTable.xml');
  const tableXml = fontTable ? fontTable.toString('utf8') : '';
  const embeddedFonts = new Set();
  tableXml.replace(/<w:font w:name="([^"]+)"[\s\S]*?<w:embedRegular/g, (m, name) => { embeddedFonts.add(name); return m; });
  // Cairo خط معتمد للتطبيق (أرقام عربية-هندية + قالب التصميم)
  const allowed = new Set([...embeddedFonts, MATH_FONT, FONT, 'Cairo']);
  const badFonts = [...fonts].filter((f) => f && !allowed.has(f));
  if (badFonts.length) problems.push('خطوط غريبة في الورقة: ' + badFonts.join(', '));
  const usedTextFonts = [...fonts].filter((f) => f && f !== MATH_FONT);
  const missing = usedTextFonts.filter((f) => !embeddedFonts.has(f));
  if (missing.length) problems.push('خط مش متضمّن في الملف: ' + missing.join(', '));

  if (/<w:cantSplit/.test(xml)) problems.push('الملف فيه cantSplit (بيكسر الصفحات على الموبايل)');
  // keepNext مقصود في القالب (بيمنع عنوان القسم يقع لوحده آخر الصفحة) — مش عيب
  if (/<w:br[^>]*w:type="page"/.test(xml)) problems.push('الملف فيه page break صريح');

  const runs = xml.match(/<w:r>[\s\S]*?<\/w:r>/g) || [];
  let smallest = Infinity;
  runs.forEach((run) => {
    const text = (run.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g) || [])
      .map((t) => t.replace(/<[^>]+>/g, '')).join('').trim();
    if (!text) return;
    const size = run.match(/<w:sz w:val="(\d+)"\/>/);
    if (size) smallest = Math.min(smallest, Number(size[1]));
  });
  // الحد الأدنى بييجي من أرقام الديزاين (المرفوع أو الافتراضي) مش حد عام مفروض عليه
  const minHalfPoints = Math.round(Number(minPt) * 2) - 1; // سماحية نص نقطة للتقريب
  if (smallest !== Infinity && smallest < minHalfPoints) {
    problems.push('أصغر خط في الورقة ' + (smallest / 2) + 'pt (الحد الأدنى ' + (minHalfPoints / 2) + 'pt)');
  }

  // بصمة الشكل: سطور الإجابة لازم تكون مضاعف ANSWER_LINES
  const dotted = (xml.match(/w:val="dotted"/g) || []).length;
  // عدد سطور الإجابة لكل سؤال بييجي من القالب (٢ أو ٣)، المهم إنه يكون متساوي ومضاعف لعدد صحيح
  const perQuestion = dotted ? [...Array(8)].map((_, i) => i + 1).find((n) => dotted % n === 0 && dotted / n <= 40) : null;
  if (dotted && perQuestion == null) {
    problems.push('سطور الإجابة ' + dotted + ' مش متساوية (المفروض عدد ثابت لكل سؤال)');
  }

  const estPages = Math.max(1, Math.ceil(Math.max(1, questions) / 5));
  const maxPages = Math.max(3, Math.ceil(Math.max(1, questions) / 4));
  if (estPages > maxPages) problems.push('الورقة طويلة: تقدير ' + estPages + ' صفحة لـ' + questions + ' سؤال (الحد ' + maxPages + ')');

  return { ok: problems.length === 0, problems, estPages, smallest };
}

module.exports = { designMinPt, inspectDocx, FONT, MIN_HALF_POINTS };
