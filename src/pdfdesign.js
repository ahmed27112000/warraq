'use strict';

/**
 * مولّد PDF لقالب الديزاين المخصص — بيرسم نفس أرقام القالب (مليمتر) اللي الـDOCX بيستخدمها،
 * فالاتنين بيطلعوا من نفس المصدر: نفس الهيدر، نفس بلوك العنوان، نفس صناديق البيانات،
 * نفس رؤوس الأقسام، نفس شبكة الاختيارات، ونفس صندوق سطور الإجابة.
 *
 * مفيش LibreOffice على السيرفر، فده مولّد أصلي بـpdfkit.
 */

const path = require('node:path');
const fs = require('node:fs');
const PDFDocument = require('pdfkit');
const { kindOf: sectionKindOf, sectionKey, sectionTitle, cleanText } = require('./sections');
const { toDigits } = require('./digits');
const STYLE = require('./paper-style');
const BS = require('./branded-style');

const FONT_DIR = path.join(__dirname, '..', 'public', 'assets', 'fonts');
const MM = 72 / 25.4;

function shape(text, rtl = true) {
  const src = String(text == null ? '' : text);
  if (!rtl) return src;
  if (!/[\u0600-\u06FF]/.test(src)) return src;
  return src.replace(/[0-9\u0660-\u0669][0-9\u0660-\u0669.%+\-]*/g, (m) => m.split('').reverse().join(''));
}

const CORNER = 0.10;
const radiusOf = (w, h) => Math.min(w, h) * CORNER;

