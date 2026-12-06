'use strict';

/**
 * قاعدة البيانات: Postgres على Supabase، الاتصال من DATABASE_URL بس.
 * مفيش أي سر مكتوب في الكود — كل حاجة من متغيرات البيئة.
 */

const { Pool, types } = require('pg');
const { calcCost } = require('./pricing');

// Postgres بيرجّع bigint كنص، وده بيكسر أي مقارنة بالأرقام (ids).
// بنحوّله لرقم هنا مرة واحدة لكل الاستعلامات.
types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

// ممكن الاتصال ييجي كنص واحد DATABASE_URL، أو من أجزاء PG* (Render بيسمح
// بإدخال كلمة السر لوحدها من غير ما تتحط في نص URL).
function urlFromPgParts() {
  const host = process.env.PGHOST;
  const user = process.env.PGUSER;
  const pass = process.env.PGPASSWORD;
  if (!host || !user || !pass) return '';
  const port = process.env.PGPORT || '5432';
  const db = process.env.PGDATABASE || 'postgres';
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}/${db}`;
}

const DATABASE_URL = process.env.DATABASE_URL || urlFromPgParts();
if (!DATABASE_URL) {
  console.error('\n[خطأ] متغير البيئة DATABASE_URL مش موجود (أو PGHOST/PGUSER/PGPASSWORD).');
  console.error('حطه في .env أو في إعدادات الاستضافة (Connection string من Supabase → Project Settings → Database).\n');
  process.exit(1);
}

const isLocal = /(^|@)(localhost|127\.0\.0\.1|\[::1\])/.test(DATABASE_URL) || /sslmode=disable/.test(DATABASE_URL);
const useSsl = process.env.DATABASE_SSL === 'false' ? false : !isLocal;

const pool = new Pool({
  connectionString: DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX || 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  ssl: useSsl ? { rejectUnauthorized: false } : false,
});

pool.on('error', (err) => console.error('[pg] idle client error:', err.message));

/** استعلام بيرجّع صفوف. */
async function q(text, params = []) {
  const res = await pool.query(text, params);
  return res.rows;
}

/** استعلام بيرجّع صف واحد أو null. */
async function one(text, params = []) {
  const res = await pool.query(text, params);
  return res.rows[0] || null;
}

/** معاملة: كل حاجة جوه fn إما تنجح كلها أو ترجع كلها. */
async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
}

/* ------------------------------- settings ------------------------------- */

async function getSetting(key, fallback = null) {
  const row = await one('select value from settings where key = $1', [key]);
  return row ? row.value : fallback;
}

async function setSetting(key, value) {
  await q(
    `insert into settings (key, value) values ($1, $2)
     on conflict (key) do update set value = excluded.value`,
    [key, String(value)]
  );
}

async function getMinPrice() {
  const value = await getSetting('min_exam_price', '10');
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 10;
}

/** أنواع الأسئلة المتاحة لمادة معينة. */
async function getSubjectTypes(subjectId, { activeOnly = true } = {}) {
  if (!subjectId) return [];
  return q(
    `select * from question_types
      where subject_id = $1 ${activeOnly ? 'and is_active = true' : ''}
      order by sort_order, id`,
    [subjectId]
  );
}

/** بنود الطلب (نوع السؤال + الأعداد + السعر وقت الطلب). */
async function getRequestItems(requestId) {
  return q('select * from request_items where request_id = $1 order by id', [requestId]);
}

/** إجمالي الأسئلة المطلوبة / المتولّدة / المسلّمة من بنود الطلب. */
function totalRequested(items) {
  return (items || []).reduce((sum, item) => sum + (item.requested || 0), 0);
}

function totalGenerated(items) {
  return (items || []).reduce((sum, item) => sum + (item.generated || 0), 0);
}

/* ------------------------------ credit moves ---------------------------- */

/**
 * حركة كريديت جوه معاملة مفتوحة: بتقفل صف المدرس (FOR UPDATE)،
 * تتأكد إن الرصيد مش هيبقى سالب، تحدّث الرصيد، وتكتب في السجل.
 */
async function applyCredit(client, { teacherId, delta, reason, adminId = null, requestId = null, note = null }) {
  const locked = await client.query('select credits from users where id = $1 for update', [teacherId]);
  if (locked.rowCount === 0) throw Object.assign(new Error('teacher_not_found'), { code: 'teacher_not_found' });
  const current = locked.rows[0].credits;
  const next = current + delta;
  if (next < 0) throw Object.assign(new Error('insufficient_credits'), { code: 'insufficient_credits' });

  await client.query('update users set credits = $1 where id = $2', [next, teacherId]);
  await client.query(
    `insert into credit_ledger (teacher_id, delta, balance_after, reason, request_id, admin_id, note)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [teacherId, delta, next, reason, requestId, adminId, note]
  );
  return next;
}

async function close() {
  await pool.end();
}

module.exports = {
  pool,
  q,
  one,
  tx,
  getSetting,
  setSetting,
  getMinPrice,
  getSubjectTypes,
  getRequestItems,
  calcCost,
  totalRequested,
  totalGenerated,
  applyCredit,
  close,
  DATABASE_URL,
};
