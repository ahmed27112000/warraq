'use strict';

/**
 * مولّد PDF أصلي للقالب المعتمد — من غير LibreOffice.
 * بيرسم نفس التصميم (هيدر بنفسجي + شريط أصفر + بانر أحمر + بوكس البيانات + أقسام + كروت + فوتر)
 * بنفس بيانات التخطيط اللي الـ Word بيستخدمها.
 */

const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const { kindOf: sectionKindOf, sectionKey, sectionTitle, cleanText } = require('./sections');
const { toDigits } = require('./digits');
const { mirrorBrackets } = require('./rtlspacing');


const FONT_DIR = path.join(__dirname, '..', 'public', 'assets', 'fonts');
const GLOBE = path.join(__dirname, '..', 'public', 'assets', 'globe.png');


const AR_ORD = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع', 'الثامن'];
const MM = 72 / 25.4;
// مسافة بين الهيدر المصغّر وأول شريط قسم في الصفحات بعد الأولى
const MINI_GAP = 4 * MM;
// كثافة القالب الافتراضي: مضبوطة على ١٠ أسئلة / ٦ أقسام في صفحة A4 واحدة (r13-v2)
const BS = require('./branded-style');
const COLORS = { ...BS.PALETTE, option: '#1F4E79', cardAlt: '#EFF2F7' };
const PAD = BS.CARD_PAD_MM * MM;
const OPTS_H = BS.OPT_ROW_MM * MM;
const LINES_H = BS.ANS_BLOCK_MM * MM;
const Q_SIZE = BS.Q_PT;   // مقاس نص السؤال
const O_SIZE = BS.OPT_PT; // مقاس الاختيارات

/**
 * pdfkit/fontkit بيشكّل العربي ويرتّب RTL بنفسه. بيعكس كل النص في سياق RTL،
 * فبنعكس مقاطع الأرقام/اللاتيني الأول عشان تطلع زي ما هي (60 تفضل 60).
 */
function shape(text, rtl = true) {
  const src = String(text == null ? '' : text);
  if (!rtl) return src;
  if (!/[\u0600-\u06FF]/.test(src)) return src; // نص لاتيني/أرقام بحت: سياقه LTR
  return mirrorBrackets(src).replace(/[0-9\u0660-\u0669A-Za-z][0-9\u0660-\u0669A-Za-z.%+\-]*/g, (m) => m.split('').reverse().join(''));
}

function kindOf(q) {
  return sectionKindOf(q);
}

class Renderer {
  constructor(doc, { isRtl, brand }) {
    this.doc = doc;
    this.cardGap = BS.CARD_GAP_MM * MM;
    this.isRtl = isRtl;
    this.brand = brand || {};
    this.page = { w: doc.page.width, h: doc.page.height };
    this.margin = 12 * MM;
    this.footerH = 11 * MM;
    this.y = 0;
  }

  font(bold, arabic = true) {
    const name = arabic ? (bold ? 'arB' : 'ar') : (bold ? 'latB' : 'lat');
    this.doc.font(name);
  }

  /** نص عربي/إنجليزي مع محاذاة الجهة الصحيحة. */
  text(str, x, y, { size = 10, bold = false, color = COLORS.ink, width = 0, align = 'right', lineBreak = true, font = null } = {}) {
    if (font) this.doc.font(font); else this.font(bold);
    this.doc.fontSize(size).fillColor(color);
    this.doc.text(shape(str, this.isRtl), x, y, { width, align, lineGap: 0, features: [], lineBreak });
    const hh = this.doc.heightOfString(shape(str, this.isRtl), { width, lineGap: 0 });
    // نرجّع الخط الأساسي فورًا: Cairo أطول في السطور وبيلخبط قياسات الكروت اللي بعده
    if (font) this.font(bold);
    return hh;
  }

  textHeight(str, width, size) {
    this.font(false);
    this.doc.fontSize(size);
    return this.doc.heightOfString(shape(str, this.isRtl), { width, lineGap: 0 });
  }


  /** نص عادي بمحاذاة الجهة الصحيحة (المحرك بيتولى تشكيل العربي وترتيبه). */
  /** لف نص السؤال يدويًا: بنعرف آخر سطر بالظبط (مكان القوسين) ونمنع سطر بكلمة واحدة. */
  wrapQuestion(str, size, width) {
    const { doc } = this;
    doc.font('arB').fontSize(size);
    const measure = (t) => doc.widthOfString(shape(t, this.isRtl));
    const words = String(str).split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = '';
    words.forEach((w) => {
      const next = cur ? `${cur} ${w}` : w;
      if (!cur || measure(next) <= width) cur = next;
      else { lines.push(cur); cur = w; }
    });
    if (cur) lines.push(cur);
    // سطر أخير ضيق (كلمة واحدة أو قوسين لوحدهم): بننقل كلمات من السطر اللي قبله
    // عشان التقسيم يبان متوازن ومايبقاش فيه سطر شبه فاضي
    let guard = 0;
    while (lines.length > 1 && guard < 6) {
      guard += 1;
      const last = lines[lines.length - 1];
      const prev = lines[lines.length - 2].split(' ');
      if (prev.length <= 1) break;
      if (measure(last) >= width * 0.3) break;
      const moved = prev.pop();
      lines[lines.length - 2] = prev.join(' ');
      lines[lines.length - 1] = `${moved} ${last}`;
    }
    return lines;
  }

