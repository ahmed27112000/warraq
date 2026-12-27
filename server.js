'use strict';

/**
 * ورّاق — مكتب الامتحانات
 * Express + Postgres (Supabase) + Supabase Storage.
 * كل الإعدادات من متغيرات البيئة، ومفيش أي سر في الكود.
 */

const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');

const db = require('./src/db');
const auth = require('./src/auth');
const storage = require('./src/storage');
const srcextract = require('./src/srcextract');
const { renderPdfPages } = require('./src/pdfpages');
const { convertDocx } = require('./src/docx2pdf');
const { renderBrandedPdf } = require('./src/pdfbranded');
const renderqueue = require('./src/renderqueue');
const deliverJobs = require('./src/deliver-queue');
const sheetlang = require('./src/sheetlang');
const { notifyNewRequest, notifyQaFailure, notifyQaReplaced } = require('./src/notify');
const views = require('./src/views');
const { buildExamDocx } = require('./src/export');
const { inspectDocx, designMinPt } = require('./src/qa');
const { normalizeDesign, isDefaultDesign, DEFAULT_DESIGN } = require('./src/design-template');
const { renderDesignPdf, measureDesignSheet, designPlan: sharedDesignPlan } = require('./src/pdfdesign');
const { docxPagePlan } = require('./src/export');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_FILE_MB = Number(process.env.MAX_FILE_MB || 10);

/* -------------------------------- uploads --------------------------------- */

const EXT_BY_MIME = {
  'application/pdf': '.pdf',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
};

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const LESSON_MIMES = new Set([
  'application/pdf', DOCX_MIME, 'application/msword',
  'image/png', 'image/jpeg', 'image/webp',
]);
const RESULT_MIMES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
const LOGO_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

function makeUploader(allowedMimes, maxCount, maxMb) {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxMb * 1024 * 1024, files: maxCount },
    fileFilter: (req, file, cb) => {
      if (!allowedMimes.has(file.mimetype)) {
        const err = new Error('نوع الملف غير مسموح');
        err.code = 'BAD_FILE_TYPE';
        return cb(err);
      }
      cb(null, true);
    },
  });
}

const uploadLessons = makeUploader(LESSON_MIMES, 5, MAX_FILE_MB);
const uploadResults = makeUploader(RESULT_MIMES, 5, Math.round(MAX_FILE_MB * 1.5));
const uploadLogo = makeUploader(LOGO_MIMES, 1, 2);
const REFERENCE_MIMES = new Set([...LESSON_MIMES]);
const uploadReference = makeUploader(REFERENCE_MIMES, 1, MAX_FILE_MB);
const uploadLessonBundle = makeUploader(REFERENCE_MIMES, 6, MAX_FILE_MB);

/** أسماء الملفات العربية بتيجي من المتصفح بترميز latin1 — نرجّعها UTF-8. */
function fixName(name) {
  const raw = String(name || 'file');
  try {
    const fixed = Buffer.from(raw, 'latin1').toString('utf8');
    return /[\u0600-\u06FF]/.test(fixed) ? fixed : raw;
  } catch {
    return raw;
  }
}

async function uploadFiles(files, { prefix, kind, userId }) {
  const out = [];
  for (const file of files) {
    const originalName = fixName(file.originalname);
    const key = storage.makeKey(prefix, originalName || EXT_BY_MIME[file.mimetype] || 'file');
    await storage.put(key, file.buffer, file.mimetype);
    out.push({ kind, originalName, key, mime: file.mimetype, size: file.size, userId });
  }
  return out;
}

async function insertFileRows(client, requestId, files) {
  for (const file of files) {
    await client.query(
      `insert into files (request_id, kind, original_name, storage_path, mime, size, uploaded_by)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [requestId, file.kind, file.originalName, file.key, file.mime, file.size, file.userId]
    );
  }
}

/** رندر صفحات أي PDF مرفوع وتخزينها كصور (kind='page') — بيقراها المولّد بصريًا. */
async function storePdfPages(files, requestId, userId) {
  const out = [];
  for (const file of files) {
    const isPdf = String(file.mime || '').includes('pdf');
    if (!isPdf || !file.buffer) continue;
    try {
      const { pages, ms } = await renderqueue.enqueue(`pdf:${requestId}`, () => renderPdfPages(file.buffer));
      for (const p of pages) {
        const key = storage.makeKey(`requests/${requestId}/pages`, `page-${p.page}.png`);
        await storage.put(key, p.buffer, 'image/png');
        out.push({
          kind: 'page',
          originalName: `صفحة ${p.page} — ${file.originalName}`,
          key,
          mime: 'image/png',
          size: p.buffer.length,
          userId,
          page: p.page,
          sourceName: file.originalName,
        });
      }
      console.log('[pdf-pages] %s — %d صفحة في %d مللي', file.originalName, pages.length, ms);
    } catch (err) {
      console.warn('[pdf-pages] فشل رندر %s: %s', file.originalName, err.message);
    }
  }
  return out;
}

async function removeObjects(files) {
  for (const file of files) {
    await storage.remove(file.key).catch(() => {});
  }
}

/* --------------------------------- app ----------------------------------- */

const app = express();

// عيب #22: رسائل التحقق الإنجليزي من المتصفح («Please fill out this field»).
// الـJS بيعمل ده وقت التحميل، لكن أي فورم بيفضل من غير تغطية (أو لو الـJS اتأخر)
// بيطلع رسالة إنجليزي. بنحط novalidate على كل فورم من السيرفر نفسه، والرسائل
// العربية بتتولّد من عندنا، والتحقق الحقيقي على السيرفر زي ما هو.
app.use((req, res, next) => {
  const send = res.send.bind(res);
  res.send = (body) => {
    if (typeof body === 'string' && body.includes('<form ')) {
      return send(body.replace(/<form(?![^>]*novalidate)/g, '<form novalidate'));
    }
    return send(body);
  };
  next();
});

app.disable('x-powered-by');

// السيرفر ورا بروكسي الاستضافة (Render/Cloudflare). من غير السطر ده req.ip
// بيبقى IP البروكسي الداخلي، وكل المستخدمين بيقعوا في نفس دلو تحديد محاولات
// الدخول — فأي حد بيغلط في كلمة السر بيقفل حساب غيره ربع ساعة.
app.set('trust proxy', true);

// صفحات HTML مش بتتخزن في المتصفح: بعد تسجيل الخروج مفيش صفحة قديمة (برسالة
// قديمة أو شاشة إقلاع قديمة) تفضل معروضة، وكل طلب بيروح للسيرفر.
app.use((req, res, next) => {
  if (req.method === 'GET' && !/^\/(assets|files|api)\b/.test(req.path)) {
    res.setHeader('Cache-Control', 'no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
  }
  next();
});

app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use('/assets', express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));
app.use(auth.attachSession);

const adminOnly = auth.requireRole('admin');
const teacherOnly = auth.requireRole('teacher');

/* ------------------------------- helpers --------------------------------- */

function flashFrom(req, fallback = '') {
  const code = String(req.query.flash || fallback || '');
  if (code === 'insufficient_credits' && req.query.need != null && req.query.have != null) {
    const need = Number(req.query.need) || 0;
    const have = Number(req.query.have) || 0;
    return `insufficient_credits|${need}|${have}`;
  }
  // تحذير قراءة الملف المرفوع بيوصل مع flash=request_created
  if (req.query.warn === 'source_unreadable') {
    return code ? `${code}+source_unreadable` : 'source_unreadable';
  }
  return code;
}

async function userRow(id) {
  return db.one('select * from users where id = $1', [id]);
}

async function acceptingRequests() {
  return (await db.getSetting('accepting_requests', '1')) === '1';
}

async function allowSelfBrandingGlobal() {
  return (await db.getSetting('allow_self_branding', '1')) === '1';
}

async function subjectName(subjectId) {
  if (!subjectId) return '';
  const row = await db.one('select name from subjects where id = $1', [subjectId]);
  return row ? row.name : '';
}

async function templatesFor(subjectId, { adminView = false } = {}) {
  return db.q(
    `select * from brand_templates
      where (subject_id is null or subject_id = $1) ${adminView ? '' : 'and is_active = true'}
      order by sort_order, id`,
    [subjectId || null]
  );
}

/** هوية المدرس جاهزة للتصدير والمعاينة: الاسم، السلوجان، اللون، اللوغو، القالب. */
async function brandFor(teacherRow, { subjectNameOverride } = {}) {
  const subject = subjectNameOverride ?? await subjectName(teacherRow.subject_id);
  let logo = null;
  if (teacherRow.logo_path) {
    try {
      const data = await storage.get(teacherRow.logo_path);
      if (data && data.length) logo = { data, mime: teacherRow.logo_mime || 'image/png' };
    } catch { /* اللوغو مش موجود — نكمل من غيره */ }
  }
  return {
    name: teacherRow.name,
    tagline: teacherRow.tagline || '',
    color: teacherRow.brand_color || '#1a73a7',
    subject,
    template: (!teacherRow.template_key || teacherRow.template_key === 'classic') ? 'branded' : teacherRow.template_key,
    phone: teacherRow.phone || '',
    logo,
    // قالب الديزاين: نفس القالب بيروح للـDOCX والـPDF. لو مفيش ديزاين → المعتمد.
    design: normalizeDesign(teacherRow.design_template || null),
  };
}

function referenceUrlFor(teacherRow) {
  return teacherRow.reference_path ? `/files/reference/${teacherRow.id}?v=${Date.now()}` : '';
}

function logoUrlFor(teacherRow) {
  return teacherRow.logo_path ? `/files/logo/${teacherRow.id}?v=${Date.now()}` : '';
}

async function itemsByRequest(ids) {
  if (!ids.length) return {};
  const rows = await db.q(
    'select * from request_items where request_id = any($1::bigint[]) order by id',
    [ids]
  );
  const map = {};
  rows.forEach((row) => {
    (map[row.request_id] = map[row.request_id] || []).push(row);
  });
  return map;
}

/* --------------------------------- auth ---------------------------------- */

app.get('/', (req, res) => {
  if (!req.user) return res.redirect('/login');
  res.redirect(req.user.role === 'admin' ? '/admin' : '/teacher');
});

app.get('/login', (req, res) => {
  if (req.user) return res.redirect(req.user.role === 'admin' ? '/admin' : '/teacher');
  res.send(views.loginPage({ flash: flashFrom(req) }));
});

app.post('/login', async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const key = `${req.ip}:${username.toLowerCase()}`;

  if (auth.loginBlocked(key)) return res.redirect('/login?flash=login_throttled');

  const row = username
    ? await db.one('select * from users where lower(username) = lower($1)', [username])
    : null;

  if (row && row.archived_at) return res.redirect('/login?flash=account_archived');

  if (!row || !auth.verifyPassword(password, row.password_hash)) {
    auth.recordFailedLogin(key);
    return res.redirect('/login?flash=login_failed');
  }

  auth.clearLoginAttempts(key);
  const { token, expires } = await auth.createSession(row.id, req.ip);
  res.setHeader('Set-Cookie', auth.sessionCookie(token, expires));
  // 303 مش 302: بعد الدخول المتصفح يعمل GET على اللوحة، فمفيش إعادة إرسال
  // للفورم لو المستخدم ضغط تحديث أو رجع بورّا.
  res.redirect(303, row.role === 'admin' ? '/admin' : '/teacher');
});

app.post('/logout', auth.requireCsrf, async (req, res) => {
  await auth.destroySession(req);
  res.setHeader('Set-Cookie', auth.clearCookie());
  res.redirect(303, '/login?flash=logged_out');
});

app.get('/account', auth.requireAuth, async (req, res) => {
  const row = await userRow(req.user.id);
  const subject = row && row.subject_id
    ? await db.one('select name from subjects where id = $1', [row.subject_id])
    : null;
  const last = row ? await db.one('select max(created_at) as at from sessions where user_id = $1', [row.id]) : null;
  res.send(views.accountPage({
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
    row,
    subjectName: subject ? subject.name : null,
    lastLogin: last ? last.at : null,
  }));
});

app.post('/account/password', auth.requireAuth, auth.requireCsrf, async (req, res) => {
  const current = String(req.body.current_password || '');
  const next = String(req.body.new_password || '');
  const confirm = String(req.body.confirm_password || '');
  const row = await userRow(req.user.id);

  if (!auth.verifyPassword(current, row.password_hash)) return res.redirect('/account?flash=password_wrong');
  if (next.length < 8) return res.redirect('/account?flash=weak_password');
  if (next !== confirm) return res.redirect('/account?flash=password_mismatch');

  await db.q('update users set password_hash = $1 where id = $2', [auth.hashPassword(next), row.id]);
  res.redirect('/account?flash=password_changed');
});

/* ------------------------------- admin: home ------------------------------ */

const STATUS_FILTERS = new Set(['all', 'pending', 'in_progress', 'delivered', 'completed', 'rejected']);

async function adminCounts() {
  const rows = await db.q('select status, count(*)::int as n from requests group by status');
  const counts = { pending: 0, in_progress: 0, delivered: 0, completed: 0, rejected: 0 };
  rows.forEach((row) => { counts[row.status] = row.n; });
  const pool = await db.one("select coalesce(sum(credits),0)::int as s from users where role = 'teacher'");
  return { ...counts, creditPool: pool ? pool.s : 0 };
}

app.get('/admin', adminOnly, async (req, res) => {
  const filter = STATUS_FILTERS.has(String(req.query.status)) ? String(req.query.status) : 'all';
  const show = req.query.show === 'archived' ? 'archived' : 'active';
  const params = [];
  const where = [show === 'archived' ? 'r.archived_at is not null' : 'r.archived_at is null'];
  if (filter !== 'all') { params.push(filter); where.push(`r.status = $${params.length}`); }
  const requests = await db.q(
    `select r.*, u.name as teacher_name, s.name as subject_name
       from requests r
       join users u on u.id = r.teacher_id
       left join subjects s on s.id = r.subject_id
      where ${where.join(' and ')}
      order by r.created_at desc
      limit 200`,
    params
  );
  const archivedCount = (await db.one('select count(*)::int as c from requests where archived_at is not null')).c;
  const teachers = await db.q(
    `select u.*, s.name as subject_name,
            (select count(*)::int from requests r where r.teacher_id = u.id and r.status in ('pending','in_progress')) as active_requests
       from users u left join subjects s on s.id = u.subject_id
      where u.role = 'teacher'
      order by u.created_at desc`
  );

  res.send(views.adminDashboard({
    requests,
    itemsByRequest: await itemsByRequest(requests.map((r) => r.id)),
    stats: await adminCounts(),
    teachers,
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
    filter,
    show,
    archivedCount,
    accepting: await acceptingRequests(),
  }));
});

/* ------------------------- منطق مشترك (لوحة + API) ------------------------ */

/** عدّاد التقدّم بيتحسب من الأسئلة المسجلة نفسها — مفيش عدّاد يدوي. */
async function syncProgress(requestId, client) {
  const sql = `
    update request_items ri
        set generated = (
          select count(*) from questions q
           where q.request_id = ri.request_id
             and (q.question_type_id = ri.question_type_id
                  or (q.question_type_id is null and q.type_name = ri.type_name))
        )
      where ri.request_id = $1`;
  // جوه معاملة لازم نفس الاتصال — استعلام من الـpool هنا بيعمل تعليق
  // (المعاملة ماسكة الاتصال الوحيد في الاختبار).
  if (client) await client.query(sql, [requestId]);
  else await db.q(sql, [requestId]);
}

/** تطبيع نص السؤال لمقارنة التكرار (تشكيل، همزات، علامات ترقيم، مسافات). */
function normalizeQuestionText(text) {
  return String(text || '')
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();
}

/** مشاكل ورقة الأسئلة: سؤال مكرر، أو إجابة صحيحة ناقصة/برّه الاختيارات. */
function questionIssues(questions = []) {
  const issues = [];
  const seen = new Map();
  questions.forEach((q, i) => {
    const position = Number(q.position) || i + 1;
    const norm = normalizeQuestionText(q.text);
    if (!norm) {
      issues.push({ position, kind: 'empty_text' });
      return;
    }
    if (seen.has(norm)) issues.push({ position, kind: 'duplicate', of: seen.get(norm) });
    else seen.set(norm, position);

    let options = q.options;
    if (typeof options === 'string') {
      try { options = JSON.parse(options); } catch (e) { options = []; }
    }
    if (!Array.isArray(options)) options = [];
    if (q.answer_kind === 'options') {
      if (options.filter((o) => String(o == null ? '' : o).trim()).length < 2) {
        issues.push({ position, kind: 'no_options' });
      } else if (q.correct_index == null || !Number.isInteger(Number(q.correct_index))
        || Number(q.correct_index) < 0 || Number(q.correct_index) >= options.length) {
        issues.push({ position, kind: 'no_answer' });
      }
    }
    if (q.answer_kind === 'truefalse'
      && !['true', 'false'].includes(String(q.model_answer == null ? '' : q.model_answer).trim())) {
      issues.push({ position, kind: 'no_answer' });
    }
  });
  return issues;
}

/** رسالة عربية واضحة للمدرس عن مشاكل الورقة. */
function questionIssuesMessage(issues = []) {
  const parts = issues.slice(0, 6).map((it) => {
    if (it.kind === 'duplicate') return `السؤال ${it.position} مكرر (نفس السؤال ${it.of})`;
    if (it.kind === 'no_answer') return `السؤال ${it.position} إجابته الصحيحة ناقصة أو مش من ضمن الاختيارات`;
    if (it.kind === 'no_options') return `السؤال ${it.position} اختياراته ناقصة`;
    return `السؤال ${it.position} نصه فاضي`;
  });
  return `الورقة فيها ${issues.length} مشكلة: ${parts.join('، ')}.`;
}

/** إضافة سؤال لطلب — نفس المسار اللي لوحة الأدمن بتستخدمه. */
async function addQuestionToRequest({ requestId, item, text, marks, options, correctIndex, modelAnswer, client }) {
  const run = client
    ? { one: async (sql, params) => (await client.query(sql, params)).rows[0] || null }
    : db;
  const existing = client
    ? (await client.query('select position, text, options, correct_index, answer_kind, model_answer from questions where request_id = $1', [requestId])).rows
    : await db.q('select position, text, options, correct_index, answer_kind, model_answer from questions where request_id = $1', [requestId]);
  const next = await run.one('select coalesce(max(position), 0) + 1 as p from questions where request_id = $1', [requestId]);
  // كل ورقة بتتفحص قبل الحفظ: سؤال مكرر أو إجابة صحيحة ناقصة/برّه الاختيارات = مرفوض
  const candidate = {
    position: next.p,
    text,
    options,
    correct_index: correctIndex,
    answer_kind: item.answer_kind,
    model_answer: modelAnswer,
  };
  const mine = questionIssues([...existing, candidate]).filter((it) => it.position === candidate.position);
  if (mine.length) {
    const code = mine.some((it) => it.kind === 'duplicate') ? 'duplicate_question' : 'invalid_answer';
    throw Object.assign(new Error(code), { code, issues: mine, message: questionIssuesMessage(mine) });
  }
  const row = await run.one(
    `insert into questions (request_id, position, question_type_id, type_name, answer_kind, text, options, correct_index, model_answer, marks)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10) returning *`,
    [requestId, next.p, item.question_type_id, item.type_name, item.answer_kind, text, JSON.stringify(options || []), correctIndex, modelAnswer, marks]
  );
  await syncProgress(requestId, client);
  return row;
}

/** تسليم الطلب: يبني ملفات Word من الأسئلة، يسجّل التسليم، ويخصم الكريديت. */
/** القالب: المرجع المرفوع أو الافتراضي الجديد «كروت»، إلا لو المدرس اختار قالب تاني بنفسه. */
function templateForRequest(bundle) {
  const teacher = bundle.teacher || {};
  const explicit = teacher.template_key;
  if (explicit === 'modern' || explicit === 'minimal') return explicit;
  return 'branded';
}

async function deliverRequestCore({ bundle, mode = 'full', note = null, files = [], adminUserId = null, reissue = false }) {
  const { request, items, questions, teacher } = bundle;
  // ممنوع تسليم ورقة فيها سؤال مكرر أو إجابة صحيحة ناقصة/برّه الاختيارات
  const paperIssues = questionIssues(questions || []);
  if (paperIssues.length) {
    throw Object.assign(new Error('questions_invalid'), {
      code: 'questions_invalid', issues: paperIssues, message: questionIssuesMessage(paperIssues),
    });
  }
  const registeredRows = await db.q(
    'select question_type_id, type_name, count(*)::int as n from questions where request_id = $1 group by 1, 2',
    [request.id]
  );
  const byType = {};
  const byName = {};
  registeredRows.forEach((row) => {
    if (row.question_type_id != null) byType[row.question_type_id] = Number(row.n);
    byName[row.type_name] = (byName[row.type_name] || 0) + Number(row.n);
  });
  const registeredFor = (item) => byType[item.question_type_id] != null
    ? byType[item.question_type_id]
    : (byName[item.type_name] || 0);

  // التسليم من الـAPI مالوش مستخدم أدمن — بننسبه لأول حساب أدمن عشان سجل الكريديت والملفات.
  let actorId = adminUserId;
  if (!actorId) {
    const sysAdmin = await db.one("select id from users where role = 'admin' order by id limit 1");
    actorId = sysAdmin ? sysAdmin.id : null;
  }
  if (!actorId) throw Object.assign(new Error('no_admin_user'), { code: 'no_admin_user' });
  const counts = items.map((item) => ({
    count: Math.min(registeredFor(item), mode === 'partial' ? registeredFor(item) : item.requested),
    price: item.price,
  }));
  const missing = items
    .map((item) => ({ item, registered: registeredFor(item) }))
    .filter((row) => row.registered < row.item.requested)
    .map((row) => ({ item_id: row.item.id, type_name: row.item.type_name, requested: row.item.requested, registered: row.registered }));

  // التسليم الكامل مستحيل وفيه أسئلة ناقصة
  if (mode !== 'partial' && missing.length) {
    throw Object.assign(new Error('incomplete_questions'), { code: 'incomplete_questions', missing });
  }

  const deliveredQuestions = counts.reduce((sum, c) => sum + c.count, 0);
  const minPrice = await db.getMinPrice();
  const cost = db.calcCost(counts, minPrice, { partial: mode === 'partial' });
  // حساب اختبار (is_test) مايتخصمش منه كريديت — التسليم بيتسجل بصفر
  const charged = teacher && teacher.is_test ? 0 : cost;
  if (deliveredQuestions === 0) throw Object.assign(new Error('empty_delivery'), { code: 'empty_delivery' });

  const reissuing = reissue && ['delivered', 'completed'].includes(request.status);
  let uploaded = [];
  try {
    uploaded = await uploadFiles(files, {
      kind: 'result', prefix: `requests/${request.id}/results`, userId: actorId,
    });

    if (questions.length) {
      // توليد الملفات بيمر على السقف — التسليم نفسه مش متقفول، الخصم لسه بترانزاكشن
      await renderqueue.enqueue(request.id, async () => {
        const brand = await brandFor(teacher, { subjectNameOverride: request.subject_name });
        const layout = templateForRequest(bundle);
        for (const withAnswers of [false, true]) {
          const buffer = await buildExamDocx({
            request, brand, questions, withAnswers, template: layout,
          });
          // حارس ما بعد التوليد: ملف فيه خط غلط أو cantSplit أو خط صغير = مايتسلّمش
          const qa = inspectDocx(buffer, { questions: questions.length, minPt: designMinPt(brand) });
          if (!qa.ok) {
            console.warn('[qa] فشل فحص الطلب %d: %s', request.id, qa.problems.join(' | '));
            await db.q('update requests set qa_error = $1 where id = $2', [qa.problems.join(' | '), request.id]).catch(() => {});
            notifyQaFailure({
              requestId: request.id,
              title: request.title,
              problems: qa.problems,
              baseUrl: process.env.PUBLIC_BASE_URL || '',
            });
            throw Object.assign(new Error('qa_failed'), { code: 'qa_failed', problems: qa.problems });
          }
          const key = `requests/${request.id}/results/${crypto.randomBytes(16).toString('hex')}.docx`;
          const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
          await storage.put(key, buffer, mime);
          const label = `${request.title} - ${withAnswers ? 'بالحل' : 'بدون حل'}`;
          uploaded.push({
            kind: 'result', originalName: `${label}.docx`, key, mime, size: buffer.length, userId: actorId,
          });
          // نسخة PDF من السيرفر نفسه (مولّد أصلي بنفس القالب) — وLibreOffice احتياطي لو حصل خطأ
          let pdf = null;
          try {
            const pdfRequest = {
              title: request.title,
              subtitle: request.subtitle || '',
              duration_min: request.duration_min,
              total_marks: request.total_marks,
            };
            pdf = await nativePdf({ request, brand, questions, withAnswers });
          } catch (err) {
            console.error('branded pdf failed, falling back to libreoffice:', err && err.message);
            pdf = null;
          }
          if (!pdf) pdf = await convertDocx(buffer);
          if (pdf) {
            const pdfKey = `requests/${request.id}/results/${crypto.randomBytes(16).toString('hex')}.pdf`;
            await storage.put(pdfKey, pdf, 'application/pdf');
            uploaded.push({
              kind: 'result', originalName: `${label}.pdf`, key: pdfKey, mime: 'application/pdf', size: pdf.length, userId: actorId,
            });
          }
        }
      });
    }

    // القاعدة الثابتة: التسليم لازم يطلع Word + PDF مع بعض
    const hasWord = uploaded.some((f) => /\.docx?$/i.test(f.originalName || ''));
    const hasPdf = uploaded.some((f) => /\.pdf$/i.test(f.originalName || ''));
    if (hasWord && !hasPdf) throw Object.assign(new Error('pdf_required'), { code: 'pdf_required' });

    if (!uploaded.length) throw Object.assign(new Error('no_files'), { code: 'no_files' });

    if (reissuing) {
      await db.tx(async (client) => {
        const oldFiles = await client.query("select * from files where request_id = $1 and kind = 'result'", [request.id]);
        const genLabel2 = (withAnswers) => `${request.title} - ${withAnswers ? 'بالحل' : 'بدون حل'}`;
        const generatedOnly = oldFiles.rows.filter((r) => {
          const n = String(r.original_name || '');
          return n === `${genLabel2(false)}.docx` || n === `${genLabel2(true)}.docx`
            || n === `${genLabel2(false)}.pdf` || n === `${genLabel2(true)}.pdf`;
        });
        for (const row of generatedOnly) {
          await client.query('delete from files where id = $1', [row.id]);
          await storage.remove(row.storage_path).catch(() => {});
        }
        await insertFileRows(client, request.id, uploaded);
        await client.query('update requests set delivered_at = now() where id = $1', [request.id]);
      });
      return { deliveredQuestions, cost: 0, reissued: true };
    }

    await db.tx(async (client) => {
      const updated = await client.query(
        `update requests
            set status = 'delivered', partial = $1, delivered_questions = $2, credits_charged = $3,
                deliver_note = $4, delivered_at = now(), started_at = coalesce(started_at, now()),
                credits_reserved = 0, qa_error = null
          where id = $5 and status in ('pending','in_progress')
          returning id`,
        [mode === 'partial', deliveredQuestions, charged, note, request.id]
      );
      if (updated.rowCount === 0) throw Object.assign(new Error('already_done'), { code: 'already_done' });

      for (let i = 0; i < items.length; i += 1) {
        await client.query('update request_items set delivered = $1 where id = $2', [counts[i].count, items[i].id]);
      }

      await insertFileRows(client, request.id, uploaded);
      await client.query(
        'update users set reserved_credits = greatest(reserved_credits - $1, 0) where id = $2',
        [Number(request.credits_reserved || 0), request.teacher_id]
      );
      if (charged > 0) {
        await db.applyCredit(client, {
          teacherId: request.teacher_id,
          delta: -charged,
          reason: `تسليم طلب #${request.id}${mode === 'partial' ? ' (اكتفاء)' : ''}`,
          adminId: actorId,
          requestId: request.id,
          note: request.title,
        });
      }
    });
  } catch (err) {
    await removeObjects(uploaded);
    // بند 27: سبب الفشل يتسجل على الطلب عشان الأدمن (والمدرس) يشوفوا ليه الطلب واقف،
    // مش يفضل «جاري التنفيذ» من غير تفسير. الحالة بتتساب زي ما هي عشان الحارس
    // يقدر يرجّعه «جديد» ويعيد المحاولة تلقائيًا.
    await db.q('update requests set qa_error = $1 where id = $2', [
      String((err && (err.code || err.message)) || 'delivery_failed').slice(0, 300), request.id,
    ]).catch(() => {});
    throw err;
  }

  return { deliveredQuestions, cost };
}

