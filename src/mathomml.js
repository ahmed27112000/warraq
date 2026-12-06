/**
 * تحويل المقاطع الرياضية إلى معادلات OMML حقيقية (Word) بدل نص عادي.
 *
 * التكامل بيتبني كـ MathSubSuperScript على علامة ∫ نفسها: الحدّين بيلزقوا
 * على يمين العلامة (فوق وتحت) زي ورقة الرياضيات، من غير أي شرطة أو مسافة
 * زايدة بينهم وبين العلامة.
 */
const { toDigits } = require('./digits');
const {
  Math: OmmlMath,
  MathRun,
  MathSuperScript,
  MathSubScript,
  MathSubSuperScript,
  MathRadical,
} = require('docx');

// لغة أرقام المعادلة — بتتحدد من لغة الورقة قبل البناء
let DIGIT_LANG = null;
function setDigits(lang) { DIGIT_LANG = lang || null; }

/** MathRun بأرقام لغة الورقة */
function mr(text) { return new MathRun(toDigits(text, DIGIT_LANG)); }

const SUP_MAP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁺': '+', '⁻': '−' };
const SUB_MAP = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9', '₊': '+', '₋': '−' };

const isSup = (ch) => SUP_MAP[ch] !== undefined;
const isSub = (ch) => SUB_MAP[ch] !== undefined;

function readScript(str, i, map) {
  let out = '';
  while (i < str.length && map[str[i]] !== undefined) { out += map[str[i]]; i += 1; }
  return { text: out, next: i };
}

/** يقرأ حدودًا (عليا/سفلى) بعد موضع معيّن: حروف يونيكود أو ^ / _ */
function readLimits(text, i) {
  let sub = '';
  let sup = '';
  for (let guard = 0; guard < 12 && i < text.length; guard += 1) {
    const ch = text[i];
    if (ch === '^' || ch === '_') {
      i += 1;
      let tok = '';
      if (text[i] === '(' || text[i] === '{') {
        const close = text[i] === '(' ? ')' : '}';
        let j = i + 1;
        while (j < text.length && text[j] !== close) { tok += text[j]; j += 1; }
        i = j + 1;
      } else {
        const r = readScript(text, i, ch === '^' ? SUP_MAP : SUB_MAP);
        if (r.text) { tok = r.text; i = r.next; } else { tok = text[i] || ''; i += 1; }
      }
      if (ch === '^') sup += tok; else sub += tok;
      continue;
    }
    if (isSub(ch)) { const r = readScript(text, i, SUB_MAP); sub += r.text; i = r.next; continue; }
    if (isSup(ch)) { const r = readScript(text, i, SUP_MAP); sup += r.text; i = r.next; continue; }
    break;
  }
  return { sub, sup, next: i };
}

/** علامة التكامل مع حدودها — عنصر واحد ملزوق */
function integral(text, i) {
  const { sub, sup, next } = readLimits(text, i + 1);
  const base = [mr('∫')];
  if (sub && sup) {
    return { el: new MathSubSuperScript({ children: base, subScript: [mr(sub)], superScript: [mr(sup)] }), next };
  }
  if (sub) return { el: new MathSubScript({ children: base, subScript: [mr(sub)] }), next };
  if (sup) return { el: new MathSuperScript({ children: base, superScript: [mr(sup)] }), next };
  return { el: mr('∫'), next };
}

/** يقسّم تعبيرًا لمكوّنات: تكاملات، جذور، أسس، ونص عادي */
/** مسافة داخل المعادلة — محرّكات الرندر بتقصّ المسافة العادية في أول المقطع */
function spaceRun() {
  return new MathRun({ text: '\u2009', normalText: true }); // SPACERUN
}

/** يضيف نصًا مقسومًا على المسافات مع مسافة صريحة بين الأجزاء */
function pushText(out, text) {
  const raw = String(text);
  const lead = /^\s/.test(raw);
  const parts = raw.split(/\s+/).filter((p) => p.length);
  parts.forEach((part, i) => {
    if (i || lead) out.push(spaceRun());
    out.push(mr(part));
  });
}

function parseParts(text) {
  // مسار سريع: لو مفيش جذور ولا ^/_ نخليها قطعًا بينها مسافات صريحة
  // (زي المسافة قبل dx) والأسس المكتوبة بحروف يونيكود تفضل ملزوقة في أساسها.
  if (!/[\u221a\u222b^_]/.test(text)) {
    const fast = [];
    pushText(fast, text);
    return fast;
  }

  const out = [];
  let buffer = '';

  const flush = () => {
    if (buffer) { pushText(out, buffer); buffer = ''; }
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (ch === '∫') {
      flush();
      const r = integral(text, i);
      out.push(r.el);
      i = r.next - 1;
      continue;
    }

    // جذر: √(...) أو √x
    if (ch === '√') {
      flush();
      if (text[i + 1] === '(') {
        let depth = 0;
        let j = i + 1;
        for (; j < text.length; j += 1) {
          if (text[j] === '(') depth += 1;
          else if (text[j] === ')') { depth -= 1; if (depth === 0) break; }
        }
        const inner = text.slice(i + 2, j);
        out.push(new MathRadical({ children: parseParts(inner) }));
        i = j;
        continue;
      }
      let j = i + 1;
      let inner = '';
      while (j < text.length && /[A-Za-z0-9.]/.test(text[j])) { inner += text[j]; j += 1; }
      out.push(new MathRadical({ children: [mr(inner || ' ')] }));
      i = j - 1;
      continue;
    }

    // أس/ثابت سفلي بعلامة ^ أو _ على الحرف اللي قبله
    if ((ch === '^' || ch === '_') && buffer) {
      const base = buffer[buffer.length - 1];
      buffer = buffer.slice(0, -1);
      flush();
      const r = readLimits(text, i);
      if (ch === '^' && r.sup) out.push(new MathSuperScript({ children: [mr(base)], superScript: [mr(r.sup)] }));
      else if (ch === '_' && r.sub) out.push(new MathSubScript({ children: [mr(base)], subScript: [mr(r.sub)] }));
      else out.push(mr(base + ch));
      i = r.next - 1;
      continue;
    }

    // أس/ثابت سفلي بحروف يونيكود
    if (isSup(ch) && buffer) {
      const base = buffer[buffer.length - 1];
      buffer = buffer.slice(0, -1);
      flush();
      const r = readScript(text, i, SUP_MAP);
      out.push(new MathSuperScript({ children: [mr(base)], superScript: [mr(r.text)] }));
      i = r.next - 1;
      continue;
    }
    if (isSub(ch) && buffer) {
      const base = buffer[buffer.length - 1];
      buffer = buffer.slice(0, -1);
      flush();
      const r = readScript(text, i, SUB_MAP);
      out.push(new MathSubScript({ children: [mr(base)], subScript: [mr(r.text)] }));
      i = r.next - 1;
      continue;
    }

    buffer += ch;
  }
  flush();
  return out;
}

/** مقطع رياضي كامل جاهز للفقرة */
function mathElement(src) {
  const text = String(src || '').trim();
  if (!text) return null;
  const parts = parseParts(text);
  if (!parts.length) return null;
  return new OmmlMath({ children: parts });
}

module.exports = { mathElement, parseParts, setDigits };
