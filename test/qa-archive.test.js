'use strict';
const { startHarness, createClient } = require('./harness');
(async () => {
  const h = await startHarness({ demo: true });
  const base = h.base;
  const out = [];
  try {
    const admin = createClient(base);
    await admin.post('/login', { username: 'admin', password: 'Admin@2026' });
    const list = await admin.get('/admin/teachers');
    out.push(['list status', list.status]);
    out.push(['has archive btn', /\/archive/.test(list.text)]);
    out.push(['has filter tabs', /show=archived/.test(list.text)]);
    const tid = (list.text.match(/\/admin\/teachers\/(\d+)/) || [])[1];
    // teacher session before archiving
    const t = createClient(base);
    await t.post('/login', { username: 'qa_demo', password: 'Teacher@2026' });
    out.push(['teacher before', (await t.get('/teacher')).status]);
    const ar = await admin.post(`/admin/teachers/${tid}/archive`, {});
    out.push(['archive redirect', ar.location]);
    const list2 = await admin.get('/admin/teachers');
    out.push(['active list hides', !new RegExp(`/admin/teachers/${tid}"`).test(list2.text)]);
    const arch = await admin.get('/admin/teachers?show=archived');
    out.push(['archived list shows', new RegExp(`/admin/teachers/${tid}"`).test(arch.text)]);
    out.push(['archived empty msg?', /مفيش مدرسين مؤرشفين/.test(arch.text)]);
    const t2 = createClient(base);
    const lg = await t2.post('/login', { username: 'qa_demo', password: 'Teacher@2026' });
    out.push(['archived login redirect', lg.location]);
    out.push(['old session killed', (await t.get('/teacher')).status + ' -> ' + (await t.get('/teacher')).location]);
    const rs = await admin.post(`/admin/teachers/${tid}/restore`, {});
    out.push(['restore redirect', rs.location]);
    const t3 = createClient(base);
    const lg2 = await t3.post('/login', { username: 'qa_demo', password: 'Teacher@2026' });
    out.push(['login after restore', lg2.location]);
    out.push(['teacher page after', (await t3.get('/teacher')).status]);
    const det = await admin.get(`/admin/teachers/${tid}`);
    out.push(['detail 200', det.status, /أرشفة الحساب/.test(det.text)]);
  } finally { await h.stop(); }
  for (const r of out) console.log(r.join(' | '));
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
