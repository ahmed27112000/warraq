'use strict';

/**
 * بيانات تجريبية: مادة الرياضيات وأنواع أسئلتها، مدرس برصيد، وطلبات
 * على كل حالة — عشان تشوف الواجهة والمعاينة من غير ما تدخل بيانات بيدك.
 *
 * الاستخدام:  npm run seed-demo
 * (بيمسح البيانات التجريبية القديمة اللي بنفس أسماء الدخول أول.)
 */

const db = require('../src/db');
const auth = require('../src/auth');

const SUBJECT = 'الرياضيات';

const TYPES = [
  { name: 'اختيار من متعدد', price: 1, kind: 'options' },
  { name: 'مسائل', price: 1, kind: 'text' },
  { name: 'صح وخطأ', price: 1, kind: 'truefalse' },
  { name: 'رسم وإنشاء', price: 1, kind: 'text' },
];

const TEACHER = {
  name: 'مستر عبد الرحيم طه',
  username: 'rabeeh',
  password: 'Teacher@2026',
  phone: '01001234567',
  tagline: 'الرياضيات ببساطة · شرح وأسئلة على كل درس',
  color: '#1a73a7',
};

async function ensureSubject() {
  let row = await db.one('select * from subjects where lower(name) = lower($1)', [SUBJECT]);
  if (!row) row = await db.one('insert into subjects (name) values ($1) returning *', [SUBJECT]);

  const types = [];
  for (let i = 0; i < TYPES.length; i += 1) {
    const type = TYPES[i];
    let existing = await db.one(
      'select * from question_types where subject_id = $1 and lower(name) = lower($2)', [row.id, type.name]
    );
    if (!existing) {
      existing = await db.one(
        'insert into question_types (subject_id, name, price, answer_kind, sort_order) values ($1, $2, $3, $4, $5) returning *',
        [row.id, type.name, type.price, type.kind, i + 1]
      );
    }
    types.push(existing);
  }
  return { subject: row, types };
}

async function ensureTeacher(subjectId) {
  let row = await db.one('select * from users where lower(username) = lower($1)', [TEACHER.username]);
  if (row) return row;
  return db.one(
    `insert into users (role, name, username, password_hash, phone, subject_id, credits,
                        tagline, brand_color, template_key)
     values ('teacher', $1, $2, $3, $4, $5, 0, $6, $7, 'classic') returning *`,
    [TEACHER.name, TEACHER.username, auth.hashPassword(TEACHER.password), TEACHER.phone, subjectId,
      TEACHER.tagline, TEACHER.color]
  );
}

async function addLedger(teacherId, delta, reason, note, adminId) {
  const row = await db.one('select credits from users where id = $1', [teacherId]);
  const next = row.credits + delta;
  await db.q('update users set credits = $1 where id = $2', [next, teacherId]);
  await db.q(
    `insert into credit_ledger (teacher_id, delta, balance_after, reason, admin_id, note)
     values ($1, $2, $3, $4, $5, $6)`,
    [teacherId, delta, next, reason, adminId, note]
  );
}

