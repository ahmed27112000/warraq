'use strict';

/**
 * ترقية قوالب الديزاين المحفوظة على الحسابات.
 *
 * المشكلة: القالب الافتراضي في الكود بيتحدّث، لكن الحسابات اللي عندها
 * `design_template` محفوظ بتفضل على القيم القديمة للأبد — فإصلاح زي «هيدر أصغر»
 * أو «أربع اختيارات في سطر» ماكانش بيوصلها.
 *
 * الحل: بنرفّع بس القيم اللي لسه شايلة القديم بالظبط (٣٨مم هيدر، ٢ أعمدة…)،
 * وأي حاجة المدرس عدّلها بنفسه (ألوان، خطوط، ارتفاع مختلف) بتفضل زي ما هي.
 * الدالة idempotent: تشغيلها تاني مش بيعمل حاجة.
 */

// القيم القديمة (الافتراضي قبل جولة الإصلاح) ← الجديدة
const HEADER_UPGRADES = [
  ['heightMm', 38, 19],   // ارتفاع الهيدر: النص
  ['stripeMm', 2.8, 1.6], // الشريط الملوّن
  ['badgeMm', 22, 11],    // دايرة الشعار
  ['namePt', 16, 10],     // اسم المدرسة/المدرس
  ['subPt', 9.5, 6],      // سطر المادة
];
const OPTIONS_UPGRADES = [
  ['columns', 2, 4],      // أربع اختيارات في سطر واحد بدل ٢×٢
  ['sizePt', 14, 12],
  ['gapMm', 2.5, 2],
];

const same = (a, b) => Number(a) === Number(b);

/** بيرجّع نسخة معدّلة من القالب، أو null لو مفيش حاجة تتغيّر. */
function upgradeSavedDesign(raw) {
  if (!raw || typeof raw !== 'object') return null;
  let design;
  try {
    design = typeof raw === 'string' ? JSON.parse(raw) : JSON.parse(JSON.stringify(raw));
  } catch {
    return null;
  }
  if (!design || typeof design !== 'object') return null;
  let changed = false;
  const bump = (obj, key, from, to) => {
    if (!obj || typeof obj !== 'object') return;
    if (!(key in obj)) return;
    if (!same(obj[key], from)) return;
    obj[key] = to;
    changed = true;
  };
  HEADER_UPGRADES.forEach(([key, from, to]) => bump(design.header, key, from, to));
  OPTIONS_UPGRADES.forEach(([key, from, to]) => bump(design.options, key, from, to));
  return changed ? design : null;
}

/** بيمشي على كل الحسابات اللي عندها قالب محفوظ ويرفّع القديم. */
async function migrateSavedDesigns(db) {
  const rows = await db.q('select id, design_template from users where design_template is not null');
  let updated = 0;
  const ids = [];
  for (const row of rows) {
    const next = upgradeSavedDesign(row.design_template);
    if (!next) continue;
    await db.q('update users set design_template = $1 where id = $2', [JSON.stringify(next), row.id]);
    updated += 1;
    ids.push(row.id);
  }
  return { scanned: rows.length, updated, ids };
}

module.exports = { upgradeSavedDesign, migrateSavedDesigns, HEADER_UPGRADES, OPTIONS_UPGRADES };
