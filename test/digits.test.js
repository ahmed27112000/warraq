'use strict';
const assert = require('assert');
const { toDigits } = require('../src/digits');
assert.strictEqual(toDigits('س3 − 2س² 10', 'ar'), 'س٣ − ٢س² ١٠');
assert.strictEqual(toDigits('x٣ + ١٢', 'en'), 'x3 + 12');
assert.ok(!/[0-9]/.test(toDigits('2024 صفحة 5', 'ar')));
assert.ok(!/[\u0660-\u0669]/.test(toDigits('٢٠٢٤ page ٥', 'en')));
console.log('digits ok');