const hex = (c, fallback = '#000000') => {
  const s = String(c || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s : fallback;
};

class DesignPdf {
  constructor(doc, { brand }) {
    this.doc = doc;
    this.brand = brand || {};
    this.design = this.brand.design;
    this.isRtl = String(this.brand.lang || 'ar').toLowerCase() !== 'en';
    this.page = { w: doc.page.width, h: doc.page.height };
    this.margin = 12 * MM;
    this.footerH = 14 * MM;
    // هامش أمان: الورد بيرندر أطول شوية من الـPDF — من غيره الخطة بتطلع متفائلة
    // والورد بيزيد صفحة (اتأكدنا: ١٠ أسئلة طلعت PDF ٢ وورد ٣)
    this.safetyH = 16 * MM;
    this.y = 0;
    this.currentSection = null;
    this.density = 1; // معامل إيقاع المسافات الداخلية (بيتصغّر لو الورقة زادت صفحة)
  }

  color(key) { return hex(this.design.colors[key], '#000000'); }

  // النص المخلوط (عربي + لاتيني) بيتقسم لقطع وكل قطعة بتترسم باتجاهها
  mixedSegments(str) {
    const parts = String(str == null ? '' : str).match(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]+|[^\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]+/g);
    return parts || [];
  }

  hasBoth(str) {
    const s = String(str == null ? '' : str);
    return /[\u0600-\u06FF]/.test(s) && /[A-Za-z]/.test(s);
  }

  textMixed(str, x, y, { size = 10, bold = false, color = '#000000', width = 0, align = 'right' } = {}) {
    const { doc } = this;
    const segs = this.mixedSegments(str).map((t) => t.trim()).filter(Boolean);
    doc.font(bold ? 'arB' : 'ar').fontSize(size).fillColor(color);
    const gap = segs.length > 1 ? doc.widthOfString(' ') : 0;
    const widths = segs.map((t) => doc.widthOfString(t));
    const total = widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, segs.length - 1);
    // الترتيب البصري: لو الاتجاه RTL بنبلّد القطع، ولو LTR بنسيبها زي ما هي
    // القطع بترتيبها المنطقي في سطر LTR، وبالعكس في سطر RTL محاذي لليمين
    const order = this.isRtl ? segs.map((t, i) => i).reverse() : segs.map((t, i) => i);
    let cx = align === 'right' ? x + width - total : (align === 'center' ? x + (width - total) / 2 : x);
    order.forEach((i) => {
      doc.text(segs[i], cx, y, { lineBreak: false, features: [] });
      cx += widths[i] + gap;
    });
    return total;
  }

  text(str, x, y, { size = 10, bold = false, color = '#000000', width = 0, align = 'right', lineBreak = true, digits = false } = {}) {
    // لو النص فيه عربي + لاتيني وبيدخل في سطر واحد: بنرسمه قطعة قطعة عشان اللاتيني ميتعكسش
    if (lineBreak && this.hasBoth(str) && width > 0) {
      const { doc } = this;
      doc.font(bold ? 'arB' : 'ar').fontSize(size);
      const flat = String(str).replace(/\s+/g, ' ').trim();
      if (doc.widthOfString(flat) <= width) {
        this.textMixed(flat, x, y, { size, bold, color, width, align });
        return doc.heightOfString(flat, { width, lineGap: 0 });
      }
    }
    const { doc } = this;
    doc.font(digits ? 'digits' : (bold ? 'arB' : 'ar')).fontSize(size).fillColor(color);
    doc.text(shape(str, this.isRtl), x, y, { width, align, lineGap: 0, features: [], lineBreak });
    return doc.heightOfString(shape(str, this.isRtl), { width, lineGap: 0 });
  }

  height(str, width, size, bold = false) {
    const { doc } = this;
    doc.font(bold ? 'arB' : 'ar').fontSize(size);
    return doc.heightOfString(shape(str, this.isRtl), { width, lineGap: 0 });
  }

  width(str, size, bold = false, digits = false) {
    const { doc } = this;
    doc.font(digits ? 'digits' : (bold ? 'arB' : 'ar')).fontSize(size);
    return doc.widthOfString(shape(str, this.isRtl));
  }

  header() {
    const { doc } = this;
    const H = this.design.header;
    const h = H.heightMm * MM;
    const stripe = H.stripeMm * MM;
    doc.rect(0, 0, this.page.w, h).fill(this.color('primary'));
    doc.rect(0, h, this.page.w, stripe).fill(this.color('gold'));

    const badge = H.badgeMm * MM;
    const bx = this.page.w - this.margin - badge;
    const by = (h - badge) / 2;
    doc.circle(bx + badge / 2, by + badge / 2, badge / 2).fill(hex(H.badgeColor, this.color('gold')));
    // حرف الدايرة: في الإنجليزي أول حرف لاتيني من اسم المدرسة، وفي العربي الحرف المحفوظ في القالب
    const nm = String(this.brand.name || '').trim();
    const latinFirst = (nm.match(/[A-Za-z]/) || [''])[0];
    const letter = String(this.isRtl ? (H.badgeText || nm.charAt(0) || '') : (latinFirst || nm.charAt(0) || ''));
    if (letter) {
      const size = badge * 0.5;
      doc.font('arB').fontSize(size).fillColor('#FFFFFF');
      const w = doc.widthOfString(letter);
      doc.text(letter, bx + (badge - w) / 2, by + badge / 2 - size * 0.62, { lineBreak: false });
    }

    const textW = this.page.w - this.margin * 2 - badge - 6 * MM;
    const name = this.brand.name || '';
    const sub = BS.designHeaderSub(this.brand);
    const nameH = this.height(name, textW, H.namePt, true);
    const blockH = nameH + (sub ? H.subPt * 1.5 : 0);
    let ty = (h - blockH) / 2;
    this.text(name, this.margin, ty, { size: H.namePt, bold: true, color: '#FFFFFF', width: textW, align: 'left' });
    ty += nameH + 1;
    if (sub) this.text(sub, this.margin, ty, { size: H.subPt, color: '#D9E8E5', width: textW, align: 'left' });
    this.y = h + stripe;
  }

  /** هيدر مصغّر سطر واحد للصفحات بعد الأولى — الديزاين معمول لصفحة واحدة */
  miniHeader() {
    const { doc } = this;
    const H = this.design.header;
    const h = Math.max(8 * MM, H.heightMm * MM * 0.42);
    const stripe = Math.max(1.2 * MM, H.stripeMm * MM * 0.6);
    doc.rect(0, 0, this.page.w, h).fill(this.color('primary'));
    doc.rect(0, h, this.page.w, stripe).fill(this.color('gold'));
    const name = String(this.brand.name || '');
    const sub = [this.brand.subject, this.brand.tagline].filter(Boolean).join(' — ');
    const size = Math.max(8, H.namePt * 0.62);
    const line = [name, sub].filter(Boolean).join(this.isRtl ? '  |  ' : '  |  ');
    const w = this.page.w - this.margin * 2;
    const lh = this.height(line, w, size, true);
    this.text(line, this.margin, (h - lh) / 2, { size, bold: true, color: '#FFFFFF', width: w, align: 'left' });
    this.y = h + stripe;
  }

  titleBlock(request) {
    const { doc } = this;
    const T = this.design.title;
    const x = this.margin;
    const w = this.page.w - this.margin * 2;
    const pad = T.paddingMm * MM;
    const title = (request && request.title) || (this.isRtl ? 'امتحان' : 'Exam');
    const sub = (request && (request.subtitle || request.note)) || '';
    const titleH = this.height(title, w - pad * 2, T.sizePt, true);
    const subH = sub ? this.height(sub, w - pad * 2, T.subPt) : 0;
    const boxH = titleH + subH + (sub ? 2 : 0) + pad * 2;
    if (T.box) {
      doc.lineWidth(T.borderMm * MM).strokeColor(this.color('accent')).roundedRect(x, this.y, w, boxH, radiusOf(w, boxH)).stroke();
    }
    let ty = this.y + pad;
    this.text(title, x + pad, ty, { size: T.sizePt, bold: true, color: this.color('accent'), width: w - pad * 2, align: 'center' });
    ty += titleH + 2;
    if (sub) this.text(sub, x + pad, ty, { size: T.subPt, color: this.color('muted'), width: w - pad * 2, align: 'center' });
    this.y += boxH + 4.2 * MM;
  }

  dg(v) { return toDigits(v, this.isRtl ? 'ar' : 'en'); }

  infoRow() {
    const { doc } = this;
    const I = this.design.info;
    const x = this.margin;
    const w = this.page.w - this.margin * 2;
    const gap = I.gapMm * MM;
    const cw = (w - gap * 2) / 3;
    const h = I.heightMm * MM;
    const labels = this.isRtl
      ? [['الاسم:', null], ['الفصل:', null], ['الدرجة:', this.brand.marks ? this.dg(this.brand.marks) : null]]
      : [['Name:', null], ['Class:', null], ['Marks:', this.brand.marks ? this.dg(this.brand.marks) : null]];
    const y = this.y;
    labels.forEach((item, i) => {
      const cx = this.isRtl ? x + w - cw * (i + 1) - gap * i : x + cw * i + gap * i;
      doc.lineWidth(0.35 * MM).roundedRect(cx, y, cw, h, radiusOf(cw, h)).fillAndStroke(hex(I.fill), hex(I.border));
      const size = I.sizePt;
      const labelW = this.width(item[0], size, true);
      this.text(item[0], cx + 3 * MM, y + (h - size * 1.25) / 2, { size, bold: true, color: this.color('ink'), width: cw - 6 * MM, align: this.isRtl ? 'right' : 'left' });
      const value = item[1] || '..................';
      this.text(value, cx + 3 * MM + (this.isRtl ? 0 : labelW), y + (h - size * 1.25) / 2, { size, color: this.color('muted'), width: cw - 6 * MM - (this.isRtl ? 0 : labelW), align: this.isRtl ? 'left' : 'right' });
    });
    this.y = y + h + 3 * MM;
  }

  sectionHead(index, kind, color, typeName) {
    const { doc } = this;
    const S = this.design.section;
    const d = S.circleMm * MM;
    const x = this.margin;
    const w = this.page.w - this.margin * 2;
    const y = this.y;
    const cx = this.isRtl ? x + w - d / 2 : x + d / 2;
    doc.circle(cx, y + d / 2, d / 2).fill(color);
    const size = S.sizePt;
    const num = this.dg(index + 1);
    const numSize = size * 1.5;
    doc.font('digits').fontSize(numSize).fillColor('#FFFFFF');
    const nw = doc.widthOfString(num);
    const nh = doc.heightOfString(num);
    doc.text(num, cx - nw / 2, y + (d - nh) / 2, { lineBreak: false });

    const text = typeName || sectionTitle(kind, index, typeName, this.isRtl);
    const textW = w * 0.62;
    // العنوان ملزوق جنب الدايرة: في RTL طرفه اليمين عند شمال الدايرة، وفي LTR طرفه الشمال عند يمينها
    const tx = this.isRtl ? (x + w - d - 4 * MM - textW) : (x + d + 6 * MM);
    const th = this.height(text, textW, size, true);
    this.text(text, tx, y + (d - th) / 2, { size, bold: true, color: this.color('primary'), width: textW, align: this.isRtl ? 'right' : 'left' });
    if (S.underline) {
      const lineW = Math.min(textW, this.width(text, size, true) + 3 * MM);
      const lx = this.isRtl ? tx + textW - lineW : tx;
      doc.moveTo(lx, y + d - 1).lineTo(lx + lineW, y + d - 1).lineWidth(0.5 * MM).strokeColor(this.color('gold')).stroke();
    }
    this.y = y + d + 0.8 * MM;
  }

  questionBlock(q, number, kind, color) {
    const { doc } = this;
    const Q = this.design.question;
    const x = this.margin;
    const w = this.page.w - this.margin * 2;
    const size = Q.sizePt;
    const closeParen = this.isRtl ? '\u0028' : ')'; // في RTL القوس بيتعكس في الرسم، فبنكتب المقابل
    const prefix = kind === 'truefalse' ? '' : `${this.dg(number)}${closeParen} `;
    const prefixW = prefix ? this.width(prefix, size * 1.25, true, true) : 0;
    const text = cleanText(q.text);
    const h = this.height(text, w - prefixW, size, false);
    if (prefix) {
      const pSize = size * 1.25; // الأرقام الهندية في Cairo بترسم أصغر من النص
      this.text(prefix, this.isRtl ? x + w - this.width(prefix, pSize, true, true) : x, this.y - size * 0.22, { size: pSize, bold: true, color: this.color('primary'), width: this.width(prefix, pSize, true, true), align: this.isRtl ? 'right' : 'left', lineBreak: false, digits: true });
    }
    const tx = this.isRtl ? x : x + prefixW;
    this.text(text, tx, this.y, { size, bold: false, color: this.color('ink'), width: w - prefixW, align: this.isRtl ? 'right' : 'left' });
    this.y += h + 0.9 * MM * this.density;
    if (kind === 'truefalse') {
      // المربع ملزوق في آخر كلمة من السؤال مش في الطرف التاني من الورقة
      // مربع ( ) ملزوق في آخر كلمة من السؤال: بنرسمه مستطيل مرسوم بدل نص الأقواس
      const boxW = 9 * MM;
      const boxH = 5 * MM;
      const tw = Math.min(w - 4 * MM, this.width(text, size, false));
      const boxX = this.isRtl ? (x + w - tw - boxW - 1.5 * MM) : (x + tw + 1.5 * MM);
      const boxY = this.y - h - 0.9 * MM + 0.4 * MM;
      doc.lineWidth(0.35 * MM).strokeColor(this.color('ink')).roundedRect(boxX, boxY, boxW, boxH, 0.8 * MM).stroke();
    }
  }

  optionsBlock(options, { letters, color, mark = null }) {
    const { doc } = this;
    const O = this.design.options;
    const cols = O.columns;
    const x = this.margin;
    const w = this.page.w - this.margin * 2;
    const gap = O.gapMm * MM;
    const cw = (w - gap * (cols - 1)) / cols;
    const size = O.sizePt;
    for (let i = 0; i < options.length; i += cols) {
      let rowH = O.heightMm * MM;
      const slice = options.slice(i, i + cols);
      const wrapped = slice.map((opt, j) => {
        const idx = i + j;
        const letter = String(letters[idx] || idx + 1);
        const letterW = this.width(letter, size, false);
        return { idx, opt, letter, letterW, th: this.height(opt, cw - 6 * MM - letterW, size, mark !== null && Number(mark) === idx) };
      });
      rowH = Math.max(O.heightMm * 0.62 * MM, ...wrapped.map((r) => r.th + 1.8 * MM));
      wrapped.forEach((r, j) => {
        const cx = this.isRtl ? x + w - cw * (j + 1) - gap * j : x + cw * j + gap * j;
        const y = this.y;
        doc.lineWidth(O.borderMm * MM).strokeColor(this.color('border')).roundedRect(cx, y, cw, rowH, radiusOf(cw, rowH)).stroke();
        const isCorrect = mark !== null && Number(mark) === r.idx;
        const ink = isCorrect ? color : this.color('ink');
        // الحرف في أقصى شمال الصندوق بلون ذهبي عادي، والنص على اليمين
        this.text(r.letter, cx + 2.2 * MM, y + 2 * MM, { size, bold: false, color: this.color('gold'), width: cw - 4.4 * MM, align: 'left' });
        const textX = this.isRtl ? cx + 2.2 * MM : cx + 2.2 * MM + r.letterW + 1.2 * MM;
        const textW = this.isRtl ? cw - 4.4 * MM : cw - 4.4 * MM - r.letterW - 1.2 * MM;
        this.text(r.opt, textX, y + 2 * MM, { size, bold: isCorrect, color: ink, width: textW, align: this.isRtl ? 'right' : 'left' });
      });
      this.y += rowH + 1.4 * MM * this.density;
    }
    this.y += 1.4 * MM * this.density;
  }

  answerBox(count) {
    const { doc } = this;
    const A = this.design.answers;
    const x = this.margin;
    const w = this.page.w - this.margin * 2;
    const lineGap = 4.2 * MM;
    const h = count * lineGap + 3.0 * MM;
    doc.lineWidth(A.borderMm * MM).strokeColor(this.color('border')).roundedRect(x, this.y, w, h, radiusOf(w, h)).stroke();
    for (let i = 0; i < count; i += 1) {
      const ly = this.y + 4 * MM + i * lineGap;
      doc.moveTo(x + 3 * MM, ly).lineTo(x + w - 3 * MM, ly)
        .lineWidth(0.3).dash(1, { space: 2 }).strokeColor('#9AA6B2').stroke().undash();
    }
    this.y += h + 2 * MM;
  }

  newPage() {
    this.pageNo = (this.pageNo || 1) + 1;
    const { doc } = this;
    doc.addPage();
    // بعد الصفحة الأولى: هيدر مصغّر سطر واحد، ومن غير تكرار بلوك العنوان
    this.miniHeader();
  }

  ensure(h) {
    if (this.y + h > this.page.h - this.footerH - this.safetyH) this.newPage();
  }

  footer(pageNo, totalPages) {
    const { doc } = this;
    const F = this.design.footer;
    const y = this.page.h - 10 * MM;
    doc.moveTo(this.margin, y).lineTo(this.page.w - this.margin, y).lineWidth(0.3 * MM).strokeColor(this.color('border')).stroke();
    const size = F.sizePt;
    this.text(this.brand.name || '', this.margin, y + 2 * MM, { size, color: this.color('muted'), width: (this.page.w - this.margin * 2) / 2, align: 'left' });
    if (F.pageNumbers) {
      const label = this.isRtl ? `صفحة ${this.dg(pageNo)} من ${this.dg(totalPages)}` : `Page ${pageNo} of ${totalPages}`;
      this.text(label, this.page.w / 2, y + 2 * MM, { size, color: this.color('muted'), width: (this.page.w - this.margin * 2) / 2, align: 'right' });
    }
  }
}