  /** نص السؤال زي ما بيتعرض: صح/خطأ بيتحط القوس في آخر العبارة (زي الـDOCX بالظبط). */
  questionDisplay(q, kind, withAnswers) {
    const base = toDigits(cleanText(q.text || ''), this.isRtl ? 'ar' : 'en');
    if (kind !== 'truefalse' || withAnswers) return base;
    return base;
  }

  /** ارتفاع سطور السؤال (نقاط) بنفس لفّنا اليدوي. */
  questionLinesH(lines, size) {
    return lines.length * size * BS.LINE_FACTOR;
  }

  richText(str, x, y, { size = 10, bold = false, color = COLORS.ink, width = 0, align = 'right' } = {}) {
    const { doc } = this;
    doc.font(bold ? 'arB' : 'ar').fontSize(size).fillColor(color);
    // lineGap سالب: خط Plex بيرسم السطر 1.5× المقاس، وإحنا عايزين 1.2× زي الـDOCX
    doc.text(shape(str, this.isRtl), x, y, { width, align, lineGap: -0.3 * size, features: [] });
    return doc.widthOfString(shape(str, this.isRtl));
  }

  richHeight(str, width, size) {
    const { doc } = this;
    doc.font('ar').fontSize(size);
    return doc.heightOfString(shape(str, this.isRtl), { width, lineGap: -0.3 * size });
  }

  /** علامة صح أو خطأ كخطوط متجهة — نفس المقاس والشكل في أي خط. */
  mark(kind, cx, cy, r, color = COLORS.ink, lw = 0.6) {
    const { doc } = this;
    doc.save();
    doc.lineWidth(lw).lineCap('round').lineJoin('round').strokeColor(color);
    if (kind === 'tick') {
      doc.moveTo(cx - r * 0.9, cy + r * 0.05)
        .lineTo(cx - r * 0.25, cy + r * 0.75)
        .lineTo(cx + r * 0.95, cy - r * 0.85)
        .stroke();
    } else {
      doc.moveTo(cx - r * 0.75, cy - r * 0.7).lineTo(cx + r * 0.75, cy + r * 0.7).stroke();
      doc.moveTo(cx + r * 0.75, cy - r * 0.7).lineTo(cx - r * 0.75, cy + r * 0.7).stroke();
    }
    doc.restore();
  }

  /** سطر فيه رموز (✓ ✗): العربي بخط Amiri والرموز بخط DejaVu، بترتيب RTL. */
  symbolLine(str, x, y, { size = 10.5, bold = true, color = COLORS.ink, width = 0, align = 'right' } = {}) {
    const { doc } = this;
    // "(✓)" أو "(✗)" بتترسم كلها بخط DejaVu، والأقواس معكوسة عشان تطلع زي العربي
    const parts = String(str || '')
      .split(/([\u2713\u2717])/)
      .filter((t) => t && t.length);
    const isMark = (t) => /[\u2713\u2717]/.test(t);
    // المسافة الواحدة جنب القوس بتضيع في الرسم، فبنضاعفها هنا كمان (زي shape)
    const runs = parts.map((t) => ({ s: isMark(t) ? t : mirrorBrackets(t), mark: isMark(t) }));
    const markW = size * 0.7;
    const widths = runs.map((r) => {
      if (r.mark) return markW;
      doc.font(bold ? 'arB' : 'ar').fontSize(size);
      return doc.widthOfString(r.s);
    });
    const total = widths.reduce((a, b) => a + b, 0);
    let cx = align === 'right' ? x + width - total : (align === 'center' ? x + (width - total) / 2 : x);
    runs.forEach((r, i) => {
      if (r.mark) {
        // العلامة بتترسم نص مش شكل متجهي: كده بتظهر في طبقة النص (نسخ/بحث/قارئ شاشة)
        doc.font('sym').fontSize(size).fillColor(color);
        const glyph = r.s.includes('\u2713') ? '\u2713' : '\u2717';
        const gw = doc.widthOfString(glyph);
        doc.text(glyph, cx + (widths[i] - gw) / 2, y, { lineBreak: false, features: [] });
      } else {
        doc.font(bold ? 'arB' : 'ar').fontSize(size).fillColor(color);
        doc.text(r.s, cx, y, { lineBreak: false, features: [] });
      }
      cx += widths[i];
    });
    return total;
  }

  /** شريط الهيدر: بنفسجي + الجلوب + اسم المدرس | المادة — السلوجان */
  header() {
    const { doc } = this;
    const h = 14 * MM;
    doc.rect(0, 0, this.page.w, h).fill(COLORS.purple);
    doc.rect(0, h, this.page.w, 2.2 * MM).fill(COLORS.yellow);

    const globe = 9 * MM;
    const gx = this.isRtl ? this.page.w - this.margin - globe : this.margin;
    try {
      doc.image(GLOBE, gx, (h - globe) / 2, { width: globe, height: globe });
    } catch (e) { /* الجلوب مش موجود — نكمل */ }

    const name = this.brand.name || '';
    const subject = this.brand.subject || '';
    // الهيدر: اسم المدرس | المادة — السلوجن
    const tag = BS.cleanTagline ? BS.cleanTagline(this.brand.tagline) : (this.brand.tagline || '');
    const line = [name, [subject, tag].filter(Boolean).join(' — ')].filter(Boolean).join('  |  ');
    const textW = this.page.w - this.margin * 2 - globe - 4 * MM;
    const tx = this.isRtl ? this.margin : this.margin + globe + 4 * MM;
    this.richText(line, tx, (h - 12) / 2 + 1, { size: 13, bold: true, color: '#FFFFFF', width: textW, align: this.isRtl ? 'right' : 'left' });
    this.y = h + 2.2 * MM;
  }

