const fs = require('node:fs');
process.env.DATABASE_URL = fs.readFileSync('/tmp/newdb.txt', 'utf8').trim();
process.env.DATABASE_SSL = 'true';
const db = require('./src/db');
(async () => {
  await db.q('alter table public.requests add column if not exists lesson_text text');
  const r = await db.q("select column_name from information_schema.columns where table_name='requests' and column_name in ('ready_text','lesson_text','source_mode') order by column_name");
  console.log(JSON.stringify(r));
  await db.close();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
