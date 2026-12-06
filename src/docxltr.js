'use strict';

/**
 * ورقة إنجليزي: نشيل اتجاه RTL من الـdocx نفسه (فقرات + runs).
 *
 * ليه؟ الـdocx بيتولد بأنماط عربية (w:bidi على الفقرة و w:rtl على الـrun)،
 * ودي بتخلي Word يعكس ترتيب الأقواس والرموز في السطر الإنجليزي:
 *   "]x³ − 2x² + x[₀²"  بدل  "[x³ − 2x² + x]₀²"
 * فبنشيل العلمين من ملف الورقة الإنجليزية بس، والعناوين العربية في ورقة
 * عربية بتفضل زي ما هي.
 */

const { readZip, writeZip } = require('./zipmini');

const TARGET = /^word\/(document|styles|header\d*|footer\d*|numbering)\.xml$/;

function stripRtl(xml) {
  return String(xml)
    .replace(/<w:bidi\s*\/>/g, '')
    .replace(/<w:bidi\s+w:val="(?:1|true|on)"\s*\/>/g, '')
    .replace(/<w:rtl\s*\/>/g, '')
    .replace(/<w:rtl\s+w:val="(?:1|true|on)"\s*\/>/g, '')
    .replace(/<w:jc\s+w:val="right"\s*\/>/g, '<w:jc w:val="left"/>')
    .replace(/<w:jc\s+w:val="end"\s*\/>/g, '<w:jc w:val="start"/>');
}

/** بياخد buffer الـdocx ويرجّع buffer نضيف من اتجاه RTL. */
function forceLtrDocx(buffer) {
  try {
    const entries = readZip(buffer);
    let changed = false;
    const touched = entries.map((e) => {
      if (!TARGET.test(e.name)) return e;
      const before = e.data.toString('utf8');
      const after = stripRtl(before);
      if (after === before) return e;
      changed = true;
      return { name: e.name, method: 8, data: Buffer.from(after, 'utf8') };
    });
    return changed ? writeZip(touched) : buffer;
  } catch {
    return buffer;
  }
}

/** للاختبار: هل الملف لسه فيه اتجاه RTL؟ */
function countRtl(buffer) {
  const entries = readZip(buffer);
  let bidi = 0;
  let rtl = 0;
  entries.forEach((e) => {
    if (!TARGET.test(e.name)) return;
    const xml = e.data.toString('utf8');
    // بنعدّ اللي متشغّل فعلاً بس — val="false" معناه الاتجاه مقفول
    bidi += (xml.match(/<w:bidi\s*\/>|<w:bidi\s+w:val="(?:1|true|on)"\s*\/>/g) || []).length;
    rtl += (xml.match(/<w:rtl\s*\/>|<w:rtl\s+w:val="(?:1|true|on)"\s*\/>/g) || []).length;
  });
  return { bidi, rtl };
}

module.exports = { forceLtrDocx, countRtl, stripRtl };
