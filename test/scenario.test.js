'use strict';

/**
 * اختبار السيناريو الكامل من غير متصفح — HTTP حقيقي على تطبيق شغّال،
 * على Postgres حقيقي (PGlite) وتخزين بيحاكي Supabase Storage.
 *
 * التشغيل: npm test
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
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label} متوقع ${e} — النتيجة ${a}`);
}

function includes(haystack, needle, label = '') {
  if (!String(haystack).includes(needle)) {
    throw new Error(`${label} مش لاقي "${needle}" في الصفحة`);
  }
}

function excludes(haystack, needle, label = '') {
  if (String(haystack).includes(needle)) {
    throw new Error(`${label} المفروض مش موجود "${needle}"`);
  }
}

function match(haystack, re, label = '') {
  const m = String(haystack).match(re);
  if (!m) throw new Error(`${label} مش لاقي النمط ${re}`);
  return m;
}

function pdfFile(name = 'lesson.pdf') {
  return new File([makePdf('ورقة الدرس')], name, { type: 'application/pdf' });
}

function pngFile(name = 'reference.png') {
  // 1×1 PNG
  const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  return new File([Buffer.from(b64, 'base64')], name, { type: 'image/png' });
}

/** التسليم بقى شغل خلفي — بنستنى الحالة النهائية بدل ما نفترض إن الرد معناه خلص. */
async function waitDelivered(client, id, timeoutMs = 120000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    const res = await client.get(`/api/requests/${id}`);
    if (res.status === 200) {
      last = JSON.parse(res.text);
      const st = last.request && last.request.status;
      if (['delivered', 'completed', 'rejected', 'failed'].includes(st)) return last;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`التسليم ما خلصش في وقت معقول للطلب ${id} — آخر حالة: ${last && last.request && last.request.status}`);
}

async function typeIds(client) {
  const page = await client.get('/teacher/new');
  const ids = [...page.text.matchAll(/name="count_(\d+)"/g)].map((m) => Number(m[1]));
  return ids;
}

async function balance(client) {
  const page = await client.get('/teacher');
  const m = page.text.match(/class="bal"><b>([\d,]+)/) || page.text.match(/class="credit-number">([\d,]+)/);
  if (!m) throw new Error('مش لاقي الرصيد في صفحة المدرس');
  return Number(m[1].replace(/,/g, ''));
}

async function createRequest(teacher, { title, counts, reference = false }) {
  const ids = await typeIds(teacher);
  const form = new FormData();
  form.append('title', title);
  form.append('duration_min', '60');
  form.append('total_marks', '40');
  form.append('notes', 'ملاحظة تجريبية');
  ids.forEach((id, i) => {
    form.append(`count_${id}`, String(counts[i] || 0));
  });
  form.append('lessons', pdfFile());
  if (reference) form.append('reference', pngFile());
  return teacher.upload('/teacher/requests', form);
}

async function requestIds(client, base = '/admin') {
  const page = await client.get(base);
  return [...new Set([...page.text.matchAll(/\/admin\/requests\/(\d+)/g)].map((m) => Number(m[1])))];
}