  /** هيدر مصغّر سطر واحد للصفحات بعد الأولى — الديزاين معمول لصفحة واحدة */
  miniHeader() {
    const { doc } = this;
    const h = 8 * MM;
    doc.rect(0, 0, this.page.w, h).fill(COLORS.purple);
    doc.rect(0, h, this.page.w, 1.2 * MM).fill(COLORS.yellow);
    const name = this.brand.name || '';
    const sub = [this.brand.subject, BS.cleanTagline ? BS.cleanTagline(this.brand.tagline) : this.brand.tagline].filter(Boolean).join(' — ');
    const line = [name, sub].filter(Boolean).join(this.isRtl ? '  |  ' : '  |  ');
    const w = this.page.w - this.margin * 2;
    this.richText(line, this.margin, (h - 10) / 2 + 1, { size: 9.5, bold: true, color: '#FFFFFF', width: w, align: this.isRtl ? 'right' : 'left' });
    // مسافة تحت الهيدر المصغّر عشان شريط القسم ما يلزقش فيه ويتقصّ من فوق
    this.y = h + 1.2 * MM + MINI_GAP;
  }

  /** بانر العنوان: أحمر بعلمين على الجانبين */
  title(title) {
    const { doc } = this;
    const h = 13 * MM;
    const flag = 24 * MM;
    const y = this.y;
    doc.rect(0, y, flag, h).fill(COLORS.red);
    doc.rect(this.page.w - flag, y, flag, h).fill(COLORS.red);
    doc.rect(flag, y, this.page.w - flag * 2, h).lineWidth(0.7 * MM).strokeColor(COLORS.red).stroke();
    const textW = this.page.w - flag * 2 - 8 * MM;
    this.richText(title, flag + 4 * MM, y + (h - 13) / 2 + 1, { size: 16, bold: true, color: COLORS.red, width: textW, align: 'center' });
    this.y = y + h;
  }

  /** بوكس الاسم/الفصل/الزمن/الدرجة */
  infoRow(request) {
    const { doc } = this;
    const h = 9 * MM;
    const y = this.y + 4 * MM;
    const x = this.margin;
    const w = this.page.w - this.margin * 2;
    doc.rect(x, y, w, h).fill(COLORS.info);
    const marksText = toDigits(String(request.total_marks || ''), this.isRtl ? 'ar' : 'en');
    const cells = this.isRtl
      ? [['الاسم:', null], ['الفصل:', null], ['الدرجة:', marksText]]
      : [['Name:', null], ['Class:', null], ['Marks:', marksText]];
    const cw = w / cells.length;
    cells.forEach((c, i) => {
      const cx = this.isRtl ? x + w - cw * (i + 1) : x + cw * i;
      this.text(c[0], cx + 2 * MM, y + (h - 10) / 2, { size: 9.5, bold: true, width: cw - 4 * MM, align: this.isRtl ? 'right' : 'left' });
      if (c[1]) {
        // الرقم على السطر المنقّط زي الاسم والفصل، مش معلّق في الطرف
        const vx = this.isRtl ? cx + 2 * MM : cx + cw - 2 * MM;
        doc.font('arB').fontSize(9.5);
        const vw = doc.widthOfString(String(c[1])) + 1;
        const lineFrom = this.isRtl ? vx + vw + 2 * MM : cx + 2 * MM;
        const lineTo = this.isRtl ? cx + cw - 2 * MM : vx - 2 * MM;
        if (lineTo > lineFrom) {
          doc.moveTo(lineFrom, y + h - 3 * MM).lineTo(lineTo, y + h - 3 * MM)
            .lineWidth(0.3).dash(1, { space: 2 }).strokeColor(COLORS.muted).stroke().undash();
        }
        doc.font('arB').fontSize(9.5).fillColor(COLORS.ink);
        doc.text(String(c[1]), this.isRtl ? vx : vx - vw, y + (h - 10) / 2 + 1, { lineBreak: false });
      } else {
        const lx = this.isRtl ? cx + 2 * MM : cx + 14 * MM;
        doc.moveTo(lx, y + h - 3 * MM).lineTo(lx + cw - 16 * MM, y + h - 3 * MM)
          .lineWidth(0.3).dash(1, { space: 2 }).strokeColor(COLORS.muted).stroke().undash();
      }
    });
    this.y = y + h + 4 * MM;
  }

  /** شريط قسم: مربع رقم بحدود سودا + بار ملوّن */
  sectionHead(index, kind, color, typeName) {
    const { doc } = this;
    this.currentSection = { gi: index, kind, color, typeName };
    const h = BS.SEC_BAR_MM * MM;
    const y = this.y;
    const x = this.margin;
    const w = this.page.w - this.margin * 2;
    // الرقم مش بيتكرر هنا: رقم السؤال بيتكتب مرة واحدة في كارت السؤال
    doc.rect(x, y, w, h).fill(color);
    // توسيط رأسي على ارتفاع سطر الخط نفسه (خط Plex بيرسم السطر 1.2× المقاس)
    const secLine = BS.NUM_PT * BS.LINE_FACTOR;
    this.symbolLine(sectionTitle(kind, index, typeName, this.isRtl), x + 3 * MM, y + (h - secLine) / 2, {
      size: BS.NUM_PT, bold: true, color: '#FFFFFF', width: w - 6 * MM, align: this.isRtl ? 'right' : 'left',
    });
    this.y = y + h + BS.SEC_GAP_MM * MM;
  }

