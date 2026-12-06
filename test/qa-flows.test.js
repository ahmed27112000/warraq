'use strict';
const { startHarness, createClient } = require('./harness');
const out = [];
const log = (...a) => out.push(a.join(' | '));
(async () => {
  const h = await startHarness({ demo: true });
  const b = h.base;
  try {
    // ---------- login ----------
    const bad = createClient(b);
    let r = await bad.post('/login', { username: 'qa_demo', password: 'wrongpass1' });
    log('login wrong password', r.location);
    r = await bad.post('/login', { username: 'ghost_user_xyz', password: 'whatever1' });
    log('login unknown user', r.location);
    r = await bad.post('/login', { username: '', password: '' });
    log('login empty', r.location);
    const admin = createClient(b);
    r = await admin.post('/login', { username: 'admin', password: 'Admin@2026' });
    log('login admin', r.location);
    r = await admin.get('/admin/teachers?nope=1');
    log('unknown query param tolerated', r.status);
    r = await admin.get('/admin/requests/999999');
    log('missing request id', r.status);
    r = await admin.get('/admin/teachers/999999');
    log('missing teacher id', r.status);

    // ---------- logout ----------
    const tmp = createClient(b);
    await tmp.post('/login', { username: 'admin', password: 'Admin@2026' });
    r = await tmp.post('/logout', {});
    log('logout', r.location);
    r = await tmp.get('/admin');
    log('admin after logout', r.status + ' ' + (r.location || ''));

    // ---------- teacher: new request ----------
    const t = createClient(b);
    await t.post('/login', { username: 'qa_demo', password: 'Teacher@2026' });
    r = await t.get('/teacher/new');
    log('teacher new page', r.status);
    const form = new FormData();
    form.append('source_mode', 'content');
    form.append('title', 'امتحان تجريبي');
    form.append('duration_min', '60');
    form.append('total_marks', '40');
    r = await t.upload('/teacher/requests', form);
    log('content mode, empty', r.status + ' ' + (r.location || ''));
    const f2 = new FormData();
    f2.append('source_mode', 'ready');
    f2.append('title', 'امتحان تجريبي');
    f2.append('duration_min', '60');
    f2.append('total_marks', '40');
    r = await t.upload('/teacher/requests', f2);
    log('ready mode, empty', r.status + ' ' + (r.location || ''));
    const f3 = new FormData();
    f3.append('source_mode', 'ready');
    f3.append('title', 'امتحان تجريبي بالأسئلة');
    f3.append('duration_min', '60');
    f3.append('total_marks', '40');
    f3.append('ready_text', '1) ما هو ناتج 2+2؟\nأ) 3\nب) 4\nج) 5\nد) 6');
    f3.append('count_text', '1');
    f3.append('count_mcq', '0');
    r = await t.upload('/teacher/requests', f3);
    log('ready mode, with text', r.status + ' ' + (r.location || ''));

    // ---------- admin: request actions ----------
    const dash = await admin.get('/admin?status=all');
    const ids = [...dash.text.matchAll(/\/admin\/requests\/(\d+)/g)].map(m => m[1]);
    const rid = ids[0];
    r = await admin.get(`/admin/requests/${rid}`);
    log('request detail', r.status);
    r = await admin.post(`/admin/requests/${rid}/deliver`, { mode: 'full', file_url: 'https://example.com/x.pdf' });
    log('deliver full (no questions)', r.status + ' ' + (r.location || ''));
    r = await admin.post(`/admin/requests/${rid}/deliver`, { mode: 'partial', file_url: 'https://example.com/x.pdf', delivered_count: '1' });
    log('deliver partial', r.status + ' ' + (r.location || ''));
    r = await admin.post(`/admin/requests/${rid}/reject`, { reason: 'محتوى غير واضح' });
    log('reject', r.status + ' ' + (r.location || ''));
    r = await admin.post(`/admin/requests/${rid}/reject`, { reason: '' });
    log('reject empty reason', r.status + ' ' + (r.location || ''));

    // ---------- admin: settings ----------
    r = await admin.post('/admin/subjects', { name: 'مادة تجريبية QA' });
    log('add subject', r.status + ' ' + (r.location || ''));
    r = await admin.post('/admin/subjects', { name: '' });
    log('add subject empty', r.status + ' ' + (r.location || ''));
    r = await admin.post('/admin/subjects', { name: 'مادة تجريبية QA' });
    log('add subject duplicate', r.status + ' ' + (r.location || ''));
    r = await admin.post('/admin/settings/min-price', { min_price: '0' });
    log('min price 0', r.status + ' ' + (r.location || ''));
    r = await admin.post('/admin/settings/min-price', { min_price: 'abc' });
    log('min price abc', r.status + ' ' + (r.location || ''));

    // ---------- account / password ----------
    r = await t.post('/account/password', { current: 'nope', next: 'NewPass@2026', confirm: 'NewPass@2026' });
    log('pw wrong current', r.location);
    r = await t.post('/account/password', { current: 'Teacher@2026', next: 'short', confirm: 'short' });
    log('pw short', r.location);
    r = await t.post('/account/password', { current: 'Teacher@2026', next: 'NewPass@2026', confirm: 'Other@2026' });
    log('pw mismatch', r.location);

    // ---------- empty state: brand new teacher ----------
    r = await admin.post('/admin/teachers', { name: 'مدرس فاضي QA', username: 'qa_empty_1', password: 'Empty@2026', subject_id: '1', credits: '0' });
    log('create teacher', r.status + ' ' + (r.location || ''));
    const t2 = createClient(b);
    await t2.post('/login', { username: 'qa_empty_1', password: 'Empty@2026' });
    r = await t2.get('/teacher');
    log('empty teacher dashboard', r.status, /مفيش|لسه/.test(r.text) ? 'has empty text' : 'NO EMPTY TEXT');
    r = await t2.get('/teacher/new');
    log('empty teacher new request (no credits)', r.status, /رصيد/.test(r.text) ? 'mentions credit' : 'no credit warning');
    r = await t2.post('/teacher/requests', { source_mode: 'ready', title: 'x', ready_text: 'y', duration_min: '60', total_marks: '40' });
    log('request with 0 credits', r.status + ' ' + (r.location || ''));

    // ---------- files ----------
    r = await admin.get('/files/999999');
    log('missing file', r.status);
  } finally { await h.stop(); }
  for (const line of out) console.log(line);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