/* ---------------------------- admin: request ------------------------------ */

async function loadRequestBundle(id) {
  const request = await db.one(
    `select r.*, u.name as teacher_name, s.name as subject_name
       from requests r
       join users u on u.id = r.teacher_id
       left join subjects s on s.id = r.subject_id
      where r.id = $1`,
    [id]
  );
  if (!request) return null;
  const [items, files, questions, teacher] = await Promise.all([
    db.getRequestItems(id),
    db.q('select * from files where request_id = $1 order by id', [id]),
    db.q('select * from questions where request_id = $1 order by position, id', [id]),
    userRow(request.teacher_id),
  ]);
  // نوع السؤال بيتقرأ من إعداد النوع الحالي (مش من نسخة محفوظة وقت الإنشاء)
  if (questions.length && request.subject_id) {
    try {
      const kinds = await db.q(
        'select name, answer_kind from question_types where subject_id = $1', [request.subject_id]
      );
      const byName = new Map(kinds.map((k) => [String(k.name || '').trim(), k.answer_kind]));
      questions.forEach((q) => {
        const kind = byName.get(String(q.type_name || '').trim());
        if (!kind) return;
        q.answer_kind = kind;
        if (kind !== 'options') q.options = [];
      });
    } catch (err) {
      console.warn('[types] تعذّر قراءة أنواع الأسئلة:', err.message);
    }
  }

  return {
    request,
    items,
    questions,
    teacher,
    lessonFiles: files.filter((f) => f.kind === 'lesson'),
    resultFiles: files.filter((f) => f.kind === 'result'),
    referenceFiles: files.filter((f) => f.kind === 'reference'),
    pageFiles: files.filter((f) => f.kind === 'page'),
  };
}

/** بصمة محتوى الأسئلة + القالب: أي تغيير فيها معناه ملفات التسليم القديمة بايتة. */
/** بصمة هوية المدرس: أي تغيير في التصميم/الاسم/اللون/اللوغو لازم يجدّد الملفات المسلَّمة. */
function brandFingerprint(brand) {
  if (!brand) return null;
  const b = brand || {};
  return {
    name: b.name || '',
    tagline: b.tagline || '',
    color: b.color || '',
    phone: b.phone || '',
    template: b.template || '',
    letters: b.letters || null,
    logo: b.logo && b.logo.data ? crypto.createHash('sha1').update(b.logo.data).digest('hex').slice(0, 12) : null,
    design: b.design || null,
  };
}

function questionsFingerprint(request, questions, layout, brand = null) {
  const payload = JSON.stringify({
    layout,
    brand: brandFingerprint(brand),
    title: request.title || '',
    duration: request.duration_min || null,
    marks: request.total_marks || null,
    lang: request.source_lang || null,
    q: (questions || []).map((q) => [
      q.position, q.text, q.marks, q.options, q.correct_index,
      q.model_answer, q.type_name, q.answer_kind,
    ]),
  });
  return crypto.createHash('sha1').update(payload).digest('hex');
}

/** PDF أصلي بنفس محرك الورد المستخدم في التسليم — مش تحويل LibreOffice. */
async function nativePdf({ request, brand, questions, withAnswers }) {
  const pdfRequest = {
    title: request.title,
    subtitle: request.subtitle || '',
    duration_min: request.duration_min,
    total_marks: request.total_marks,
  };
  // مسار واحد لكل الحسابات: محرك الديزاين هو اللي بيطلّع الـPDF، سواء الحساب عنده
  // قالب محفوظ أو لسه على الافتراضي. (قبل كده الافتراضي كان بيروح على pdfbranded،
  // فإصلاحات الهيدر والأربع اختيارات ماكانتش بتوصل لأي مدرس من غير قالب محفوظ.)
  // خطة واحدة للورقتين: قياس الـPDF هو المصدر (والورد بياخد نفس الخطة في buildDesignDoc)
  let plan = null;
  try {
    const p = sharedDesignPlan({ request: pdfRequest, brand, questions, withAnswers });
    if (Array.isArray(p) && p.length === questions.length) plan = p;
  } catch { /* القياس اختياري */ }
  return renderDesignPdf({
    request: pdfRequest, brand, questions, withAnswers, forcedPlan: plan || docxPagePlan({ brand, questions, withAnswers }),
  });
}

/** نفس خطة التسليم بالظبط — المعاينة والملف النازل لازم يبقوا ورقة واحدة. */
function printPlan({ request, brand, questions, withAnswers }) {
  try {
    const p = sharedDesignPlan({ request, brand, questions, withAnswers });
    if (Array.isArray(p) && p.length === questions.length) return p;
  } catch { /* القياس اختياري */ }
  return docxPagePlan({ brand, questions, withAnswers });
}

/**
 * ملفات التسليم المخزّنة (Word) لازم تطابق الأسئلة الحالية.
 * لو الأسئلة اتغيّرت أو الملفات ناقصة، بنعيد توليد النسختين (بالحل / بدون حل)
 * ونستبدل القديم — عشان المدرس ما ينزّلش نسخة قديمة.
 */
/* --------------------------- تسليم غير متزامن ----------------------------- */