function makeDesignDoc() {
  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: true, bufferPages: true });
  doc.registerFont('ar', path.join(FONT_DIR, 'Cairo-Regular.ttf'));
  doc.registerFont('arB', path.join(FONT_DIR, 'Cairo-Bold.ttf'));
  // خط الأرقام: Plex بيرسم ٥ بذيل واضح، وCairo بيرسمها دايرة مقفولة زي ٠
  doc.registerFont('digits', path.join(FONT_DIR, 'IBMPlexSansArabic-Bold.ttf'));
  return doc;
}

// أسئلة «أكمل» بيكتب الطالب على النقط اللي جوه نص السؤال، فمش محتاجة صندوق سطور
function isFillBlank(q) {
  const kind = String((q && (q.type || q.kind)) || '');
  if (/truefalse|true_false|tf/i.test(kind)) return true;
  const t = String((q && q.text) || '');
  if (/\.{3,}|\u2026|\u066B{3,}/.test(t)) return true;
  const name = String((q && (q.type_name || q.typeName)) || '');
  return /أكمل|اكمل|fill/i.test(name);
}

function paintDesignSheet(doc, { request, brand, questions, withAnswers, isRtl, extraGap, baseGap, density, gaps, forceBreak }) {
  const sectionGap = baseGap == null ? 0 : baseGap;
  const r = new DesignPdf(doc, { brand });
  if (density) r.density = density;
  r.request = request;
  r.header();
  if (extraGap) r.y += extraGap; // جزء من الفراغ الزايد فوق (بحد معقول) بدل ما كله يروح بين الأقسام
  r.titleBlock(request);
  r.infoRow();

  const letters = brand.letters || (isRtl ? ['أ', 'ب', 'ج', 'د', 'هـ', 'و'] : ['A', 'B', 'C', 'D', 'E', 'F']);
  const palette = (brand.design.colors.sections && brand.design.colors.sections.length)
    ? brand.design.colors.sections
    : [brand.design.colors.primary];

  // توزيع الفراغ المتبقي في كل صفحة على المسافات بين الأسئلة (مسافات متساوية ومفيش فراغ كبير في الآخر)
  let pageIdx = 0;
  let itemsOnPage = 0;
  const pageStats = [];
  const plan = [];      // رقم الصفحة اللي بيقع فيها كل سؤال (بالترتيب) — خطة واحدة للـPDF والـDOCX
  let qGlobal = 0;
  const pageLimit = () => r.page.h - r.footerH - r.safetyH;

  const groups = [];
  questions.forEach((q) => {
    const key = sectionKey(q);
    const kind = sectionKindOf(q);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(q);
    else groups.push({ key, kind, typeName: String(q.type_name || '').trim(), items: [q] });
  });

  groups.forEach((group, gi) => {
    const color = palette[gi % palette.length];
    // المسافة الزايدة بتتوزع بين الأقسام (مش أول قسم) عشان الورقة تتفرش على طول الصفحة
    if (gi > 0) r.y += sectionGap + extraGap;
    const yHeadBefore = r.y;
    // العنوان لازم ينزل مع أول سؤال — مش يقع لوحده آخر الصفحة
    const firstH = group.items.length
      ? Math.min(40 * MM, r.height(group.items[0].text || '', r.page.w - r.margin * 2 - 8 * MM, r.design.question.sizePt, false) + 14 * MM)
      : 0;
    r.ensure(20 * MM + firstH);
    if (r.y < yHeadBefore) { // كسر صفحة عند بداية القسم
      pageStats[pageIdx] = { items: itemsOnPage, free: pageLimit() - yHeadBefore };
      pageIdx += 1;
      itemsOnPage = 0;
    }
    r.sectionHead(gi, group.kind, color, group.typeName);
    r.currentSection = { gi, kind: group.kind, color, typeName: group.typeName };
    group.items.forEach((q, qi) => {
      const textH = r.height(q.text || '', r.page.w - r.margin * 2 - 8 * MM, r.design.question.sizePt, false);
      // التقدير محسوب من نفس معادلات الرسم الحقيقية (questionBlock/optionsBlock/answerBox)
      // عشان مايكسرش الصفحة بدري ويسيب فراغ في آخر الصفحة
      const O = r.design.options;
      const den = r.density || 1; // نفس معامل تصغير المسافات المستخدم في الرسم
      let blockH = textH + 0.9 * MM * den;
      if (group.kind === 'options') {
        const cols = O.columns;
        const rows = Math.ceil((q.options || []).length / cols);
        const colW = (r.page.w - r.margin * 2 - O.gapMm * MM * (cols - 1)) / cols;
        const longest = (q.options || []).reduce((a, b) => (String(b).length > String(a).length ? b : a), '');
        const optH = Math.max(O.heightMm * 0.62 * MM, r.height(String(longest), colW - 6 * MM, O.sizePt, false) + 1.8 * MM);
        blockH += rows * (optH + 1.4 * MM * den) + 2.4 * MM * den;
      } else if (group.kind === 'text') {
        blockH += withAnswers ? 9 * MM : (r.design.answers.lines * 4.2 * MM + 5.0 * MM);
      }
      blockH += 1.0 * MM * den;
      if (gaps && gaps[pageIdx] && itemsOnPage > 0) r.y += gaps[pageIdx];
      // فصل مفروض (توازن الصفحات): السؤال ده يبدأ صفحة جديدة
      if (forceBreak && forceBreak.has(qGlobal) && itemsOnPage > 0) {
        pageStats[pageIdx] = { items: itemsOnPage, free: pageLimit() - r.y };
        pageIdx += 1;
        itemsOnPage = 0;
        r.newPage();
      }
      const yBefore = r.y;
      r.ensure(blockH);
      const yAfterEnsure = r.y;
      const brokeBefore = yAfterEnsure < yBefore;
      if (brokeBefore) {
        pageStats[pageIdx] = { items: itemsOnPage, free: pageLimit() - yBefore };
        pageIdx += 1;
        itemsOnPage = 0;
      }
      itemsOnPage += 1;
      plan[qGlobal] = pageIdx;
      qGlobal += 1;
      r.questionBlock(q, qGlobal, group.kind, color); // ترقيم متصل على مستوى الورقة
      if (group.kind === 'options') r.optionsBlock(q.options || [], { letters, color, mark: withAnswers ? q.correct_index : null });
      else if (group.kind === 'text') {
        if (withAnswers) {
          const ans = String(q.model_answer || '');
          const size = STYLE.OPTION_PT;
          const h = r.height(`✓ ${ans}`, r.page.w - r.margin * 2, size);
          r.text(`✓ ${ans}`, r.margin, r.y, { size, color, width: r.page.w - r.margin * 2, align: isRtl ? 'right' : 'left' });
          r.y += h + 4 * MM;
        } else if (!isFillBlank(q)) {
          r.answerBox(r.design.answers.lines);
        }
      }
      r.y += 1.0 * MM;
      // لو الرسم نفسه كسر صفحة (PDFKit بيكسر تلقائي)، بنسجّل الفراغ اللي كان فاضل
      if (r.y < yAfterEnsure) {
        pageStats[pageIdx] = { items: itemsOnPage, free: pageLimit() - yAfterEnsure };
        pageIdx += 1;
        itemsOnPage = 0;
      }
    });
  });

  pageStats[pageIdx] = { items: itemsOnPage, free: pageLimit() - r.y };
  return { r, sections: groups.length, pageStats, plan };
}

