'use strict';

/**
 * إصلاح النص المخزّن المقلوب (عيب #5).
 *
 * قبل الإصلاح، نص الـPDF كان بيتعكس دايمًا قبل التخزين — فالطلبات القديمة اللي
 * مصدرها ملف PDF ممكن يكون عندها `source_text` مقلوب. السكربت ده بيعيد استخراج
 * النص من الملف الأصلي في التخزين ويكتب النسخة السليمة.
 *
 * التشغيل:
 *   node scripts/reextract-source.js           # معاينة بس (مفيش كتابة)
 *   node scripts/reextract-source.js --apply   # يكتب فعلاً
 *
 * محتاج نفس متغيرات البيئة بتاعة السيرفر (DATABASE_URL + SUPABASE_*).
 */

const db = require('../src/db');
const storage = require('../src/storage');
const { normalizePdfText } = require('../src/srcextract');

const APPLY = process.argv.includes('--apply');

async function pdfText(buffer) {
  // eslint-disable-next-line global-require
  const pdfParse = require('pdf-parse');
  const out = await pdfParse(buffer);
  return String(out.text || '');
}

(async () => {
  const rows = await db.q(
    `select id, title, source_text from requests
      where source_text is not null and length(source_text) > 50
      order by id`
  );
  const summary = { total: rows.length, changed: [], unchanged: 0, missingFiles: [], failed: [] };

  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    const files = await db.q(
      `select storage_path, mime from files
        where request_id = $1 and kind = 'lesson' and mime ilike '%pdf%'
        order by id`,
      [row.id]
    );
    if (!files.length) { summary.missingFiles.push(row.id); continue; }

    let text = '';
    try {
      for (const f of files) {
        // eslint-disable-next-line no-await-in-loop
        const buf = await storage.get(f.storage_path);
        if (!buf || !buf.length) continue;
        // eslint-disable-next-line no-await-in-loop
        text += (text ? '\n' : '') + normalizePdfText(await pdfText(buf));
      }
    } catch (err) {
      summary.failed.push({ id: row.id, error: err.message });
      continue;
    }

    text = text.replace(/\u0000/g, '').trim();
    if (!text || text === row.source_text) { summary.unchanged += 1; continue; }

    summary.changed.push({ id: row.id, before: row.source_text.slice(0, 40), after: text.slice(0, 40) });
    if (APPLY) {
      // eslint-disable-next-line no-await-in-loop
      await db.q('update requests set source_text = $1 where id = $2', [text.slice(0, 200000), row.id]);
    }
  }

  console.log(JSON.stringify({
    apply: APPLY,
    total: summary.total,
    wouldChange: summary.changed.length,
    unchanged: summary.unchanged,
    noPdfFiles: summary.missingFiles.length,
    failed: summary.failed.length,
    changed: summary.changed.slice(0, 20),
    missingFiles: summary.missingFiles.slice(0, 20),
    errors: summary.failed.slice(0, 10),
  }, null, 2));
  await db.close().catch(() => {});
})().catch((err) => { console.error(err); process.exit(1); });