  /** عدد أعمدة الاختيارات: ٤ لو كل اختيار بيدخل سطر واحد، وإلا ٢×٢ مضغوط. */
  optionCols(q, textW) {
    const opts = q.options || [];
    if (opts.length <= 2) return Math.max(1, opts.length);
    const cell = textW / opts.length;
    const inner = cell - 10 * MM;
    if (inner < 18 * MM) return 2;
    const { doc } = this;
    doc.font('ar').fontSize(O_SIZE);
    const fits = opts.every((o) => doc.widthOfString(shape(String(o || ''), this.isRtl)) <= inner);
    return fits ? opts.length : 2;
  }

  /** عرض عمود نص السؤال جوه الكارت. */
  textWidth() {
    return this.page.w - this.margin * 2 - 10 * MM - 8 * MM;
  }

  /** ارتفاع كارت السؤال + الفاصل اللي بعده. */
  questionHeight(q, withAnswers) {
    const textW = this.textWidth();
    const kind = kindOf(q);
    const pad = PAD;
    const qLines = this.wrapQuestion(this.questionDisplay(q, kind, withAnswers), Q_SIZE, textW);
    let h = pad + this.questionLinesH(qLines, Q_SIZE) + 1.4 * MM;
    if (kind === 'options') {
      // ارتفاع صفوف الاختيارات: ٤ أعمدة لو الاختيارات قصيرة، وإلا ٢×٢
      const opts = q.options || [];
      const cols = this.optionCols(q, textW);
      const colW = textW / Math.max(cols, 1);
      const lw = Math.max(10 * MM, colW - 10 * MM);
      const rows = Math.ceil(opts.length / Math.max(cols, 1));
      const optPt = BS.optionFontPt(opts, cols);
      let rowsH = 0;
      for (let r = 0; r < rows; r += 1) {
        const row = opts.slice(r * cols, r * cols + cols);
        rowsH += Math.max(OPTS_H, ...row.map((o) => this.richHeight(String(o), lw, optPt)));
      }
      // ارتفاع الكارت لازم يطابق مكان رسم الاختيارات بالظبط (OPT_TOP مش 1.4مم)
      h += (BS.OPT_TOP_MM - 1.4) * MM + rowsH;
    }
    if (kind === 'text' && !withAnswers) h += LINES_H;
    if (withAnswers && kind === 'text') h += 5.5 * MM;
    h += pad;
    return h + this.cardGap;
  }

  /** ارتفاع شريط القسم + الفاصل اللي بعده. */
  sectionBlockHeight() {
    return BS.SEC_BAR_MM * MM + BS.SEC_GAP_MM * MM;
  }

  /** من أول الصفحة لحد أول محتوى (هيدر + شريط العنوان). */
  topOffset() {
    return 14 * MM + 2.2 * MM + 13 * MM;
  }

  /** بوكس البيانات (أول صفحة بس) + الفواصل حواليه. */
  infoBlockHeight() {
    return 4 * MM + 9 * MM + 4 * MM;
  }

  /** أقصى ارتفاع محتوى متاح في صفحة معيّنة. */
  capacity(pageIndex) {
    // الصفحات بعد الأولى بتبدأ تحت الهيدر المصغّر مباشرة، فالمتاح فيها أكبر
    const start = pageIndex === 0 ? this.topOffset() + this.infoBlockHeight() : (8 * MM + 1.2 * MM + MINI_GAP);
    // هامش أمان للورد: بيطلع ~4% أطول من الـPDF، وبنخصمه هنا عشان ما يطفحش
    return this.page.h - this.footerH - start - 1 * MM - BS.WORD_SAFETY_MM * MM;
  }