/** يقيس الورقة من غير ما يرجّع ملف: عدد الصفحات والمساحة الفاضية في آخر صفحة (مم). */
function measureDesignSheet({ request = {}, brand = {}, questions = [], withAnswers = false, baseGap, density = 1 } = {}) {
  const isRtl = String(brand.lang || 'ar').toLowerCase() !== 'en';
  if (!brand.marks && request && request.total_marks != null && request.total_marks !== '') {
    brand = { ...brand, marks: request.total_marks };
  }
  const doc = makeDesignDoc();
  doc.on('data', () => {});
  const probe = paintDesignSheet(doc, { request, brand, questions, withAnswers, isRtl, extraGap: 0, baseGap, density });
  const pages = doc.bufferedPageRange().count;
  const freeMm = ((probe.r.page.h - probe.r.footerH) - probe.r.y) / MM;
  doc.end();
  return { pages, freeMm, sections: probe.sections, plan: probe.plan || [] };
}

async function renderDesignPdf({ request = {}, brand = {}, questions = [], withAnswers = false, forcedPlan = null } = {}) {
  const isRtl = String(brand.lang || 'ar').toLowerCase() !== 'en';
  // نفس مصدر الدرجة اللي الـDOCX بياخده (الطلب) — عشان الرقم يظهر في الاتنين
  if (!brand.marks && request && request.total_marks != null && request.total_marks !== '') {
    brand = { ...brand, marks: request.total_marks };
  }

  const opts = { request, brand, questions, withAnswers, isRtl };

  // قياس أول: نرسم نسخة مؤقتة عشان نعرف المساحة الفاضية الحقيقية قبل التوزيع
  // المسافة بين الأقسام بتتوزّع من المساحة الفاضية نفسها (متساوية) وبسقف ٨مم، فمستحيل تزوّد صفحة
  const baseGap = 0;
  // بنصغّر إيقاع المسافات الداخلية لو المحتوى مش داخل في صفحة واحدة (١ ← ٠.٦)
  let density = 1;
  let probe = null;
  let probePages = 1;
  for (const d of [1, 0.85, 0.7, 0.6]) {
    const pd = makeDesignDoc();
    pd.on('data', () => {});
    const pr = paintDesignSheet(pd, { ...opts, extraGap: 0, baseGap, density: d });
    const pg = pd.bufferedPageRange().count;
    pd.end();
    density = d; probe = pr; probePages = pg;
    if (pg === 1) break;
  }
  // توازن الصفحات: لو صفحة أولى مليانة وآخر صفحة فيها فراغ كبير، بننقل آخر سؤال
  // من الصفحة الأولى للي بعدها — عشان مفيش صفحة مليانة وصفحة نصها أبيض
  let forceBreak = new Set();
  // خطة واحدة للورقتين: لو الـDOCX حسب خطة، الـPDF بيمشي عليها بالظبط
  if (Array.isArray(forcedPlan) && forcedPlan.length) {
    forcedPlan.forEach((pg, i) => { if (i > 0 && pg !== forcedPlan[i - 1]) forceBreak.add(i); });
  } else if (probePages > 1 && probe && Array.isArray(probe.pageStats) && probe.pageStats.length > 1) {
    const st = probe.pageStats;
    const first = st[0];
    const last = st[st.length - 1];
    const onFirst = (probe.plan || []).map((pg, i) => (pg === 0 ? i : -1)).filter((i) => i >= 0);
    // ننقل سؤال واحد بس من الصفحة الأولى للتانية لو الأولى مليانة وآخر صفحة فيها فراغ كبير
    if (first && last && first.free < 20 * MM && last.free > 45 * MM && onFirst.length > 2) {
      forceBreak.add(onFirst[onFirst.length - 1]);
      const pd2 = makeDesignDoc();
      pd2.on('data', () => {});
      probe = paintDesignSheet(pd2, { ...opts, extraGap: 0, baseGap, density, forceBreak });
      probePages = pd2.bufferedPageRange().count;
      pd2.end();
    }
  }

  // خطة المسافات: الفراغ الفاضل في كل صفحة بيتوزّع بالتساوي بين أسئلتها،
  // وبنقلّلها لو اتسببت إن سؤال يتزحزح لصفحة تانية (يعني عدد أسئلة الصفحة قل)
  const baseStats = (probe && probe.pageStats) ? probe.pageStats : [];
  // مع خطة مفروضة من الورد: مفيش توزيع فراغ — الفواصل هي اللي بتحكم، فأي مسافة زيادة
  // كانت بتزق سؤال لصفحة كمان وتكسر التطابق
  let gaps = Array.isArray(forcedPlan) && forcedPlan.length ? baseStats.map(() => 0) : baseStats.map((st, i) => {
    if (!st || !st.items || st.items < 2 || st.free <= 3 * MM) return 0;
    // آخر صفحة: مفيش سؤال هيتزحزح بعدها، فالمسافة تقدر توصل لحد أكبر
    // سقف الزيادة: ١.٥× مسافة الديزاين الأصلية بين الأسئلة — والباقي يفضل في آخر الصفحة
    const baseGapMm = Number((brand.design && brand.design.question && brand.design.question.gapMm) || 1.5);
    // على أكتر من صفحة: الفراغ الفاضل بيتوزّع كله على مسافات الصفحة (مفيش صفحة نصها أبيض).
    // على صفحة واحدة: سقف ١.٥× مسافة الديزاين والباقي يفضل في الآخر.
    const cap = probePages > 1 ? Number.POSITIVE_INFINITY : baseGapMm * 1.5 * MM;
    return Math.min(st.free / (st.items + 1), cap);
  });
  for (let attempt = 0; attempt < 4 && gaps.some((g) => g > 0); attempt += 1) {
    const testDoc = makeDesignDoc();
    testDoc.on('data', () => {});
    const tp = paintDesignSheet(testDoc, { ...opts, extraGap: 0, baseGap, density, gaps, forceBreak });
    testDoc.end();
    let shrunk = false;
    (tp.pageStats || []).forEach((st, i) => {
      const base = baseStats[i];
      if (st && base && base.items && st.items < base.items && gaps[i] > 0) {
        gaps[i] = 0; // المسافة زحزحت سؤال لصفحة تانية → نلغيها للصفحة دي
        shrunk = true;
      }
    });
    if (!shrunk) break;
  }
  const gapsUsed = gaps.some((g) => g > 0);
  let extraGap = 0;
  if (!gapsUsed && probePages === 1 && probe) {
    const free = (probe.r.page.h - probe.r.footerH) - probe.r.y;
    const slots = Math.max(1, probe.sections - 1);
    if (free > 4 * MM) extraGap = Math.min(free / (slots + 2), 4 * MM); // سقف ٤مم، والباقي فوق/تحت
  }
  // لو التوزيع زوّد الصفحات، بنقلّل المسافة ونعيد القياس لحد ما تفضل صفحة واحدة
  for (let attempt = 0; attempt < 3 && extraGap > 0; attempt += 1) {
    const checkDoc = makeDesignDoc();
    checkDoc.on('data', () => {});
    paintDesignSheet(checkDoc, { ...opts, extraGap, baseGap, density, forceBreak });
    const pages = checkDoc.bufferedPageRange().count;
    checkDoc.end();
    if (pages === probePages) break;
    extraGap = extraGap * 0.6;
    if (extraGap < 2 * MM) { extraGap = 0; break; }
  }

  const doc = makeDesignDoc();
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  const { r } = paintDesignSheet(doc, { ...opts, extraGap, baseGap, density, gaps, forceBreak });

  const total = doc.bufferedPageRange().count;
  for (let i = 0; i < total; i += 1) {
    doc.switchToPage(i);
    r.footer(i + 1, total);
  }
  doc.end();
  return done;
}


