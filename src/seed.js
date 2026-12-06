'use strict';

/**
 * بيانات البداية.
 *  - SEED_MODE=minimal (الافتراضي): حساب الأدمن + حساب مدرس واحد برصيد بسيط.
 *  - SEED_MODE=demo: بيانات عرض كاملة (مدرسين، طلبات بحالات مختلفة، سجل كريديت، ملفات).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, countUsers, ensureDefaults, tx } = require('./db');
const auth = require('./auth');
const { makePdf } = require('./pdf');

const ROOT = path.join(__dirname, '..');
const UPLOAD_DIR = process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(ROOT, 'uploads');

const ADMIN_USER = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASSWORD || 'Admin@2026';
const ADMIN_NAME = process.env.ADMIN_NAME || 'أحمد سمير';

function ago({ d = 0, h = 0, m = 0 } = {}) {
  const t = new Date(Date.now() - (((d * 24) + h) * 60 + m) * 60 * 1000);
  return t.toISOString().replace('T', ' ').slice(0, 19);
}

function insertUser({ role, name, username, password, subject = null, phone = null }) {
  const info = db.prepare(
    `INSERT INTO users (role, name, username, password_hash, subject, phone)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(role, name, username, auth.hashPassword(password), subject, phone);
  return Number(info.lastInsertRowid);
}

function insertRequest({
  teacherId, title, mcq, problems, duration, marks, cost, status,
  createdAt, startedAt = null, deliveredAt = null, rejectedAt = null,
  rejectReason = null, deliverNote = null, notes = null,
}) {
  const info = db.prepare(
    `INSERT INTO requests (teacher_id, title, mcq_count, problem_count, duration_min, total_marks,
                           credits_quoted, notes, status, credits_charged, reject_reason, deliver_note,
                           created_at, started_at, delivered_at, rejected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    teacherId, title, mcq, problems, duration, marks, cost, notes, status,
    status === 'delivered' ? cost : 0, rejectReason, deliverNote,
    createdAt, startedAt, deliveredAt, rejectedAt
  );
  return Number(info.lastInsertRowid);
}

function insertFile({ requestId, kind, name, buffer, mime, uploadedBy, createdAt }) {
  const ext = path.extname(name) || '.pdf';
  const stored = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, stored), buffer);
  db.prepare(
    `INSERT INTO files (request_id, kind, original_name, stored_name, mime, size, uploaded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(requestId, kind, name, stored, mime, buffer.length, uploadedBy, createdAt);
}

function insertLedger({ teacherId, delta, balanceAfter, reason, requestId = null, adminId = null, note = null, createdAt }) {
  db.prepare(
    `INSERT INTO credit_ledger (teacher_id, delta, balance_after, reason, request_id, admin_id, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(teacherId, delta, balanceAfter, reason, requestId, adminId, note, createdAt);
  db.prepare('UPDATE users SET credits = ? WHERE id = ?').run(balanceAfter, teacherId);
}

/* -------------------------------- minimal --------------------------------- */

function seedMinimal() {
  tx(() => {
    const adminId = insertUser({
      role: 'admin', name: ADMIN_NAME, username: ADMIN_USER, password: ADMIN_PASS,
    });
    const teacherId = insertUser({
      role: 'teacher',
      name: 'مستر عبد الرحيم طه',
      username: 'rabeeh',
      password: 'teacher1234',
      subject: 'رياضيات — Grade 11',
      phone: '01000000000',
    });
    insertLedger({
      teacherId, delta: 50, balanceAfter: 50, reason: 'رصيد ابتدائي',
      adminId, note: 'عند إنشاء الحساب', createdAt: ago({ m: 5 }),
    });
    return { adminId, teacherId };
  });
}

/* ---------------------------------- demo ---------------------------------- */

