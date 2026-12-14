'use strict';

/**
 * محاكي صغير لـ Supabase Storage REST API — بيستخدم في الاختبارات بس
 * عشان التطبيق يشتغل بنفس كود التخزين الحقيقي من غير حساب Supabase.
 */

const express = require('express');

function createFakeStorage(serviceKey) {
  const objects = new Map();
  const app = express();

  app.use(express.raw({ type: () => true, limit: '60mb' }));

  function keyOf(req) {
    const bucket = req.params.bucket;
    const splat = req.params.splat;
    const rest = Array.isArray(splat) ? splat.join('/') : String(splat || '');
    return `${bucket}/${rest}`;
  }

  function authorized(req) {
    return req.get('apikey') === serviceKey
      && (req.get('authorization') || '') === `Bearer ${serviceKey}`;
  }

  // تحكم للاختبارات: نفشّل الرفع لمفتاح معيّن عشان نحاكي انهيار/فشل في نص الرفع
  let failPattern = null;
  app.post('/__fail', (req, res) => {
    // الـraw middleware فوق بياخد الجسم كـBuffer، فبنفكّه إحنا
    let body = {};
    try { body = JSON.parse(String((req.body && req.body.toString) ? req.body.toString() : '{}')); } catch { body = {}; }
    failPattern = body.pattern ? new RegExp(body.pattern) : null;
    res.json({ ok: true, pattern: failPattern ? failPattern.source : null });
  });

  app.post('/storage/v1/object/:bucket/*splat', (req, res) => {
    if (!authorized(req)) return res.status(401).json({ error: 'unauthorized' });
    const key = keyOf(req);
    if (failPattern && failPattern.test(key)) return res.status(500).json({ error: 'injected_failure', key });
    objects.set(key, { buffer: req.body || Buffer.alloc(0), mime: req.get('content-type') });
    res.status(200).json({ Key: key });
  });

  app.get('/storage/v1/object/:bucket/*splat', (req, res) => {
    if (!authorized(req)) return res.status(401).json({ error: 'unauthorized' });
    const obj = objects.get(keyOf(req));
    if (!obj) return res.status(400).json({ error: 'not_found' });
    res.setHeader('Content-Type', obj.mime || 'application/octet-stream');
    res.send(obj.buffer);
  });

  app.delete('/storage/v1/object/:bucket/*splat', (req, res) => {
    if (!authorized(req)) return res.status(401).json({ error: 'unauthorized' });
    objects.delete(keyOf(req));
    res.status(200).json({ message: 'deleted' });
  });

  app.get('/_objects', (req, res) => {
    res.json({ count: objects.size, keys: [...objects.keys()] });
  });

  return { app, objects };
}

module.exports = { createFakeStorage };