/**
 * الملفات (Word + PDF × نسختين) بتاخد وقت طويل على معالج ضعيف — أطول من مهلة
 * الاستضافة نفسها. عشان كده التسليم بقى شغل خلفي: المسار بيرجّع فورًا،
 * والملفات بتتولد في الخلفية، والطلب بيمر بحالة «بيتجهّز» لحد ما تخلص.
 *
 * الحالة بتتسجل في قاعدة البيانات مش في الذاكرة بس، عشان لو العملية اتقتلت
 * في نص التوليد مفيش طلب يفضل «جاري التنفيذ» للأبد من غير حد ياخد باله.
 */
const DELIVER_STALE_MS = 4 * 60 * 1000;   // بعده نعتبر التوليد مات
const DELIVER_MAX_ATTEMPTS = 2;           // محاولة إعادة واحدة قبل ما نعلّمه فاشل
let deliveryColumns = null;

async function ensureDeliveryColumns() {
  if (deliveryColumns) return deliveryColumns;
  try {
    await db.q('alter table requests add column if not exists deliver_state text');
    await db.q('alter table requests add column if not exists deliver_started_at timestamptz');
    await db.q('alter table requests add column if not exists deliver_attempts int not null default 0');
    await db.q("alter table requests add column if not exists deliver_mode text default 'full'");
    deliveryColumns = { ok: true };
  } catch (err) {
    deliveryColumns = { ok: false, error: `${err.code || ''} ${err.message}`.trim() };
    console.error('[deliver] مش قادر أضيف أعمدة حالة التسليم:', deliveryColumns.error);
  }
  return deliveryColumns;
}

/** فحص سريع قبل ما نبدأ التوليد: أخطاء الأسئلة والأعداد والرصيد تظهر فورًا. */
async function preflightDelivery(bundle, mode = 'full') {
  const { items, questions, teacher } = bundle;
  const paperIssues = questionIssues(questions || []);
  if (paperIssues.length) {
    throw Object.assign(new Error('questions_invalid'), {
      code: 'questions_invalid', issues: paperIssues, message: questionIssuesMessage(paperIssues),
    });
  }
  const rows = await db.q(
    'select question_type_id, type_name, count(*)::int as n from questions where request_id = $1 group by 1, 2',
    [bundle.request.id]
  );
  const byType = {};
  const byName = {};
  rows.forEach((row) => {
    if (row.question_type_id != null) byType[row.question_type_id] = Number(row.n);
    byName[row.type_name] = (byName[row.type_name] || 0) + Number(row.n);
  });
  const registeredFor = (item) => (byType[item.question_type_id] != null
    ? byType[item.question_type_id]
    : (byName[item.type_name] || 0));
  const missing = items
    .filter((item) => registeredFor(item) < item.requested)
    .map((item) => ({ item_id: item.id, type_name: item.type_name, requested: item.requested, registered: registeredFor(item) }));
  if (mode !== 'partial' && missing.length) {
    throw Object.assign(new Error('incomplete_questions'), { code: 'incomplete_questions', missing });
  }
  const deliveredQuestions = items.reduce((sum, item) => sum + Math.min(registeredFor(item), item.requested), 0);
  if (!deliveredQuestions) throw Object.assign(new Error('empty_delivery'), { code: 'empty_delivery' });
  const minPrice = await db.getMinPrice();
  const cost = db.calcCost(
    items.map((item) => ({ count: Math.min(registeredFor(item), item.requested), price: item.price })),
    minPrice,
    { partial: mode === 'partial' }
  );
  const charged = teacher && teacher.is_test ? 0 : cost;
  // مبلغ الطلب نفسه محجوز من رصيد المدرس وقت الإنشاء — الحجز ده بيغطي الخصم،
  // فالمتاح للحساب هنا = المتاح + المحجوز للطلب ده تحديدًا.
  const available = Number((teacher && teacher.credits) || 0) - Number((teacher && teacher.reserved_credits) || 0);
  const reservedForThis = Number((bundle.request && bundle.request.credits_reserved) || 0);
  if (charged > 0 && available + reservedForThis < charged) {
    throw Object.assign(new Error('insufficient_credits'), { code: 'insufficient_credits' });
  }
  return { deliveredQuestions, cost: charged };
}

/** يبدأ التسليم في الخلفية ويرجّع فورًا. */
async function startDelivery({ bundle, mode = 'full', note = null, files = [], adminUserId = null, reissue = false }) {
  const requestId = bundle.request.id;
  if (deliverJobs.isRunning(requestId)) return { started: false, already: true };
  const cols = await ensureDeliveryColumns();
  if (cols.ok) {
    await db.q(
      `update requests
          set deliver_state = 'running', deliver_started_at = now(),
              deliver_attempts = coalesce(deliver_attempts, 0) + 1, deliver_mode = $2
        where id = $1`,
      [requestId, mode === 'partial' ? 'partial' : 'full']
    );
  }
  const job = deliverJobs.run(requestId, async () => {
    try {
      const out = await deliverRequestCore({ bundle, mode, note, files, adminUserId, reissue });
      if (cols.ok) {
        await db.q('update requests set deliver_state = null, deliver_started_at = null where id = $1', [requestId])
          .catch(() => {});
      }
      return out;
    } catch (err) {
      // deliverRequestCore بيسجل سبب الفشل في qa_error — هنا بنعلّم الحالة بس
      if (cols.ok) {
        await db.q("update requests set deliver_state = 'failed' where id = $1", [requestId]).catch(() => {});
      }
      throw err;
    }
  });
  return { started: true, promise: job.promise };
}

/**
 * حارس: أي طلب فضل «بيتجهّز» أطول من اللازم (العملية ماتت أو الاستضافة قطعت
 * الطلب) بيتعاد مرة واحدة، وبعدها بيتعلّم فاشل بسبب يقرأه الأدمن.
 */
async function sweepDeliveries() {
  const cols = await ensureDeliveryColumns();
  if (!cols.ok) return { skipped: true, error: cols.error };
  let retried = 0;
  let failed = 0;
  try {
    const rows = await db.q(
      `select id, coalesce(deliver_attempts, 0) as attempts, coalesce(deliver_mode, 'full') as mode
         from requests
        where deliver_state = 'running'
          and coalesce(deliver_started_at, now()) < now() - ($1::bigint * interval '1 millisecond')`,
      [DELIVER_STALE_MS]
    );
    for (const row of rows) {
      if (deliverJobs.isRunning(row.id)) continue;
      const bundle = await loadRequestBundle(row.id);
      const stillOpen = bundle && ['pending', 'in_progress'].includes(bundle.request.status);
      if (stillOpen && Number(row.attempts) < DELIVER_MAX_ATTEMPTS) {
        const again = await startDelivery({ bundle, mode: row.mode === 'partial' ? 'partial' : 'full' });
        if (again.started) { retried += 1; continue; }
      }
      await db.q(
        `update requests
            set deliver_state = 'failed',
                qa_error = coalesce(qa_error, 'delivery_timeout')
          where id = $1`,
        [row.id]
      );
      failed += 1;
    }
  } catch (err) {
    console.error('[deliver] فشل الحارس:', err.code || err.message);
    return { error: err.message };
  }
  return { retried, failed };
}

/**
 * تصحيح حجوزات الرصيد: reserved_credits المفروض يساوي مجموع credits_reserved
 * للطلبات المفتوحة بس. أي انحراف (زي طلب اتشال قبل ما يتفك حجزه) بيتصلح هنا،
 * والدالة idempotent فمأمونة على كل إقلاع.
 */
async function reconcileReservedCredits() {
  try {
    const rows = await db.q(`
      with sums as (
        select u.id,
               coalesce((select sum(r.credits_reserved) from requests r
                          where r.teacher_id = u.id
                            and r.status in ('draft', 'pending', 'in_progress')), 0) as should_be
          from users u
         where u.role = 'teacher'
      )
      update users u
         set reserved_credits = s.should_be
        from sums s
       where u.id = s.id
         and coalesce(u.reserved_credits, 0) <> s.should_be
      returning u.id
    `);
    if (rows.length) console.log('[credits] اتصلح حجز %d مدرس', rows.length);
    return { fixed: rows.length };
  } catch (err) {
    console.error('[credits] فشل تصحيح الحجوزات:', err.code || '', err.message);
    return { error: err.message };
  }
}

async function refreshResultFiles(requestId, actorId) {
  const bundle = await loadRequestBundle(requestId);
  if (!bundle) return false;
  const { request, questions } = bundle;
  if (!['delivered', 'completed'].includes(request.status)) return false;
  if (!questions || !questions.length) return false;

  const layout = templateForRequest(bundle);
  const brand = await brandFor(bundle.teacher, { subjectNameOverride: request.subject_name });
  const fp = questionsFingerprint(request, questions, layout, brand);
  const results = bundle.resultFiles || [];
  // الملفات اللي ولّدها النظام بنفسه بس هي اللي بتتستبدل —
  // أي PDF المدرس/الأدمن رفعه مع التسليم بيفضل زي ما هو
  const genLabel = (withAnswers) => `${request.title} - ${withAnswers ? 'بالحل' : 'بدون حل'}`;
  // السيرفر بيولّد نسختي الـ Word بس — أي PDF مرفوع بيتساب زي ما هو
  const isGenerated = (f) => {
    const n = String(f.original_name || '');
    return n === `${genLabel(false)}.docx` || n === `${genLabel(true)}.docx`;
  };
  const generatedResults = results.filter(isGenerated);
  if (request.results_fingerprint === fp && generatedResults.length >= 2) return false;

  const made = [];
  try {
    await renderqueue.enqueue(request.id, async () => {
    for (const withAnswers of [false, true]) {
      // eslint-disable-next-line no-await-in-loop
      const buffer = await buildExamDocx({ request, brand, questions, withAnswers, template: layout });
      const key = `requests/${request.id}/results/${crypto.randomBytes(16).toString('hex')}.docx`;
      const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      // eslint-disable-next-line no-await-in-loop
      await storage.put(key, buffer, mime);
      const label = `${request.title} - ${withAnswers ? 'بالحل' : 'بدون حل'}`;
      made.push({
        kind: 'result', originalName: `${label}.docx`, key, mime, size: buffer.length, userId: actorId,
      });
      // نفس محرك التسليم الأصلي — مش تحويل LibreOffice (ده اللي كان بيخلي الـPDF يختلف عن الورد)
      // eslint-disable-next-line no-await-in-loop
      const pdf = await nativePdf({ request, brand, questions, withAnswers }).catch(() => null)
        || await convertDocx(buffer);
      if (pdf) {
        const pdfKey = `requests/${request.id}/results/${crypto.randomBytes(16).toString('hex')}.pdf`;
        // eslint-disable-next-line no-await-in-loop
        await storage.put(pdfKey, pdf, 'application/pdf');
        made.push({
          kind: 'result', originalName: `${label}.pdf`, key: pdfKey, mime: 'application/pdf', size: pdf.length, userId: actorId,
        });
      }
    }
    });
    let old = [];
    await db.tx(async (client) => {
      const rows = await client.query("select id, original_name, storage_path from files where request_id = $1 and kind = 'result'", [requestId]);
      const doomed = rows.rows.filter((r) => isGenerated(r));
      old = doomed.map((r) => r.storage_path);
      for (const r of doomed) {
        await client.query('delete from files where id = $1', [r.id]);
      }
      await insertFileRows(client, requestId, made);
      await client.query('update requests set results_fingerprint = $1 where id = $2', [fp, requestId]);
    });
    for (const key of old) await storage.remove(key).catch(() => {});
    return true;
  } catch (err) {
    console.warn('[results] فشل تجديد ملفات الطلب %d: %s', requestId, err.message);
    for (const f of made) await storage.remove(f.key).catch(() => {});
    return false;
  }
}

/**
 * طابور التنفيذ للمنفّذ الخارجي: بيرجّع الطلبات اللي اتقبلت ومستنية حد يبدأ.
 * محمي بمفتاح في الهيدر (x-internal-key) — مش بكوكي ومش بجلسة.
 */
app.get('/internal/queue', async (req, res) => {
  // بيقبل مفتاح في الهيدر (للمنفّذ الآلي) أو جلسة أدمن شغالة (زي باقي مسارات الأدمن)
  const expected = String(process.env.INTERNAL_QUEUE_KEY || process.env.SESSION_SECRET || '');
  const given = String(req.get('x-internal-key') || '');
  const byKey = Boolean(expected) && given === expected;
  const bySession = Boolean(!byKey && req.user && req.user.role === 'admin');
  if (!byKey && !bySession) return res.status(401).json({ error: 'unauthorized' });
  try {
    const rows = await db.q(
      `select r.id, r.title, r.status, r.created_at, r.total_marks, r.duration_min,
              u.name as teacher_name,
              coalesce((select sum(i.requested)::int from request_items i where i.request_id = r.id), 0) as questions,
              extract(epoch from (now() - r.created_at))::int as waiting_seconds
         from requests r join users u on u.id = r.teacher_id
        where r.status = 'in_progress' and r.started_at is null
        order by r.created_at asc
        limit 20`
    );
    res.json({ count: rows.length, requests: rows });
  } catch (err) {
    res.status(500).json({ error: 'queue_failed', message: err.message });
  }
});

app.get('/admin/requests/:id', adminOnly, async (req, res) => {
  const id = Number(req.params.id);
  let bundle = await loadRequestBundle(id);
  if (!bundle) return res.status(404).send(views.errorPage({ code: 404, message: 'الطلب مش موجود.' }));
  // ملفات التسليم لازم تطابق الأسئلة الحالية — لو اتغيّرت بنعيد توليدها هنا
  if (await refreshResultFiles(id, req.user.id).catch(() => false)) {
    bundle = await loadRequestBundle(id);
  }

  if (bundle.teacher && !bundle.teacher.subject_name) {
    bundle.teacher.subject_name = await subjectName(bundle.teacher.subject_id);
  }

  res.send(views.requestPage({
    req: bundle.request,
    items: bundle.items,
    lessonFiles: bundle.lessonFiles,
    pageFiles: bundle.pageFiles,
    resultFiles: bundle.resultFiles,
    rendering: renderqueue.stateFor(bundle.request.id),
    referenceFiles: bundle.referenceFiles,
    questions: bundle.questions,
    teacher: bundle.teacher,
    isAdmin: true,
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
    minPrice: await db.getMinPrice(),
  }));
});

app.post('/admin/requests/:id/start', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  // idempotent: الطلب بيتعمل «جاري التنفيذ» من لحظة الرفع، فالنداء ده بيسجّل
  // بس إن العامل استلمه (started_at) — وبيشتغل عادي لو الطلب رجع «جديد».
  const out = await db.q(
    `update requests set status = 'in_progress', started_at = coalesce(started_at, now())
      where id = $1 and status in ('pending','in_progress') returning id`,
    [id]
  );
  res.redirect(`/admin/requests/${id}${out.length ? '?flash=request_started' : ''}`);
});

// تشغيل حارس التعليق يدويًا (نفس اللي بيشتغل كل دقيقتين لوحده).
app.post('/admin/requests/reap', adminOnly, auth.requireCsrf, async (req, res) => {
  await reapStalledRequests();
  res.redirect('/admin?flash=reaped');
});

app.post('/admin/requests/:id/progress', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const items = await db.getRequestItems(id);
  if (!items.length) return res.redirect(`/admin/requests/${id}?flash=invalid_input`);

  await db.tx(async (client) => {
    for (const item of items) {
      const raw = req.body[`gen_${item.id}`];
      if (raw === undefined) continue;
      const value = Math.max(0, Math.min(item.requested, Number(raw) || 0));
      await client.query('update request_items set generated = $1 where id = $2', [value, item.id]);
    }
  });

  res.redirect(`/admin/requests/${id}?flash=progress_saved`);
});

app.post('/admin/requests/:id/questions', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const request = await db.one('select * from requests where id = $1', [id]);
  if (!request) return res.status(404).send(views.errorPage({ code: 404, message: 'الطلب مش موجود.' }));

  const itemId = Number(req.body.item_id);
  if (!Number.isInteger(itemId) || itemId <= 0) {
    return res.redirect(`/admin/requests/${id}?flash=invalid_input`);
  }
  const item = await db.one('select * from request_items where id = $1 and request_id = $2', [itemId, id]);
  if (!item) return res.redirect(`/admin/requests/${id}?flash=invalid_input`);

  const text = String(req.body.text || '').trim();
  if (!text) return res.redirect(`/admin/requests/${id}?flash=invalid_input`);

  const marks = Math.max(1, Math.min(20, Number(req.body.marks) || 1));
  let options = [];
  let correctIndex = null;
  let modelAnswer = null;

  if (item.answer_kind === 'options') {
    options = ['opt1', 'opt2', 'opt3', 'opt4']
      .map((key) => String(req.body[key] || '').trim())
      .filter(Boolean);
    correctIndex = Math.max(0, Math.min(options.length - 1, Number(req.body.correct_index) || 0));
  } else if (item.answer_kind === 'truefalse') {
    modelAnswer = req.body.tf_answer === 'false' ? 'false' : 'true';
  } else {
    modelAnswer = String(req.body.model_answer || '').trim() || null;
  }

  try {
    await addQuestionToRequest({ requestId: id, item, text, marks, options, correctIndex, modelAnswer });
  } catch (err) {
    const flash = err.code === 'duplicate_question' ? 'question_duplicate'
      : (err.code === 'invalid_answer' ? 'question_invalid_answer' : 'invalid_input');
    return res.redirect(`/admin/requests/${id}?flash=${flash}`);
  }

  res.redirect(`/admin/requests/${id}?flash=question_added`);
});

