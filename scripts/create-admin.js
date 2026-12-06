'use strict';

/**
 * إنشاء (أو تحديث) حساب الأدمن الأول.
 *
 * الاستخدام:
 *   ADMIN_USERNAME=admin ADMIN_PASSWORD='كلمة-سر-قوية' ADMIN_NAME='أحمد سمير' npm run create-admin
 *
 * أو من غير متغيرات بيئة:  node scripts/create-admin.js admin 'كلمة-سر-قوية' 'أحمد سمير'
 */

const db = require('../src/db');
const auth = require('../src/auth');

async function main() {
  const [, , argUser, argPass, argName] = process.argv;
  const username = (argUser || process.env.ADMIN_USERNAME || 'admin').trim();
  const password = argPass || process.env.ADMIN_PASSWORD || '';
  const name = (argName || process.env.ADMIN_NAME || 'أحمد سمير').trim();

  if (!password || password.length < 8) {
    console.error('\n[خطأ] كلمة سر الأدمن لازم تكون 8 حروف على الأقل.');
    console.error('مثال: ADMIN_PASSWORD="MyStrongPass123" npm run create-admin\n');
    process.exitCode = 1;
    await db.close();
    return;
  }

  const hash = auth.hashPassword(password);
  const existing = await db.one('select id from users where lower(username) = lower($1)', [username]);

  if (existing) {
    await db.q(
      "update users set password_hash = $1, name = $2, role = 'admin', is_active = true where id = $3",
      [hash, name, existing.id]
    );
    console.log(`تم تحديث حساب الأدمن: ${username} (id ${existing.id})`);
  } else {
    const row = await db.one(
      "insert into users (role, name, username, password_hash) values ('admin', $1, $2, $3) returning id",
      [name, username, hash]
    );
    console.log(`تم إنشاء حساب الأدمن: ${username} (id ${row.id})`);
  }

  await db.close();
}

main().catch(async (err) => {
  console.error('[خطأ]', err.message);
  process.exitCode = 1;
  try { await db.close(); } catch { /* ignore */ }
});