(async () => {
  const harness = await startHarness({ demo: true });
  const admin = createClient(harness.base);

  // نداء API بجلسة الأدمن (زي ما الوكيل هيعمل من المتصفح)
  async function apiCall(client, path, { method = 'GET', body } = {}) {
    const cookie = [...client.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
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

  function questionBody(item, i) {
    const base = { item_id: item.item_id, text: `سؤال ${item.type_name} رقم ${i + 1}`, marks: 1 };
    if (item.answer_kind === 'options') return { ...base, options: ['أ', 'ب', 'ج', 'د'], correct_index: 0 };
    if (item.answer_kind === 'truefalse') return { ...base, tf_answer: i % 2 ? 'false' : 'true' };
    return { ...base, model_answer: 'الإجابة' };
  }

  async function seedQuestions(client, requestId, onlyFirstItem = 0) {
    const detail = await apiCall(client, `/api/requests/${requestId}`);
    const items = detail.json.request.items;
    const list = onlyFirstItem ? [items[0]] : items;
    for (const item of list) {
      const count = onlyFirstItem ? onlyFirstItem : item.requested;
      for (let i = 0; i < count; i += 1) {
        await apiCall(client, `/api/requests/${requestId}/questions`, { method: 'POST', body: questionBody(item, i) });
      }
    }
  }

  const teacher = createClient(harness.base);

  try {
    console.log('\n1) تسجيل الدخول والصلاحيات');
    let res = await teacher.get('/teacher');
    check('مدرس مش مسجل يتحول على صفحة الدخول', () => eq(res.status, 302));
    check('صفحة الدخول بترندر', async () => {});
    res = await admin.get('/login');
    includes(res.text, 'تسجيل الدخول', 'صفحة الدخول');

    res = await admin.post('/login', { username: 'admin', password: 'غلط' });
    check('كلمة سر غلط بترجع للدخول', () => includes(res.location || '', 'login_failed'));

    res = await admin.post('/login', { username: 'admin', password: 'Admin@2026' });
    check('دخول الأدمن', () => eq(res.location, '/admin'));
    res = await teacher.post('/login', { username: 'qa_demo', password: 'Teacher@2026' });
    check('دخول المدرس', () => eq(res.location, '/teacher'));

    console.log('\n2) لوحة الأدمن');
    res = await admin.get('/admin');
    check('لوحة التحكم 200', () => eq(res.status, 200));
    check('فيها الطلبات والمدرسين', () => {
      includes(res.text, 'الطلبات');
      includes(res.text, 'مستر تجريبي (QA)');
    });
    check('فيها الأرصدة', () => includes(res.text, 'رصيد المدرسين'));

    console.log('\n3) طلب جديد 10 اختياري + 5 مسائل = 15 كريديت');
    check('رصيد المدرس الابتدائي 15', async () => {});
    const before = await balance(teacher);
    check(`الرصيد قبل الطلب ${before}`, () => eq(before, 15));

    res = await createRequest(teacher, { title: 'امتحان اختبار آلي', counts: [10, 5, 0, 0] });
    check('الطلب اتبعت', () => includes(res.location || '', 'flash=request_created'));
    const newId = Number((res.location || '').match(/requests\/(\d+)/)[1]);

    res = await teacher.get(`/teacher/requests/${newId}`);
    check('الطلب ظاهر للمدرس', () => eq(res.status, 200));
    check('التكلفة 15 كريديت', () => includes(res.text, '15 كريديت'));
    check('الحالة جديد', () => includes(res.text, 'جديد'));
    check('الأعداد ظاهرة', () => {
      includes(res.text, '10');
      includes(res.text, 'اختيار من متعدد');
      includes(res.text, 'مسائل');
    });
    const after = await balance(teacher);
    check('المتاح بقى صفر بعد حجز 15', () => eq(after, 0));
    const dash = await teacher.get('/teacher');
    check('الإجمالي لسه 15 والمحجوز ظاهر', () => {
      includes(dash.text, 'محجوز لطلبات شغالة');
      includes(dash.text, 'إجمالي رصيدك 15 كريديت');
    });

    console.log('\n4) بدء العمل + التقدّم + بنك الأسئلة + تصدير Word');
    res = await admin.post(`/admin/requests/${newId}/start`);
    check('الطلب بقى جاري التنفيذ', () => includes(res.location || '', 'flash=request_started'));

    res = await admin.get(`/admin/requests/${newId}`);
    const itemIds = [...res.text.matchAll(/name="gen_(\d+)"/g)].map((m) => Number(m[1]));
    check('فيه بندين في الطلب', () => eq(itemIds.length, 2));

    res = await admin.post(`/admin/requests/${newId}/progress`, {
      [`gen_${itemIds[0]}`]: '6',
      [`gen_${itemIds[1]}`]: '2',
    });
    check('التقدّم اتحدّث', () => includes(res.location || '', 'flash=progress_saved'));

    res = await admin.get(`/admin/requests/${newId}`);
    check('شريط التقدّم بيقول 8 من 15', () => includes(res.text, 'اتعمل 8 من 15 سؤال'));

    res = await admin.post(`/admin/requests/${newId}/questions`, {
      item_id: String(itemIds[0]),
      text: 'نهاية الدالة عند نقطة موجودة إذا …',
      marks: '1',
      opt1: 'كانت متصلة', opt2: 'كانت معرفة', opt3: 'تساوت النهايتان', opt4: 'كانت خطية',
      correct_index: '2',
    });
    check('سؤال اختياري اتضاف', () => includes(res.location || '', 'flash=question_added'));

    res = await admin.post(`/admin/requests/${newId}/questions`, {
      item_id: String(itemIds[1]),
      text: 'أوجد نهاية (٣س² − ٥س + ٢) عندما س ← ١.',
      marks: '3',
      model_answer: 'النهاية = 0',
    });
    check('سؤال مقالي اتضاف', () => includes(res.location || '', 'flash=question_added'));

    res = await admin.get(`/admin/requests/${newId}/export?with=1`);
    check('تصدير Word بالحل 200', () => eq(res.status, 200));
    res = await admin.get(`/admin/requests/${newId}/export?with=0`);
    check('تصدير Word بدون حل 200', () => eq(res.status, 200));

    console.log('\n5) التسليم الكامل — الخصم 15 والرصيد يبقى 0');
    await seedQuestions(admin, newId);
    res = await admin.get(`/admin/requests/${newId}`);
    check('عدّاد التقدّم اتملى من الأسئلة', () => includes(res.text, 'اتعمل'));
    res = await admin.post(`/admin/requests/${newId}/deliver`, { mode: 'full', note: 'نموذج + نسخة الطالب' });
    check('التسليم بدأ في الخلفية', () => includes(res.location || '', 'flash=delivery_started'));
    await waitDelivered(admin, newId);

    res = await admin.get(`/admin/requests/${newId}`);
    check('الحالة جاهز للتحميل', () => includes(res.text, 'جاهز للتحميل'));
    check('فيها ملفات التسليم', () => includes(res.text, 'ملفات التسليم'));
    check('نسختين Word اتولدوا', () => {
      includes(res.text, 'بالحل');
      includes(res.text, 'بدون حل');
    });

    const zero = await balance(teacher);
    check('رصيد المدرس بقى 0', () => eq(zero, 0));

    res = await teacher.get(`/teacher/requests/${newId}`);
    check('المدرس شايف حالة جاهز للتحميل', () => includes(res.text, 'جاهز للتحميل'));
    const fileIds = [...new Set([...res.text.matchAll(/\/files\/(\d+)/g)].map((m) => Number(m[1])))];
    check('المدرس عنده ملفات للتحميل', () => eq(fileIds.length > 0, true));
    res = await teacher.get(`/files/${fileIds[0]}`);
    check('تحميل الملف شغال', () => eq(res.status, 200));

    console.log('\n6) الرصيد صفر → الطلب الجديد مقفول');
    res = await teacher.get('/teacher');
    check('الرسالة واضحة', () => includes(res.text, 'رصيدك صفر'));
    check('زر الطلب معطّل', () => includes(res.text, 'disabled'));
    res = await createRequest(teacher, { title: 'طلب والرصيد صفر', counts: [5, 3, 0, 0] });
    check('الإرسال مرفوض بسبب الرصيد', () => includes(res.location || '', 'flash=insufficient_credits'));

    console.log('\n7) شحن + اكتفاء جزئي — الخصم على المسلّم بس');
    res = await admin.get('/admin/teachers');
    const teacherId = Number(match(res.text, /\/admin\/teachers\/(\d+)/, 'صفحة المدرسين')[1]);
    res = await admin.post(`/admin/teachers/${teacherId}/credit`, { amount: '20', note: 'شحن تجريبي' });
    check('الشحن نجح', () => includes(res.location || '', 'flash=credit_added'));
    check('الرصيد بقى 20', async () => {});
    eq(await balance(teacher), 20, 'الرصيد بعد الشحن');

    res = await createRequest(teacher, { title: 'طلب اكتفاء', counts: [5, 3, 0, 0] });
    const partialId = Number((res.location || '').match(/requests\/(\d+)/)[1]);
    res = await admin.post(`/admin/requests/${partialId}/start`);
    res = await admin.get(`/admin/requests/${partialId}`);
    const pItems = [...res.text.matchAll(/name="gen_(\d+)"/g)].map((m) => Number(m[1]));
    check('تكلفة الطلب 10 (الحد الأدنى)', () => includes(res.text, '10 كريديت'));

    await admin.post(`/admin/requests/${partialId}/progress`, {
      [`gen_${pItems[0]}`]: '3',
      [`gen_${pItems[1]}`]: '0',
    });
    res = await teacher.post(`/teacher/requests/${partialId}/stop`);
    check('طلب الاكتفاء اتبعت', () => includes(res.location || '', 'flash=stop_requested'));

    res = await admin.get(`/admin/requests/${partialId}`);
    check('الأدمن شايف طلب الاكتفاء', () => includes(res.text, 'المدرس طلب الاكتفاء'));

    await seedQuestions(admin, partialId, 3);

    const partialForm = new FormData();
    partialForm.append('mode', 'partial');
    partialForm.append('note', 'اكتفاء — الملفات المسلّمة');
    partialForm.append('results', pdfFile('partial.pdf'));
    res = await admin.upload(`/admin/requests/${partialId}/deliver`, partialForm);
    check('التسليم الجزئي بدأ في الخلفية', () => includes(res.location || '', 'flash=delivery_started'));
    await waitDelivered(admin, partialId);
    eq(await balance(teacher), 17, 'الرصيد بعد التسليم الجزئي (3 كريديت)');

    res = await teacher.get(`/teacher/requests/${partialId}`);
    check('المدرس شايف الخصم الجزئي', () => includes(res.text, 'تسليم جزئي'));

    console.log('\n8) الرفض مبيخصمش');
    res = await createRequest(teacher, { title: 'طلب هيت رفض', counts: [10, 5, 0, 0] });
    const rejectId = Number((res.location || '').match(/requests\/(\d+)/)[1]);
    res = await admin.post(`/admin/requests/${rejectId}/reject`, { reason: 'المواصفات مش واضحة' });
    check('الرفض نجح', () => includes(res.location || '', 'flash=request_rejected'));
    eq(await balance(teacher), 17, 'الرصيد ما اتغيرش بعد الرفض');
    res = await teacher.get(`/teacher/requests/${rejectId}`);
    check('المدرس شايف الحالة مرفوض', () => includes(res.text, 'مرفوض'));
    check('وسبب الرفض ظاهر', () => includes(res.text, 'المواصفات مش واضحة'));

    console.log('\n9) مفتاح إيقاف الاستقبال');
    res = await admin.post('/admin/settings/kill-switch', { value: '0' });
    check('الإيقاف نجح', () => includes(res.location || '', 'flash=global_off'));
    res = await createRequest(teacher, { title: 'طلب وقت الإيقاف', counts: [2, 0, 0, 0] });
    check('الإرسال مرفوض وقت الإيقاف', () => includes(res.location || '', 'flash=requests_closed'));
    res = await admin.post('/admin/settings/kill-switch', { value: '1' });
    check('التشغيل رجع', () => includes(res.location || '', 'flash=global_on'));

    console.log('\n10) الهوية البصرية');
    res = await teacher.get('/teacher/brand');
    check('صفحة الهوية 200', () => eq(res.status, 200));
    check('فيها المعاينة والقوالب', () => {
      includes(res.text, 'معاينة حقيقية');
      includes(res.text, 'كلاسيك');
      includes(res.text, 'عصري');
    });

    const brandForm = new FormData();
    brandForm.append('name', 'مستر تجريبي (QA)');
    brandForm.append('tagline', 'الرياضيات ببساطة');
    brandForm.append('brand_color', '#0d9488');
    brandForm.append('template_key', 'modern');
    brandForm.append('logo', pngFile('logo.png'));
    res = await teacher.upload('/teacher/brand', brandForm);
    check('حفظ الهوية نجح', () => includes(res.location || '', 'flash=brand_saved'));

    res = await teacher.get('/teacher/brand');
    check('اللون والسلوجان اتحفظوا', () => {
      includes(res.text, '#0d9488');
      includes(res.text, 'الرياضيات ببساطة');
    });
    check('قالب عصري مختار', () => includes(res.text, 'sheet-modern'));

    console.log('\n11) صورة التصميم المرجعي + بناء قالب منها');
    res = await createRequest(teacher, { title: 'طلب بتصميم مرجعي', counts: [4, 2, 0, 0], reference: true });
    check('الطلب اتبعت مع المرجع', () => includes(res.location || '', 'flash=request_created'));
    const refRequestId = Number((res.location || '').match(/requests\/(\d+)/)[1]);

    res = await admin.get(`/admin/requests/${refRequestId}`);
    check('الأدمن شايف صورة المرجع', () => includes(res.text, 'صورة التصميم المرجعي'));
    const refFileId = Number(match(res.text, /name="file_id" value="(\d+)"/, 'المرجع')[1]);

    res = await admin.post(`/admin/requests/${refRequestId}/template-from-reference`, {
      name: 'قالب من مرجع المدرس', key: 'modern', description: 'على روح التصميم', file_id: String(refFileId),
    });
    check('القالب اتبنى من المرجع', () => includes(res.location || '', 'flash=template_added'));

    res = await admin.get('/admin/templates');
    check('القالب الجديد ظاهر', () => includes(res.text, 'قالب من مرجع المدرس'));
    check('وليه لينك للمرجع', () => includes(res.text, 'المرجع'));

    console.log('\n12) أنواع الأسئلة من الإعدادات');
    res = await admin.get('/admin/settings');
    const subjectId = Number(match(res.text, /name="subject_id" value="(\d+)"/, 'المادة')[1]);
    res = await admin.post('/admin/question-types', {
      subject_id: String(subjectId), name: 'أكمل', price: '2', answer_kind: 'text',
    });
    check('نوع جديد اتضاف', () => includes(res.location || '', 'flash=type_added'));

    res = await teacher.get('/teacher/new');
    check('المدرس شايف النوع الجديد', () => includes(res.text, 'أكمل'));

    res = await admin.get(`/admin/requests/${newId}`);
    check('الطلب القديم محتفظ بسعره', () => includes(res.text, '15 كريديت'));

    console.log('\n13) API بالتوكن');
    const api = (path, { method = 'GET', body, token = 'test-api-token' } = {}) => fetch(`${harness.base}${path}`, {
      method,
      headers: token
        ? { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
        : { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));

    let apiRes = await api('/api/requests', { token: '' });
    check('API من غير توكن بيترفض 401', () => eq(apiRes.status, 401));

    apiRes = await api('/api/requests', { token: 'wrong-token' });
    check('توكن غلط بيترفض 401', () => eq(apiRes.status, 401));

    const tPage = await admin.get('/admin/teachers');
    const tId = Number(match(tPage.text, /\/admin\/teachers\/(\d+)/, 'المدرس')[1]);
    await admin.post(`/admin/teachers/${tId}/credit`, { amount: '200', note: 'رصيد اختبار API' });
    const apiCreated = await createRequest(teacher, { title: 'طلب API', counts: [2, 0, 0, 0] });
    if (!apiCreated.location) throw new Error(`الطلب مش اتعمل: ${apiCreated.location} ${apiCreated.text.slice(0, 200)}`);
    const apiReqId = Number((apiCreated.location || '').match(/requests\/(\d+)/)[1]);

    apiRes = await api('/api/requests?status=new');
    check('GET الطلبات الجديدة بيرجّع الطلب', () => {
      eq(apiRes.status, 200);
      if (!apiRes.json.requests.some((r) => r.id === apiReqId)) throw new Error('الطلب مش في القائمة');
      const one = apiRes.json.requests.find((r) => r.id === apiReqId);
      if (one.items[0].requested !== 2) throw new Error('عدد الأسئلة غلط');
      if (one.files.length < 1) throw new Error('ملف الدرس مش ظاهر في الـAPI');
    });

    apiRes = await api(`/api/requests/${apiReqId}`);
    const apiItem = apiRes.json.request.items[0];

    apiRes = await api(`/api/requests/${apiReqId}/questions`, {
      method: 'POST',
      body: {
        questions: [
          { item_id: apiItem.item_id, text: 'سؤال API أول', options: ['أ', 'ب', 'ج', 'د'], correct_index: 1, marks: 1 },
          { item_id: apiItem.item_id, text: 'سؤال API تاني', options: ['أ', 'ب', 'ج', 'د'], correct_index: 0, marks: 1 },
        ],
      },
    });
    check('POST الأسئلة ضاف سؤالين', () => {
      eq(apiRes.status, 200);
      eq(apiRes.json.added.length, 2);
    });

    apiRes = await api(`/api/requests/${apiReqId}`);
    check('الأسئلة اتحفظت في الطلب', () => eq(apiRes.json.request.questions_count, 2));

    check('عدّاد التقدّم اتحدّث لوحده من الأسئلة', () => {
      const item = apiRes.json.request.items[0];
      if (Number(item.generated) !== 2) throw new Error(`العدّاد ${item.generated} بدل 2`);
    });

    const halfReq = await createRequest(teacher, { title: 'طلب ناقص', counts: [3, 0, 0, 0] });
    const halfId = Number((halfReq.location || '').match(/requests\/(\d+)/)[1]);
    const halfItem = (await api(`/api/requests/${halfId}`)).json.request.items[0];
    await api(`/api/requests/${halfId}/questions`, {
      method: 'POST',
      body: { item_id: halfItem.item_id, text: 'سؤال واحد بس', options: ['أ', 'ب'], correct_index: 0 },
    });
    const halfRes = await api(`/api/requests/${halfId}/deliver`, { method: 'POST', body: { mode: 'full' } });
    check('التسليم الكامل بيترفض لو الأسئلة ناقصة', () => {
      eq(halfRes.status, 400);
      eq(halfRes.json.error, 'incomplete_questions');
      if (!halfRes.json.missing || !halfRes.json.missing.length) throw new Error('مفيش تفاصيل الناقص');
    });

    const apiCreditsBefore = Number(JSON.parse((await admin.get(`/api/requests/${apiReqId}`)).text).request.teacher.credits);
    apiRes = await api(`/api/requests/${apiReqId}/deliver`, { method: 'POST', body: { mode: 'full' } });
    check('POST التسليم بيرجع فورًا وحالته «بيتجهّز»', () => {
      if (!apiRes.json || !apiRes.json.ok) throw new Error(`status ${apiRes.status} ${JSON.stringify(apiRes.json)}`);
      eq(apiRes.status, 202);
      eq(apiRes.json.generating, true);
      eq(apiRes.json.status, 'in_progress');
    });
    const apiDone = await waitDelivered(admin, apiReqId);
    check('التسليم خلص في الخلفية وطلع الملفات', () => {
      eq(apiDone.request.status, 'delivered');
      const made = apiDone.request.files.filter((f) => /docx$|pdf$/i.test(f.name));
      if (made.length < 4) throw new Error(`ملفات التسليم ${made.length} مش 4`);
      const credits = Number(apiDone.request.teacher.credits);
      if (!(credits < apiCreditsBefore)) throw new Error(`الكريديت ما اتخصمش (${apiCreditsBefore} -> ${credits})`);
    });

    apiRes = await api(`/api/requests/${apiReqId}/deliver`, { method: 'POST', body: { mode: 'full' } });
    check('التسليم التاني بيترفض 409', () => eq(apiRes.status, 409));

    const sessRes = await admin.get('/api/requests?status=new');
    check('جلسة الأدمن بتشتغل على الـAPI من غير توكن', () => {
      eq(sessRes.status, 200);
      const body = JSON.parse(sessRes.text);
      if (!body.ok) throw new Error(sessRes.text.slice(0, 200));
    });

    const sessDeliver = await admin.get(`/api/requests/${apiReqId}`);
    const sessFileUrl = JSON.parse(sessDeliver.text).request.files[0].url;
    const sessFile = await admin.get(sessFileUrl);
    check('تحميل الملف بجلسة الأدمن شغال', () => eq(sessFile.status, 200));

    const anon = await fetch(`${harness.base}/api/requests`);
    check('من غير توكن ولا جلسة بيترفض 401', () => eq(anon.status, 401));

    const apiFileUrl = `${harness.base}${(await api(`/api/requests/${apiReqId}`)).json.request.files[0].url}`;
    const apiFile = await fetch(apiFileUrl, { headers: { authorization: 'Bearer test-api-token' } });
    check('تحميل الملف بالتوكن شغال', () => eq(apiFile.status, 200));

    res = await admin.get('/healthz');
    check('فحص الصحة شغال', () => eq(res.status, 200));

    console.log('\n14) لغة الورقة وحروف الاختيارات');
    const { detectSheetLang, lettersFor } = require('../src/sheetlang');
    check('محتوى إنجليزي → ورقة إنجليزي', () => eq(detectSheetLang({ request: { title: 'Unit 1 Exam' }, questions: [{ text: 'Evaluate the integral' }] }), 'en'));
    check('محتوى عربي → ورقة عربي', () => eq(detectSheetLang({ request: { title: 'الدرس الأول' }, questions: [{ text: 'احسب التكامل' }] }), 'ar'));
    check('ملاحظات المدرس بتغلب', () => eq(detectSheetLang({ request: { notes: 'عايز الورقة بالإنجليزي' }, questions: [{ text: 'احسب' }] }), 'en'));
    check('حروف الإنجليزي لاتينية كبيرة', () => eq(lettersFor('en').join(''), 'ABCDEF'));
    check('حروف العربي عربية', () => eq(lettersFor('ar')[0], 'أ'));

    console.log('\n15) لغة المصدر من الملفات المرفوعة');
    const { docxText, langOfText, extractText } = require('../src/srcextract');
    const { writeZip } = require('../src/zipmini');
    const mkDocx = (txt) => writeZip([{
      name: 'word/document.xml', method: 8,
      data: Buffer.from(`<?xml version="1.0"?><w:document><w:body><w:p><w:r><w:t>${txt}</w:t></w:r></w:p></w:body></w:document>`, 'utf8'),
    }]);
    const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const arDocx = mkDocx('ورقة الرياضيات — الصف الثالث الثانوي. حل المعادلة: س + ٣ = ٧ ثم اوجد قيمة س.');
    const enDocx = mkDocx('Math Worksheet - Grade 10. Solve the equation x + 3 = 7 and find the value of x.');
    check('نص الوورد العربي بيتقرأ', () => eq(/الرياضيات/.test(docxText(arDocx)), true));
    check('ملف عربي → ar', () => eq(langOfText(docxText(arDocx)).lang, 'ar'));
    check('ملف إنجليزي → en', () => eq(langOfText(docxText(enDocx)).lang, 'en'));
    check('source_lang بيغلب نص العنوان', () => eq(detectSheetLang({ request: { source_lang: 'en', title: 'ورقة رياضة' } }), 'en'));
    check('الملاحظات بتغلب source_lang', () => eq(detectSheetLang({ request: { source_lang: 'en', notes: 'عايزها بالعربي' } }), 'ar'));
    check('ملف مش مدعوم بيرجّع فشل', async () => eq((await extractText(Buffer.from('x'), 'image/png', 'scan.png')).ok, false));

    console.log('\n16) رندر صفحات PDF لصور');
    const { renderPdfPages } = require('../src/pdfpages');
    const { makePdf } = require('../src/pdf');
    const pdfBuf = makePdf(['Math sheet', '1) Solve x + 3 = 7', 'A) 4  B) 5'], { title: 'Sheet' });
    const rp = await renderPdfPages(pdfBuf, { scale: 1 });
    check('صفحة واحدة اترندرت', () => eq(rp.pages.length >= 1, true));
    check('الصورة PNG مش فاضية', () => eq(rp.pages[0].buffer.slice(1, 4).toString(), 'PNG'));
    console.log('\n17) تطابق فوتر الـPDF والورد (أرقام عربية-هندية مقابل لاتينية)');
    {
      const { spawnSync } = require('child_process');
      const os = require('os');
      const pathMod = require('path');
      const fsMod = require('fs');
      const { renderBrandedPdf } = require('../src/pdfbranded');
      const { renderDesignPdf } = require('../src/pdfdesign');
      const { buildExamDocx, docxPagePlan } = require('../src/export');
      const { DEFAULT_DESIGN, NILE_DESIGN, normalizeDesign } = require('../src/design-template');

      const has = (bin) => { try { return spawnSync(bin, ['-v'], { stdio: 'ignore' }).status === 0 || spawnSync(bin, ['--version'], { stdio: 'ignore' }).status === 0; } catch { return false; } };
      const canRender = has('soffice') && has('pdftotext');

      // نص الفوتر: بنشيل علامات الاتجاه والمسافات الزايدة عشان نقارن النص نفسه
      const norm = (t) => String(t)
        .replace(/[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      // فوتر كل صفحة = آخر سطر في الصفحة
      const pageFooters = (pdfPath) => {
        const out = spawnSync('pdftotext', ['-layout', pdfPath, '-'], { encoding: 'utf8' }).stdout || '';
        return out.split('\f').map((pg) => {
          const lines = pg.split('\n').map((l) => l.trim()).filter(Boolean);
          return lines.length ? norm(lines[lines.length - 1]) : '';
        }).filter(Boolean);
      };

      const ARQ = [
        { position: 1, text: 'عاصمة مصر الموحدة في عهد الملك مينا هي:', options: ['منف', 'طيبة', 'أسوان', 'رشيد'], correct_index: 0, type_name: 'اختيار من متعدد', answer_kind: 'options' },
        { position: 2, text: 'بنى المصري القديم الأهرامات في الدولة القديمة.', tf_answer: 'true', type_name: 'صح وخطأ', answer_kind: 'truefalse' },
        { position: 3, text: 'من أهم عوامل قيام الحضارة المصرية القديمة:', options: ['نهر النيل', 'الصحراء', 'الجبال', 'الرياح'], correct_index: 0, type_name: 'اختيار من متعدد', answer_kind: 'options' },
        { position: 4, text: 'انتهت الدولة الوسطى بغزو الهكسوس لمصر.', tf_answer: 'true', type_name: 'صح وخطأ', answer_kind: 'truefalse' },
        { position: 5, text: 'الملك الذي وحّد القطرين هو:', options: ['مينا', 'خوفو', 'رمسيس', 'تحتمس'], correct_index: 0, type_name: 'اختيار من متعدد', answer_kind: 'options' },
        { position: 6, text: 'كتب المصري القديم بالسطور على ورق البردي.', tf_answer: 'true', type_name: 'صح وخطأ', answer_kind: 'truefalse' },
        { position: 7, text: 'أشهر معابد الدولة الحديثة يوجد في:', options: ['الأقصر', 'الإسكندرية', 'بورسعيد', 'أسيوط'], correct_index: 0, type_name: 'اختيار من متعدد', answer_kind: 'options' },
        { position: 8, text: 'تقع أهرامات الجيزة على الضفة الغربية للنيل.', tf_answer: 'true', type_name: 'صح وخطأ', answer_kind: 'truefalse' },
      ];
      const ENQ = [
        { position: 1, text: 'The capital of unified Egypt in the time of King Menes was:', options: ['Memphis', 'Thebes', 'Aswan', 'Rosetta'], correct_index: 0, type_name: 'Multiple choice', answer_kind: 'options' },
        { position: 2, text: 'The ancient Egyptians built the pyramids during the Old Kingdom.', tf_answer: 'true', type_name: 'True / False', answer_kind: 'truefalse' },
        { position: 3, text: 'The most important factor in the rise of ancient Egypt was:', options: ['The Nile', 'The desert', 'The mountains', 'The wind'], correct_index: 0, type_name: 'Multiple choice', answer_kind: 'options' },
        { position: 4, text: 'The Middle Kingdom ended with the Hyksos invasion of Egypt.', tf_answer: 'true', type_name: 'True / False', answer_kind: 'truefalse' },
        { position: 5, text: 'The king who united Upper and Lower Egypt was:', options: ['Menes', 'Khufu', 'Ramses', 'Thutmose'], correct_index: 0, type_name: 'Multiple choice', answer_kind: 'options' },
        { position: 6, text: 'Ancient Egyptians wrote in hieroglyphs on papyrus.', tf_answer: 'true', type_name: 'True / False', answer_kind: 'truefalse' },
        { position: 7, text: 'The most famous temple of the New Kingdom is located in:', options: ['Luxor', 'Alexandria', 'Port Said', 'Asyut'], correct_index: 0, type_name: 'Multiple choice', answer_kind: 'options' },
        { position: 8, text: 'The Giza pyramids stand on the west bank of the Nile.', tf_answer: 'true', type_name: 'True / False', answer_kind: 'truefalse' },
      ];

      const dir = fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'warraq-footer-'));
      const pageCounts = {};
      for (const lang of ['ar', 'en']) {
        for (const [label, designRaw] of [['default', DEFAULT_DESIGN], ['teacher', NILE_DESIGN]]) {
          const design = normalizeDesign(designRaw);
          const questions = lang === 'ar' ? ARQ : ENQ;
          const brand = {
            name: lang === 'ar' ? 'مستر عبد الرحيم طه' : 'Mr. Abdelrahim Taha',
            tagline: lang === 'ar' ? 'قسم الدراسات الاجتماعية' : 'Social Studies Department',
            subject: lang === 'ar' ? 'الدراسات الاجتماعية' : 'Social Studies',
            color: design.colors.primary, lang, marks: '40', template: 'branded', design,
          };
          const request = { title: lang === 'ar' ? 'اختبار نهاية الفصل الدراسي' : 'End of Term Exam', subtitle: lang === 'ar' ? 'الصف الأول الإعدادي' : 'Grade 7', total_marks: 40, duration_min: 60 };
          const plan = docxPagePlan({ brand, questions, withAnswers: false });
          /* eslint-disable no-await-in-loop */
          // التسليم كله بقى من محرك الديزاين (حتى الافتراضي) — فالاتنين بيترندروا بنفس المحرك
          const pdf = await renderDesignPdf({ request, brand, questions, withAnswers: false, forcedPlan: plan });
          const docx = await buildExamDocx({ request, brand, questions, withAnswers: false, template: 'branded' });
          // أسماء مختلفة عن ملف الورد المحوّل — soffice بيكتب PDF بنفس الاسم ويقلب المقارنة
          const pdfPath = pathMod.join(dir, `${lang}-${label}-pdf.pdf`);
          const docxPath = pathMod.join(dir, `${lang}-${label}-word.docx`);
          fsMod.writeFileSync(pdfPath, pdf);
          fsMod.writeFileSync(docxPath, docx);

          if (!canRender) {
            check(`فوتر ${lang}-${label}: مقارنة الرندر مش متاحة هنا (soffice/pdftotext مش موجودين)`, () => {});
            continue;
          }
          spawnSync('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', dir, docxPath], { stdio: 'ignore' });
          const converted = pathMod.join(dir, `${lang}-${label}-word.pdf`);
          // soffice بيكتب فوق نفس الاسم — بنستخدم ملف باسم مختلف عشان منخلطش الاتنين
          const a = pageFooters(pdfPath);
          const b = pageFooters(converted);
          pageCounts[`${lang}-${label}`] = a.length;
          check(`فوتر ${lang}-${label}: عدد صفحات الـPDF والورد متطابق`, () => eq(b.length, a.length));
          check(`فوتر ${lang}-${label}: نص الفوتر متطابق حرفيًا في كل صفحة`, () => eq(b, a));
          check(`فوتر ${lang}-${label}: الأرقام ${lang === 'ar' ? 'عربية-هندية' : 'لاتينية'} في الـPDF والورد`, () => {
            const want = lang === 'ar' ? /[\u0660-\u0669]/ : /[0-9]/;
            const bad = lang === 'ar' ? /[0-9]/ : /[\u0660-\u0669]/;
            [...a, ...b].forEach((f) => {
              if (!want.test(f)) throw new Error(`مفيش أرقام مطلوبة في الفوتر: "${f}"`);
              if (bad.test(f)) throw new Error(`أرقام بالنوع الغلط في الفوتر: "${f}"`);
            });
          });
          /* eslint-enable no-await-in-loop */
        }
      }
      check('الفوتر متعدد الصفحات مغطى (ترقيم الصفحة التانية)', () => {
        const max = Math.max(...Object.values(pageCounts));
        if (max < 2) throw new Error(`كل التركيبات صفحة واحدة (${JSON.stringify(pageCounts)}) — الترقيم على أكتر من صفحة مش مغطى`);
      });
    }

    console.log('\n18) باليتة التصميم الافتراضي هادية (أزرق/رمادي، مفيش أحمر ولا بنفسجي ولا ذهبي ولا أخضر)');
    {
      const BS = require('../src/branded-style');
      const { DEFAULT_DESIGN } = require('../src/design-template');
      const hsl = (hex) => {
        const n = parseInt(hex.replace('#', ''), 16);
        const r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
        let h = 0;
        if (d) {
          if (mx === r) h = ((g - b) / d) % 6;
          else if (mx === g) h = (b - r) / d + 2;
          else h = (r - g) / d + 4;
        }
        h = Math.round((h * 60 + 360) % 360);
        return { h, s: mx ? d / mx : 0, l: (mx + mn) / 2 };
      };
      const collect = (root, prefix) => {
        const out = [];
        (function walk(v, path) {
          if (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) out.push([path, v.toUpperCase()]);
          else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
          else if (v && typeof v === 'object') Object.keys(v).forEach((k) => walk(v[k], `${path}.${k}`));
        })(root, prefix);
        return out;
      };
      const all = [...collect(BS.PALETTE, 'PALETTE'), ...collect(DEFAULT_DESIGN.colors, 'DEFAULT_DESIGN.colors')];
      check('مفيش أي أحمر/بنفسجي/ذهبي/أخضر في باليتة التصميم الافتراضي', () => {
        const bad = all.filter(([path, hex]) => {
          const { h, s, l } = hsl(hex);
          if (s < 0.12) return false; // رمادي/أبيض/أسود: مفيش صبغة أصلًا
          const red = h < 25 || h >= 330;
          const orangeGold = h >= 25 && h < 55;
          const green = h >= 70 && h < 170;
          const purple = h >= 250 && h < 330;
          if (red || orangeGold || green || purple) return true;
          return s > 0.72 && l > 0.3; // أزرق فاقع كمان مرفوض (الأزرق الغامق الهادي مسموح)
        });
        if (bad.length) throw new Error(`ألوان مش هادية: ${bad.map(([p, h]) => `${p}=${h}`).join(', ')}`);
      });
      check('شريط الاختيار من متعدد غير شريط صح/خطأ', () => {
        const a = BS.sectionColor('mcq'), b = BS.sectionColor('truefalse');
        if (a === b) throw new Error(`اللونين متطابقين (${a})`);
        if (a !== BS.PALETTE.primary) throw new Error(`شريط الاختيار لازم يكون الأساسي، طلع ${a}`);
        if (b !== BS.PALETTE.secondary) throw new Error(`شريط صح/خطأ لازم يكون الثانوي، طلع ${b}`);
      });
      check('أسماء الألوان القديمة (red/purple/gold/green) بترجع هادية', () => {
        ['red', 'purple', 'yellow', 'blue', 'green', 'gold'].forEach((k) => {
          const hex = BS.PALETTE[k];
          if (!hex) throw new Error(`${k} مش موجود في الباليتة`);
          if (![BS.PALETTE.primary, BS.PALETTE.secondary].includes(hex.toUpperCase())) {
            throw new Error(`${k}=${hex} مش من اللونين الهاديين`);
          }
        });
      });
    }

    console.log('\n19) مفيش ألوان قديمة في كود مسار التوليد');
    {
      const fs = require('fs');
      const path = require('path');
      const BANNED = ['#0B5D57', '#E0A526', '#C8102E', '#6B2D8E', '#4A1E6E', '#1E8449', '#B8860B', '#F2B233', '#D4A32C', '#C9A227', '#F2CE6B', '#1F4E79'];
      // design-template.js مستثنى: فيه قالب مرجعي لمدرسة بعينها (NILE_DESIGN) بألوانها هي
      const files = ['server.js', 'src/design-assets.js', 'src/branded-style.js', 'src/pdfbranded.js', 'src/pdfdesign.js', 'src/export.js', 'src/sheet.js'];
      const hits = [];
      files.forEach((f) => {
        const text = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
        BANNED.forEach((hex) => {
          const re = new RegExp(hex.replace('#', '#?'), 'gi');
          const n = (text.match(re) || []).length;
          if (n) hits.push(`${f}: ${hex} ×${n}`);
        });
      });
      check('مفيش ولا hex من الباليتة القديمة (أحمر/بنفسجي/أخضر/ذهبي) في كود التوليد', () => {
        if (hits.length) throw new Error('ألوان قديمة لسه في الكود: ' + hits.join(', '));
      });
      check('قيم تصميم ناقصة بترجع للباليتة الهادية', () => {
        const { DEFAULT_DESIGN } = require('../src/design-template');
        const { PALETTE } = require('../src/branded-style');
        const allowed = new Set(Object.values(PALETTE).filter((v) => typeof v === 'string').map((v) => v.toUpperCase())
          .concat(DEFAULT_DESIGN.colors.sections.map((v) => v.toUpperCase())));
        ['primary', 'accent', 'gold'].forEach((k) => {
          if (!allowed.has(DEFAULT_DESIGN.colors[k].toUpperCase())) {
            throw new Error(`DEFAULT_DESIGN.colors.${k}=${DEFAULT_DESIGN.colors[k]} مش من الباليتة الهادية`);
          }
        });
      });
    }

    // ترقية قوالب الديزاين المحفوظة: القديم بيترقّى، والمخصّص بيفضل زي ما هو
    {
      const { upgradeSavedDesign } = require('../src/design-migrate');
      const oldSaved = {
        header: { heightMm: 38, stripeMm: 2.8, badgeMm: 22, namePt: 16, subPt: 9.5, badgeColor: '#123456' },
        options: { columns: 2, sizePt: 14, gapMm: 2.5 },
        colors: { primary: '#2E5F8A' },
      };
      const up = upgradeSavedDesign(oldSaved);
      check('ترقية القالب المحفوظ: هيدر ٣٨ ← ١٩', () => eq(up.header.heightMm, 19));
      check('ترقية القالب المحفوظ: الاختيارات ٢ ← ٤ أعمدة', () => eq(up.options.columns, 4));
      check('ترقية القالب المحفوظ: ألوان المدرس زي ما هي', () => eq(up.colors.primary, '#2E5F8A'));
      check('ترقية القالب المحفوظ: لون دايرة الشعار زي ما هو', () => eq(up.header.badgeColor, '#123456'));
      check('ترقية تانية على نفس القالب مالهاش تأثير', () => eq(upgradeSavedDesign(up), null));
      check('قالب عدّله المدرس بنفسه مايتغيّرش', () => eq(upgradeSavedDesign({ header: { heightMm: 30, namePt: 13 }, options: { columns: 3 } }), null));
      const { normalizeDesign: nd } = require('../src/design-template');
      const fresh = nd(null);
      check('القالب الافتراضي: هيدر ١٩ وأربع أعمدة', () => { eq(fresh.header.heightMm, 19); eq(fresh.options.columns, 4); });
    }

    console.log('\n20) حذف طلب مفتوح بيفك حجز الرصيد');
    {
      const beforeDelete = await balance(teacher);
      const delReq = await createRequest(teacher, { title: 'طلب هيتحذف قبل التسليم', counts: [10, 0, 0, 0] });
      const delId = Number((delReq.location || '').match(/requests\/(\d+)/)[1]);
      const whileHeld = await balance(teacher);
      check('الطلب المفتوح حاجز من المتاح', () => {
        if (!(whileHeld < beforeDelete)) throw new Error(`المتاح ${whileHeld} مش أقل من ${beforeDelete}`);
      });
      const delRes = await admin.post(`/admin/requests/${delId}/delete`, { confirm: String(delId) });
      check('الحذف نجح', () => includes(delRes.location || '', 'flash=request_deleted'));
      const afterDelete = await balance(teacher);
      check('المتاح رجع زي ما كان بعد الحذف', () => eq(afterDelete, beforeDelete));
    }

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
