'use strict';

/**
 * أرقام الورقة بلغة الورقة: عربي (٠١٢٣٤٥٦٧٨٩) أو إنجليزي (0123456789).
 * مفيش خلط: ورقة عربي كل أرقامها عربية — في نص السؤال والاختيارات والإجابة
 * والأسس والحدود؛ وورقة إنجليزي كل أرقامها لاتينية.
 */

const AR = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
const AR_RE = /[\u0660-\u0669]/g;

function toDigits(value, lang) {
  const s = String(value ?? '');
  if (lang === 'ar') return s.replace(/[0-9]/g, (d) => AR[Number(d)]);
  if (lang === 'en') return s.replace(AR_RE, (d) => String(d.charCodeAt(0) - 0x0660));
  return s;
}

module.exports = { toDigits };
