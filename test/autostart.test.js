'use strict';
/* بدء التنفيذ من لحظة الرفع: الطلب بيتسجل in_progress فورًا، والعامل بيسحبه
   من نفس فلتر pending، ولو محدش استلمه بيرجع pending. */
const { startHarness, createClient } = require('./harness');

const fails = [];
const ok = (m) => console.log('OK   ' + m);
const bad = (m) => { fails.push(m); console.log('FAIL ' + m); };
const check = (cond, m) => (cond ? ok(m) : bad(m));

(async () => {
  const h = await startHarness({ demo: true });
  const b = h.base;
  const sql = (text, params) => h.pglite.query(text, params);
  const row = async (id) => (await sql('select * from requests where id = $1', [id])).rows[0];
  await sql("update users set credits = 500, reserved_credits = 0 where username = 'qa_demo'");
  const auth = { authorization: 'Bearer test-api-token' };
  try {
    const t = createClient(b);
    await t.post('/login', { username: 'qa_demo', password: 'Teacher@2026' });

    async function newRequest(title) {
      await t.get('/teacher/new');
      const f = new FormData();
      f.append('source_mode', 'ready');
      f.append('title', title);
      f.append('duration_min', '60');
      f.append('total_marks', '10');
      f.append('ready_text', '1) ما هو ناتج 2+2؟\nأ) 3\nب) 4\nج) 5\nد) 6');
      f.append('count_1', '1');
      const r = await t.upload('/teacher/requests', f);
      const m = String(r.location || '').match(/\/teacher\/requests\/(\d+)/);
      return m ? Number(m[1]) : null;
    }

    const id1 = await newRequest('امتحان بدء تلقائي 1');
    check(!!id1, 'الطلب اتعمل: #' + id1);
    const r1 = await row(id1);
    check(r1.status === 'in_progress', 'الحالة فور الإنشاء = in_progress (طلعت: ' + r1.status + ')');
    check(r1.started_at === null, 'started_at فاضي = العامل لسه ماستلمش');

    const teacherView = await t.get('/teacher/requests/' + id1);
    check(teacherView.text.includes('جاري التنفيذ'), 'المدرس شايف «جاري التنفيذ» على طول');

    const q = await (await fetch(b + '/api/requests?status=pending', { headers: auth })).json();
    const queued = (q.requests || []).find((x) => x.id === id1);
    check(!!queued, 'الطلب ظاهر في /api/requests?status=pending (طابور العامل)');
    check(queued && queued.claimed === false, 'API بيقول claimed=false');

    const admin = createClient(b);
    await admin.post('/login', { username: 'admin', password: 'Admin@2026' });
    await admin.get('/admin');
    await admin.post('/admin/requests/' + id1 + '/start', {});
    const r1b = await row(id1);
    check(!!r1b.started_at, 'بعد /start: started_at اتسجّل (العامل استلم)');
    check(r1b.status === 'in_progress', 'بعد /start: الحالة لسه in_progress');
    const q2 = await (await fetch(b + '/api/requests?status=pending', { headers: auth })).json();
    check(!(q2.requests || []).some((x) => x.id === id1), 'بعد الاستلام: الطلب خرج من طابور pending');
    const q3 = await (await fetch(b + '/api/requests?status=open', { headers: auth })).json();
    check((q3.requests || []).some((x) => x.id === id1), '/api/requests?status=open لسه شايفه');

    // عامل ماستلمش الطلب خلال المدة → يرجع «جديد»
    const id2 = await newRequest('امتحان بدء تلقائي 2');
    await sql("update requests set created_at = now() - interval '20 minutes' where id = $1", [id2]);
    await admin.post('/admin/requests/reap', {});
    const r2 = await row(id2);
    check(r2.status === 'pending', 'طلب من غير عامل 20 دقيقة رجع pending (طلعت: ' + r2.status + ')');

    // عامل استلم وبعدين وقف من غير أي تقدّم → يرجع «جديد»
    const id3 = await newRequest('امتحان بدء تلقائي 3');
    await admin.post('/admin/requests/' + id3 + '/start', {});
    await sql("update requests set started_at = now() - interval '3 hours' where id = $1", [id3]);
    await admin.post('/admin/requests/reap', {});
    const r3 = await row(id3);
    check(r3.status === 'pending', 'طلب متعطل 3 ساعات من غير أسئلة رجع pending (طلعت: ' + r3.status + ')');

    // طلب شغال عليه فعلًا (فيه تقدّم) مايتلمسش
    const id4 = await newRequest('امتحان بدء تلقائي 4');
    await admin.post('/admin/requests/' + id4 + '/start', {});
    await sql("update requests set started_at = now() - interval '3 hours' where id = $1", [id4]);
    await sql('update request_items set generated = 1 where request_id = $1', [id4]);
    await admin.post('/admin/requests/reap', {});
    const r4 = await row(id4);
    check(r4.status === 'in_progress', 'طلب فيه تقدّم مااتلمسش (طلعت: ' + r4.status + ')');
  } catch (err) {
    bad('استثناء: ' + (err && err.message));
  } finally {
    await h.stop();
  }
  console.log('\nمشاكل: ' + fails.length);
  process.exit(fails.length ? 1 : 0);
})();