function seedDemo() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });

  tx(() => {
    const adminId = insertUser({ role: 'admin', name: ADMIN_NAME, username: ADMIN_USER, password: ADMIN_PASS });

    const rabeehId = insertUser({
      role: 'teacher', name: 'مستر عبد الرحيم طه', username: 'rabeeh', password: 'teacher1234',
      subject: 'رياضيات — Grade 11', phone: '01012345678',
    });
    const fathyId = insertUser({
      role: 'teacher', name: 'مستر أحمد فتحي', username: 'fathy', password: 'teacher1234',
      subject: 'رياضيات — Grade 10', phone: '01198765432',
    });

    /* ------------------------- مدرس 1: عبد الرحيم ------------------------- */

    const r1Created = ago({ d: 6, h: 3 });
    insertLedger({ teacherId: rabeehId, delta: 120, balanceAfter: 120, reason: 'شحن رصيد', adminId, note: 'تحويل فودافون كاش', createdAt: r1Created });

    const req1 = insertRequest({
      teacherId: rabeehId, title: 'امتحان على النهايات والاتصال',
      mcq: 10, problems: 5, duration: 60, marks: 40, cost: 15,
      status: 'delivered', createdAt: r1Created, startedAt: ago({ d: 5, h: 20 }), deliveredAt: ago({ d: 4, h: 22 }),
      notes: 'الأسئلة على مستوى الامتحان النهائي، ومحتاج نموذج إجابة منفصل.',
      deliverNote: 'نموذج الإجابة + نسخة الطالب.',
    });
    insertFile({
      requestId: req1, kind: 'lesson', name: 'درس النهايات والاتصال.pdf',
      buffer: makePdf([
        'Lesson: Limits and Continuity - Grade 11',
        'Section 1: Definition of the limit',
        'Section 2: Limit laws and worked examples',
        'Section 3: Continuity at a point',
        'Demo file uploaded by the teacher.',
      ], { title: 'Lesson file' }),
      mime: 'application/pdf', uploadedBy: rabeehId, createdAt: r1Created,
    });
    insertFile({
      requestId: req1, kind: 'result', name: 'امتحان النهايات - نموذج الاجابة.pdf',
      buffer: makePdf([
        'Exam: Limits and Continuity',
        '10 MCQ + 5 problems - 60 minutes - 40 marks',
        'Answer key attached (demo file).',
      ], { title: 'Answer key' }),
      mime: 'application/pdf', uploadedBy: adminId, createdAt: ago({ d: 4, h: 22 }),
    });
    insertLedger({
      teacherId: rabeehId, delta: -15, balanceAfter: 105, reason: `تسليم طلب #${req1}`,
      requestId: req1, adminId, note: 'امتحان على النهايات والاتصال', createdAt: ago({ d: 4, h: 22 }),
    });

    const req2 = insertRequest({
      teacherId: rabeehId, title: 'امتحان التفاضل — قواعد الاشتقاق',
      mcq: 12, problems: 4, duration: 90, marks: 60, cost: 16,
      status: 'delivered', createdAt: ago({ d: 4, h: 6 }), startedAt: ago({ d: 3, h: 22 }), deliveredAt: ago({ d: 2, h: 5 }),
      notes: 'محتاج مسائل على قاعدة السلسلة بالذات.',
      deliverNote: 'الملفين في فولدر واحد.',
    });
    insertFile({
      requestId: req2, kind: 'lesson', name: 'قواعد الاشتقاق.pdf',
      buffer: makePdf([
        'Lesson: Differentiation rules - Grade 11',
        'Power rule, product rule, quotient rule, chain rule.',
        'Demo file uploaded by the teacher.',
      ], { title: 'Lesson file' }),
      mime: 'application/pdf', uploadedBy: rabeehId, createdAt: ago({ d: 4, h: 6 }),
    });
    insertFile({
      requestId: req2, kind: 'result', name: 'امتحان التفاضل.pdf',
      buffer: makePdf([
        'Exam: Differentiation rules',
        '12 MCQ + 4 problems - 90 minutes - 60 marks',
        'Ready to print (demo file).',
      ], { title: 'Exam paper' }),
      mime: 'application/pdf', uploadedBy: adminId, createdAt: ago({ d: 2, h: 5 }),
    });
    insertLedger({
      teacherId: rabeehId, delta: -16, balanceAfter: 89, reason: `تسليم طلب #${req2}`,
      requestId: req2, adminId, note: 'امتحان التفاضل — قواعد الاشتقاق', createdAt: ago({ d: 2, h: 5 }),
    });

    const req3 = insertRequest({
      teacherId: rabeehId, title: 'امتحان المتجهات — مراجعة نوفمبر',
      mcq: 8, problems: 2, duration: 45, marks: 30, cost: 10,
      status: 'in_progress', createdAt: ago({ d: 1, h: 4 }), startedAt: ago({ h: 20 }),
      notes: 'المراجعة على أول ثلاث دروس بس.',
    });
    insertFile({
      requestId: req3, kind: 'lesson', name: 'المتجهات - مراجعة.pdf',
      buffer: makePdf([
        'Lesson: Vectors review - Grade 11',
        'Demo file uploaded by the teacher.',
      ], { title: 'Lesson file' }),
      mime: 'application/pdf', uploadedBy: rabeehId, createdAt: ago({ d: 1, h: 4 }),
    });

    const req4 = insertRequest({
      teacherId: rabeehId, title: 'امتحان شامل على حساب المثلثات',
      mcq: 15, problems: 5, duration: 120, marks: 80, cost: 20,
      status: 'pending', createdAt: ago({ h: 7 }),
      notes: 'محتاج نسختين: واحدة للطالب وواحدة بنموذج الإجابة.',
    });
    insertFile({
      requestId: req4, kind: 'lesson', name: 'حساب المثلثات.pdf',
      buffer: makePdf([
        'Lesson: Trigonometry - Grade 11',
        'Demo file uploaded by the teacher.',
      ], { title: 'Lesson file' }),
      mime: 'application/pdf', uploadedBy: rabeehId, createdAt: ago({ h: 7 }),
    });

    /* --------------------------- مدرس 2: فتحي ---------------------------- */

    insertLedger({ teacherId: fathyId, delta: 60, balanceAfter: 60, reason: 'شحن رصيد', adminId, note: 'دفعة أولى', createdAt: ago({ d: 8 }) });

    const req5 = insertRequest({
      teacherId: fathyId, title: 'امتحان الجبر — المصفوفات',
      mcq: 9, problems: 3, duration: 60, marks: 45, cost: 12,
      status: 'delivered', createdAt: ago({ d: 5, h: 2 }), startedAt: ago({ d: 4, h: 20 }), deliveredAt: ago({ d: 3, h: 6 }),
      notes: 'أسئلة الاختياري تكون سهلة في الأول.',
    });
    insertFile({
      requestId: req5, kind: 'lesson', name: 'المصفوفات.pdf',
      buffer: makePdf(['Lesson: Matrices - Grade 10', 'Demo file uploaded by the teacher.'], { title: 'Lesson file' }),
      mime: 'application/pdf', uploadedBy: fathyId, createdAt: ago({ d: 5, h: 2 }),
    });
    insertFile({
      requestId: req5, kind: 'result', name: 'امتحان المصفوفات - نهائي.pdf',
      buffer: makePdf(['Exam: Matrices', '9 MCQ + 3 problems - 60 minutes - 45 marks', 'Demo file.'], { title: 'Exam paper' }),
      mime: 'application/pdf', uploadedBy: adminId, createdAt: ago({ d: 3, h: 6 }),
    });
    insertLedger({
      teacherId: fathyId, delta: -12, balanceAfter: 48, reason: `تسليم طلب #${req5}`,
      requestId: req5, adminId, note: 'امتحان الجبر — المصفوفات', createdAt: ago({ d: 3, h: 6 }),
    });

    insertRequest({
      teacherId: fathyId, title: 'امتحان الهندسة التحليلية',
      mcq: 6, problems: 2, duration: 45, marks: 25, cost: 10,
      status: 'rejected', createdAt: ago({ d: 2, h: 9 }), rejectedAt: ago({ d: 2, h: 3 }),
      rejectReason: 'ملف الدرس ناقص — مفيش صفحة التمارين.',
    });
  });
}

/* ---------------------------------- entry --------------------------------- */

function seedIfEmpty() {
  ensureDefaults();
  if (countUsers() > 0) return false;
  const mode = process.env.SEED_MODE || 'minimal';
  if (mode === 'demo') seedDemo();
  else seedMinimal();
  return true;
}

module.exports = { seedIfEmpty, seedMinimal, seedDemo };