app.post('/admin/questions/:id/edit', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const text = String(req.body.text || '').trim();
  const modelAnswer = String(req.body.model_answer || '').trim();
  const row = await db.one('select id, request_id, answer_kind from questions where id = $1', [id]);
  if (!row) return res.status(404).send(views.errorPage({ code: 404, message: 'السؤال مش موجود.' }));
  if (!text) return res.redirect(`/admin/requests/${row.request_id}?flash=invalid_input`);
  await db.q(
    'update questions set text = $1, model_answer = case when $2 = \'\' then model_answer else $2 end where id = $3',
    [text, modelAnswer, id]
  );
  res.redirect(`/admin/requests/${row.request_id}?flash=question_edited`);
});

app.post('/admin/questions/:id/delete', adminOnly, auth.requireCsrf, async (req, res) => {
  const row = await db.one('delete from questions where id = $1 returning request_id', [Number(req.params.id)]);
  if (!row) return res.status(404).send(views.errorPage({ code: 404, message: 'السؤال مش موجود.' }));
  await syncProgress(row.request_id);
  res.redirect(`/admin/requests/${row.request_id}?flash=question_deleted`);
});

app.get('/admin/requests/:id/export', adminOnly, async (req, res) => {
  const bundle = await loadRequestBundle(Number(req.params.id));
  if (!bundle) return res.status(404).send(views.errorPage({ code: 404, message: 'الطلب مش موجود.' }));
  if (!bundle.questions.length) {
    return res.status(400).send(views.errorPage({ code: 400, message: 'مفيش أسئلة مسجلة على الطلب ده.' }));
  }

  const withAnswers = req.query.with === '1';
  const brand = await brandFor(bundle.teacher, { subjectNameOverride: bundle.request.subject_name });
  const buffer = await buildExamDocx({
    request: bundle.request,
    brand,
    questions: bundle.questions,
    withAnswers,
    template: brand.template,
  });

  res.attachment(`${bundle.request.title} - ${withAnswers ? 'بالحل' : 'بدون حل'}.docx`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  res.send(buffer);
});

app.get('/admin/requests/:id/print', adminOnly, async (req, res) => {
  const bundle = await loadRequestBundle(Number(req.params.id));
  if (!bundle) return res.status(404).send(views.errorPage({ code: 404, message: 'الطلب مش موجود.' }));

  const brand = await brandFor(bundle.teacher, { subjectNameOverride: bundle.request.subject_name });
  // قالب ديزاين محفوظ: المعاينة والـPDF بيطلعوا من نفس مولّد التسليم نفسه
  if (!isDefaultDesign(brand.design)) {
    const withAnswersPdf = req.query.with === '1';
    const pdf = await renderDesignPdf({
      request: { ...bundle.request },
      brand,
      questions: bundle.questions,
      withAnswers: withAnswersPdf,
      forcedPlan: printPlan({ request: bundle.request, brand, questions: bundle.questions, withAnswers: withAnswersPdf }),
    });
    const label = `${bundle.request.title} - ${withAnswersPdf ? 'بالحل' : 'بدون حل'}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(label)}"`);
    return res.send(pdf);
  }
  res.send(views.printPage({
    req: bundle.request,
    brand: {
      ...brand,
      logo_url: logoUrlFor(bundle.teacher),
      duration: bundle.request.duration_min,
      marks: bundle.request.total_marks,
    },
    questions: bundle.questions,
    withAnswers: req.query.with === '1',
    template: brand.template,
    isAdmin: true,
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
  }));
});

app.get('/teacher/requests/:id/print', teacherOnly, async (req, res) => {
  const bundle = await loadRequestBundle(Number(req.params.id));
  if (!bundle || bundle.request.teacher_id !== req.user.id) {
    return res.status(404).send(views.errorPage({ code: 404, message: 'الطلب مش موجود.' }));
  }
  if (!['delivered', 'completed'].includes(bundle.request.status)) {
    return res.status(403).send(views.errorPage({ code: 403, message: 'الملفات بتفتح بعد التسليم بس.' }));
  }

  const brand = await brandFor(bundle.teacher, { subjectNameOverride: bundle.request.subject_name });
  // قالب ديزاين محفوظ: المعاينة والـPDF بيطلعوا من نفس مولّد التسليم نفسه
  if (!isDefaultDesign(brand.design)) {
    const withAnswersPdf = req.query.with === '1';
    const pdf = await renderDesignPdf({
      request: { ...bundle.request },
      brand,
      questions: bundle.questions,
      withAnswers: withAnswersPdf,
      forcedPlan: printPlan({ request: bundle.request, brand, questions: bundle.questions, withAnswers: withAnswersPdf }),
    });
    const label = `${bundle.request.title} - ${withAnswersPdf ? 'بالحل' : 'بدون حل'}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(label)}"`);
    return res.send(pdf);
  }
  res.send(views.printPage({
    req: bundle.request,
    brand: {
      ...brand,
      logo_url: logoUrlFor(bundle.teacher),
      duration: bundle.request.duration_min,
      marks: bundle.request.total_marks,
    },
    questions: bundle.questions,
    withAnswers: req.query.with === '1',
    template: brand.template,
    isAdmin: false,
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
  }));
});

app.post('/admin/requests/:id/deliver', adminOnly,
  uploadResults.array('results', 5),
  auth.requireCsrf,
  async (req, res) => {
    const id = Number(req.params.id);
    const bundle = await loadRequestBundle(id);
    if (!bundle || !['pending', 'in_progress'].includes(bundle.request.status)) {
      return res.redirect(`/admin/requests/${id}?flash=invalid_input`);
    }

    const mode = req.body.mode === 'partial' ? 'partial' : 'full';
    const note = String(req.body.note || '').trim() || null;
    try {
      // التوليد نفسه بيدور في الخلفية — بنتأكد بس إن الطلب سليم قبل ما نبدأ
      await preflightDelivery(bundle, mode);
      await startDelivery({
        bundle,
        mode,
        note,
        files: req.files || [],
        adminUserId: req.user.id,
      });
    } catch (err) {
      const flash = err.code === 'insufficient_credits'
        ? 'delivery_no_credits'
        : err.code === 'pdf_required'
          ? 'delivery_pdf_required'
          : err.code === 'qa_failed'
            ? 'delivery_qa_failed'
            : err.code === 'questions_invalid'
            ? 'delivery_questions_invalid'
            : (err.code === 'incomplete_questions' ? 'delivery_incomplete' : 'invalid_input');
      return res.redirect(`/admin/requests/${id}?flash=${flash}`);
    }

    res.redirect(`/admin/requests/${id}?flash=delivery_started`);
  });

// إعادة تسليم طلب مسلّم: بيعيد توليد Word + PDF من الأسئلة المسجلة بنفس القالب
app.post('/admin/requests/:id/reissue', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const bundle = await loadRequestBundle(id);
  if (!bundle || !['delivered', 'completed'].includes(bundle.request.status)) {
    return res.redirect(`/admin/requests/${id}?flash=no_change`);
  }
  try {
    await startDelivery({
      bundle,
      mode: 'full',
      note: null,
      files: [],
      adminUserId: req.user.id,
      reissue: true,
    });
  } catch (err) {
    console.error('reissue failed:', err && err.message);
    const flash = err.code === 'insufficient_credits'
      ? 'delivery_no_credits'
      : (err.code === 'incomplete_questions' ? 'delivery_incomplete' : 'delivery_reissue_failed');
    return res.redirect(`/admin/requests/${id}?flash=${flash}`);
  }
  res.redirect(`/admin/requests/${id}?flash=delivery_reissued`);
});


/**
 * بند 30: حذف الطلب نهائيًا — الصفوف والملفات من التخزين (مش سيبها يتيمة).
 * التأكيد إجباري: الفورم لازم تبعت confirm = رقم الطلب نفسه، فمفيش حذف بضغطة غلط
 * ولا برابط. وكل عملية بتتسجل في request_deletions (مين، إمتى، كام ملف اتشال).
 */
app.post('/admin/requests/:id/delete', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  if (String(req.body.confirm || '').trim() !== String(id)) {
    return res.redirect(`/admin/requests/${id}?flash=delete_confirm_required`);
  }
  const bundle = await loadRequestBundle(id);
  if (!bundle) return res.status(404).send(views.errorPage({ code: 404, message: 'الطلب مش موجود.' }));

  const files = [
    ...(bundle.lessonFiles || []), ...(bundle.referenceFiles || []),
    ...(bundle.resultFiles || []), ...(bundle.pageFiles || []),
  ];
  const snapshot = {
    status: bundle.request.status,
    title: bundle.request.title,
    questions: (bundle.questions || []).length,
    files: files.map((f) => ({ kind: f.kind, name: f.original_name, path: f.storage_path })),
  };

  const audit = await db.one(
    `insert into request_deletions (request_id, teacher_id, title, deleted_by, snapshot)
     values ($1, $2, $3, $4, $5) returning id`,
    [id, bundle.request.teacher_id, bundle.request.title, req.user.id, JSON.stringify(snapshot)]
  );

  // الملفات الأول: لو التخزين رفض ملف، بنكمّل ونعدّه — الصف لازم يتشال برضه،
  // والسجل بيقول كام ملف فشل عشان يبان.
  let removed = 0;
  let failed = 0;
  for (const f of files) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await storage.remove(f.storage_path);
      removed += 1;
    } catch (err) {
      failed += 1;
      console.warn('[delete] فشل مسح %s: %s', f.storage_path, err.message);
    }
  }

  await db.tx(async (client) => {
    // الطلب لو لسه مفتوح، المبلغ اللي اتحجز من رصيد المدرس وقت إنشائه لازم يتفك
    // مع الحذف — وإلا الرصيد يفضل ناقص للأبد من غير أي طلب يقابله.
    const openStatus = ['draft', 'pending', 'in_progress'].includes(bundle.request.status);
    const reserved = Number(bundle.request.credits_reserved || 0);
    if (openStatus && reserved > 0) {
      await client.query(
        'update users set reserved_credits = greatest(reserved_credits - $1, 0) where id = $2',
        [reserved, bundle.request.teacher_id]
      );
    }
    await client.query('delete from requests where id = $1', [id]);
    await client.query(
      'update request_deletions set files_removed = $1, files_failed = $2 where id = $3',
      [removed, failed, audit.id]
    );
  });
  console.log('[delete] الطلب #%d اتحذف — %d ملف اتشال، %d فشل', id, removed, failed);
  res.redirect(`/admin?flash=request_deleted`);
});

app.post('/admin/requests/:id/archive', adminOnly, auth.requireCsrf, async (req, res) => {
  const row = await db.one('select id, archived_at from requests where id = $1', [Number(req.params.id)]);
  if (!row) return res.status(404).send(views.errorPage({ code: 404, message: 'الطلب مش موجود.' }));
  if (!row.archived_at) await db.q('update requests set archived_at = now() where id = $1', [row.id]);
  res.redirect(`/admin/requests/${row.id}?flash=request_archived`);
});

app.post('/admin/requests/:id/restore', adminOnly, auth.requireCsrf, async (req, res) => {
  const row = await db.one('select id, archived_at from requests where id = $1', [Number(req.params.id)]);
  if (!row) return res.status(404).send(views.errorPage({ code: 404, message: 'الطلب مش موجود.' }));
  if (row.archived_at) await db.q('update requests set archived_at = null where id = $1', [row.id]);
  res.redirect(`/admin/requests/${row.id}?flash=request_restored`);
});

app.post('/admin/requests/:id/reject', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const reason = String(req.body.reason || '').trim() || 'مفيش سبب مكتوب';
  const changed = await db.tx(async (client) => {
    const cur = await client.query(
      `select teacher_id, credits_reserved from requests
        where id = $1 and status in ('pending','in_progress') for update`,
      [id]
    );
    if (cur.rowCount === 0) return false;
    const held = Number(cur.rows[0].credits_reserved || 0);
    await client.query(
      `update requests set status = 'rejected', reject_reason = $1, rejected_at = now(), credits_reserved = 0
        where id = $2`,
      [reason, id]
    );
    // رد الحجز للمدرس
    if (held > 0) {
      await client.query(
        'update users set reserved_credits = greatest(reserved_credits - $1, 0) where id = $2',
        [held, cur.rows[0].teacher_id]
      );
    }
    return true;
  });
  res.redirect(`/admin/requests/${id}?flash=${changed ? 'request_rejected' : 'no_change'}`);
});

app.post('/admin/requests/:id/complete', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const out = await db.q(
    "update requests set status = 'completed', completed_at = now() where id = $1 and status = 'delivered' returning id",
    [id]
  );
  res.redirect(`/admin/requests/${id}?flash=${out.length ? 'request_completed' : 'no_change'}`);
});

app.post('/admin/requests/:id/stop/reject', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const out = await db.q(
    "update requests set stop_requested_at = null where id = $1 and status in ('pending','in_progress') returning id",
    [id]
  );
  res.redirect(`/admin/requests/${id}?flash=${out.length ? 'stop_rejected' : 'no_change'}`);
});

/* --------------------------- admin: teachers ------------------------------ */

async function teacherList(show = 'active') {
  const where = show === 'archived' ? 'u.archived_at is not null' : 'u.archived_at is null';
  return db.q(
    `select u.*, s.name as subject_name,
            (select count(*)::int from requests r where r.teacher_id = u.id and r.status in ('pending','in_progress')) as active_requests
       from users u left join subjects s on s.id = u.subject_id
      where u.role = 'teacher' and ${where}
      order by u.created_at desc`
  );
}

app.get('/admin/teachers', adminOnly, async (req, res) => {
  const show = req.query.show === 'archived' ? 'archived' : 'active';
  res.send(views.adminTeachers({
    teachers: await teacherList(show),
    show,
    archivedCount: (await db.one(`select count(*)::int as c from users where role = 'teacher' and archived_at is not null`)).c,
    subjects: await db.q('select * from subjects order by name'),
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
  }));
});

app.post('/admin/teachers', adminOnly, auth.requireCsrf, async (req, res) => {
  const name = String(req.body.name || '').trim();
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const phone = String(req.body.phone || '').trim() || null;
  const slogan = String(req.body.slogan || '').trim();
  const subjectId = Number(req.body.subject_id) || null;
  const credits = Math.max(0, Number(req.body.credits) || 0);

  if (!name || !username || password.length < 8) return res.redirect('/admin/teachers?flash=invalid_input');
  if (!slogan || slogan.length > 40) return res.redirect('/admin/teachers?flash=slogan_required');
  if (!subjectId) return res.redirect('/admin/teachers?flash=no_subjects');

  const exists = await db.one('select id from users where lower(username) = lower($1)', [username]);
  if (exists) return res.redirect('/admin/teachers?flash=username_taken');

  const template = await db.one('select key from brand_templates where subject_id = $1 or subject_id is null order by subject_id nulls last, sort_order limit 1', [subjectId]);

  const created = await db.tx(async (client) => {
    const out = await client.query(
      `insert into users (role, name, username, password_hash, phone, subject_id, credits, template_key, brand_color, tagline)
       values ('teacher', $1, $2, $3, $4, $5, 0, $6, '#1a73a7', $7) returning id`,
      [name, username, auth.hashPassword(password), phone, subjectId, template ? template.key : 'classic', slogan]
    );
    const teacherId = out.rows[0].id;
    if (credits > 0) {
      await db.applyCredit(client, {
        teacherId, delta: credits, reason: 'رصيد ابتدائي', adminId: req.user.id, note: 'عند إنشاء الحساب',
      });
    }
    return teacherId;
  });

  res.redirect(`/admin/teachers/${created}?flash=teacher_created`);
});

app.post('/admin/teachers/:id/archive', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const teacher = await db.one(`select id, archived_at from users where id = $1 and role = 'teacher'`, [id]);
  if (!teacher) return res.redirect('/admin/teachers?flash=not_found');
  if (!teacher.archived_at) {
    await db.q(`update users set archived_at = now(), is_active = false where id = $1`, [id]);
    await db.q(`delete from sessions where user_id = $1`, [id]);
  }
  res.redirect(`/admin/teachers?flash=teacher_archived`);
});

app.post('/admin/teachers/:id/restore', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const teacher = await db.one(`select id, archived_at from users where id = $1 and role = 'teacher'`, [id]);
  if (!teacher) return res.redirect('/admin/teachers?flash=not_found');
  if (teacher.archived_at) {
    await db.q(`update users set archived_at = null, is_active = true where id = $1`, [id]);
  }
  res.redirect(`/admin/teachers/${id}?flash=teacher_restored`);
});

