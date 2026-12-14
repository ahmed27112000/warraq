'use strict';

/**
 * منصة الاختبار: Postgres حقيقي (PGlite WASM) + محاكي Supabase Storage + التطبيق نفسه
 * على بورت منفصل. نفس كود الإنتاج بالظبط، بس قاعدة وتخزين محليين.
 */

const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const { PGlite } = require('@electric-sql/pglite');
const { PGLiteSocketServer } = require('@electric-sql/pglite-socket');
const { Client } = require('pg');

const { createFakeStorage } = require('./fake-supabase');

const ROOT = path.join(__dirname, '..');
const SERVICE_KEY = 'test-service-key';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitForApp(base, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${base}/healthz`);
      if (res.ok) return;
    } catch { /* لسه بيقوم */ }
    await wait(150);
  }
  throw new Error('التطبيق مشتغلش في الوقت المتوقع');
}

async function startHarness({ demo = false, verbose = false } = {}) {
  const pgPort = await freePort();
  const storagePort = await freePort();
  const appPort = await freePort();

  const pglite = await PGlite.create();
  const pgServer = new PGLiteSocketServer({ db: pglite, port: pgPort, host: '127.0.0.1' });
  await pgServer.start();

  const schema = fs.readFileSync(path.join(ROOT, 'db', 'schema.sql'), 'utf8');
  const client = new Client({ host: '127.0.0.1', port: pgPort, user: 'postgres', database: 'postgres' });
  await client.connect();
  await client.query(schema);
  await client.end();

  const fake = createFakeStorage(SERVICE_KEY);
  const storageServer = fake.app.listen(storagePort, '127.0.0.1');
  await new Promise((resolve) => storageServer.once('listening', resolve));

  const env = {
    ...process.env,
    PORT: String(appPort),
    HOST: '127.0.0.1',
    DATABASE_URL: `postgres://postgres@127.0.0.1:${pgPort}/postgres`,
    DATABASE_SSL: 'false',
    // افتراضي 1 للاختبارات العادية؛ اختبار التزامن بيحدده أعلى عشان يبقى في اتصالات متوازية حقيقية
    PG_POOL_MAX: process.env.TEST_PG_POOL_MAX || '1',
    SUPABASE_URL: `http://127.0.0.1:${storagePort}`,
    SUPABASE_SERVICE_KEY: SERVICE_KEY,
    STORAGE_BUCKET: 'exam-files',
    NODE_ENV: 'test',
    COOKIE_SECURE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'Admin@2026',
    ADMIN_NAME: 'أحمد سمير',
    API_TOKEN: 'test-api-token',
  };

  function runScript(script, extraEnv = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(ROOT, script)], {
        env: { ...env, ...extraEnv },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code === 0) resolve(out);
        else reject(new Error(`${script} فشل (${code}):\n${out}`));
      });
    });
  }

  await runScript('scripts/create-admin.js');
  if (demo) await runScript('scripts/seed-demo.js');

  const app = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let appLog = '';
  app.stdout.on('data', (d) => { appLog += d; if (verbose) process.stdout.write(`[app] ${d}`); });
  app.stderr.on('data', (d) => { appLog += d; if (verbose) process.stderr.write(`[app!] ${d}`); });

  const base = `http://127.0.0.1:${appPort}`;
  try {
    await waitForApp(base);
  } catch (err) {
    app.kill('SIGKILL');
    throw new Error(`${err.message}\n${appLog}`);
  }

  return {
    base,
    env,
    fake,
    pglite,
    runScript,
    getAppLog: () => appLog,
    async stop() {
      app.kill('SIGTERM');
      await wait(150);
      if (!app.killed) app.kill('SIGKILL');
      await new Promise((resolve) => storageServer.close(resolve));
      await pgServer.stop();
      await pglite.close();
    },
  };
}

/* ------------------------- عميل HTTP بسيط بكوكيز ------------------------- */

function createClient(base) {
  const cookies = new Map();
  let csrf = '';

  function cookieHeader() {
    return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  function storeCookies(res) {
    const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const line of raw) {
      const [pair] = line.split(';');
      const idx = pair.indexOf('=');
      if (idx > 0) cookies.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
    }
  }

  async function request(pathname, { method = 'GET', body, headers = {} } = {}) {
    const init = { method, redirect: 'manual', headers: { ...headers } };
    if (cookies.size) init.headers.cookie = cookieHeader();
    if (body instanceof FormData) init.body = body;
    else if (body) {
      init.headers['content-type'] = 'application/x-www-form-urlencoded';
      init.body = new URLSearchParams(body).toString();
    }
    const res = await fetch(`${base}${pathname}`, init);
    storeCookies(res);
    const text = await res.text();
    const token = text.match(/name="_csrf" value="([^"]+)"/);
    if (token) csrf = token[1];
    return { status: res.status, location: res.headers.get('location'), text, headers: res.headers };
  }

  async function get(pathname) {
    return request(pathname);
  }

  async function post(pathname, body = {}) {
    return request(pathname, { method: 'POST', body: { _csrf: csrf, ...body } });
  }

  async function upload(pathname, form) {
    form.append('_csrf', csrf);
    return request(pathname, { method: 'POST', body: form });
  }

  return { request, get, post, upload, cookies, getCsrf: () => csrf };
}

module.exports = { startHarness, createClient };