  /** كارت سؤال: خلية رقم ملوّنة + نص + اختيارات + قوس صح/خطأ */
  question(q, number, color, withAnswers, extra = 0, gapExtra = 0) {
    const { doc } = this;
    const x = this.margin;
    const w = this.page.w - this.margin * 2;
    const numW = 10 * MM;
    const pad = PAD;
    const textW = w - numW - pad * 2;
    const kind = kindOf(q);

    const body = [];
    body.push({ t: 'q', s: cleanText(q.text || '') });
    if (kind === 'options') body.push({ t: 'opts', s: q.options || [] });
    if (kind === 'text' && !withAnswers) body.push({ t: 'lines' });
    if (withAnswers && kind === 'text') body.push({ t: 'ans', s: q.model_answer || '' });

    // الارتفاع محسوب برّه في questionHeight (تخطيط الصفحات بقى مسؤول عن تقسيمها)
    const qStr = this.questionDisplay(q, kind, withAnswers);
    const qLineArr = this.wrapQuestion(qStr, Q_SIZE, textW);
    const qLines = this.questionLinesH(qLineArr, Q_SIZE);
    let h = pad + qLines + 1.4 * MM;
    if (kind === 'options') {
      // نفس حساب questionHeight بالظبط: صفوف الاختيارات + مسافة OPT_TOP
      const optsH = q.options || [];
      const colsH = this.optionCols(q, textW);
      const colWH = textW / Math.max(colsH, 1);
      const lwH = Math.max(10 * MM, colWH - 10 * MM);
      const rowsH = Math.ceil(optsH.length / Math.max(colsH, 1));
      const optPt2 = BS.optionFontPt(optsH, colsH);
      let totalRowsH = 0;
      for (let r = 0; r < rowsH; r += 1) {
        totalRowsH += Math.max(OPTS_H, ...optsH.slice(r * colsH, r * colsH + colsH).map((o) => this.richHeight(String(o), lwH, optPt2)));
      }
      h += (BS.OPT_TOP_MM - 1.4) * MM + totalRowsH;
    }
    if (kind === 'text' && !withAnswers) h += LINES_H;
    if (withAnswers && kind === 'text') h += 6 * MM;
    h += pad;
    // مساحة زيادة بتتوزّع على الكارت (توسيط رأسي) عشان الصفحة تتفرد لآخرها
    const padTop = pad + extra / 2;
    h += extra;

    const y = this.y;
    const cellX = this.isRtl ? x + w - numW : x;
    doc.rect(cellX, y, numW, h).fill(color);
    const cardX = this.isRtl ? x : x + numW;
    doc.rect(cardX, y, w - numW, h).fill(COLORS.card);
    // الرقم بيتكتب على سطر واحد مهما كان من خانتين: «١٠» ما تتكسرش «١» فوق «٠»
    this.text(toDigits(number, this.isRtl ? 'ar' : 'en'), cellX, y + padTop, { size: 12, bold: true, color: '#FFFFFF', width: numW, align: 'center', font: 'numB', lineBreak: false });

    const tx = this.isRtl ? x + pad : x + numW + pad;
    let ty = y + padTop;
    const lineH = Q_SIZE * BS.LINE_FACTOR;
    doc.font('arB').fontSize(Q_SIZE).fillColor(COLORS.ink);
    qLineArr.forEach((line, li) => {
      doc.text(shape(line, this.isRtl), tx, ty + li * lineH, {
        width: textW, align: this.isRtl ? 'right' : 'left', lineGap: 0, features: [], lineBreak: false,
      });
    });
    if (kind === 'truefalse' && !withAnswers) {
      // مربع صح/خطأ الفاضي: نفس حرف الورد (☐) بنفس الخط والمقاس، مش قوسين مرسومين
      const lastLine = qLineArr[qLineArr.length - 1] || '';
      doc.font('arB').fontSize(Q_SIZE);
      const lastW = doc.widthOfString(shape(lastLine, this.isRtl));
      const lastY = ty + (qLineArr.length - 1) * lineH;
      doc.font('sym').fontSize(Q_SIZE * 1.15).fillColor(COLORS.ink);
      const gw = doc.widthOfString('\u2610');
      const gx = this.isRtl
        ? Math.max(tx, tx + textW - lastW - gw - 1.5 * MM)
        : Math.min(tx + textW - gw, tx + lastW + 1.5 * MM);
      doc.text('\u2610', gx, lastY, { lineBreak: false, features: [] });
    }
    if (kind === 'truefalse' && withAnswers) {
      // القوسين بعد آخر كلمة في آخر سطر، جوّه حدود المحتوى
      const mark = String(q.tf_answer || q.model_answer || '').toLowerCase() === 'false' ? '✗' : '✓';
      const lastLine = qLineArr[qLineArr.length - 1] || '';
      doc.font('arB').fontSize(Q_SIZE);
      const lastW = doc.widthOfString(shape(lastLine, this.isRtl));
      const bw = 12 * MM;
      const lastY = ty + (qLineArr.length - 1) * lineH;
      const bx = this.isRtl
        ? Math.max(tx, tx + textW - lastW - bw - 1 * MM)
        : Math.min(tx + textW - bw, tx + lastW + 1 * MM);
      doc.font('sym').fontSize(10.5).fillColor(COLORS.ink);
      doc.text(`( ${mark} )`, bx, lastY, { lineBreak: false, width: bw, features: [] });
    }
    ty += qLines + 2 * MM;

    if (kind === 'options') {
      const opts = q.options || [];
      const cols = this.optionCols(q, textW);
      const colW = textW / Math.max(cols, 1);
      const optDrawPt = BS.optionFontPt(opts, cols);
      const rowH = Math.max(OPTS_H, ...opts.slice(0, cols).map((o) => this.richHeight(String(o), Math.max(10 * MM, colW - 10 * MM), optDrawPt)));
      const letters = this.brand.letters || (this.isRtl ? ['أ', 'ب', 'ج', 'د'] : ['A', 'B', 'C', 'D']);
      opts.forEach((opt, i) => {
        const row = Math.floor(i / cols);
        const col = i % cols;
        const cx = this.isRtl ? tx + textW - colW * (col + 1) : tx + colW * col;
        const cy = ty + row * rowH;
        const r = 3.0 * MM;
        const label = toDigits(String(opt), this.isRtl ? 'ar' : 'en');
        const padOpt = BS.CARD_PAD_MM * MM;
        const letterGap = 2.4 * MM;
        // حرف الاختيار مسطّر (نفس شكل الورد بالظبط) — قبل كده كان دايرة في الـPDF وحرف مسطّر في الورد
        const letterStr = String(letters[i] || toDigits(i + 1, this.isRtl ? 'ar' : 'en'));
        doc.font('arB').fontSize(8);
        const letterW = doc.widthOfString(letterStr);
        const letterX = this.isRtl ? cx + colW - padOpt - letterW : cx + padOpt;
        doc.font('arB').fontSize(8).fillColor(COLORS.red);
        // نفس تسطير الورد بالظبط (underline بتاع الفونت نفسه، مش خط مرسوم)
        doc.text(letterStr, letterX, cy + 1.2, { lineBreak: false, features: [], underline: true });
        const lx = this.isRtl ? cx + padOpt : cx + padOpt + letterW + letterGap;
        const lw = colW - padOpt * 2 - letterW - letterGap;
        this.richText(label, lx, cy + 1, { size: optDrawPt, color: withAnswers && Number(q.correct_index) === i ? COLORS.red : COLORS.ink, width: lw, align: this.isRtl ? 'right' : 'left' });
      });
    }

    if (kind === 'text' && !withAnswers) {
      for (let i = 0; i < 2; i += 1) {
        const ly = ty + 4 * MM + i * 5 * MM;
        doc.moveTo(tx, ly).lineTo(tx + textW, ly).lineWidth(0.3).dash(1, { space: 2 }).strokeColor(COLORS.muted).stroke().undash();
      }
    }

    if (withAnswers && kind === 'text') {
      this.text(`✓ ${q.model_answer || ''}`, tx, ty, { size: 12.5, color, width: textW, align: this.isRtl ? 'right' : 'left', lineBreak: false });
    }

    this.y = y + h + this.cardGap + gapExtra;
  }

