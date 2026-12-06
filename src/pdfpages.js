'use strict';

/**
 * رندر صفحات PDF لصور PNG — عشان المولّد يقرا الأسئلة بصريًا (خصوصًا العربي
 * اللي نصه المستخرج بيطلع مبعثر). كل حاجة مجانية: pdf-to-img (pdfjs + canvas).
 * مفيش أي خدمة مدفوعة، والرندر بيحصل على السيرفر وقت الرفع.
 */

const MAX_PAGES = Number(process.env.PDF_PAGE_LIMIT || 20);
// scale 2 ≈ 144 DPI على مقاس A4 — كفاية للقراءة والـOCR البصري
const SCALE = Number(process.env.PDF_PAGE_SCALE || 2);

async function renderPdfPages(buffer, { scale = SCALE, maxPages = MAX_PAGES } = {}) {
  // eslint-disable-next-line global-require
  const { pdf } = require('pdf-to-img');
  const started = Date.now();
  const out = [];
  const doc = await pdf(buffer, { scale });
  for await (const page of doc) {
    out.push({ page: out.length + 1, buffer: Buffer.from(page) });
    if (out.length >= maxPages) break;
  }
  return { pages: out, ms: Date.now() - started };
}

module.exports = { renderPdfPages, MAX_PAGES, SCALE };
