'use strict';

/**
 * تشغيل db/schema.sql على قاعدة البيانات (idempotent — كل الجمل if not exists).
 * بيشتغل من غير shell: إما `npm run migrate` أو أوتوماتيك وقت الإقلاع
 * لو RUN_MIGRATIONS=true.
 */

const fs = require('node:fs');
const path = require('node:path');
const db = require('../src/db');
const { seedDefaultQuestionTypes } = require('../src/seed-types');

async function run() {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  await db.q(sql);
  const summary = await seedDefaultQuestionTypes(db);
  return summary;
}

/** إنشاء حساب الأدمن من متغيرات البيئة لو مفيش أدمن خالص. */
async function ensureAdmin() {
  const hash = process.env.ADMIN_PASSWORD_HASH;
  if (!hash) return null;
  const username = (process.env.ADMIN_USERNAME || 'admin').trim();
  const name = (process.env.ADMIN_NAME || 'أحمد').trim();
  const existing = await db.one("select id from users where role = 'admin' limit 1");
  if (existing) {
    // إعادة تعيين كلمة سر الأدمن من متغيرات البيئة (للطوارئ فقط)
    if (process.env.ADMIN_FORCE_PASSWORD_HASH === 'true') {
      await db.q('update users set password_hash = $1, is_active = true where id = $2', [hash, existing.id]);
      return { created: false, reset: true, id: existing.id };
    }
    return { created: false, id: existing.id };
  }
  const row = await db.one(
    "insert into users (role, name, username, password_hash) values ('admin', $1, $2, $3) returning id",
    [name, username, hash]
  );
  return { created: true, id: row.id, username };
}

if (require.main === module) {
  (async () => {
    const summary = await run();
    console.log('[migrate] schema تمام');
    if (summary) {
      console.log('[migrate] أنواع الأسئلة الافتراضية: اتعمل %d نوع، اتخطى %d، مواد جديدة %d',
        summary.typesCreated, summary.typesSkipped, summary.subjectsCreated);
    }
    const admin = await ensureAdmin();
    if (admin) console.log('[migrate] الأدمن:', admin.created ? `اتعمل (${admin.username})` : 'موجود بالفعل');
    await db.close();
  })().catch(async (err) => {
    console.error('[migrate] فشل:', err.message);
    process.exitCode = 1;
    try { await db.close(); } catch { /* ignore */ }
  });
}

module.exports = { run, ensureAdmin };