app.get('/admin/teachers/:id', adminOnly, async (req, res) => {
  const id = Number(req.params.id);
  const teacher = await db.one(
    `select u.*, s.name as subject_name from users u left join subjects s on s.id = u.subject_id
      where u.id = $1 and u.role = 'teacher'`, [id]
  );
  if (!teacher) return res.status(404).send(views.errorPage({ code: 404, message: 'المدرس مش موجود.' }));

  const requests = await db.q('select * from requests where teacher_id = $1 order by created_at desc limit 50', [id]);
  const ledger = await db.q(
    `select l.*, a.name as admin_name from credit_ledger l
       left join users a on a.id = l.admin_id
      where l.teacher_id = $1 order by l.created_at desc, l.id desc limit 200`, [id]
  );

  res.send(views.adminTeacher({
    teacher: { ...teacher, logo_url: logoUrlFor(teacher) },
    requests,
    itemsByRequest: await itemsByRequest(requests.map((r) => r.id)),
    ledger,
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
  }));
});

app.post('/admin/teachers/:id/credit', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const amount = Number(req.body.amount);
  const note = String(req.body.note || '').trim() || null;
  if (!Number.isFinite(amount) || amount === 0) return res.redirect(`/admin/teachers/${id}?flash=invalid_input`);

  try {
    await db.tx((client) => db.applyCredit(client, {
      teacherId: id,
      delta: Math.trunc(amount),
      reason: amount > 0 ? 'شحن كريديت' : 'خصم تصحيحي',
      adminId: req.user.id,
      note,
    }));
  } catch (err) {
    const flash = err.code === 'insufficient_credits' ? 'invalid_input' : 'invalid_input';
    return res.redirect(`/admin/teachers/${id}?flash=${flash}`);
  }

  res.redirect(`/admin/teachers/${id}?flash=credit_added#credit`);
});

app.post('/admin/teachers/:id/toggle', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const row = await db.one('update users set is_active = not is_active where id = $1 and role = $2 returning is_active', [id, 'teacher']);
  if (!row) return res.status(404).send(views.errorPage({ code: 404, message: 'المدرس مش موجود.' }));
  res.redirect(`/admin/teachers/${id}?flash=${row.is_active ? 'teacher_unblocked' : 'teacher_blocked'}`);
});

app.post('/admin/teachers/:id/test-account', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const row = await db.one(
    'update users set is_test = not coalesce(is_test, false) where id = $1 and role = $2 returning is_test',
    [id, 'teacher']
  );
  if (!row) return res.status(404).send(views.errorPage({ code: 404, message: 'المدرس مش موجود.' }));
  res.redirect(`/admin/teachers/${id}?flash=${row.is_test ? 'teacher_is_test' : 'teacher_not_test'}`);
});

app.post('/admin/teachers/:id/password', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const password = String(req.body.password || '');
  if (password.length < 8) return res.redirect(`/admin/teachers/${id}?flash=weak_password`);
  await db.q("update users set password_hash = $1 where id = $2 and role = 'teacher'", [auth.hashPassword(password), id]);
  res.redirect(`/admin/teachers/${id}?flash=teacher_password_set`);
});

app.post('/admin/teachers/:id/branding', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const allow = req.body.value === '1';
  await db.q("update users set allow_self_branding = $1 where id = $2 and role = 'teacher'", [allow, id]);
  res.redirect(`/admin/teachers/${id}?flash=settings_saved`);
});

/* ---------------------------- admin: ledger ------------------------------- */

app.get('/admin/ledger', adminOnly, async (req, res) => {
  const teacher = Number(req.query.teacher) || null;
  const isoDate = (raw) => {
    const v = String(raw || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    const m = v.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
    if (!m) return '';
    const [d, mo, y] = [m[1].padStart(2, '0'), m[2].padStart(2, '0'), m[3].length === 2 ? '20' + m[3] : m[3]];
    return `${y}-${mo}-${d}`;
  };
  const from = isoDate(req.query.from);
  const to = isoDate(req.query.to);

  const where = [];
  const params = [];
  if (teacher) { params.push(teacher); where.push(`l.teacher_id = $${params.length}`); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { params.push(from); where.push(`l.created_at >= $${params.length}::date`); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { params.push(to); where.push(`l.created_at < ($${params.length}::date + interval '1 day')`); }

  const rows = await db.q(
    `select l.*, u.name as teacher_name, u.username as teacher_username, a.name as admin_name
       from credit_ledger l
       join users u on u.id = l.teacher_id
       left join users a on a.id = l.admin_id
      ${where.length ? 'where ' + where.join(' and ') : ''}
      order by l.created_at desc, l.id desc
      limit 300`,
    params
  );
  const sums = await db.one(
    `select
       coalesce(sum(case when delta > 0 then delta else 0 end), 0)::int as charged,
       coalesce(sum(case when delta < 0 then -delta else 0 end), 0)::int as consumed,
       (select coalesce(sum(credits), 0)::int from users where role = 'teacher') as pool
     from credit_ledger`
  );

  res.send(views.adminLedger({
    rows,
    teachers: await db.q("select id, name from users where role = 'teacher' order by name"),
    filters: { teacher, from, to },
    totals: { charged: sums.charged, consumed: sums.consumed, pool: sums.pool },
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
  }));
});

/* --------------------------- admin: settings ------------------------------ */

app.get('/admin/settings', adminOnly, async (req, res) => {
  const subjects = await db.q(
    `select s.*, (select count(*)::int from question_types t where t.subject_id = s.id and t.is_active) as types_count
       from subjects s order by s.name`
  );
  const selectedId = Number(req.query.subject) || (subjects[0] && subjects[0].id) || null;
  const selectedSubject = subjects.find((s) => s.id === selectedId) || null;

  const allTypes = await db.q(
    `select t.*, s.name as subject_name
       from question_types t join subjects s on s.id = t.subject_id
      order by s.name, t.sort_order, t.id`
  );

  res.send(views.adminSettings({
    allTypes,
    subjects,
    types: selectedSubject ? await db.getSubjectTypes(selectedSubject.id, { activeOnly: false }) : [],
    selectedSubject,
    minPrice: await db.getMinPrice(),
    accepting: await acceptingRequests(),
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
  }));
});

app.post('/admin/settings/kill-switch', adminOnly, auth.requireCsrf, async (req, res) => {
  const value = String(req.body.value ?? '').trim();
  if (value !== '0' && value !== '1') return res.redirect('/admin/settings?flash=invalid_input');
  const on = value === '1';
  await db.setSetting('accepting_requests', on ? '1' : '0');
  res.redirect(`/admin/settings?flash=${on ? 'global_on' : 'global_off'}`);
});

app.post('/admin/settings/min-price', adminOnly, auth.requireCsrf, async (req, res) => {
  const raw = String(req.body.min_exam_price ?? '').trim();
  const num = Number(raw);
  if (!raw || !Number.isFinite(num) || num < 0 || num > 1000) {
    return res.redirect('/admin/settings?flash=invalid_input');
  }
  await db.setSetting('min_exam_price', String(Math.round(num)));
  res.redirect('/admin/settings?flash=settings_saved');
});

app.post('/admin/subjects', adminOnly, auth.requireCsrf, async (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.redirect('/admin/settings?flash=invalid_input');
  const existing = await db.one('select id from subjects where lower(name) = lower($1)', [name]);
  if (existing) return res.redirect(`/admin/settings?subject=${existing.id}`);
  const row = await db.one('insert into subjects (name) values ($1) returning id', [name]);
  res.redirect(`/admin/settings?subject=${row.id}&flash=subject_added`);
});

app.post('/admin/question-types', adminOnly, auth.requireCsrf, async (req, res) => {
  const subjectId = Number(req.body.subject_id);
  const name = String(req.body.name || '').trim();
  const price = Math.max(0, Math.min(1000, Number(req.body.price) || 0));
  const kind = ['options', 'truefalse', 'text'].includes(req.body.answer_kind) ? req.body.answer_kind : 'text';
  const note = String(req.body.note || '').trim().slice(0, 120);
  if (!subjectId || !name) return res.redirect('/admin/settings?flash=invalid_input');

  const exists = await db.one(
    'select id from question_types where subject_id = $1 and lower(name) = lower($2)', [subjectId, name]
  );
  if (exists) return res.redirect(`/admin/settings?subject=${subjectId}&flash=invalid_input`);

  const next = await db.one('select coalesce(max(sort_order), 0) + 1 as s from question_types where subject_id = $1', [subjectId]);
  await db.q(
    'insert into question_types (subject_id, name, price, answer_kind, sort_order, note) values ($1, $2, $3, $4, $5, $6)',
    [subjectId, name, price, kind, next.s, note || null]
  );
  res.redirect(`/admin/settings?subject=${subjectId}&flash=type_added`);
});

app.post('/admin/question-types/:id', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const current = await db.one('select * from question_types where id = $1', [id]);
  if (!current) return res.status(404).send(views.errorPage({ code: 404, message: 'نوع السؤال مش موجود.' }));

  const name = String(req.body.name ?? current.name).trim();
  if (!name) return res.redirect(`/admin/settings?subject=${current.subject_id}&flash=invalid_input`);
  const priceRaw = String(req.body.price ?? '').trim();
  const priceNum = Number(priceRaw);
  if (priceRaw && (!Number.isFinite(priceNum) || priceNum < 0 || priceNum > 1000)) {
    return res.redirect(`/admin/settings?subject=${current.subject_id}&flash=invalid_input`);
  }
  const price = priceRaw ? Math.round(priceNum) : Number(current.price);
  const kind = ['options', 'truefalse', 'text'].includes(req.body.answer_kind) ? req.body.answer_kind : current.answer_kind;
  const note = req.body.note === undefined ? current.note : String(req.body.note || '').trim().slice(0, 120);

  await db.q('update question_types set name = $1, price = $2, answer_kind = $3, note = $4 where id = $5',
    [name, price, kind, note || null, id]);
  res.redirect(`/admin/settings?subject=${current.subject_id}&flash=type_saved`);
});

app.post('/admin/question-types/:id/toggle', adminOnly, auth.requireCsrf, async (req, res) => {
  const row = await db.one('update question_types set is_active = not is_active where id = $1 returning subject_id', [Number(req.params.id)]);
  res.redirect(`/admin/settings?subject=${row ? row.subject_id : ''}&flash=type_toggled`);
});

app.post('/admin/question-types/:id/delete', adminOnly, auth.requireCsrf, async (req, res) => {
  const row = await db.one('delete from question_types where id = $1 returning subject_id', [Number(req.params.id)]);
  res.redirect(`/admin/settings?subject=${row ? row.subject_id : ''}&flash=type_deleted`);
});

/* --------------------------- admin: templates ----------------------------- */

app.get('/admin/templates', adminOnly, async (req, res) => {
  const templates = await db.q(
    `select t.*, s.name as subject_name, f.id as ref_file_id
       from brand_templates t
       left join subjects s on s.id = t.subject_id
       left join files f on f.id = t.reference_file_id
      order by t.subject_id nulls first, t.sort_order, t.id`
  );
  res.send(views.adminTemplates({
    templates,
    subjects: await db.q('select * from subjects order by name'),
    selectedSubject: null,
    allowSelf: await allowSelfBrandingGlobal(),
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
  }));
});

app.post('/admin/templates', adminOnly, auth.requireCsrf, async (req, res) => {
  const name = String(req.body.name || '').trim();
  const key = ['classic', 'modern', 'minimal'].includes(req.body.key) ? req.body.key : 'classic';
  const subjectId = Number(req.body.subject_id) || null;
  const description = String(req.body.description || '').trim() || null;
  if (!name) return res.redirect('/admin/templates?flash=invalid_input');

  const next = await db.one('select coalesce(max(sort_order), 0) + 1 as s from brand_templates');
  await db.q(
    'insert into brand_templates (key, name, description, subject_id, sort_order) values ($1, $2, $3, $4, $5)',
    [key, name, description, subjectId, next.s]
  );
  res.redirect('/admin/templates?flash=template_added');
});

app.post('/admin/templates/:id', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const name = String(req.body.name || '').trim();
  const subjectId = Number(req.body.subject_id) || null;
  const description = String(req.body.description || '').trim() || null;
  if (!name) return res.redirect('/admin/templates?flash=invalid_input');
  await db.q(
    'update brand_templates set name = $1, subject_id = $2, description = $3 where id = $4',
    [name, subjectId, description, id]
  );
  res.redirect('/admin/templates?flash=template_saved');
});

app.post('/admin/requests/:id/template-from-reference', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const request = await db.one('select * from requests where id = $1', [id]);
  if (!request) return res.status(404).send(views.errorPage({ code: 404, message: 'الطلب مش موجود.' }));

  const fileId = Number(req.body.file_id) || null;
  const name = String(req.body.name || '').trim() || `قالب من طلب #${id}`;
  const key = ['classic', 'modern', 'minimal'].includes(req.body.key) ? req.body.key : 'classic';
  const description = String(req.body.description || '').trim() || 'قالب مبني على تصميم مرجعي';

  const file = fileId ? await db.one('select * from files where id = $1 and request_id = $2', [fileId, id]) : null;
  const next = await db.one('select coalesce(max(sort_order), 0) + 1 as s from brand_templates');

  await db.q(
    // عيب #7: القالب المبني من تصميم مرجعي كان بيتحط نشط على طول، فكان بيظهر
    // للمدرسين في صفحة «هويتي» قبل ما حد يراجعه. بيتعمل غير نشط لحد ما الأدمن يفعّله.
    `insert into brand_templates (key, name, description, subject_id, sort_order, reference_file_id, is_active)
     values ($1, $2, $3, $4, $5, $6, false)`,
    [key, name, description, request.subject_id, next.s, file ? file.id : null]
  );

  res.redirect(`/admin/requests/${id}?flash=template_added`);
});

app.post('/admin/templates/:id/delete', adminOnly, auth.requireCsrf, async (req, res) => {
  await db.q('delete from brand_templates where id = $1', [Number(req.params.id)]);
  res.redirect('/admin/templates?flash=template_deleted');
});

app.post('/admin/templates/allow-self', adminOnly, auth.requireCsrf, async (req, res) => {
  const allow = req.body.value === '1';
  await db.setSetting('allow_self_branding', allow ? '1' : '0');
  await db.q("update users set allow_self_branding = $1 where role = 'teacher'", [allow]);
  res.redirect(`/admin/templates?flash=${allow ? 'settings_saved' : 'branding_locked'}`);
});

app.get('/admin/templates/:id/preview', adminOnly, async (req, res) => {
  const template = await db.one('select * from brand_templates where id = $1', [Number(req.params.id)]);
  if (!template) return res.status(404).send(views.errorPage({ code: 404, message: 'القالب مش موجود.' }));

  const sample = await db.one(
    `select u.*, s.name as subject_name from users u left join subjects s on s.id = u.subject_id
      where u.role = 'teacher' and ($1::bigint is null or u.subject_id = $1)
      order by u.created_at limit 1`,
    [template.subject_id]
  );

  const brand = sample
    ? await brandFor(sample, { subjectNameOverride: sample.subject_name })
    : { name: '', tagline: '', color: '#1a73a7', subject: 'الرياضيات', logo: null };
  brand.logo_url = sample ? logoUrlFor(sample) : '';

  res.send(views.templatePreviewPage({
    template, brand, user: req.user, csrf: req.session.csrf, flash: flashFrom(req),
  }));
});

/* ------------------------------ teacher side ------------------------------ */

async function teacherRowOr404(req, res) {
  const row = await userRow(req.user.id);
  if (!row) {
    res.status(404).send(views.errorPage({ code: 404, message: 'الحساب مش موجود.' }));
    return null;
  }
  return row;
}

app.get('/teacher', teacherOnly, async (req, res) => {
  const teacher = await teacherRowOr404(req, res);
  if (!teacher) return;
  teacher.subject_name = await subjectName(teacher.subject_id);

  const requests = await db.q('select * from requests where teacher_id = $1 order by created_at desc limit 100', [teacher.id]);
  const counts = {
    total: requests.length, draft: 0, pending: 0, in_progress: 0,
    delivered: 0, completed: 0, rejected: 0, failed: 0,
  };
  // عيب #2: حالة مش معرّفة في العدّاد كانت بتطلع NaN — بنعدّ أي حالة بتيجي من القاعدة
  requests.forEach((r) => { counts[r.status] = (counts[r.status] || 0) + 1; });

  const spent = await db.one(
    `select coalesce(sum(case when delta < 0 then -delta else 0 end), 0)::int as used,
            coalesce(sum(case when delta > 0 then delta else 0 end), 0)::int as added
       from credit_ledger where teacher_id = $1`,
    [teacher.id]
  );
  counts.spent = spent ? spent.used : 0;
  counts.added = spent ? spent.added : 0;

  res.send(views.teacherDashboard({
    teacher,
    requests,
    itemsByRequest: await itemsByRequest(requests.map((r) => r.id)),
    stats: counts,
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
    accepting: await acceptingRequests(),
    blocked: !teacher.is_active,
  }));
});

app.get('/teacher/subject', teacherOnly, async (req, res) => {
  const teacher = await teacherRowOr404(req, res);
  if (!teacher) return;

  const subject = teacher.subject_id
    ? await db.one('select * from subjects where id = $1', [teacher.subject_id])
    : null;

  res.send(views.teacherSubjectPage({
    teacher,
    subject,
    types: subject ? await db.getSubjectTypes(subject.id, { activeOnly: false }) : [],
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
  }));
});

