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
const { mirrorBrackets } = require('./rtlspacing');
const STYLE = require('./paper-style');
const BS = require('./branded-style');

const FONT_DIR = path.join(__dirname, '..', 'public', 'assets', 'fonts');
const MM = 72 / 25.4;

function shape(text, rtl = true) {
  const src = String(text == null ? '' : text);
  if (!rtl) return src;
  if (!/[\u0600-\u06FF]/.test(src)) return src;
  return mirrorBrackets(src).replace(/[0-9\u0660-\u0669][0-9\u0660-\u0669.%+\-]*/g, (m) => m.split('').reverse().join(''));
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
      // توسيط حقيقي لمركز الحرف على مركز الدايرة (الطرح الثابت القديم كان بينزّل «م» لتحت
      // لحد ما تخرج من الدايرة لأن Cairo خطه أطول من التقدير)
      doc.text(letter, bx, by + badge / 2, {
        width: badge, align: 'center', baseline: 'middle', lineBreak: false,
      });
    }

    const textW = this.page.w - this.margin * 2 - badge - 6 * MM;
    const name = this.brand.name || '';
    const sub = BS.designHeaderSub(this.brand);
    const nameH = this.height(name, textW, H.namePt, true);
    const blockH = nameH + (sub ? H.subPt * 1.5 : 0);
    let ty = (h - blockH) / 2;
    this.text(name, this.margin, ty, { size: H.namePt, bold: true, color: '#FFFFFF', width: textW, align: 'left' });
    ty += nameH + 1;
    if (sub) this.text(sub, this.margin, ty, { size: H.subPt, color: '#D6E2EC', width: textW, align: 'left' });
    this.y = h + stripe;
  }

  /** هيدر مصغّر سطر واحد للصفحات بعد الأولى — الديزاين معمول لصفحة واحدة */
  miniHeader() {
    // هيدر الصفحات بعد الأولى = نفس هيدر الصفحة الأولى بالحرف (نفس الارتفاع والشريط والدائرة
    // والاسم والمادة). كان شريط رفيع من غير دايرة، والورد بيكرر هيدر صفحة ١، فالاتنين كانوا مختلفين.
    this.header();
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
      doc.lineWidth(T.borderMm * MM).strokeColor(this.color('accent')).rect(x, this.y, w, boxH, radiusOf(w, boxH)).stroke();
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
      doc.lineWidth(0.35 * MM).rect(cx, y, cw, h, radiusOf(cw, h)).fillAndStroke(hex(I.fill), hex(I.border));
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
    const num = shape(this.dg(index + 1), this.isRtl); // الأرقام في RTL بتتعكس في التشكيل، فبنعكسها قبل الرسم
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
    this.y = y + d + 0.4 * MM;
  }

  questionBlock(q, number, kind, color, showNumber = true, withAnswers = false) {
    const { doc } = this;
    const Q = this.design.question;
    const x = this.margin;
    const w = this.page.w - this.margin * 2;
    const size = Q.sizePt;
    // الرقم والشرطة بيتكتبوا عنصرين منفصلين بمواضع محسوبة: الرقم أيمن حاجة في السطر
    // والشرطة على شماله — مفيش اعتماد على إعادة ترتيب الاتجاه (كانت بتقلب الترتيب)
    const numText = showNumber ? this.dg(number) : '';
    const numW = numText ? this.width(numText, size, true, false) : 0;
    const dashW = numText ? this.width('-', size, true, false) : 0;
    const prefixW = numText ? numW + dashW + 2.2 * MM : 0;
    // قوس الإجابة في صح/خطأ جزء من نص السؤال نفسه: بيتكتب مع السطر وبياخد مسافته،
    // فمستحيل يقع فوق آخر كلمة أو يتقص (قبل كده كان بيتحسب بمقاس تقديري ويلزق فوق النص)
    // نموذج الإجابة لازم يشيل نفس علامة الورد: ✓ للصح و✗ للخطأ جوه نفس القوس
    const tfMark = withAnswers
      ? (() => {
        const v = String(q.tf_answer != null ? q.tf_answer : (q.model_answer != null ? q.model_answer : '')).trim().toLowerCase();
        if (!v) return ' ';
        return (v === 'false' || v === 'خطأ' || v === '0' || v === 'no') ? '\u00D7' : '\u221A';
      })()
      : ' ';
    const tfParen = kind === 'truefalse' ? `  ( ${tfMark} )` : '';
    const text = cleanText(q.text) + tfParen;
    const textW = w - prefixW;
    const h = this.height(text, textW, size, false);
    if (numText) {
      const numX = this.isRtl ? x + w - numW : x;
      const dashX = this.isRtl ? numX - dashW - 1.0 * MM : numX + numW + 1.0 * MM;
      this.text(numText, numX, this.y, {
        size, bold: true, color: this.color('primary'), width: numW,
        align: this.isRtl ? 'right' : 'left', lineBreak: false, digits: false,
      });
      this.text('-', dashX, this.y, {
        size, bold: true, color: this.color('primary'), width: dashW,
        align: this.isRtl ? 'right' : 'left', lineBreak: false, digits: false,
      });
    }
    this.text(text, this.isRtl ? x : x + prefixW, this.y, { size, bold: false, color: this.color('ink'), width: textW, align: this.isRtl ? 'right' : 'left' });
    this.y += h + 0.2 * MM * this.density;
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
      const padX = O.boxed ? 2.2 * MM : 0.8 * MM;
      // الحرف «أ)» بنفس حجم النص وبلون الهوية، وبعده مسافة واحدة، والنص بيلف جوّه عموده
      const wrapped = slice.map((opt, j) => {
        const idx = i + j;
        const letter = String(letters[idx] || idx + 1);
        const label = `${letter})`;
        const labelW = this.width(label, size, true) + 2.2 * MM;
        const textW = cw - padX * 2 - labelW;
        const th = this.height(opt, textW, size, mark !== null && Number(mark) === idx);
        return { idx, opt, label, labelW, textW, th };
      });
      rowH = Math.max(O.heightMm * 0.62 * MM, ...wrapped.map((r) => r.th + 0.8 * MM));
      wrapped.forEach((r, j) => {
        const cx = this.isRtl ? x + w - cw * (j + 1) - gap * j : x + cw * j + gap * j;
        const y = this.y;
        // مفيش إطار حوالين كل اختيار: الأعمدة تبان كسطر واحد في ورقة امتحان، مش صناديق فاضية
        if (O.boxed) doc.lineWidth(O.borderMm * MM).strokeColor(this.color('border')).rect(cx, y, cw, rowH, radiusOf(cw, rowH)).stroke();
        const isCorrect = mark !== null && Number(mark) === r.idx;
        const ink = isCorrect ? color : this.color('ink');
        // محاذاة من فوق: كل الاختيارات في الصف بتبدأ من نفس السطر العلوي، والحرف
        // ملزوق بأول سطر من نصه. (التوسيط الرأسي كان بينزّل الاختيارات القصيرة تحت
        // لما واحد منهم يكسر سطرين، فالصف يبان مايل)
        const textY = y + 0.5 * MM;
        const labelX = this.isRtl ? cx + cw - padX - r.labelW : cx + padX;
        const optX = this.isRtl ? cx + padX : cx + padX + r.labelW;
        this.text(r.label, labelX, textY, {
          size, bold: true, color: this.color('primary'), width: r.labelW,
          align: this.isRtl ? 'right' : 'left', lineBreak: false,
        });
        this.text(r.opt, optX, textY, { size, bold: isCorrect, color: ink, width: r.textW, align: this.isRtl ? 'right' : 'left' });
      });
      this.y += rowH + 0.4 * MM * this.density;
    }
    this.y += 0.4 * MM * this.density;
  }

  answerBox(count) {
    const { doc } = this;
    const x = this.margin;
    const w = this.page.w - this.margin * 2;
    // سطرين منقّطين للطالب يكتب عليهم، بمسافة كفاية للكتابة — من غير صندوق حواليهم
    const firstGap = 4.5 * MM;
    const lineGap = 7.0 * MM;
    for (let i = 0; i < count; i += 1) {
      const ly = this.y + firstGap + i * lineGap;
      doc.moveTo(x + 1 * MM, ly).lineTo(x + w - 1 * MM, ly)
        .lineWidth(0.35).dash(1.2, { space: 2.4 }).strokeColor('#9AA6B2').stroke().undash();
    }
    this.y += firstGap + Math.max(0, count - 1) * lineGap + 3.2 * MM;
  }


  newPage() {
    this.pageNo = (this.pageNo || 1) + 1;
    const { doc } = this;
    doc.addPage();
    // بعد الصفحة الأولى: هيدر مصغّر سطر واحد، ومن غير تكرار بلوك العنوان
    this.miniHeader();
    this.miniUsed = this.y;   // المساحة اللي خدها الهيدر المصغّر فوق الصفحة
  }

  ensure(h) {
    if (this.y + h > this.page.h - this.footerH) this.newPage();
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
  doc.registerFont('ar', path.join(FONT_DIR, 'Amiri-Regular-sub.ttf'));
  doc.registerFont('arB', path.join(FONT_DIR, 'Amiri-Bold-sub.ttf'));
  // خط الأرقام: Plex بيرسم ٥ بذيل واضح، وCairo بيرسمها دايرة مقفولة زي ٠
  doc.registerFont('digits', path.join(FONT_DIR, 'Amiri-Bold-sub.ttf'));
  // رموز ✓/✗ مش موجودة في Cairo ولا Amiri — بنرسمها من DejaVu اللي فيه الاتنين
  doc.registerFont('sym', path.join(FONT_DIR, 'DejaVuSans.ttf'));
  doc.registerFont('symB', path.join(FONT_DIR, 'DejaVuSans-Bold.ttf'));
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

function paintDesignSheet(doc, { request, brand, questions, withAnswers, isRtl, extraGap, baseGap, density, gaps, forceBreak, ansLines }) {
  const sectionGap = baseGap == null ? 0 : baseGap;
  const r = new DesignPdf(doc, { brand });
  if (density) r.density = density;
  r.request = request;
  r.header();
  if (extraGap) r.y += extraGap; // جزء من الفراغ الزايد فوق (بحد معقول) بدل ما كله يروح بين الأقسام
  r.titleBlock(request);
  r.infoRow();
  const topUsed = r.y;   // اللي خدته رأس الصفحة + بلوك العنوان + صف البيانات

  const letters = brand.letters || (isRtl ? ['أ', 'ب', 'ج', 'د', 'هـ', 'و'] : ['A', 'B', 'C', 'D', 'E', 'F']);
  // لون واحد لكل الأقسام: شريط رقم القسم ولون العنوان والرقم بنفس لون الهوية.
  // (كان بيتبدّل بين لونين فقسم يطلع أغمق من التاني من غير سبب)
  const palette = [brand.design.colors.primary];

  // توزيع الفراغ المتبقي في كل صفحة على المسافات بين الأسئلة (مسافات متساوية ومفيش فراغ كبير في الآخر)
  let pageIdx = 0;
  let itemsOnPage = 0;
  const pageStats = [];
  const plan = [];      // رقم الصفحة اللي بيقع فيها كل سؤال (بالترتيب) — خطة واحدة للـPDF والـDOCX
  let qGlobal = 0;
  const groupStarts = [];   // فهرس أول سؤال في كل قسم
  const qHeights = [];      // ارتفاع كل سؤال بالقياس الحقيقي (للتوزيع المتوازن)
  const headHeights = [];   // ارتفاع رأس كل قسم
  const pageLimit = () => r.page.h - r.footerH;
  // سطور صندوق الإجابة: الأساس من التصميم، وأي سؤال ليه رقم في خطة السطور

  const ansOf = (q) => {
    if (ansLines && typeof ansLines.get === 'function') {
      const n = Number(ansLines.get(q));
      if (n > 0) return Math.max(3, n);
    }
    return Math.max(3, Number(r.design.answers.lines) || 0);
  };

  const groups = [];
  questions.forEach((q) => {
    const key = sectionKey(q);
    const kind = sectionKindOf(q);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(q);
    else groups.push({ key, kind, typeName: String(q.type_name || '').trim(), items: [q] });
  });

  // ارتفاع السؤال بنفس معادلات الرسم الحقيقية — يستخدم للعنوان كمان عشان القسم مايتفصلش
  const blockHeightOf = (group, q) => {
    const O = r.design.options;
    const den = r.density || 1;
    const textH = r.height(q.text || '', r.page.w - r.margin * 2 - 8 * MM, r.design.question.sizePt, false);
    let h = textH + 0.5 * MM * den;
    if (group.kind === 'options') {
      const cols = O.columns;
      const rows = Math.ceil((q.options || []).length / cols);
      const colW = (r.page.w - r.margin * 2 - O.gapMm * MM * (cols - 1)) / cols;
      const longest = (q.options || []).reduce((a, b) => (String(b).length > String(a).length ? b : a), '');
      const optH = Math.max(O.heightMm * 0.62 * MM, r.height(String(longest), colW - 6 * MM, O.sizePt, false) + 1.2 * MM);
      h += rows * (optH + 0.8 * MM * den) + 1.6 * MM * den;
    } else if (group.kind === 'text') {
      h += withAnswers ? 9 * MM : (ansOf(q) * 7.0 * MM + 7.7 * MM);
    }
    h += 0.8 * MM * den;
    // هامش أمان ١٥٪: تقدير الارتفاع كان بيقل عن الرسم الفعلي في بعض الأسئلة،
    // فالسؤال كان بيتقسم على صفحتين. الهامش بيمنع الكسر جوه السؤال.
    return h * 1.02;
  };

  groups.forEach((group, gi) => {
    const color = palette[gi % palette.length];
    // المسافة الزايدة بتتوزع بين الأقسام (مش أول قسم) عشان الورقة تتفرش على طول الصفحة
    if (gi > 0) r.y += sectionGap + extraGap;
    const yHeadBefore = r.y;
    // العنوان لازم ينزل مع أول سؤال — مش يقع لوحده آخر الصفحة
    const headH = (r.design.section.circleMm * MM) + 0.8 * MM;
    headHeights[gi] = headH;
    const firstH = group.items.length ? headH + blockHeightOf(group, group.items[0]) : headH;
    // القسم كله ينزل صفحة واحدة: بنقيس ارتفاع القسم كامل وننزل بيه لصفحة جديدة لو مش بيسع
    groupStarts.push(qGlobal);
    const itemH = group.items.reduce((sum, q) => sum + blockHeightOf(group, q) + 0.8 * MM, 0);
    const groupH = headH + itemH;
    const usableH = (r.page.h - r.footerH) - r.margin;
    // البند ينفع ينقسم على صفحتين (زي ورقة الامتحان الحقيقية) والصفحة اللي بعدها
    // بتفتح بعنوانه + «(تابع)». اللي ممنوع إن السؤال نفسه يتقسم.
    // فبنضمن بس إن العنوان ينزل مع أول سؤال، والباقي بيتقسم بالقياس الحقيقي.
    r.ensure(firstH + 2 * MM);
    const headText = group.typeName || sectionTitle(group.kind, gi, group.typeName, isRtl);
    const contHead = () => {
      r.sectionHead(gi, group.kind, color, `${headText} (تابع)`);
      r.currentSection = { gi, kind: group.kind, color, typeName: group.typeName };
    };
    if (r.y < yHeadBefore) { // كسر صفحة عند بداية القسم
      pageStats[pageIdx] = { items: itemsOnPage, free: pageLimit() - yHeadBefore };
      pageIdx += 1;
      itemsOnPage = 0;
    }
    // لو أول سؤال في القسم مفروض يبدأ صفحة جديدة، الكسر يحصل قبل العنوان
    // (مش بعده) عشان العنوان مايفضلش لوحده آخر الصفحة
    if (forceBreak && group.items.length && forceBreak.has(qGlobal) && itemsOnPage > 0) {
      pageStats[pageIdx] = { items: itemsOnPage, free: pageLimit() - r.y };
      pageIdx += 1;
      itemsOnPage = 0;
      r.newPage();
    }
    r.sectionHead(gi, group.kind, color, headText);
    r.currentSection = { gi, kind: group.kind, color, typeName: group.typeName };
    let onThisPage = 0;   // أسئلة البند اللي على الصفحة الحالية — لرأس (تابع)
    group.items.forEach((q, qi) => {
      // التقدير محسوب من نفس معادلات الرسم الحقيقية (questionBlock/optionsBlock/answerBox)
      // عشان مايكسرش الصفحة بدري ويسيب فراغ في آخر الصفحة
      const den = r.density || 1; // نفس معامل تصغير المسافات المستخدم في الرسم
      const blockH = blockHeightOf(group, q);
      if (gaps && gaps[pageIdx] && itemsOnPage > 0) r.y += gaps[pageIdx];
      // فصل مفروض (توازن الصفحات): السؤال ده يبدأ صفحة جديدة
      if (forceBreak && forceBreak.has(qGlobal) && itemsOnPage > 0) {
        pageStats[pageIdx] = { items: itemsOnPage, free: pageLimit() - r.y };
        pageIdx += 1;
        itemsOnPage = 0;
        r.newPage();
        // البند اتقسم بكسر مفروض: الصفحة الجديدة تفتح بعنوان البند + (تابع)
        if (qi > 0) { contHead(); onThisPage = 0; }
      }
      const yBefore = r.y;
      r.ensure(blockH);
      const yAfterEnsure = r.y;
      const brokeBefore = yAfterEnsure < yBefore;
      if (brokeBefore) {
        pageStats[pageIdx] = { items: itemsOnPage, free: pageLimit() - yBefore };
        pageIdx += 1;
        itemsOnPage = 0;
        // البند كمل على صفحة جديدة: عنوان البند + «(تابع)» فوق الصفحة
        if (onThisPage > 0) { contHead(); onThisPage = 0; }
      }
      onThisPage += 1;
      itemsOnPage += 1;
      plan[qGlobal] = pageIdx;
      qHeights[qGlobal] = blockH + 0.8 * MM;
      qGlobal += 1;
      r.questionBlock(q, qGlobal, group.kind, color, true, withAnswers); // كل سؤال بياخد رقمه — دايرة القسم فيها رقم القسم
      if (group.kind === 'options') r.optionsBlock(q.options || [], { letters, color, mark: withAnswers ? q.correct_index : null });
      else if (group.kind === 'text') {
        if (withAnswers) {
          const ans = String(q.model_answer || '');
          const size = STYLE.OPTION_PT;
          const h = r.height(`✓ ${ans}`, r.page.w - r.margin * 2, size);
          r.text(`✓ ${ans}`, r.margin, r.y, { size, color, width: r.page.w - r.margin * 2, align: isRtl ? 'right' : 'left' });
          r.y += h + 4 * MM;
        } else if (!isFillBlank(q)) {
          r.answerBox(ansOf(q));
        }
      }
      r.y += 2.2 * MM; // مسافة قصيرة بين سؤال والتالي — كفاية للقراءة وبس
      // لو الرسم نفسه كسر صفحة (PDFKit بيكسر تلقائي)، بنسجّل الفراغ اللي كان فاضل
      if (r.y < yAfterEnsure) {
        pageStats[pageIdx] = { items: itemsOnPage, free: pageLimit() - yAfterEnsure };
        pageIdx += 1;
        itemsOnPage = 0;
      }
    });
  });

  pageStats[pageIdx] = { items: itemsOnPage, free: pageLimit() - r.y };
  return { r, sections: groups.length, pageStats, plan, groupStarts, qHeights, headHeights, topUsed };
}

/** يقيس الورقة من غير ما يرجّع ملف: عدد الصفحات والمساحة الفاضية في آخر صفحة (مم). */
function measureDesignSheet({ request = {}, brand = {}, questions = [], withAnswers = false, baseGap, density = 1, forcedPlan = null, forceBreak = null, ansLines = null } = {}) {
  const isRtl = String(brand.lang || 'ar').toLowerCase() !== 'en';
  if (!brand.marks && request && request.total_marks != null && request.total_marks !== '') {
    brand = { ...brand, marks: request.total_marks };
  }
  const doc = makeDesignDoc();
  doc.on('data', () => {});
  // خطة مفروضة = فواصل إجبارية قبل الأسئلة اللي بتفتح صفحة جديدة
  const breaks = new Set();
  if (forceBreak) (forceBreak instanceof Set ? forceBreak : new Set(forceBreak)).forEach((i) => breaks.add(i));
  if (Array.isArray(forcedPlan) && forcedPlan.length) {
    forcedPlan.forEach((pg, i) => { if (i > 0 && pg !== forcedPlan[i - 1]) breaks.add(i); });
  }
  const probe = paintDesignSheet(doc, { request, brand, questions, withAnswers, isRtl, extraGap: 0, baseGap, density, forceBreak: breaks, ansLines });
  const pages = doc.bufferedPageRange().count;
  const freeMm = ((probe.r.page.h - probe.r.footerH) - probe.r.y) / MM;
  const usableMm = ((probe.r.page.h - probe.r.footerH) - probe.r.margin) / MM;
  doc.end();
  return { pages, freeMm, usableMm, sections: probe.sections, plan: probe.plan || [], pageStats: probe.pageStats || [], groupStarts: probe.groupStarts || [], qHeights: probe.qHeights || [], headHeights: probe.headHeights || [], topUsed: probe.topUsed || 0, miniUsed: probe.r.miniUsed || 0 };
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
  const balanced = Array.isArray(forcedPlan) && forcedPlan.length
    ? forcedPlan
    : designPlan({ request, brand, questions, withAnswers });
  if (Array.isArray(forcedPlan) && forcedPlan.length) {
    forcedPlan.forEach((pg, i) => { if (i > 0 && pg !== forcedPlan[i - 1]) forceBreak.add(i); });
  } else if (Array.isArray(balanced) && balanced.length === questions.length) {
    // توزيع متوازن: المحتوى بيتقسم بالتساوي على عدد الصفحات، مش ملء جشع
    balanced.forEach((pg, i) => { if (i > 0 && pg !== balanced[i - 1]) forceBreak.add(i); });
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

  // حارس الصفحات الفاضية: مفيش صفحة (غير الأخيرة) تقل عن ٤ أسئلة.
  // الفاصل اللي بيخلي صفحة فيها سؤال أو اتنين بيتهد — الصفحة اللي قبله بتاخدهم،
  // وده اللي المدرس بيشوفه: صفحة فيها سؤال واحد والباقي أبيض مرفوضة.
  const MIN_PAGE_ITEMS = 4;
  const dropThinPages = (fb, plan) => {
    for (let guard = 0; guard < 3 && fb.size; guard += 1) {
      const pd = makeDesignDoc();
      pd.on('data', () => {});
      const pr = paintDesignSheet(pd, { ...opts, extraGap: 0, baseGap, density, forceBreak: fb });
      const stats = pr.pageStats || [];
      pd.end();
      let dropped = false;
      stats.forEach((st, pi) => {
        if (pi >= stats.length - 1) return; // آخر صفحة ممكن تكون خفيفة
        if (!st || (st.items || 0) >= MIN_PAGE_ITEMS) return;
        // الفاصل اللي بيفتح الصفحة دي = أول سؤال خطته pi
        const idx = Array.isArray(plan) ? plan.indexOf(pi) : -1;
        if (idx > 0 && fb.has(idx)) { fb.delete(idx); dropped = true; }
      });
      if (!dropped) break;
    }
    return fb;
  };
  if (forceBreak.size && Array.isArray(forcedPlan) && forcedPlan.length) dropThinPages(forceBreak, forcedPlan);

  // إعادة قياس بالفواصل النهائية: من غيرها المسافات بتتحسب على توزيع قديم وتطلع غلط
  // (صفحة تفضل نصها أبيض وصفحة تتزحم).
  if (forceBreak.size) {
    const pd3 = makeDesignDoc();
    pd3.on('data', () => {});
    probe = paintDesignSheet(pd3, { ...opts, extraGap: 0, baseGap, density, forceBreak });
    probePages = pd3.bufferedPageRange().count;
    pd3.end();
  }

  // خطة المسافات: الفراغ الفاضل في كل صفحة بيتوزّع بالتساوي بين أسئلتها،
  // وبنقلّلها لو اتسببت إن سؤال يتزحزح لصفحة تانية (يعني عدد أسئلة الصفحة قل)
  const baseStats = (probe && probe.pageStats) ? probe.pageStats : [];
  // مع خطة مفروضة من الورد: مفيش توزيع فراغ — الفواصل هي اللي بتحكم، فأي مسافة زيادة
  // كانت بتزق سؤال لصفحة كمان وتكسر التطابق
  // توزيع الفراغ: كل صفحة بتاخد مسافة إضافية متساوية بين أسئلتها، في حدود حصة كل سؤال
  // من الفراغ الفاضل (فمستحيل تزق سؤال لصفحة تانية) وبسقف ١٢مم عشان الورقة ما تبقاش مبهدلة.
  // ده شغال كمان مع الخطة المفروضة من الورد، عشان مفيش صفحة آخرها أبيض.
  const gapCapMm = 12;      // الصفحات العادية
  const lastCapMm = 25;     // آخر صفحة: مسافة أكبر عشان متبقاش نصها أبيض
  // الفراغ الزايد بيتوزّع كمسافة متساوية بين الأسئلة بسقف (افتراضي ٥مم) —
  // كفاية إن الصفحة تبان متوازنة، ومش لدرجة مسافات مفتعلة.
  const GAP_CAP = Number(process.env.WARRAQ_GAP_MM || 7) * MM;
  const FILL_MAX = Number(process.env.WARRAQ_FILL_MAX || 0.85);
  const usableH = probe && probe.r ? (probe.r.page.h - probe.r.footerH) - probe.r.margin : 0;
  const gaps = (baseStats || []).map((st) => {
    if (!st || !st.items || st.items < 1 || !(st.free > 0)) return 0;
    // مسافة متساوية بين أسئلة الصفحة، بس بحيث الصفحة ما تعديش ٨٥٪ — مفيش حشو
    const room = usableH ? Math.max(0, FILL_MAX * usableH - (usableH - st.free)) : st.free;
    return Math.min(st.free / (st.items + 1), GAP_CAP, room / st.items);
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
  // حارس: توزيع المسافات ما يزوّدش صفحة — لو زوّد، بننصّف لحد ما يرجع لنفس عدد الصفحات
  for (let attempt = 0; attempt < 4 && gaps.some((g) => g > 0); attempt += 1) {
    const gd = makeDesignDoc();
    gd.on('data', () => {});
    paintDesignSheet(gd, { ...opts, extraGap: 0, baseGap, density, gaps, forceBreak });
    const gp = gd.bufferedPageRange().count;
    gd.end();
    if (gp <= probePages) break;
    gaps = gaps.map((g) => (g * 0.5 < 1 ? 0 : g * 0.5));
  }
  const gapsUsed = gaps.some((g) => g > 0);
  let extraGap = 0;
  if (!gapsUsed && probePages === 1 && probe) {
    const free = (probe.r.page.h - probe.r.footerH) - probe.r.y;
    const slots = Math.max(1, probe.sections - 1);
    extraGap = 0; // مفيش حشو: الفراغ بيروح لسطور إجابة حقيقية مش لمسافات مصطنعة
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
 * خطة صفحات واحدة للـPDF والورد، محسوبة من قياس فعلي لارتفاع الكروت:
 *  1) بنقيس الورقة بمحرك الـPDF (أدق واحد) → توزيع مبدئي.
 *  2) الورد بيرندر أطول شوية في مسار الديزاين، وأكتر حاجة بتفرق في الصفحة الأولى
 *     (هيدر كبير). فلو الهيدر عالي والصفحة الأولى واخدة ٤ أسئلة أو أكتر، بننقل
 *     آخر سؤال للصفحة اللي بعدها.
 *  3) بنعيد القياس بالخطة المعدّلة — لو الـPDF احتاج صفحة زيادة، الخطة الجديدة هي
 *     اللي بنمشي عليها (الاتنين بيمشوا على نفس الخطة، فمفيش انزياح).
 */
function designPlan({ request = {}, brand = {}, questions = [], withAnswers = false } = {}) {
  const measure = (forced) => measureDesignSheet({ request, brand, questions, withAnswers, ...(forced ? { forcedPlan: forced } : {}) });
  const m = measure(null);
  const natural = Array.isArray(m.plan) && m.plan.length === questions.length ? m.plan : null;
  if (!natural) return null;
  const H = Array.isArray(m.qHeights) ? m.qHeights : [];
  const heads = Array.isArray(m.headHeights) ? m.headHeights : [];
  const starts = Array.isArray(m.groupStarts) ? m.groupStarts : [];
  const usable = ((m.usableMm || 271)) * MM;
  const n = questions.length;
  if (!H.length || H.length !== n) return natural;

  // ارتفاع كل قسم كامل (رأسه + أسئلته)
  const headOf = (i) => {
    const gi = starts.indexOf(i);
    return gi >= 0 ? (heads[gi] || 0) : 0;
  };
  const sections = [];
  for (let k = 0; k < starts.length; k += 1) {
    const a = starts[k];
    const b = k + 1 < starts.length ? starts[k + 1] : n;
    let h = heads[k] || 0;
    for (let i = a; i < b; i += 1) h += H[i] || 0;
    sections.push({ a, b, h });
  }
  const total = sections.reduce((sum, sec) => sum + sec.h, 0);
  if (!total) return natural;
  // ورقة آخر صفحة فيها سؤال أو اتنين وباقيها أبيض مرفوضة للمدرس. الخطة
  // الجشعة بتملأ الأول فبتسيب الآخر فاضي، فبننقل الفاصل: أسئلة من آخر صفحة
  // بتنزل على اللي بعدها لحد ما آخر صفحة تبقى ٤ أسئلة (والصفحة اللي قبلها
  // تفضل ٤ على الأقل).
  const MIN_LAST = 4;
  const fillLastPage = (planArr) => {
    const out = planArr.slice();
    const last = Math.max(...out);
    if (!(last >= 1)) return out;
    let lastCount = out.filter((p) => p === last).length;
    let prevCount = out.filter((p) => p === last - 1).length;
    while (lastCount < MIN_LAST && prevCount > MIN_LAST) {
      const idx = out.lastIndexOf(last - 1);
      if (idx < 0) break;
      out[idx] = last;
      lastCount += 1;
      prevCount -= 1;
    }
    return out;
  };
  // عدد الصفحات: أقل عدد ممكن (نفس اللي الملء الجشع بيطلعه)، وبعدين التوزيع بالتساوي
  // ورقة الامتحان بتتملى الأول: الخطة الطبيعية (ملء جشع) هي الافتراضية،
  // والموازنة اللي بتسيب فراغ كبير تحت الصفحة الأولى بقت اختيارية
  if (process.env.WARRAQ_BALANCE_PAGES !== '1') return fillLastPage(natural);
  const pages = Math.max(1, Math.min(m.pages, Math.ceil(total / usable)));
  if (pages <= 1) return natural;
  const target = total / pages;

  // الأقسام بتفضل كاملة طول ما بتسع في صفحة؛ القسم الأطول من صفحة بينقسم لأسئلة
  // الأقسام بتفضل كاملة طول ما التوزيع بيسيب كل صفحة تحت ٨٥٪؛ لو قسم كبير خلّى
  // صفحة تتزحم، بنسمح بتقسيمه (وبيجي بعنوان «(تابع)») عشان التوزيع يبقى متوازن.
  const buildItems = (whole) => {
    const out = [];
    sections.forEach((sec) => {
      if (whole && sec.h <= usable) out.push({ h: sec.h, from: sec.a, to: sec.b });
      else for (let i = sec.a; i < sec.b; i += 1) out.push({ h: (i === sec.a ? headOf(i) : 0) + (H[i] || 0), from: i, to: i + 1 });
    });
    return out;
  };
  const FILL_MAX = Number(process.env.WARRAQ_FILL_MAX || 0.85);
  let items = buildItems(true);
  let k = items.length;
  const pref = [0];
  for (let i = 0; i < k; i += 1) pref.push(pref[i] + items[i].h);
  const sum = (a, b) => pref[b] - pref[a];
  // أقل «أكبر صفحة» ممكنة لتقسيم العناصر على P صفحة (برمجة ديناميكية) —
  // يعني توزيع متوازن، مش ملء الصفحة الأولى للآخر ورمي الباقي على الأخيرة
  // سعة كل صفحة: الأولى بتخصم رأس الصفحة وبلوك العنوان، والباقي بيخصم الهيدر المصغّر
  const capOf = (pageNo) => usable - (pageNo === 0 ? (m.topUsed || 0) : (m.miniUsed || 0));
  const solve = (P) => {
    const INF = Number.POSITIVE_INFINITY;
    const dp = Array.from({ length: P + 1 }, () => new Array(k + 1).fill(INF));
    const cut = Array.from({ length: P + 1 }, () => new Array(k + 1).fill(-1));
    dp[0][0] = 0;
    for (let p = 1; p <= P; p += 1) {
      const cap = Math.max(1, capOf(p - 1));
      for (let i = 1; i <= k; i += 1) {
        for (let j = p - 1; j < i; j += 1) {
          if (dp[p - 1][j] === INF) continue;
          // التكلفة = مجموع مربعات نسبة الملء: بتملأ الصفحات الأولى الأول (زي ورقة
          // امتحان مطبوعة) بدل ما توزّع الفراغ بالتساوي على كل الصفحات
          const v = dp[p - 1][j] + Math.pow(sum(j, i) / cap, 2);
          if (v < dp[p][i]) { dp[p][i] = v; cut[p][i] = j; }
        }
      }
    }
    if (dp[P][k] === INF) return null;
    const out = new Array(n);
    let i = k;
    for (let p = P; p >= 1; p -= 1) {
      const j = cut[p][i];
      for (let a = j; a < i; a += 1) for (let q = items[a].from; q < items[a].to; q += 1) out[q] = p - 1;
      i = j;
    }
    const fills = new Array(P).fill(0);
    for (let a = 0; a < k; a += 1) {
      const pg = out[items[a].from];
      fills[pg] += items[a].h / Math.max(1, capOf(pg));
    }
    return { plan: out, maxPage: Math.max(...fills) };
  };
  let pages2 = Math.max(1, Math.min(m.pages, Math.ceil(total / usable)));
  const repack = () => {
    items = buildItems(false);
    k = items.length;
    pref.length = 0;
    pref.push(0);
    for (let i = 0; i < k; i += 1) pref.push(pref[i] + items[i].h);
  };
  let res = solve(pages2);
  // قسم كبير خلّى صفحة فوق ٨٥٪ أو مش لاقي توزيع؟ نسمح بتقسيم الأقسام (بيطلع «(تابع)»)
  if (!res || res.maxPage > FILL_MAX) {
    repack();
    const res2 = solve(pages2);
    if (res2) res = res2;
  }
  while (res && res.maxPage > 1 && pages2 < n) { pages2 += 1; res = solve(pages2); }
  if (!res) return fillLastPage(natural);
  return fillLastPage(res.plan);
}

module.exports = { renderDesignPdf, measureDesignSheet, isFillBlank, designPlan };
