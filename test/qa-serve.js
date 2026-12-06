'use strict';
const fs = require('node:fs');
const { startHarness } = require('./harness');
(async () => {
  const h = await startHarness({ demo: true, verbose: false });
  fs.mkdirSync('/tmp/qa', { recursive: true });
  fs.writeFileSync('/tmp/qa/env.json', JSON.stringify({ base: h.base }, null, 2));
  console.log('READY', h.base);
  process.on('SIGTERM', async () => { try { await h.stop(); } catch (e) {} process.exit(0); });
  setInterval(() => {}, 1 << 30);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