async function makeRequest({ teacher, subject, types, title, counts, status, generated = [], notes, rejectReason }) {
  const minPrice = await db.getMinPrice();
  const items = types
    .map((type, i) => ({ type, count: counts[i] || 0 }))
    .filter((item) => item.count > 0);
  const cost = db.calcCost(items.map((i) => ({ count: i.count, price: i.type.price })), minPrice);

  const request = await db.one(
    `insert into requests (teacher_id, subject_id, title, duration_min, total_marks, credits_quoted, notes, status,
                           started_at, reject_reason, rejected_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8,
             case when $8 = 'pending' then null else now() end,
             $9,
             case when $8 = 'rejected' then now() else null end)
     returning *`,
    [teacher.id, subject.id, title, 60, 40, cost, notes || null, status, rejectReason || null]
  );

  for (let i = 0; i < items.length; i += 1) {
    await db.q(
      `insert into request_items (request_id, question_type_id, type_name, answer_kind, price, requested, generated)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [request.id, items[i].type.id, items[i].type.name, items[i].type.answer_kind, items[i].type.price,
        items[i].count, generated[i] || 0]
    );
  }

  return request;
}

async function addQuestion(requestId, type, text, extra = {}) {
  const next = await db.one('select coalesce(max(position), 0) + 1 as p from questions where request_id = $1', [requestId]);
  await db.q(
    `insert into questions (request_id, position, question_type_id, type_name, answer_kind, text, options, correct_index, model_answer, marks)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)`,
    [requestId, next.p, type.id, type.name, type.answer_kind, text,
      JSON.stringify(extra.options || []), extra.correctIndex ?? null, extra.modelAnswer ?? null, extra.marks || 2]
  );
}

async function main() {
  const { subject, types } = await ensureSubject();
  const teacher = await ensureTeacher(subject.id);

  const admin = await db.one("select id from users where role = 'admin' order by id limit 1");

  // نبدأ من صفحة بيضا للبيانات التجريبية
  await db.q('delete from requests where teacher_id = $1', [teacher.id]);
  await db.q('delete from credit_ledger where teacher_id = $1', [teacher.id]);
  await db.q('update users set credits = 0 where id = $1', [teacher.id]);

  await addLedger(teacher.id, 30, 'شحن كريديت', 'تحويل فودافون كاش — 30 كريديت', admin ? admin.id : null);

  // طلب جديد مستني البدء: 10 اختياري + 5 مسائل = 15 كريديت
  await makeRequest({
    teacher, subject, types,
    title: 'امتحان على النهايات والاتصال',
    counts: [10, 5, 0, 0],
    status: 'pending',
    notes: 'الأسئلة تكون على مستوى الامتحان النهائي، ومحتاج نموذج إجابة.',
  });

  // طلب جاري التنفيذ وفيه تقدّم
  await makeRequest({
    teacher, subject, types,
    title: 'مراجعة الوحدة الثانية — التفاضل',
    counts: [8, 4, 2, 0],
    generated: [6, 2, 1],
    status: 'in_progress',
    notes: 'الأسئلة تكون متدرجة من السهل للصعب.',
  });

  // طلب متسلّم (خصم 15 كريديت) وفيه أسئلة مسجلة بتظهر في معاينة التصدير
  const delivered = await makeRequest({
    teacher, subject, types,
    title: 'امتحان شهر أكتوبر',
    counts: [10, 5, 0, 0],
    generated: [10, 5, 0, 0],
    status: 'delivered',
  });
  await db.q(
    `update requests set delivered_questions = 15, credits_charged = 15, delivered_at = now(),
            deliver_note = 'نموذج الإجابة + نسخة الطالب'
      where id = $1`,
    [delivered.id]
  );
  await db.q('update request_items set delivered = requested where request_id = $1', [delivered.id]);
  await addLedger(teacher.id, -15, `تسليم طلب #${delivered.id}`, 'امتحان شهر أكتوبر', admin ? admin.id : null);

  await addQuestion(delivered.id, types[0], 'نهاية الدالة عند نقطة موجودة إذا …', {
    options: ['كانت الدالة متصلة عند النقطة', 'كانت الدالة معرفة عند النقطة',
      'تساوت النهايتان من اليمين واليسار', 'كانت الدالة خطية'],
    correctIndex: 2, marks: 1,
  });
  await addQuestion(delivered.id, types[0], 'قيمة النهاية lim (س²−4)/(س−2) عندما س←2 تساوي …', {
    options: ['0', '2', '4', 'غير موجودة'], correctIndex: 2, marks: 1,
  });
  await addQuestion(delivered.id, types[1], 'أوجد نهاية الدالة (3س²−5س+2) عندما س←1.', {
    modelAnswer: 'بالتعويض 3−5+2 = 0، وبالتحليل (3س−2)(س−1)، إذن النهاية = 1', marks: 3,
  });
  await addQuestion(delivered.id, types[1], 'اثبت أن الدالة متصلة عند س=2 باستخدام تعريف الاتصال.', {
    modelAnswer: 'ن(2) موجودة، والنهاية موجودة، والنهاية = قيمة الدالة.', marks: 3,
  });

  // طلب مرفوض — مفيش خصم
  await makeRequest({
    teacher, subject, types,
    title: 'امتحان على المتجهات',
    counts: [5, 3, 0, 0],
    status: 'rejected',
    rejectReason: 'المواصفات مش واضحة — محتاج تحديد الفصل والمنهج.',
  });

  const balance = await db.one('select credits from users where id = $1', [teacher.id]);
  console.log(`تم تجهيز البيانات التجريبية.`);
  console.log(`  المادة: ${subject.name} — ${types.length} أنواع أسئلة`);
  console.log(`  المدرس: ${TEACHER.username} / ${TEACHER.password} — الرصيد ${balance.credits} كريديت`);
  console.log('  الطلبات: جديد، جاري التنفيذ، متسلّم، مرفوض');

  await db.close();
}

main().catch(async (err) => {
  console.error('[خطأ]', err.message);
  process.exitCode = 1;
  try { await db.close(); } catch { /* ignore */ }
});