app.post('/teacher/question-types', teacherOnly, auth.requireCsrf, async (req, res) => {
  const teacher = await teacherRowOr404(req, res);
  if (!teacher) return;
  if (!teacher.subject_id) return res.redirect('/teacher/subject?flash=no_subject');

  const name = String(req.body.name || '').trim().slice(0, 60);
  const price = Math.max(0, Math.min(1000, Number(req.body.price) || 1));
  const kind = ['options', 'truefalse', 'text'].includes(req.body.answer_kind) ? req.body.answer_kind : 'text';
  const note = String(req.body.note || '').trim().slice(0, 120);
  if (!name) return res.redirect('/teacher/subject?flash=invalid_input');

  const exists = await db.one(
    'select id from question_types where subject_id = $1 and lower(name) = lower($2)',
    [teacher.subject_id, name]
  );
  if (exists) return res.redirect('/teacher/subject?flash=type_exists');

  const next = await db.one(
    'select coalesce(max(sort_order), 0)::int + 1 as n from question_types where subject_id = $1',
    [teacher.subject_id]
  );
  await db.q(
    'insert into question_types (subject_id, name, price, answer_kind, sort_order, note, created_by) values ($1, $2, $3, $4, $5, $6, $7)',
    [teacher.subject_id, name, price, kind, next ? next.n : 1, note || null, teacher.id]
  );
  res.redirect('/teacher/subject?flash=type_added');
});

app.get('/teacher/new', teacherOnly, async (req, res) => {
  const teacher = await teacherRowOr404(req, res);
  if (!teacher) return;
  teacher.subject_name = await subjectName(teacher.subject_id);

  res.send(views.newRequestPage({
    teacher,
    types: await db.getSubjectTypes(teacher.subject_id),
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
    minPrice: await db.getMinPrice(),
    accepting: await acceptingRequests(),
    blocked: !teacher.is_active,
  }));
});

app.post('/teacher/requests', teacherOnly,
  uploadLessonBundle.fields([{ name: 'lessons', maxCount: 5 }, { name: 'reference', maxCount: 1 }]),
  auth.requireCsrf,
  async (req, res) => {
    const teacher = await userRow(req.user.id);
    // لسه مرفعناش أي حاجة للتخزين — بنرجّع المستخدم برسالة بس
    const fail = (code) => res.redirect(`/teacher/new?flash=${code}`);

    if (!teacher.is_active) return fail('account_blocked');
    if (!(await acceptingRequests())) return fail('requests_closed');

    const title = String(req.body.title || '').trim();
    const duration = Number(req.body.duration_min);
    const marks = Number(req.body.total_marks);
    const notes = String(req.body.notes || '').trim() || null;
    if (!title || !Number.isFinite(duration) || !Number.isFinite(marks)) return fail('invalid_input');

    const types = await db.getSubjectTypes(teacher.subject_id);
    if (!types.length) return fail('invalid_input');

    const chosen = [];
    types.forEach((type) => {
      const count = Math.max(0, Math.min(200, Number(req.body[`count_${type.id}`]) || 0));
      if (count > 0) {
        chosen.push({ type, count });
      }
    });
    if (!chosen.length) return fail('invalid_input');

    const sourceMode = req.body.source_mode === 'ready' ? 'ready' : 'content';
    const readyText = sourceMode === 'ready'
      ? String(req.body.ready_text || '').trim().slice(0, 200000) || null
      : null;
    const lessonText = sourceMode === 'content'
      ? String(req.body.lesson_text || '').trim().slice(0, 200000) || null
      : null;

    const minPrice = await db.getMinPrice();
    const cost = db.calcCost(chosen.map((c) => ({ count: c.count, price: c.type.price })), minPrice);
    const available = Number(teacher.credits || 0) - Number(teacher.reserved_credits || 0);
    if (available < cost) {
      return res.redirect(`/teacher/new?flash=insufficient_credits&need=${cost}&have=${Math.max(0, available)}`);
    }

    const lessonFiles = (req.files && req.files.lessons) || [];
    const referenceFiles = (req.files && req.files.reference) || [];
    if (sourceMode === 'ready' && !readyText && !lessonFiles.length) return fail('ready_empty');
    if (sourceMode === 'content' && !lessonText && !lessonFiles.length) return fail('content_empty');

    // نستخرج نص الملفات المرفوعة عشان نحدد لغة المصدر من الملف نفسه
    // (مش من اسم المادة) وكمان نستخدمه في نسخ الأسئلة الجاهزة بالحرف.
    const srcInfo = (lessonFiles.length || referenceFiles.length)
      ? await srcextract.extractBundleLang(
        [...lessonFiles, ...referenceFiles].map((f) => ({
          buffer: f.buffer, mime: f.mimetype, originalname: fixName(f.originalname),
        }))
      )
      : { lang: null, mixed: false, ok: false, okCount: 0, files: [], text: '', counts: { ar: 0, lat: 0 } };

    // كل الملفات طلعت من غير نص (سكان/صور): بنسجّل الحالة عشان الصفحة تحذّر
    // المدرس والأدمن إن الملف محتاج قراءة يدوية — بدل ما يتبعت في سكوت
    const srcUnreadable = (lessonFiles.length + referenceFiles.length) > 0
      && !(srcInfo.files || []).some((f) => f.ok && String(f.text || '').trim().length > 20)
      && !String(lessonText || '').trim() && !String(readyText || '').trim();

    const notesLang = sheetlang.langFromNotes(notes);
    const sourceLang = notesLang || srcInfo.lang || null;
    const sourceLangSrc = notesLang ? 'notes' : (srcInfo.lang ? 'file' : null);
    const sourceLangEstimated = !notesLang && !(srcInfo.ok && !srcInfo.mixed);
    // نسخ بالحرف من PDF عربي مش مضمون (ترتيب الحروف بيتلخبط)، فبناخده من الوورد
    // أو من أي ملف إنجليزي؛ غير كده بنسيب النص للعرض بس ومش بنولّد منه.
    const copyable = srcInfo.ok && (
      srcInfo.lang === 'en' || srcInfo.files.some((f) => f.ok && (f.kind === 'docx' || f.kind === 'doc'))
    );
    const extractedText = srcInfo.text ? srcInfo.text.slice(0, 200000) : null;
    const readyTextFinal = readyText || (sourceMode === 'ready' && copyable ? extractedText : null);
    const lessonTextFinal = lessonText || (sourceMode === 'content' && extractedText ? extractedText : null);

    let uploaded = [];
    let requestId = null;
    try {
      // بند 27: الصف الأول — قبل رفع أي ملف. لو السيرفر وقع بعد كده، المدرس يلاقي طلبه
      // موجود بحالته (draft) بدل ما شغله يضيع ويضطر يرفع تاني من الأول.
      requestId = await db.tx(async (client) => {
        const out = await client.query(
          // الطلب بيتسجل «جاري التنفيذ» من لحظة الرفع — مفيش مرحلة انتظار خالص.
          // started_at بيفضل فاضي معناها «العامل لسه ماستلمش الطلب»؛ أول ما ينادي
          // /start (أو يبدأ يكتب أسئلة) بيتحسب مستلَم. الحارس تحت بيرجّعه «جديد»
          // لو العامل ماستلمهوش في مدة معقولة.
          `insert into requests (teacher_id, subject_id, title, duration_min, total_marks, credits_quoted, notes, credits_reserved,
             source_mode, ready_text, lesson_text, source_lang, source_lang_src, source_lang_estimated, source_text, status)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'draft') returning id`,
          [teacher.id, teacher.subject_id, title, duration, marks, cost, notes, cost, sourceMode,
            readyTextFinal, lessonTextFinal, sourceLang, sourceLangSrc, sourceLangEstimated, extractedText]
        );
        const id = out.rows[0].id;

        // حجز مبلغ الطلب من رصيد المدرس لحد التسليم
        await client.query(
          'update users set reserved_credits = reserved_credits + $1 where id = $2',
          [cost, teacher.id]
        );

        for (const { type, count } of chosen) {
          await client.query(
            `insert into request_items (request_id, question_type_id, type_name, answer_kind, price, requested)
             values ($1, $2, $3, $4, $5, $6)`,
            [id, type.id, type.name, type.answer_kind, type.price, count]
          );
        }

        return id;
      });

      // الملفات بترفع على مجلد الطلب مباشرة (مفيش مجلد مؤقت ولا نقل جوه transaction،
      // والنقل القديم كان ممكن يخلي ملفات اتنقلت وصف الطلب مش موجود)
      uploaded = await uploadFiles(lessonFiles, {
        kind: 'lesson', prefix: `requests/${requestId}/lessons`, userId: teacher.id,
      });
      uploaded = uploaded.concat(await uploadFiles(referenceFiles, {
        kind: 'reference', prefix: `requests/${requestId}/reference`, userId: teacher.id,
      }));
      await db.tx((client) => insertFileRows(client, requestId, uploaded));
      // الحالة بتبقى in_progress بعد ما الملفات اتسجلت فعلًا
      await db.q("update requests set status = 'in_progress' where id = $1 and status = 'draft'", [requestId]);

      // إشعار حدثي: الوكيل المسؤول عن التوليد يقوم على الطلب فورًا.
      // بيتبعت قبل رندر صفحات الـPDF عشان العامل يتصحّى في نفس ثانية الرفع؛
      // فشل الإشعار بيتسجل وبس — الطلب نفسه اتحفظ خلاص.
      notifyNewRequest({
        requestId,
        title,
        teacherName: teacher.name,
        subject: teacher.subject_name || '',
        duration,
        marks,
        items: chosen.map((c) => ({ type_name: c.type.name, requested: c.count })),
        baseUrl: process.env.PUBLIC_BASE_URL || '',
        status: 'in_progress',
      });

      // رندر صفحات الـPDF لصور بعد ما الطلب اتحفظ (لو فشل مش بيوقف الطلب)
      try {
        const pageFiles = await storePdfPages(uploaded, requestId, teacher.id);
        if (pageFiles.length) {
          await db.tx((client) => insertFileRows(client, requestId, pageFiles));
        }
      } catch (err) {
        console.warn('[pdf-pages] تخطي الرندر للطلب %d: %s', requestId, err.message);
      }

      return res.redirect(`/teacher/requests/${requestId}?flash=request_created${srcUnreadable ? '&warn=source_unreadable' : ''}`);
    } catch (err) {
      console.error('[upload] فشل رفع الطلب: %s', err && err.message);
      await removeObjects(uploaded).catch(() => {});
      // الطلب اتحفظ قبل الرفع، فهو موجود — بنعلّمه failed ونفك الحجز عشان رصيد المدرس
      // ما يفضلش ماسك، والمدرس يشوف رسالة مفهومة بدل ما الطلب يختفي
      if (requestId) {
        await db.tx(async (client) => {
          await client.query(
            "update requests set status = 'failed', credits_reserved = 0 where id = $1 and status in ('draft','in_progress')",
            [requestId]
          );
          await client.query(
            'update users set reserved_credits = greatest(reserved_credits - $1, 0) where id = $2',
            [cost, teacher.id]
          );
        }).catch(() => {});
      }
      return res.redirect(`/teacher/new?flash=upload_failed${requestId ? `&request=${requestId}` : ''}`);
    }
  });

// رندر صفحات PDF موجود بالفعل (للطلبات القديمة أو لو الرندر فشل وقت الرفع)
app.post('/admin/requests/:id/pages', adminOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const bundle = await loadRequestBundle(id);
  if (!bundle) return res.status(404).send(views.errorPage({ code: 404, message: 'الطلب مش موجود.' }));
  const existing = (bundle.pageFiles || []).length;
  if (!existing) {
    const pdfs = [...(bundle.lessonFiles || []), ...(bundle.referenceFiles || [])]
      .filter((f) => String(f.mime || '').includes('pdf'));
    const withBuffers = [];
    for (const f of pdfs) {
      const data = await storage.get(f.storage_path);
      if (data) withBuffers.push({ ...f, buffer: data, originalName: f.original_name });
    }
    try {
      const pageFiles = await storePdfPages(withBuffers, id, req.user.id);
      if (pageFiles.length) await db.tx((client) => insertFileRows(client, id, pageFiles));
    } catch (err) {
      console.warn('[pdf-pages] فشل رندر الطلب %d: %s', id, err.message);
    }
  }
  res.redirect(`/admin/requests/${id}?flash=pages_rendered`);
});

app.post('/teacher/requests/:id/reference', teacherOnly, uploadReference.single('reference'), auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const request = await db.one('select * from requests where id = $1 and teacher_id = $2', [id, req.user.id]);
  if (!request) return res.status(404).send(views.errorPage({ code: 404, message: 'الطلب مش موجود.' }));
  if (!['pending', 'in_progress'].includes(request.status)) return res.redirect(`/teacher/requests/${id}?flash=invalid_input`);
  if (!req.file) return res.redirect(`/teacher/requests/${id}?flash=invalid_input`);

  const uploaded = await uploadFiles([req.file], { kind: 'reference', prefix: `requests/${id}/reference`, userId: req.user.id });
  await db.tx((client) => insertFileRows(client, id, uploaded));
  // لو الطلب لسه من غير لغة مصدر، نستخرجها من المرجع الجديد
  if (!request.source_lang) {
    const info = await srcextract.extractBundleLang([
      { buffer: req.file.buffer, mime: req.file.mimetype, originalname: fixName(req.file.originalname) },
    ]);
    if (info.lang) {
      await db.q(
        `update requests set source_lang = $1, source_lang_src = 'file', source_lang_estimated = $2,
           source_text = coalesce(source_text, $3) where id = $4`,
        [info.lang, !(info.ok && !info.mixed), info.text ? info.text.slice(0, 200000) : null, id]
      );
    }
  }
  res.redirect(`/teacher/requests/${id}?flash=reference_added`);
});

app.get('/teacher/requests/:id', teacherOnly, async (req, res) => {
  const id = Number(req.params.id);
  let bundle = await loadRequestBundle(id);
  if (!bundle || bundle.request.teacher_id !== req.user.id) {
    return res.status(404).send(views.errorPage({ code: 404, message: 'الطلب مش موجود.' }));
  }
  // نفس السبب: المدرس ما ينزّلش ملفات مبنية من أسئلة قديمة
  if (await refreshResultFiles(id, req.user.id).catch(() => false)) {
    bundle = await loadRequestBundle(id);
  }

  if (bundle.teacher && !bundle.teacher.subject_name) {
    bundle.teacher.subject_name = await subjectName(bundle.teacher.subject_id);
  }

  res.send(views.requestPage({
    req: bundle.request,
    items: bundle.items,
    lessonFiles: bundle.lessonFiles,
    pageFiles: bundle.pageFiles,
    resultFiles: bundle.resultFiles,
    rendering: renderqueue.stateFor(bundle.request.id),
    referenceFiles: bundle.referenceFiles,
    questions: bundle.questions,
    teacher: bundle.teacher,
    isAdmin: false,
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
    minPrice: await db.getMinPrice(),
  }));
});

app.post('/teacher/requests/:id/stop', teacherOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const out = await db.q(
    `update requests set stop_requested_at = now()
      where id = $1 and teacher_id = $2 and status in ('pending','in_progress') and stop_requested_at is null
      returning id`,
    [id, req.user.id]
  );
  res.redirect(`/teacher/requests/${id}${out.length ? '?flash=stop_requested' : ''}`);
});

app.post('/teacher/requests/:id/complete', teacherOnly, auth.requireCsrf, async (req, res) => {
  const id = Number(req.params.id);
  const out = await db.q(
    `update requests set status = 'completed', completed_at = now()
      where id = $1 and teacher_id = $2 and status = 'delivered' returning id`,
    [id, req.user.id]
  );
  res.redirect(`/teacher/requests/${id}${out.length ? '?flash=request_completed' : ''}`);
});

/* ------------------------------- branding --------------------------------- */

app.get('/teacher/brand', teacherOnly, async (req, res) => {
  const teacher = await teacherRowOr404(req, res);
  if (!teacher) return;

  const globalAllow = await allowSelfBrandingGlobal();
  res.send(views.brandPage({
    teacher: { ...teacher, logo_url: logoUrlFor(teacher), reference_url: referenceUrlFor(teacher) },
    templates: await templatesFor(teacher.subject_id),
    subjectName: await subjectName(teacher.subject_id),
    canEdit: globalAllow && teacher.allow_self_branding,
    design: teacher.design_template ? normalizeDesign(teacher.design_template) : null,
    user: req.user,
    csrf: req.session.csrf,
    flash: flashFrom(req),
  }));
});