  /** صفحة جديدة: نفس الهيدر والعنوان، وشريط القسم لو القسم مكمّل من الصفحة اللي فاتت. */
  startPage() {
    const { doc } = this;
    doc.addPage();
    this.header();
    this.title(this.docTitle || '');
    if (this.currentSection) {
      this.sectionHead(this.currentSection.gi, this.currentSection.kind, this.currentSection.color, this.currentSection.typeName);
    }
  }

  /** فوتر: اسم المدرس | رقم الصفحة | التليفون */
  footer(pageNo = 1, totalPages = 1) {
    const { doc } = this;
    const h = this.footerH;
    const y = this.page.h - h;
    const nameW = this.page.w * 0.34;
    const phoneW = this.page.w * 0.26;
    const nameX = this.isRtl ? this.page.w - nameW : 0;
    doc.rect(nameX, y, nameW, h).fill(COLORS.purple);
    const phoneX = this.isRtl ? 0 : this.page.w - phoneW;
    doc.rect(phoneX, y, phoneW, h).fill(COLORS.purple);
    const pageW = this.page.w - nameW - phoneW;
    const pageX = this.isRtl ? phoneW : nameW;
    doc.rect(pageX, y, pageW, h).fill(COLORS.yellow);

    this.text(this.brand.name || '', nameX + 6 * MM, y + (h - 10) / 2, { size: 9, bold: true, color: '#FFFFFF', width: nameW - 12 * MM, align: this.isRtl ? 'right' : 'left' });
    // من غير شرطة بديلة: خانة التليفون تفضل فاضية لو مش متسجّل
    if (this.brand.phone) {
      this.text(this.brand.phone, phoneX + 6 * MM, y + (h - 10) / 2, { size: 9, bold: true, color: '#FFFFFF', width: phoneW - 12 * MM, align: this.isRtl ? 'left' : 'right' });
    }
    const pageLabel = this.isRtl
      ? `${toDigits(pageNo, 'ar')} من ${toDigits(totalPages, 'ar')}`
      : `${pageNo} of ${totalPages}`;
    this.text(pageLabel, pageX, y + (h - 10) / 2, { size: 9, bold: true, color: '#1F1F1F', width: pageW, align: 'center', font: this.isRtl ? 'numB' : null });
  }
}