/**
 * خطة صفحات تصلح للاتنين: الورد بيرندر أطول من الـPDF شوية، فلو صفحة اتليت
 * لآخرها في الـPDF الورد بيزيد سؤال لصفحة كمان. بنسيب هامش أمان على كل صفحة
 * (بننقل آخر سؤال للصفحة اللي بعدها لو الفراغ أقل من الأمان)، والخظة دي هي
 * اللي بيستخدمها الـPDF والورد مع بعض.
 */
function planForBothPages(measured, { safetyMm = 18 } = {}) {
  const plan = Array.isArray(measured && measured.plan) ? [...measured.plan] : null;
  const stats = (measured && measured.pageStats) || [];
  if (!plan || !plan.length) return plan;
  const pages = Math.max(...plan) + 1;
  for (let p = 0; p < pages - 1; p += 1) {
    const st = stats[p];
    if (!st || !st.items || st.items < 2) continue;
    if (Number(st.free) / MM >= safetyMm) continue;
    // آخر سؤال في الصفحة دي ينزل للصفحة اللي بعدها (وكل اللي بعدها يتحرك معاه)
    const idx = plan.lastIndexOf(p);
    if (idx <= 0) continue;
    for (let i = idx; i < plan.length; i += 1) plan[i] += 1;
  }
  return plan;
}


