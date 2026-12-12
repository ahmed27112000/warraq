'use strict';

/**
 * تحويل Word → PDF بمحرك LibreOffice لو متاح على السيرفر.
 * لو مش متاح (زي Render من غير LibreOffice) بيرجع null، والتسليم بيطلب
 * إن حد يرفع نسخة الـPDF مع الـWord.
 */

const { execFile } = require('child_process');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');

function sofficeBin() {
  return process.env.SOFFICE_BIN || 'soffice';
}

async function exists(bin) {
  if (!bin) return false;
  if (bin.includes('/')) {
    try { await fs.access(bin); return true; } catch { return false; }
  }
  return new Promise((resolve) => {
    execFile('which', [bin], (err) => resolve(!err));
  });
}

async function available() {
  if (process.env.PDF_CONVERT === 'off') return false;
  return exists(sofficeBin());
}

/** @returns {Promise<Buffer|null>} */
async function convertDocx(buffer) {
  const bin = sofficeBin();
  if (!(await available())) return null;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'warraq-pdf-'));
  const src = path.join(dir, 'paper.docx');
  try {
    await fs.writeFile(src, buffer);
    await new Promise((resolve, reject) => {
      execFile(bin, ['--headless', '--norestore', '--convert-to', 'pdf', '--outdir', dir, src], { timeout: 120000 }, (err) => {
        if (err) reject(err); else resolve();
      });
    });
    const out = path.join(dir, 'paper.pdf');
    return await fs.readFile(out);
  } catch {
    return null;
  } finally {
    fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { convertDocx, available };