async function renderBrandedPdf({ request = {}, brand = {}, questions = [], withAnswers = false, onLayout = null, forcedPlan = null, sectionLeadMm = 0 } = {}) {
  const isRtl = String(brand.lang || '').toLowerCase() !== 'en';
  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: true, bufferPages: true });
  // Amiri هو الأساس (نسخ فيه presentation forms وبيرسم صح في pdfkit)، وDejaVu احتياطي لو الملف مش موجود
  const pick = (first, fallback) => {
    const a = path.join(FONT_DIR, first);
    if (fs.existsSync(a)) return a;
    const b = path.join(FONT_DIR, fallback);
    return fs.existsSync(b) ? b : a;
  };
  doc.registerFont('ar', pick('IBMPlexSansArabic-Regular.ttf', 'DejaVuSans.ttf'));
  doc.registerFont('arB', pick('IBMPlexSansArabic-Bold.ttf', 'DejaVuSans-Bold.ttf'));
  doc.registerFont('lat', pick('IBMPlexSansArabic-Regular.ttf', 'DejaVuSans.ttf'));
  doc.registerFont('latB', pick('IBMPlexSansArabic-Bold.ttf', 'DejaVuSans-Bold.ttf'));
  // علامات ✓ ✗ مش موجودة في Amiri — بترسم من DejaVu
  doc.registerFont('sym', pick('DejaVuSans.ttf', 'DejaVuSans.ttf'));
  // الأرقام العربية-الهندية: ٥ في Plex بيتقفل ويبان زي ٠ — Cairo بيرسمه مفتوح وواضح
  doc.registerFont('num', pick('Cairo-Regular.ttf', 'DejaVuSans.ttf'));
  doc.registerFont('numB', pick('Cairo-Bold.ttf', 'DejaVuSans-Bold.ttf'));

  const r = new Renderer(doc, { isRtl, brand });
  r.docTitle = request.title || '';
  r.request = request;

  const palette = COLORS.sections;

  // ارتفاع المحتوى المتاح في صفحة، وشريط القسم اللي بيتكرر فوق صفحة مكمّلة
  const capOf = (pageIndex, firstBlock) => {
    let cap = r.capacity(pageIndex);
    if (firstBlock && firstBlock.type === 'question') cap -= r.sectionBlockHeight();
    return cap;
  };

  // 1) نبني البلوكات (شريط قسم + كروت أسئلة) ونقيس ارتفاع كل واحد
  const buildBlocks = () => {
    const list = [];
    let sgi = -1;
    let skey = null;
    let num = 0;
    questions.forEach((q) => {
      const kind = kindOf(q);
      const key = sectionKey(q);
      const typeName = String(q.type_name || '').trim();
      if (key !== skey) {
        sgi += 1;
        skey = key;
        // الترقيم متصل على مستوى الورقة: ١..٢٠ مش بيبدأ من جديد مع كل قسم
        list.push({ type: 'section', gi: sgi, kind, typeName, color: palette[sgi % palette.length], h: r.sectionBlockHeight() });
      }
      num += 1;
      list.push({
        type: 'question', q, number: num, gi: sgi, kind, typeName, color: palette[sgi % palette.length],
        h: r.questionHeight(q, withAnswers),
      });
    });
    return list;
  };

  // 2) التوزيع: كل صفحة تتعبّى لآخرها قبل ما نبدأ اللي بعدها، وبعدين نظبط الصفحة الأخيرة
  // لو طلعت سؤال أو سؤالين بس، بنسحب من اللي قبلها لحد ما تبقى معقولة.
  const paginate = (blocks) => {
    const totalH = blocks.reduce((sum, b) => sum + b.h, 0);
    const pages = [];
    if (!blocks.length) return { pages, totalH };

    let i = 0;
    while (i < blocks.length) {
      const cap = capOf(pages.length, blocks[i]);
      const items = [];
      let used = 0;
      while (i < blocks.length) {
        const b = blocks[i];
        if (b.type === 'section') {
          // شريط القسم ماينفعش يخلص صفحة لوحده، لازم معاه أول سؤال فيه
          const next = blocks[i + 1];
          if (!next || used + b.h + next.h > cap) break;
          items.push(b);
          used += b.h;
          i += 1;
          continue;
        }
        if (used + b.h > cap) break;
        items.push(b);
        used += b.h;
        i += 1;
      }
      if (!items.length) { // بلوك أطول من الصفحة — ينزل لوحده
        items.push(blocks[i]);
        i += 1;
      }
      pages.push(items);
    }

    // الصفحة الأخيرة لو فاضية شبه فاضية (سؤال/سؤالين) بنوزّع من اللي قبلها
    const minQ = 3;
    const minFill = 0.55;
    while (pages.length > 1) {
      const last = pages[pages.length - 1];
      const prev = pages[pages.length - 2];
      const capLast = capOf(pages.length - 1, last[0]);
      const countQ = (list) => list.filter((b) => b.type === 'question').length;
      const sumH = (list) => list.reduce((s, b) => s + b.h, 0);
      if (countQ(last) >= minQ && sumH(last) >= capLast * minFill) break;
      let moved = false;
      while (prev.length > 1) {
        const cand = prev[prev.length - 1];
        if (cand.type === 'section') break; // مانسيبش شريط قسم في آخر الصفحة
        if (sumH(last) + cand.h > capLast) break;
        prev.pop();
        last.unshift(cand);
        moved = true;
        if (countQ(last) >= minQ && sumH(last) >= capLast * minFill) break;
        const capPrev = capOf(pages.length - 2, prev[0]);
        if (countQ(prev) < minQ || sumH(prev) < capPrev * minFill) break;
      }
      if (!moved) break;
    }

    return { pages, totalH };
  };

  // خطة صفحات واحدة للاتنين: لو جات خطة من مولّد الـDOCX بنمشي عليها بالظبط،
  // وبنرجع للتقسيم التلقائي بس لو الخطة مش متسقة مع قياسات الـPDF (صفحة مش مستوعبة).
  const paginateByPlan = (blks) => {
    const qs = blks.filter((b) => b.type === 'question');
    if (!Array.isArray(forcedPlan) || forcedPlan.length !== qs.length) return null;
    const pages = [];
    let pending = null;
    let qi = -1;
    blks.forEach((b) => {
      if (b.type === 'section') { pending = b; return; }
      qi += 1;
      const target = Math.max(0, Number(forcedPlan[qi]) || 0);
      while (pages.length <= target) pages.push([]);
      if (pending) { pages[target].push(pending); pending = null; }
      pages[target].push(b);
    });
    for (let i = 0; i < pages.length; i += 1) {
      if (!pages[i].length) return null;
      const cap = capOf(i, pages[i][0]);
      const used = pages[i].reduce((sum, b) => sum + b.h, 0);
      if (used > cap) return null;
    }
    return { pages, totalH: blks.reduce((sum, b) => sum + b.h, 0) };
  };

  // لو تقليل المسافة بين الكروت شوية بيوفّر صفحة كاملة، نعملها (مفيش صفحة شبه فاضية)
  let blocks = buildBlocks();
  let layout = paginateByPlan(blocks) || paginate(blocks);
  let bestGap = r.cardGap;
  for (const gapMm of [3.0, 2.5, 2.0]) {
    if (forcedPlan) break;
    if (layout.pages.length <= 1) break;
    r.cardGap = gapMm * MM;
    const trialBlocks = buildBlocks();
    const trial = paginate(trialBlocks);
    if (trial.pages.length < layout.pages.length) {
      blocks = trialBlocks;
      layout = trial;
      bestGap = r.cardGap;
    }
  }
  r.cardGap = bestGap;
  const pages = layout.pages;
  // شريط قسم مايفضلش آخر صفحة لوحده: بينزل أول الصفحة اللي بعدها
  for (let pi = 0; pi < pages.length - 1; pi += 1) {
    while (pages[pi].length > 1 && pages[pi][pages[pi].length - 1].type === 'section') {
      pages[pi + 1].unshift(pages[pi].pop());
    }
  }

  // 4) فرد الصفحة: لو فيه مساحة فاضية في آخر صفحة بعد آخر كارت، بنكبّر الكروت
  // بتوع الصفحة دي بالتساوي (بحد أقصى معقول) والباقي يروح في المسافات بينهم.
  const MAX_CARD_STRETCH = 6 * MM;
  const MAX_GAP_STRETCH = 6 * MM;
  const stretchPlan = pages.map((items, idx) => {
    const cap = capOf(idx, items[0]);
    // ارتفاع كل بلوك: شريط القسم كان بيتحسب صفر، فالصفحة كانت بتتمدد أكتر من مكانها وتطفح
    const used = items.reduce((sum, b, k) => {
      if (b.type === 'section') return sum + r.sectionBlockHeight() + (k > 0 ? sectionLeadMm * MM : 0);
      return sum + (b.h || 0);
    }, 0);
    const qKeys = items.map((b, k) => (b.type === 'question' ? k : -1)).filter((k) => k >= 0);
    const extras = new Map();
    // هامش أمان: مفيش حاجة تتلامس مع حد الصفحة (كان بيبان شريحة رقيقة تحت)
    let left = Math.max(0, (cap - used) * 0.95);
    if (!qKeys.length || left <= 0) return { extras, gapExtra: 0, filled: used, cap };
    const per = left / qKeys.length;
    qKeys.forEach((k) => {
      const b = items[k];
      const e = Math.min(per, MAX_CARD_STRETCH, b.h * 0.4);
      extras.set(k, e);
      left -= e;
    });
    const gapCount = Math.max(0, qKeys.length - 1);
    // آخر صفحة: نوزّع الفراغ الفاضل على المسافات (بحد أقصى أكبر) عشان ماتطلعش نصها أبيض
    const gapCap = idx === pages.length - 1 ? 14 * MM : MAX_GAP_STRETCH;
    const gapExtra = gapCount ? Math.min(gapCap, left / gapCount) : 0;
    let filled = used + gapExtra * gapCount;
    extras.forEach((e) => { filled += e; });
    return { extras, gapExtra, filled, cap };
  });

  if (typeof onLayout === 'function') {
    onLayout({
      pages: pages.map((items, idx) => ({
        page: idx + 1,
        questions: items.filter((b) => b.type === 'question').length,
        usedMm: Math.round(items.reduce((sum, b) => sum + b.h, 0) / MM),
        filledMm: Math.round(stretchPlan[idx].filled / MM),
        capacityMm: Math.round(stretchPlan[idx].cap / MM),
        fillPct: Math.round((stretchPlan[idx].filled / stretchPlan[idx].cap) * 100),
      })),
      totalPages: pages.length,
    });
  }

  // 3) الرسم: كل صفحة بهيدرها وعنوانها، وشريط القسم بيتكرر لو القسم مكمّل
  pages.forEach((items, pageIndex) => {
    if (pageIndex > 0) doc.addPage();
    // الصفحة الأولى بالهيدر الكامل وبلوك العنوان؛ اللي بعدها هيدر سطر واحد ومن غير عنوان متكرر
    if (pageIndex === 0) {
      r.header();
      r.title(r.docTitle);
      r.infoRow(r.request);
    } else {
      r.miniHeader();
    }
    const first = items[0];
    if (first && first.type === 'question') {
      r.sectionHead(first.gi, first.kind, first.color, first.typeName);
    }
    const plan = stretchPlan[pageIndex];
    items.forEach((b, k) => {
      if (b.type === 'section') {
        // مساحة قسم جديد: نفس رقم الـDOCX (بيتظبط على الفراغ المتاح)
        if (k > 0 && sectionLeadMm > 0) r.y += sectionLeadMm * MM;
        r.sectionHead(b.gi, b.kind, b.color, b.typeName);
      }
      else r.question(b.q, b.number, b.color, withAnswers, plan.extras.get(k) || 0, plan.gapExtra || 0);
    });
  });

  // الفوتر على كل الصفحات
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    r.footer(i - range.start + 1, range.count);
  }

  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  doc.end();
  return done;
}

module.exports = { renderBrandedPdf, shape };
