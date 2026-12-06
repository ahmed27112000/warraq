'use strict';

/**
 * إعادة تعيين البيانات.
 *   npm run reset         → قاعدة جديدة + حساب أدمن + مدرس واحد برصيد 50
 *   npm run demo          → قاعدة جديدة + بيانات عرض كاملة
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const UPLOAD_DIR = process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(ROOT, 'uploads');

const demo = process.argv.includes('--demo');
process.env.SEED_MODE = demo ? 'demo' : 'minimal';

for (const file of ['app.db', 'app.db-wal', 'app.db-shm']) {
  try { fs.unlinkSync(path.join(DATA_DIR, file)); } catch { /* مش موجود */ }
}

if (fs.existsSync(UPLOAD_DIR)) {
  for (const name of fs.readdirSync(UPLOAD_DIR)) {
    if (name === '.gitkeep') continue;
    try { fs.unlinkSync(path.join(UPLOAD_DIR, name)); } catch { /* ignore */ }
  }
}

const { seedIfEmpty } = require('../src/seed');
seedIfEmpty();

console.log(demo ? 'تم تجهيز بيانات العرض.' : 'تم تجهيز قاعدة بيانات جديدة.');
console.log('الأدمن:', process.env.ADMIN_USERNAME || 'admin', '/', process.env.ADMIN_PASSWORD || 'Admin@2026');
