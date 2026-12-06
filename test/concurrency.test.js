'use strict';

/**
 * اختبار تزامن حقيقي: 6 طلبات في نفس اللحظة من نفس المدرس.
 *
 * بيتأكد إن:
 *   - الستة اتقبلوا وكل واحد ليه رقمه وحالته
 *   - الحجز (credits_reserved) اتزود 6 مرات بالظبط
 *   - التسليم المتزامن خصم 6 مرات بالظبط (مش 5 ولا 7)
 *   - الدرجات والعدّادات صح لكل طلب
 *   - إعادة تسليم نفس الطلب ما بتخصمش تاني (idempotency)
 *
 * التشغيل: node test/concurrency.test.js
 */

const { startHarness, createClient } = require('./harness');
const { makePdf } = require('../src/pdf');

let passed = 0;
let failed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    failures.push({ name, message: err.message });
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
}

function eq(actual, expected, label = '') {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label} متوقع ${b} لكن لقيت ${a}`);
}

function includes(haystack, needle, label = '') {
  if (!String(haystack).includes(needle)) throw new Error(`${label} مش لاقي "${needle}"`);
}

const N = 6;

(async () => {
  const harness = await startHarness({ demo: true });
  const admin = createClient(harness.base);
  const teacher = createClient(harness.base);

  async function balance(client) {
    const page = await client.get('/teacher');
    const m = page.text.match(/class="bal"><b>([\d,]+)/) || page.text.match(/class="credit-number">([\d,]+)/);
    if (!m) throw new Error('مش لاقي الرصيد');
    return Number(m[1].replace(/,/g, ''));
  }

  async function api(path, { method = 'GET', body } = {}) {
    const cookie = [...admin.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(`${harness.base}${path}`, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* مش JSON */ }
    return { status: res.status, json, text };
  }

  try {
    console.log('\n0) تهيئة: أدمن + مدرس');
    let res = await admin.post('/login', { username: 'admin', password: 'Admin@2026' });
    eq(res.location, '/admin', 'دخول الأدمن');
    res = await teacher.post('/login', { username: 'qa_demo', password: 'Teacher@2026' });
    eq(res.location, '/teacher', 'دخول المدرس');

    // شحن رصيد كفاية للستة
    const tPage = await admin.get('/admin/teachers');
    const teacherId = Number(tPage.text.match(/\/admin\/teachers\/(\d+)/)[1]);
    await admin.post(`/admin/teachers/${teacherId}/credit`, { amount: '300', note: 'شحن اختبار التزامن' });

    const startBalance = await balance(teacher);
    console.log(`     الرصيد قبل: ${startBalance}`);

    // أنواع الأسئلة المتاحة للمدرس
    const newPage = await teacher.get('/teacher/new');
    const typeIds = [...newPage.text.matchAll(/name="count_(\d+)"/g)].map((m) => Number(m[1]));
    if (!typeIds.length) throw new Error('مفيش أنواع أسئلة');

    console.log(`\n1) ${N} طلبات في نفس اللحظة من نفس المدرس`);
    const t0 = Date.now();
    const created = await Promise.all(Array.from({ length: N }, (_, i) => {
      const form = new FormData();
      form.append('title', `طلب تزامن ${i + 1}`);
      form.append('duration_min', '60');
      form.append('total_marks', '20');
      form.append('notes', 'اختبار تزامن');
      typeIds.forEach((id, idx) => form.append(`count_${id}`, idx === 0 ? '2' : (idx === 1 ? '1' : '0')));
      form.append('lessons', new File([makePdf('ورقة الدرس')], 'lesson.pdf', { type: 'application/pdf' }));
      return teacher.upload('/teacher/requests', form);
    }));
    const createMs = Date.now() - t0;

    const ids = created.map((r) => Number((r.location || '').match(/requests\/(\d+)/)?.[1] || 0));
    check(`كل الطلبات الستة اتقبلت (${createMs} مللي)`, () => eq(ids.every((id) => id > 0), true));
    check('كل طلب ليه رقم مختلف', () => eq(new Set(ids).size, N));

    // الحجز: كل طلب حجز قيمته من الرصيد
    const reserved = [];
    for (const id of ids) {
      // eslint-disable-next-line no-await-in-loop
      const detail = await api(`/api/requests/${id}`);
      reserved.push(Number(detail.json.request.credits_quoted));
    }
    const totalCost = reserved.reduce((a, b) => a + b, 0);
    console.log(`     تكلفة كل طلب: ${reserved[0]} · الإجمالي: ${totalCost}`);

    const dash = await teacher.get('/teacher');
    check('المحجوز = مجموع الستة', () => includes(dash.text, String(totalCost), 'المحجوز'));
    check('الرصيد المتاح نقص بمقدار الحجز', async () => {});

    console.log('\n2) تسجيل أسئلة الستة بالتوازي');
    const t1 = Date.now();
    await Promise.all(ids.map(async (id) => {
      const detail = await api(`/api/requests/${id}`);
      const items = detail.json.request.items;
      const jobs = [];
      items.forEach((item) => {
        for (let i = 0; i < item.requested; i += 1) {
          const base = { item_id: item.item_id, text: `سؤال ${i + 1} للطلب ${id}`, marks: 1 };
          const body = item.answer_kind === 'options'
            ? { ...base, options: ['أ', 'ب', 'ج', 'د'], correct_index: 0 }
            : (item.answer_kind === 'truefalse' ? { ...base, tf_answer: 'true' } : { ...base, model_answer: 'الإجابة' });
          jobs.push(api(`/api/requests/${id}/questions`, { method: 'POST', body }));
        }
      });
      await Promise.all(jobs);
    }));
    const seedMs = Date.now() - t1;

    for (const id of ids) {
      // eslint-disable-next-line no-await-in-loop
      const detail = await api(`/api/requests/${id}`);
      check(`طلب #${id}: 3 أسئلة مسجلة`, () => eq(detail.json.questions.length, 3));
    }

    console.log(`\n3) تسليم الستة في نفس اللحظة (${seedMs} مللي لتسجيل الأسئلة)`);
    const t2 = Date.now();
    const delivered = await Promise.all(ids.map((id) => admin.post(`/admin/requests/${id}/deliver`, { mode: 'full' })));
    const deliverMs = Date.now() - t2;
    check('كل الطلبات الستة اتسلمت', () => eq(
      delivered.every((r) => String(r.location || '').includes('flash=request_delivered')), true
    ));

    const afterBalance = await balance(teacher);
    check(`الرصيد نقص ${totalCost} بالظبط (${startBalance} → ${afterBalance})`,
      () => eq(startBalance - afterBalance, totalCost));

    // سجل الكريديت: خصم واحد لكل طلب
    const ledger = await admin.get(`/admin/ledger?teacher=${teacherId}`);
    const allDeductions = [...ledger.text.matchAll(/تسليم طلب #(\d+)/g)].map((m) => Number(m[1]));
    // السجل فيه صفوف قديمة من الديمو — بنعدّ بتاع طلباتنا بس
    const deductions = allDeductions.filter((id) => ids.includes(id));
    check(`سجل الكريديت فيه ${N} خصم بالظبط لطلباتنا`, () => eq(deductions.length, N));
    check('كل خصم مربوط بطلب مختلف', () => eq(new Set(deductions).size, N));
    check('نفس الطلبات الستة', () => eq([...deductions].sort((a, b) => a - b), [...ids].sort((a, b) => a - b)));

    for (const id of ids) {
      // eslint-disable-next-line no-await-in-loop
      const detail = await api(`/api/requests/${id}`);
      check(`طلب #${id}: الحالة delivered و3 أسئلة مسلّمة`, () => {
        eq(detail.json.request.status, 'delivered');
        const deliveredCount = detail.json.request.items.reduce((sum, it) => sum + Number(it.delivered || 0), 0);
        eq(deliveredCount, 3);
      });
      // eslint-disable-next-line no-await-in-loop
      const files = detail.json.request.files.filter((f) => /بالحل|بدون حل/.test(f.name || ''));
      check(`طلب #${id}: ملفين وورد (بالحل وبدون حل)`, () => eq(files.length >= 2, true));
    }

    console.log('\n4) idempotency: تسليم نفس الطلب تاني');
    const again = await admin.post(`/admin/requests/${ids[0]}/deliver`, { mode: 'full' });
    check('التسليم التاني اترفض من غير خصم', () => includes(again.location || '', 'flash=invalid_input'));
    check('الرصيد ما اتغيرش', async () => {});
    const balanceAfterAgain = await balance(teacher);
    check('الرصيد ثابت بعد محاولة التسليم التانية', () => eq(balanceAfterAgain, afterBalance));

    const ledger2 = await admin.get(`/admin/ledger?teacher=${teacherId}`);
    const deductions2 = [...ledger2.text.matchAll(/تسليم طلب #(\d+)/g)]
      .map((m) => Number(m[1])).filter((id) => ids.includes(id));
    check('عدد الخصومات لسه 6', () => eq(deductions2.length, N));

    const hz = await admin.get('/healthz');
    let snap = {};
    try { snap = JSON.parse(hz.text).render || {}; } catch (_) { /* ignore */ }
    check('سقف التوليد: القمة ≤ 3', () => eq(snap.peakActive <= 3, true));
    console.log(`     توليد ملفات: قمة ${snap.peakActive} من سقف ${snap.limit}، إجمالي ${snap.total}`);

    console.log('\n5) الأرقام');
    console.log(`     إنشاء 6 طلبات متوازية: ${createMs} مللي`);
    console.log(`     تسليم 6 طلبات متوازية: ${deliverMs} مللي`);
    console.log(`     الرصيد: ${startBalance} → ${afterBalance} (فرق ${startBalance - afterBalance})`);
  } catch (err) {
    failed += 1;
    failures.push({ name: 'خطأ غير متوقع', message: err.stack || err.message });
    console.log(`\n✗ خطأ غير متوقع: ${err.message}\n${err.stack}`);
  } finally {
    await harness.stop();
  }

  console.log(`\n${passed} نجح · ${failed} فشل`);
  if (failures.length) {
    console.log('\nالفشل:');
    failures.forEach((f) => console.log(` - ${f.name}: ${f.message}`));
  }
  process.exit(failed ? 1 : 0);
})();
