const fs = require('node:fs');
process.env.DATABASE_URL = fs.readFileSync('/tmp/newdb.txt', 'utf8').trim();
process.env.DATABASE_SSL = 'true';
const db = require('./src/db');
const auth = require('./src/auth');
(async () => {
  const old = await db.one("select id from users where lower(username) = 'qa_admin'");
  if (old) await db.q('delete from users where id = $1', [old.id]);
  const row = await db.one(
    "insert into users (username, name, role, password_hash, credits, is_active) values ($1,$2,'admin',$3,0,true) returning id",
    ['qa_admin', 'QA أدمن', auth.hashPassword('Review@2026')]
  );
  console.log(JSON.stringify(row));
  await db.close();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
