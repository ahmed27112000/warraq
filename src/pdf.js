'use strict';

/**
 * مولّد PDF بسيط جدًا (صفحة واحدة، نص لاتيني) — بيستخدم في بيانات العرض والاختبارات
 * عشان المشروع يفضل من غير أي اعتماديات زيادة.
 */

function escPdf(text) {
  return String(text).replace(/([\\()])/g, '\\$1');
}

function makePdf(lines, { title = 'ورّاق' } = {}) {
  const list = Array.isArray(lines) ? lines : [lines];
  let y = 780;
  const ops = ['BT', '/F2 14 Tf', `60 ${y} Td`, `(${escPdf(title)}) Tj`, 'ET'];
  y -= 34;
  for (const line of list) {
    ops.push('BT', '/F1 12 Tf', `60 ${y} Td`, `(${escPdf(line)}) Tj`, 'ET');
    y -= 22;
  }
  const content = ops.join('\n');

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefPos = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

module.exports = { makePdf };