// حفظ قالب الديزاين اللي المدرس رفعه (الألوان والهيدر والقياسات بتيجي من المتصفح)
app.post('/teacher/brand/design', teacherOnly, auth.requireCsrf, async (req, res) => {
  const teacher = await userRow(req.user.id);
  const globalAllow = await allowSelfBrandingGlobal();
  if (!globalAllow || !teacher.allow_self_branding) return res.redirect('/teacher/brand?flash=branding_locked');
  let parsed = null;
  try { parsed = JSON.parse(String(req.body.design_json || 'null')); } catch { parsed = null; }
  if (!parsed || typeof parsed !== 'object') return res.redirect('/teacher/brand?flash=design_invalid');
  const design = normalizeDesign(parsed);
  const hex = (v) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toUpperCase() : null);
  // ألوان المدرس بتتساب زي ما هي — الافتراضي بيتحط بس لو القيمة ناقصة أو مش hex صحيحة
  // القيم الناقصة بترجع للقالب المعتمد (الأزرق الهادي) — مش لألوان قالب النيل القديمة
  const D = DEFAULT_DESIGN.colors;
  design.colors.primary = hex(design.colors.primary) || D.primary;
  design.colors.accent = hex(design.colors.accent) || design.colors.primary;
  design.colors.gold = hex(design.colors.gold) || D.gold;
  design.colors.ink = hex(design.colors.ink) || D.ink;
  design.colors.band = hex(design.colors.band) || D.band;
  design.colors.border = hex(design.colors.border) || D.border;
  design.colors.muted = hex(design.colors.muted) || D.muted;
  const sectionColors = Array.isArray(design.colors.sections) ? design.colors.sections.map(hex).filter(Boolean) : [];
  design.colors.sections = sectionColors.length ? sectionColors : [design.colors.primary];
  design.header.badgeColor = hex(design.header.badgeColor) || design.colors.gold;
  design.id = 'custom';
  await db.q('update users set design_template = $1 where id = $2', [JSON.stringify(design), teacher.id]);
  res.redirect('/teacher/brand?flash=design_saved');
});

app.post('/teacher/brand/design/reset', teacherOnly, auth.requireCsrf, async (req, res) => {
  const teacher = await userRow(req.user.id);
  await db.q('update users set design_template = null where id = $1', [teacher.id]);
  res.redirect('/teacher/brand?flash=design_reset');
});

app.post('/teacher/brand', teacherOnly, uploadLogo.single('logo'), auth.requireCsrf, async (req, res) => {
  const teacher = await userRow(req.user.id);
  const globalAllow = await allowSelfBrandingGlobal();
  if (!globalAllow || !teacher.allow_self_branding) return res.redirect('/teacher/brand?flash=branding_locked');

  const nameRaw = String(req.body.name ?? '').trim();
  const colorRaw = String(req.body.brand_color ?? '').trim();
  if (!nameRaw || !/^#[0-9a-fA-F]{6}$/.test(colorRaw)) {
    return res.redirect('/teacher/brand?flash=invalid_input');
  }
  const name = nameRaw.slice(0, 80);
  const tagline = String(req.body.tagline ?? '').trim();
  if (!tagline || tagline.length > 40) return res.redirect('/teacher/brand?flash=slogan_required');
  const color = colorRaw;

  const available = await templatesFor(teacher.subject_id);
  const wanted = String(req.body.template_key || '');
  const templateKey = available.some((t) => t.key === wanted) ? wanted : (available[0] ? available[0].key : 'classic');

  let logoPath = teacher.logo_path;
  let logoMime = teacher.logo_mime;
  if (req.file) {
    const key = `brands/${teacher.id}/logo${EXT_BY_MIME[req.file.mimetype] || '.png'}`;
    await storage.put(key, req.file.buffer, req.file.mimetype);
    logoPath = key;
    logoMime = req.file.mimetype;
  }

  await db.q(
    'update users set name = $1, tagline = $2, brand_color = $3, template_key = $4, logo_path = $5, logo_mime = $6 where id = $7',
    [name, tagline, color, templateKey, logoPath, logoMime, teacher.id]
  );

  res.redirect('/teacher/brand?flash=brand_saved');
});

app.post('/teacher/brand/reference', teacherOnly, uploadReference.single('reference'), auth.requireCsrf, async (req, res) => {
  const teacher = await userRow(req.user.id);
  const globalAllow = await allowSelfBrandingGlobal();
  if (!globalAllow || !teacher.allow_self_branding) return res.redirect('/teacher/brand?flash=branding_locked');
  if (!req.file) return res.redirect('/teacher/brand?flash=invalid_input');

  const key = `brands/${teacher.id}/reference${EXT_BY_MIME[req.file.mimetype] || '.png'}`;
  await storage.put(key, req.file.buffer, req.file.mimetype);
  await db.q('update users set reference_path = $1, reference_mime = $2 where id = $3', [key, req.file.mimetype, teacher.id]);
  res.redirect('/teacher/brand?flash=reference_added');
});

// الفورم اللي فيه زر «حذف المرجع» بيتبعت multipart (لأنه فيه input ملف)،
// فلازم parser قبل فحص الـCSRF وإلا التوكن مش هيوصل.
const parseMultipartFields = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } }).any();
app.post('/teacher/brand/reference/remove', teacherOnly, parseMultipartFields, auth.requireCsrf, async (req, res) => {
  const teacher = await userRow(req.user.id);
  if (teacher.reference_path) await storage.remove(teacher.reference_path).catch(() => {});
  await db.q('update users set reference_path = null, reference_mime = null where id = $1', [teacher.id]);
  res.redirect('/teacher/brand?flash=reference_removed');
});

app.post('/teacher/brand/logo/remove', teacherOnly, auth.requireCsrf, async (req, res) => {
  const teacher = await userRow(req.user.id);
  const globalAllow = await allowSelfBrandingGlobal();
  if (!globalAllow || !teacher.allow_self_branding) return res.redirect('/teacher/brand?flash=branding_locked');
  if (teacher.logo_path) await storage.remove(teacher.logo_path).catch(() => {});
  await db.q('update users set logo_path = null, logo_mime = null where id = $1', [teacher.id]);
  res.redirect('/teacher/brand?flash=logo_removed');
});

/* --------------------------------- files ---------------------------------- */

app.get('/files/logo/:teacherId', auth.requireAuth, async (req, res) => {
  const row = await db.one('select id, logo_path, logo_mime from users where id = $1', [Number(req.params.teacherId)]);
  if (!row || !row.logo_path) return res.status(404).end();
  if (req.user.role !== 'admin' && req.user.id !== row.id) return res.status(403).end();
  try {
    const data = await storage.get(row.logo_path);
    res.setHeader('Content-Type', row.logo_mime || 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.send(data);
  } catch {
    return res.status(404).end();
  }
});

app.get('/files/reference/:teacherId', auth.requireAuth, async (req, res) => {
  const row = await db.one('select id, reference_path, reference_mime from users where id = $1', [Number(req.params.teacherId)]);
  if (!row || !row.reference_path) return res.status(404).end();
  if (req.user.role !== 'admin' && req.user.id !== row.id) return res.status(403).end();
  try {
    const data = await storage.get(row.reference_path);
    res.setHeader('Content-Type', row.reference_mime || 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.send(data);
  } catch {
    return res.status(404).end();
  }
});

app.get('/files/:id', auth.requireAuth, async (req, res) => {
  const file = await db.one(
    `select f.*, r.teacher_id, r.status from files f join requests r on r.id = f.request_id where f.id = $1`,
    [Number(req.params.id)]
  );
  if (!file) return res.status(404).send(views.errorPage({ code: 404, message: 'الملف مش موجود.' }));

  if (req.user.role !== 'admin') {
    if (file.teacher_id !== req.user.id) return res.status(403).send(views.errorPage({ code: 403, message: 'الملف ده مش بتاعك.' }));
    if (file.kind === 'result' && !['delivered', 'completed'].includes(file.status)) {
      return res.status(403).send(views.errorPage({ code: 403, message: 'الملف لسه مش جاهز للتحميل.' }));
    }
  }

  try {
    const data = await storage.get(file.storage_path);
    res.setHeader('Content-Type', file.mime || 'application/octet-stream');
    const inline = req.query.view === '1' && String(file.mime || '').startsWith('image/');
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.original_name)}`
    );
    return res.send(data);
  } catch {
    return res.status(404).send(views.errorPage({ code: 404, message: 'الملف مش موجود في التخزين.' }));
  }
});

/* ------------------------------ PWA assets -------------------------------- */

app.get('/manifest.webmanifest', (req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.sendFile(path.join(__dirname, 'public', 'manifest.webmanifest'));
});

app.get('/sw.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Service-Worker-Allowed', '/');
  res.sendFile(path.join(__dirname, 'public', 'sw.js'));
});

/* -------------------------------- health ---------------------------------- */

/* --------------------------- API (توكن للدورة الأوتوماتيكية) --------------------------- */

/**
 * API محمي بتوكن: Authorization: Bearer <API_TOKEN>
 * بيستخدم نفس منطق اللوحة (addQuestionToRequest / deliverRequestCore) — مش نسخة تانية.
 */
const API_TOKEN = process.env.API_TOKEN || '';

function apiTokenOk(req) {
  if (!API_TOKEN) return false;
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Bearer\s+(.+)$/i);
  const given = (match ? match[1] : String(req.headers['x-api-token'] || '')).trim();
  if (!given) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(API_TOKEN).digest();
  return crypto.timingSafeEqual(a, b);
}

app.use('/api', express.json({ limit: '2mb' }));

app.use('/api', (req, res, next) => {
  // مسموح بالتوكن، أو بجلسة أدمن مسجّل دخول من نفس المتصفح (من غير أي سر محفوظ).
  const sessionAdmin = req.user && req.user.role === 'admin';
  if (sessionAdmin) return next();
  if (!API_TOKEN) {
    return res.status(503).json({ ok: false, error: 'api_disabled', message: 'API_TOKEN مش متظبط على السيرفر.' });
  }
  if (!apiTokenOk(req)) return res.status(401).json({ ok: false, error: 'unauthorized' });
  return next();
});

const API_STATUS = {
  new: ['pending'],
  pending: ['pending'],
  open: ['pending', 'in_progress'],
  in_progress: ['in_progress'],
  delivered: ['delivered'],
  rejected: ['rejected'],
  completed: ['completed'],
  all: ['pending', 'in_progress', 'delivered', 'rejected', 'completed'],
};
// «مستني العامل»: الطلب اللي لسه محدش استلمه — جديد، أو جاري تنفيذ وstarted_at فاضي.
// الطلب بيتسجل جاري تنفيذ من لحظة الرفع، فالفلتر ده هو اللي العامل بيسحب بيه.
const API_QUEUE = new Set(['new', 'pending']);

function apiFileRow(row) {
  return {
    id: row.id,
    kind: row.kind,
    name: row.original_name,
    mime: row.mime,
    size: row.size,
    url: `/api/files/${row.id}`,
  };
}

async function apiBundle(id) {
  const bundle = await loadRequestBundle(id);
  if (!bundle) return null;
  if (bundle.teacher && !bundle.teacher.subject_name) {
    bundle.teacher.subject_name = await subjectName(bundle.teacher.subject_id);
  }
  return bundle;
}

function apiRequestJson(bundle) {
  const { request: r, items, questions, teacher } = bundle;
  return {
    id: r.id,
    title: r.title,
    status: r.status,
    created_at: r.created_at,
    started_at: r.started_at || null,
    claimed: Boolean(r.started_at),
    subject: r.subject_name || null,
    teacher: {
      id: teacher.id,
      name: teacher.name,
      username: teacher.username,
      credits: teacher.credits,
      reserved: Number(teacher.reserved_credits || 0),
      available: Number(teacher.credits || 0) - Number(teacher.reserved_credits || 0),
    },
    duration_min: r.duration_min,
    total_marks: r.total_marks,
    credits_quoted: r.credits_quoted,
    credits_reserved: Number(r.credits_reserved || 0),
    source_mode: r.source_mode === 'ready' ? 'ready' : 'content',
    ready_text: r.ready_text || null,
    lesson_text: r.lesson_text || null,
    notes: r.notes || null,
    // نص الملفات المرفوعة + اللغة المكتشفة منه — المولّد بيستخدم ده بدل ما يقرا الملف بنفسه
    source: {
      mode: r.source_mode === 'ready' ? 'ready' : 'content',
      lang: r.source_lang || null,
      lang_source: r.source_lang_src || null,
      estimated: Boolean(r.source_lang_estimated),
      needs_visual_read: !r.source_text && !r.ready_text && !r.lesson_text
        && [...(bundle.lessonFiles || []), ...(bundle.referenceFiles || [])].length > 0,
      text: r.source_text || null,
      text_chars: (r.source_text || '').length,
      files: [...(bundle.lessonFiles || []), ...(bundle.referenceFiles || [])].map((f) => ({
        id: f.id, name: f.original_name, mime: f.mime, size: f.size,
      })),
      // صور صفحات الـPDF المرندرة — المولّد بيقراها بصريًا بدل ما يقرا الـPDF بنفسه
      pages: (bundle.pageFiles || []).map((f) => ({
        page: Number((String(f.original_name || '').match(/^صفحة (\d+)/) || [])[1] || 0),
        file_id: f.id,
        name: f.original_name,
        url: `/api/files/${f.id}`,
        size: f.size,
      })).sort((a, b) => a.page - b.page),
    },
    items: items.map((it) => ({
      item_id: it.id,
      type_name: it.type_name,
      answer_kind: it.answer_kind,
      price: it.price,
      requested: it.requested,
      generated: it.generated,
      delivered: it.delivered,
    })),
    questions_count: questions.length,
    rendering: renderqueue.stateFor(r.id),
    files: [...bundle.lessonFiles, ...bundle.referenceFiles, ...bundle.resultFiles].map(apiFileRow),
    links: { admin: `/admin/requests/${r.id}`, api: `/api/requests/${r.id}` },
  };
}

app.get('/api/requests', async (req, res) => {
  const wanted = String(req.query.status || 'new').toLowerCase();
  const statuses = API_STATUS[wanted] || API_STATUS.new;
  const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 50));
  const rows = API_QUEUE.has(wanted)
    ? await db.q(
      `select id from requests
        where status = 'pending' or (status = 'in_progress' and started_at is null)
        order by created_at asc limit $1`,
      [limit]
    )
    : await db.q(
      `select id from requests where status = any($1::text[]) order by created_at asc limit $2`,
      [statuses, limit]
    );
  const out = [];
  for (const row of rows) {
    const bundle = await apiBundle(row.id);
    if (bundle) out.push(apiRequestJson(bundle));
  }
  res.json({ ok: true, count: out.length, status: wanted, requests: out });
});

app.get('/api/requests/:id', async (req, res) => {
  const bundle = await apiBundle(Number(req.params.id));
  if (!bundle) return res.status(404).json({ ok: false, error: 'not_found' });
  const questions = await db.q('select * from questions where request_id = $1 order by position, id', [bundle.request.id]);
  return res.json({ ok: true, request: apiRequestJson(bundle), questions });
});

app.get('/api/files/:id', async (req, res) => {
  const row = await db.one('select * from files where id = $1', [Number(req.params.id)]);
  if (!row) return res.status(404).json({ ok: false, error: 'not_found' });
  const data = await storage.get(row.storage_path);
  if (!data) return res.status(404).json({ ok: false, error: 'missing_object' });
  res.setHeader('Content-Type', row.mime || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(row.original_name)}`);
  return res.send(data);
});

async function apiResolveItem(requestId, body) {
  if (body.item_id != null) {
    return db.one('select * from request_items where id = $1 and request_id = $2', [Number(body.item_id), requestId]);
  }
  if (body.type_name) {
    return db.one('select * from request_items where request_id = $1 and type_name = $2 order by id limit 1', [requestId, String(body.type_name)]);
  }
  return db.one('select * from request_items where request_id = $1 order by id limit 1', [requestId]);
}

function apiNormalizeQuestion(body) {
  const text = String(body.text || '').trim();
  const marks = Math.max(1, Math.min(20, Number(body.marks) || 1));
  const options = Array.isArray(body.options)
    ? body.options.map((o) => String(o == null ? '' : o).trim()).filter(Boolean)
    : [];
  return {
    text,
    marks,
    options,
    correctIndex: body.correct_index != null ? Number(body.correct_index) : null,
    tfAnswer: body.tf_answer,
    modelAnswer: body.model_answer != null ? String(body.model_answer).trim() || null : null,
  };
}

