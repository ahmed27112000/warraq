'use strict';

/**
 * حساب تكلفة الطلب بالكريديت — منطق مشترك بين السيرفر والواجهة.
 *
 * البنود بتيجي على شكل [{ count, price }] — بند لكل نوع سؤال.
 */

/**
 * @param {Array<{count:number, price:number}>} items
 * @param {number} minExamPrice
 * @param {{partial?:boolean}} opts  التسليم الجزئي (اكتفاء) بدون حد أدنى
 */
function calcCost(items, minExamPrice, { partial = false } = {}) {
  const raw = (items || []).reduce(
    (sum, item) => sum + (Math.max(0, Number(item.count) || 0) * Math.max(0, Number(item.price) || 0)),
    0
  );
  if (partial) return raw;
  return Math.max(raw, Math.max(0, Number(minExamPrice) || 0));
}

module.exports = { calcCost };