/**
 * خطة موحّدة للـPDF والورد: بنحسب توزيع الصفحات بالمحرّكين وناخد **الأقل** في كل صفحة.
 * أي محرك بيقدر يستوعب أقل عدد، فالاتنين بيمشوا على نفس التقسيم وما حد بيزيد صفحة.
 */
function mergePlans(a, b) {
  if (!Array.isArray(a) || !a.length) return b || null;
  if (!Array.isArray(b) || !b.length || b.length !== a.length) return a;
  const counts = (plan) => {
    const n = Math.max(...plan) + 1;
    return Array.from({ length: n }, (_, p) => plan.filter((x) => x === p).length);
  };
  const ca = counts(a);
  const cb = counts(b);
  const pages = Math.max(ca.length, cb.length);
  const out = [];
  for (let p = 0; p < pages; p += 1) {
    const take = Math.min(ca[p] === undefined ? Infinity : ca[p], cb[p] === undefined ? Infinity : cb[p]);
    for (let i = 0; i < take; i += 1) out.push(p);
  }
  return out.length === a.length ? out : a;
}


/**
 * الصفحة الأولى في مسار الديزاين فيها بلوك الهيدر الكبير. الورد بيرسمه أطول من
 * تقديره، فبيفضل سؤال واحد برّه الصفحة ويطلع ملف ب٣ صفحات مقابل ٢ في الـPDF.
 * القاعدة: لو الهيدر عالي (٣٠مم أو أكتر) والصفحة الأولى فيها ٤ أسئلة أو أكتر،
 * بننقل آخر سؤال للصفحة اللي بعدها. الـPDF والورد بيمشوا على نفس الخطة.
 */
function designSafePlan(plan, design) {
  if (!Array.isArray(plan) || !plan.length) return plan;
  const h = Number(design && design.header && design.header.heightMm) || 0;
  if (h < 30) return plan;
  const onFirst = plan.filter((p) => p === 0).length;
  if (onFirst < 4) return plan;
  const idx = plan.lastIndexOf(0);
  if (idx <= 0) return plan;
  const out = [...plan];
  for (let i = idx; i < out.length; i += 1) out[i] += 1;
  return out;
}

module.exports = { renderDesignPdf, measureDesignSheet, isFillBlank, planForBothPages, mergePlans, designSafePlan };
