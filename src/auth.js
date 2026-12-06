'use strict';

/**
 * المصادقة: scrypt من stdlib لكلمات السر، وجلسات في Postgres
 * (عشان تشتغل مع أي عدد من نسخ السيرفر)، وكوكي HttpOnly + SameSite.
 */

const crypto = require('node:crypto');
const { q, one } = require('./db');

const SESSION_COOKIE = 'td_session';
const SESSION_DAYS = 7;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true'
  || (process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false');

/* -------------------------------- passwords ------------------------------- */

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, {
    N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  try {
    const [algo, N, r, p, saltHex, hashHex] = String(stored).split('$');
    if (algo !== 'scrypt') return false;
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(String(password), salt, expected.length, {
      N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024,
    });
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/* -------------------------------- sessions -------------------------------- */

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

async function createSession(userId, ip) {
  const token = crypto.randomBytes(32).toString('base64url');
  const csrf = crypto.randomBytes(24).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await q(
    'insert into sessions (token_hash, user_id, csrf, ip, expires_at) values ($1, $2, $3, $4, $5)',
    [sha256(token), userId, csrf, ip || null, expires]
  );
  return { token, csrf, expires };
}

function sessionCookie(token, expires) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Expires=${new Date(expires).toUTCString()}`,
  ];
  if (COOKIE_SECURE) parts.push('Secure');
  return parts.join('; ');
}

function clearCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${COOKIE_SECURE ? '; Secure' : ''}`;
}

async function destroySession(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token) await q('delete from sessions where token_hash = $1', [sha256(token)]);
}

async function loadSession(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const row = await one(
    `select s.token_hash, s.csrf, s.expires_at, u.id, u.role, u.name, u.username, u.credits, u.is_active, u.archived_at
       from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now()`,
    [sha256(token)]
  );
  if (!row) return null;
  // الحساب المؤرشف بيتقفل خالص — الجلسات القديمة بتبطل.
  if (row.archived_at) return null;
  // الحساب الموقوف بيفضل داخل يشوف طلباته القديمة، بس ممنوع يبعت طلبات جديدة.
  return {
    csrf: row.csrf,
    user: {
      id: row.id,
      role: row.role,
      name: row.name,
      username: row.username,
      credits: row.credits,
      isActive: !!row.is_active,
    },
  };
}

/* ------------------------------- middleware ------------------------------- */

async function attachSession(req, res, next) {
  try {
    const session = await loadSession(req);
    req.session = session;
    req.user = session ? session.user : null;
    res.locals.user = req.user;
    next();
  } catch (err) {
    next(err);
  }
}

function requireAuth(req, res, next) {
  if (!req.user) return res.redirect('/login');
  next();
}

function requireRole(role) {
  return (req, res, next) => {
    if (!req.user) return res.redirect('/login');
    if (req.user.role !== role) return res.status(403).send('الصفحة دي مش متاحة لحسابك.');
    next();
  };
}

function requireCsrf(req, res, next) {
  const sent = (req.body && req.body._csrf) || req.get('x-csrf-token') || '';
  if (!req.session || !sent || sent !== req.session.csrf) {
    return res.status(403).send('طلب غير صالح (CSRF). أعد تحميل الصفحة وحاول تاني.');
  }
  next();
}

/* ------------------------------ login throttle ---------------------------- */

const attempts = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 8;

function loginBlocked(key) {
  const rec = attempts.get(key);
  if (!rec) return false;
  if (Date.now() - rec.firstAt > WINDOW_MS) {
    attempts.delete(key);
    return false;
  }
  return rec.count >= MAX_ATTEMPTS;
}

function recordFailedLogin(key) {
  const now = Date.now();
  const rec = attempts.get(key);
  if (!rec || now - rec.firstAt > WINDOW_MS) attempts.set(key, { count: 1, firstAt: now });
  else rec.count += 1;
}

function clearLoginAttempts(key) {
  attempts.delete(key);
}

async function cleanupSessions() {
  await q("delete from sessions where expires_at < now()").catch(() => {});
}

module.exports = {
  hashPassword,
  verifyPassword,
  createSession,
  sessionCookie,
  clearCookie,
  destroySession,
  attachSession,
  requireAuth,
  requireRole,
  requireCsrf,
  loginBlocked,
  recordFailedLogin,
  clearLoginAttempts,
  cleanupSessions,
  COOKIE_SECURE,
};
