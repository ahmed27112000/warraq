const fs = require('node:fs');
process.env.DATABASE_URL = fs.readFileSync('/tmp/newdb.txt', 'utf8').trim();
process.env.DATABASE_SSL = 'true';
const db = require('./src/db');
const auth = require('./src/auth');
(async () => {
  const sub = await db.one('select id, name from subjects order by id limit 1');
  const old = await db.one("select id from users where lower(username) = 'qa_review'");
  if (old) { await db.q('delete from users where id = $1', [old.id]); }
  const row = await db.one(
    "insert into users (username, name, role, password_hash, credits, subject_id, is_active) values ($1,$2,'teacher',$3,40,$4,true) returning id, credits",
    ['qa_review', 'QA مراجعة', auth.hashPassword('Review@2026'), sub.id]
  );
  const counts = await db.q("select (select count(*) from users) u, (select count(*) from requests) r");
  console.log(JSON.stringify({ teacher: row, subject: sub.name, counts: counts[0] }));
  await db.close();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
