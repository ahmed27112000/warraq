'use strict';

/**
 * تخزين الملفات على Supabase Storage (bucket خاص).
 * الاتصال بـ REST API مباشرة بـ fetch — من غير SDK.
 *
 * في التطوير المحلي بس (من غير Supabase) ممكن STORAGE_DRIVER=local
 * يخزّن في فولدر ./uploads — مش مستخدم في الإنتاج.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || '';
const BUCKET = process.env.STORAGE_BUCKET || 'exam-files';
const LOCAL_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads'));

const DRIVER = process.env.STORAGE_DRIVER
  || (SUPABASE_URL && SERVICE_KEY ? 'supabase' : 'local');

if (DRIVER === 'local') {
  console.warn('[تخزين] STORAGE_DRIVER=local — الملفات بتتخزن على القرص المحلي. ده للتطوير بس، للإنتاج استخدم Supabase Storage.');
  fs.mkdirSync(LOCAL_DIR, { recursive: true });
}

function safeKey(key) {
  // منع أي محاولة خروج من الـ prefix
  return String(key).split('/').filter((p) => p && p !== '.' && p !== '..').join('/');
}

function objectUrl(key) {
  const encoded = safeKey(key).split('/').map(encodeURIComponent).join('/');
  return `${SUPABASE_URL}/storage/v1/object/${encodeURIComponent(BUCKET)}/${encoded}`;
}

/** اسم ملف فريد داخل الطلب. */
function makeKey(prefix, originalName) {
  const ext = path.extname(String(originalName || '')).toLowerCase().slice(0, 10) || '.bin';
  return safeKey(`${prefix}/${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
}

/** رفع ملف (Buffer) للـ bucket. */
async function put(key, buffer, contentType = 'application/octet-stream') {
  const cleanKey = safeKey(key);
  if (DRIVER === 'local') {
    const full = path.join(LOCAL_DIR, cleanKey);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, buffer);
    return cleanKey;
  }

  const res = await fetch(objectUrl(cleanKey), {
    method: 'POST',
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': contentType || 'application/octet-stream',
      'x-upsert': 'true',
      'cache-control': 'max-age=3600',
    },
    body: buffer,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`storage_upload_failed ${res.status} ${detail.slice(0, 200)}`);
  }
  return cleanKey;
}

/** تنزيل ملف. بيرجّع Buffer أو null لو مش موجود. */
async function get(key) {
  const cleanKey = safeKey(key);
  if (DRIVER === 'local') {
    const full = path.join(LOCAL_DIR, cleanKey);
    if (!fs.existsSync(full)) return null;
    return fs.readFileSync(full);
  }

  const res = await fetch(objectUrl(cleanKey), {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
  });
  if (!res.ok) return null;
  return Buffer.from(await res.arrayBuffer());
}

/** حذف ملف (بيتجاهل لو مش موجود). */
async function remove(key) {
  const cleanKey = safeKey(key);
  if (DRIVER === 'local') {
    try { fs.unlinkSync(path.join(LOCAL_DIR, cleanKey)); } catch { /* ignore */ }
    return;
  }
  await fetch(objectUrl(cleanKey), {
    method: 'DELETE',
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
  }).catch(() => {});
}

module.exports = { put, get, remove, makeKey, BUCKET, DRIVER };