app.post('/api/requests/:id/questions', async (req, res) => {
  const id = Number(req.params.id);
  const bundle = await apiBundle(id);
  if (!bundle) return res.status(404).json({ ok: false, error: 'not_found' });

  const replace = req.body && (req.body.replace === true || req.body.replace === 'true');
  const payload = Array.isArray(req.body.questions) ? req.body.questions : [req.body];

  // نتحقق من كل الأسئلة الأول — لو فيه سؤال غلط منمسحش حاجة
  const prepared = [];
  for (const raw of payload) {
    const item = await apiResolveItem(id, raw || {});
    if (!item) return res.status(400).json({ ok: false, error: 'unknown_item' });

    const q = apiNormalizeQuestion(raw || {});
    if (!q.text) return res.status(400).json({ ok: false, error: 'text_required' });

    let options = [];
    let correctIndex = null;
    let modelAnswer = null;
    if (item.answer_kind === 'options') {
      options = q.options;
      if (options.length < 2) return res.status(400).json({ ok: false, error: 'options_required', item: item.type_name });
      correctIndex = Math.max(0, Math.min(options.length - 1, Number(q.correctIndex) || 0));
    } else if (item.answer_kind === 'truefalse') {
      modelAnswer = q.tfAnswer === 'false' || q.modelAnswer === 'false' ? 'false' : 'true';
    } else {
      modelAnswer = q.modelAnswer;
    }
    prepared.push({ item, text: q.text, marks: q.marks, options, correctIndex, modelAnswer });
  }

  let added;
  try {
    added = await db.tx(async (client) => {
      if (replace) await client.query('delete from questions where request_id = $1', [id]);
      const rows = [];
      for (const p of prepared) {
        const row = await addQuestionToRequest({ ...p, requestId: id, client });
        rows.push({ id: row.id, position: row.position, type_name: row.type_name, marks: row.marks });
      }
      return rows;
    });
  } catch (err) {
    // فحص الورقة رفض السؤال (مكرر أو إجابة صحيحة ناقصة) — بنرجّع سبب واضح
    return res.status(400).json({
      ok: false,
      error: err.code || 'invalid_input',
      message: err.message || 'الورقة فيها مشكلة.',
      issues: err.issues || [],
    });
  }

  await syncProgress(id);
  res.json({ ok: true, added, replaced: replace, request_id: id });
});

app.delete('/api/requests/:id/questions', async (req, res) => {
  const id = Number(req.params.id);
  const bundle = await apiBundle(id);
  if (!bundle) return res.status(404).json({ ok: false, error: 'not_found' });

  const deleted = await db.tx(async (client) => {
    const r = await client.query('delete from questions where request_id = $1', [id]);
    return r.rowCount || 0;
  });
  await syncProgress(id);
  res.json({ ok: true, deleted, request_id: id });
});

app.post('/api/requests/:id/progress', async (req, res) => {
  const id = Number(req.params.id);
  const items = await db.getRequestItems(id);
  if (!items.length) return res.status(404).json({ ok: false, error: 'not_found' });
  const updates = Array.isArray(req.body.items) ? req.body.items : [];
  if (!updates.length) return res.status(400).json({ ok: false, error: 'items_required' });

  await db.tx(async (client) => {
    for (const update of updates) {
      const item = items.find((it) => Number(it.id) === Number(update.item_id));
      if (!item) continue;
      const value = Math.max(0, Math.min(item.requested, Number(update.generated) || 0));
      await client.query('update request_items set generated = $1 where id = $2', [value, item.id]);
    }
  });

  const fresh = await db.getRequestItems(id);
  res.json({ ok: true, items: fresh.map((it) => ({ item_id: it.id, type_name: it.type_name, requested: it.requested, generated: it.generated })) });
});

app.post('/api/requests/:id/deliver', async (req, res) => {
  const id = Number(req.params.id);
  const bundle = await apiBundle(id);
  if (!bundle) return res.status(404).json({ ok: false, error: 'not_found' });
  const reissue = req.body.reissue === true;
  if (!['pending', 'in_progress'].includes(bundle.request.status) && !reissue) {
    return res.status(409).json({ ok: false, error: 'already_done', status: bundle.request.status });
  }

  try {
    const mode = req.body.mode === 'partial' ? 'partial' : 'full';
    const note = req.body.note ? String(req.body.note).trim() : null;
    await preflightDelivery(bundle, mode);
    const started = await startDelivery({
      bundle,
      reissue: req.body.reissue === true,
      mode,
      note,
      files: [],
      adminUserId: req.user ? req.user.id : null,
    });
    // الشغل بيتم في الخلفية — الرد بيقول إن التجهيز بدأ، والعميل يتابع حالة الطلب
    return res.status(202).json({
      ok: true,
      id,
      status: 'in_progress',
      generating: true,
      started: started.started,
      delivered_questions: 0,
      credits_charged: 0,
      teacher: { credits: bundle.teacher.credits, reserved: Number(bundle.teacher.reserved_credits || 0) },
      files: [],
    });
  } catch (err) {
    const map = {
      insufficient_credits: [409, 'insufficient_credits'],
      already_done: [409, 'already_done'],
      empty_delivery: [400, 'empty_delivery'],
      incomplete_questions: [400, 'incomplete_questions'],
      no_files: [400, 'no_files'],
      qa_failed: [422, 'qa_failed'],
    };
    const [code, error] = map[err.code] || [500, 'delivery_failed'];
    return res.status(code).json({ ok: false, error, message: err.message, missing: err.missing || undefined });
  }
});

app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'not_found' }));

// نتيجة ترقية قوالب الديزاين المحفوظة (بتتحدد مرة واحدة وقت الإقلاع)
let designMigration = null;

app.get('/healthz', async (req, res) => {
  // فحص الحياة لازم يرد 200 طول ما السيرفر شغال، وحالة قاعدة البيانات تيجي كحقل
  let dbState = 'ok';
  let dbError = null;
  try {
    await db.q('select 1');
  } catch (err) {
    dbState = 'down';
    dbError = `${err.code || ''} ${err.message}`.trim();
    console.error('[healthz]', dbError);
  }
  res.json({
    ok: true,
    db: dbState,
    db_error: dbError,
    storage: storage.DRIVER,
    render: renderqueue.snapshot(),
    // إصدار الكود اللي شغّال فعلاً على الاستضافة (Render بيحطه في البيئة)
    commit: (process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || '').slice(0, 7) || null,
    design_migration: designMigration,
    delivery: { columns: deliveryColumns, jobs: deliverJobs.stats() },
  });
});

/* -------------------------------- errors ---------------------------------- */

app.use((req, res) => {
  res.status(404).send(views.errorPage({ code: 404, message: 'الصفحة مش موجودة.' }));
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && (err.code === 'LIMIT_FILE_SIZE' || err.code === 'BAD_FILE_TYPE')) {
    const target = req.user && req.user.role === 'admin' ? '/admin' : '/teacher/new';
    return res.redirect(`${target}?flash=invalid_input`);
  }
  console.error('[error]', err);
  res.status(500).send(views.errorPage({ code: 500, message: 'حصل خطأ غير متوقع. جرّب تاني.' }));
});

/* ------------------- بدء تلقائي للطلبات + حارس التعليق ------------------- */

/**
 * الطلب بيتسجل «جاري التنفيذ» من لحظة رفعه، وstarted_at بيفضل فاضي لحد ما
 * العامل يلمسه (/start). الحارس ده بيمنع إن طلب يعلّق «جاري التنفيذ» من غير
 * حد شغال عليه:
 *   1) عامل ماستلمش الطلب خلال AUTO_START_CLAIM_MIN دقيقة → يرجع «جديد».
 *   2) عامل استلمه وبعدين وقف من غير أي تقدّم خالص لمدة AUTO_START_STALL_MIN
 *      دقيقة (مفيش أسئلة ولا بند اتولّد) → يرجع «جديد» ويسيب started_at فاضي
 *      عشان عامل تاني يقدر يستلمه.
 */
const AUTO_START_CLAIM_MIN = Math.max(1, Number(process.env.AUTO_START_CLAIM_MIN || 10));
const AUTO_START_STALL_MIN = Math.max(5, Number(process.env.AUTO_START_STALL_MIN || 90));


/**
 * بند 27: تنظيف الـdrafts المهجورة. مدرس بدأ رفع وسابه → الصف يفضل «draft» للأبد
 * وبيزحم الأدمن وعنده. بعد ٢٤ ساعة من غير أي ملف: بنعلّمه failed ونفك الحجز.
 * (لو فيه ملفات بنسيبه — ده رفع بدأ فعلًا وممكن يكمل.)
 */
const DRAFT_TTL_HOURS = Math.max(1, Number(process.env.DRAFT_TTL_HOURS || 24));

async function reapAbandonedDrafts() {
  const cleaned = [];
  try {
    const rows = await db.q(
      `select r.id, r.teacher_id, r.credits_reserved
         from requests r
        where r.status = 'draft'
          and r.created_at < now() - ($1::int * interval '1 hour')
          and not exists (select 1 from files f where f.request_id = r.id)
        limit 200`,
      [DRAFT_TTL_HOURS]
    );
    for (const row of rows) {
      // eslint-disable-next-line no-await-in-loop
      await db.tx(async (client) => {
        const upd = await client.query(
          "update requests set status = 'failed' where id = $1 and status = 'draft'", [row.id]
        );
        if (upd.rowCount === 0) return;
        const held = Number(row.credits_reserved || 0);
        if (held > 0) {
          await client.query(
            'update users set reserved_credits = greatest(reserved_credits - $1, 0) where id = $2',
            [held, row.teacher_id]
          );
        }
        await client.query('update requests set credits_reserved = 0 where id = $1', [row.id]);
      }).catch(() => {});
      cleaned.push(row.id);
    }
    if (cleaned.length) console.warn('[drafts] اتقفلت مسودات مهجورة: %s', cleaned.map((i) => `#${i}`).join(', '));
  } catch (err) {
    console.warn('[drafts] فشل تنظيف المسودات:', err.code || '', err.message);
  }
  return cleaned;
}

async function reapStalledRequests() {
  const reverted = [];
  try {
    // مايترجعش «جديد» لو العامل بدأ يكتب أسئلة أو سجّل تقدّم من غير ما ينادي
    // /start — النشاط نفسه دليل إن حد شغال عليه.
    const unclaimed = await db.q(
      `update requests r set status = 'pending'
        where r.status = 'in_progress' and r.started_at is null
          and r.created_at < now() - ($1::int * interval '1 minute')
          and not exists (select 1 from questions q where q.request_id = r.id)
          and not exists (select 1 from request_items i where i.request_id = r.id and i.generated > 0)
        returning r.id`,
      [AUTO_START_CLAIM_MIN]
    );
    unclaimed.forEach((r) => reverted.push({ id: r.id, why: 'unclaimed' }));

    const stalled = await db.q(
      `update requests r set status = 'pending', started_at = null
        where r.status = 'in_progress' and r.started_at is not null
          and r.started_at < now() - ($1::int * interval '1 minute')
          and not exists (select 1 from questions q where q.request_id = r.id)
          and not exists (select 1 from request_items i where i.request_id = r.id and i.generated > 0)
        returning r.id`,
      [AUTO_START_STALL_MIN]
    );
    stalled.forEach((r) => reverted.push({ id: r.id, why: 'stalled' }));

    if (reverted.length) {
      console.warn('[auto-start] طلبات رجعت «جديد»: %s',
        reverted.map((r) => `#${r.id} (${r.why})`).join(', '));
    }
  } catch (err) {
    console.warn('[auto-start] فشل الحارس:', err.code || '', err.message);
  }
  return reverted;
}

/* ------------------- استبدال تلقائي للملفات القديمة المخالفة ------------------- */

/**
 * أي ورقة متسلّمة لازم تطابق بصمة الشكل. الملفات القديمة اللي مش مطابقة
 * بتتولّد تاني وتتستبدل تلقائي (بدون طلب موافقة) مع إشعار.
 */
const QA_SWEEP_LIMIT = Math.max(1, Number(process.env.QA_SWEEP_LIMIT || 2));

async function sweepStaleDeliveries(limit = QA_SWEEP_LIMIT) {
  if (process.env.QA_SWEEP === 'off') return [];
  const replaced = [];
  try {
    const rows = await db.q(
      `select id from requests
        where status in ('delivered','completed') and archived_at is null
          and delivered_at > now() - interval '14 days'
        order by delivered_at desc limit $1`,
      [limit]
    );
    for (const row of rows) {
      const bundle = await loadRequestBundle(row.id);
      if (!bundle) continue;
      const docs = (bundle.resultFiles || []).filter((f) => /\.docx$/i.test(f.original_name || ''));
      if (!docs.length) continue;
      let bad = false;
      for (const f of docs) {
        const data = await storage.get(f.storage_path).catch(() => null);
        if (!data) continue;
        const qa = inspectDocx(data, { questions: bundle.questions.length });
        if (!qa.ok) { bad = true; break; }
      }
      if (!bad) continue;
      try {
        await deliverRequestCore({ bundle, mode: 'full', note: null, files: [], adminUserId: null, reissue: true });
        replaced.push(row.id);
        notifyQaReplaced({ requestId: row.id, title: bundle.request.title, baseUrl: process.env.PUBLIC_BASE_URL || '' });
        console.warn('[qa-sweep] اتولّدت من جديد واستُبدلت ملفات الطلب #%d', row.id);
      } catch (err) {
        console.warn('[qa-sweep] فشل إعادة توليد الطلب #%d: %s', row.id, err.code || err.message);
      }
    }
  } catch (err) {
    console.warn('[qa-sweep] فشل الفحص:', err.code || err.message);
  }
  return replaced;
}

/* --------------------------------- start ---------------------------------- */

/** تعديلات سكيما آمنة بتتنفذ كل تشغيل (ADD COLUMN IF NOT EXISTS). */
async function ensureSchema() {
  const statements = [
    "alter table users add column if not exists is_test boolean not null default false",
    "alter table requests add column if not exists qa_error text",
    // بند 27: الحالات الجديدة (draft/failed). لازم تتطبق هنا مش بس في schema.sql،
    // لأن schema.sql بيشتغل وقت الإقلاع بس لو RUN_MIGRATIONS=true — ولو القيد فضل
    // زي ما هو، أي رفع طلب جديد هيفشل. كل جملة في try/catch فمفيش خطر على الإقلاع.
    'alter table requests drop constraint if exists requests_status_check',
    "alter table requests add constraint requests_status_check check (status in ('draft','pending','in_progress','delivered','completed','rejected','failed'))",
    // عيب #7: القوالب التجريبية/المرجعية اللي اتعملت قبل الإصلاح لازم تتوقف —
    // مش من حق مدرس يشوف «قالب تصميم مرجعي — تجريبي» في صفحة هويته.
    `update brand_templates set is_active = false
      where is_active = true
        and (name ilike '%مرجعي%' or name ilike '%تجريبي%'
             or coalesce(description, '') ilike '%مرجعي%' or coalesce(description, '') ilike '%تجريبي%')`,
    // بند 30: سجل حذف الطلبات
    `create table if not exists request_deletions (
       id bigserial primary key, request_id bigint not null, teacher_id bigint, title text,
       deleted_by bigint, files_removed integer not null default 0, files_failed integer not null default 0,
       snapshot jsonb, created_at timestamptz not null default now())`,
  ];
  for (const sql of statements) {
    try {
      await db.q(sql);
    } catch (err) {
      console.warn('[schema] تعذّر تنفيذ تعديل:', err.code || '', err.message);
    }
  }
}

async function boot() {
  await ensureSchema();
  // أعمدة حالة التسليم الخلفي (idempotent): من غيرها مفيش متابعة لطلب بيتجهّز
  await ensureDeliveryColumns();
  await reconcileReservedCredits();
  // ترقية القوالب المحفوظة: مرة واحدة لكل حساب لسه شايل قيم الديزاين القديمة
  // (idempotent — تشغيلها تاني مش بيمس حاجة، فمأمونة على كل إقلاع)
  try {
    const { migrateSavedDesigns } = require('./src/design-migrate');
    designMigration = await migrateSavedDesigns(db);
    console.log('[design-migrate] اترقّت', designMigration.updated, 'من', designMigration.scanned, 'حساب');
  } catch (err) {
    console.error('[design-migrate] فشل:', err.code || '', err.message);
    designMigration = { error: `${err.code || ''} ${err.message}`.trim() };
  }
  if (process.env.RUN_MIGRATIONS === 'true') {
    try {
      const migrate = require('./scripts/migrate');
      await migrate.run();
      console.log('[migrate] schema تمام');
      const admin = await migrate.ensureAdmin();
      if (admin) console.log('[migrate] الأدمن:', admin.created ? `اتعمل (${admin.username})` : 'موجود بالفعل');
    } catch (err) {
      console.error('[migrate] فشل:', err.code || '', err.message);
    }
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`ورّاق — شغال على http://localhost:${PORT} (تخزين: ${storage.DRIVER})`);
    db.q('select 1')
      .then(() => console.log('[db] اتصال قاعدة البيانات تمام'))
      .catch((e) => console.error('[db] فشل الاتصال:', e.code || '', e.message));
    auth.cleanupSessions().catch(() => {});
    setInterval(() => auth.cleanupSessions().catch(() => {}), 60 * 60 * 1000).unref();
    reapStalledRequests();
    setInterval(() => reapStalledRequests(), 2 * 60 * 1000).unref();
    reapAbandonedDrafts().catch(() => {});
    setInterval(() => reapAbandonedDrafts().catch(() => {}), 60 * 60 * 1000).unref();
    setTimeout(() => sweepStaleDeliveries().catch(() => {}), 90 * 1000).unref();
    setInterval(() => sweepStaleDeliveries().catch(() => {}), 30 * 60 * 1000).unref();
    // حارس التسليم الخلفي: أي طلب «بيتجهّز» واتأخر بيتعاد أو بيتعلّم فاشل
    sweepDeliveries().catch(() => {});
    setInterval(() => sweepDeliveries().catch(() => {}), 60 * 1000).unref();
  });
  const shutdown = () => {
    server.close(async () => {
      await db.close().catch(() => {});
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (require.main === module) boot();

module.exports = app;
