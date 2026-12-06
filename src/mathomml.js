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
  MathIntegral,
  MathFraction,
  MathSquareBrackets,
  MathRoundBrackets,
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
  if (!raw.trim()) return;
  const lead = /^\s/.test(raw);
  const parts = raw.split(/\s+/).filter((p) => p.length);
  parts.forEach((part, i) => {
    if (i || lead) out.push(spaceRun());
    // كسر حقيقي فوق بعضه: 44/3 أو x³/3 (m:f)
    const fr = part.match(/^([^/]+)\/([^/]+)$/);
    if (fr && /[\d\u0660-\u0669\u06F0-\u06F9]/.test(part)) {
      out.push(new MathFraction({
        numerator: parseParts(fr[1]),
        denominator: parseParts(fr[2]),
        type: 'stacked',
      }));
      return;
    }
    out.push(mr(part));
  });
}

function parseParts(text) {
  // مسار سريع: لو مفيش جذور ولا ^/_ نخليها قطعًا بينها مسافات صريحة
  // (زي المسافة قبل dx) والأسس المكتوبة بحروف يونيكود تفضل ملزوقة في أساسها.
  if (!/[\u221a\u222b^_\u00b9\u00b2\u00b3\u2070-\u2079\u2080-\u2089]/.test(text)) {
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

    // أس على قوس: (3x² + 2)² — القوس كله يبقى الأساس، مش آخر حرف بس
    if ((ch === '^' || ch === '_') && buffer.trim().endsWith(')')) {
      const buf = buffer;
      let depth = 0;
      let start = -1;
      for (let j = buf.length - 1; j >= 0; j -= 1) {
        if (buf[j] === ')') depth += 1;
        else if (buf[j] === '(') { depth -= 1; if (depth === 0) { start = j; break; } }
      }
      if (start >= 0) {
        const pre = buf.slice(0, start);
        const group = buf.slice(start);
        buffer = '';
        flush();
        if (pre) pushText(out, pre);
        const base = new MathRoundBrackets({ children: parseParts(group.slice(1, -1)) });
        const r = readLimits(text, i);
        if (ch === '^' && r.sup) out.push(new MathSuperScript({ children: [base], superScript: [mr(r.sup)] }));
        else if (ch === '_' && r.sub) out.push(new MathSubScript({ children: [base], subScript: [mr(r.sub)] }));
        else out.push(base);
        i = r.next - 1;
        continue;
      }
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

/* ------------------- حدود التكامل كشكل رياضي حقيقي ------------------- */

// «from x = 1 to x = 3» / «from 1 to 3» / «من س = ١ إلى س = ٣» كلها بتتحول
// لعلامة واحدة ⟦حد سفلي|حد علوي⟧ قبل التحليل، وبعدها بتتلزق على ∫ أو على القوس.
const LIMIT_TOK = String.raw`[^\s,.;|⟧]+`;
const CANON_RULES = [
  [new RegExp(String.raw`\bfrom\s+x\s*=\s*(${LIMIT_TOK})\s+to\s+x\s*=\s*(${LIMIT_TOK})`, 'gi'), '⟦$1|$2⟧'],
  [new RegExp(String.raw`\bfrom\s+(${LIMIT_TOK})\s+to\s+(${LIMIT_TOK})`, 'gi'), '⟦$1|$2⟧'],
  [new RegExp(String.raw`من\s+س\s*=\s*(${LIMIT_TOK})\s+إلى\s+س\s*=\s*(${LIMIT_TOK})`, 'g'), '⟦$1|$2⟧'],
  [new RegExp(String.raw`من\s+(${LIMIT_TOK})\s+إلى\s+(${LIMIT_TOK})`, 'g'), '⟦$1|$2⟧'],
];

function canonLimits(text) {
  let out = String(text || '');
  CANON_RULES.forEach(([re, rep]) => { out = out.replace(re, rep); });
  return out;
}

/** حد ككسر لو مكتوب a/b، وإلا رقم/حرف عادي */
function boundParts(tok) {
  const t = String(tok || '').trim();
  const m = t.match(/^([^/]+)\/([^/]+)$/);
  if (m) return [new MathFraction({ numerator: parseParts(m[1]), denominator: parseParts(m[2]), type: 'stacked' })];
  return parseParts(t);
}

/** ∫ مع الحدود فوق وتحت العلامة (m:nary) — التكامل كله عنصر واحد */
function buildIntegral(integrand, low, high) {
  const opts = { children: parseParts(String(integrand || '').trim()), limits: 'aboveBelow' };
  if (low) opts.subScript = boundParts(low);
  if (high) opts.superScript = boundParts(high);
  return new MathIntegral(opts);
}

/** [تعبير] بحدود فوق وتحت (m:sSubSup فوق m:d) */
function buildBracketLimits(inner, low, high) {
  const base = new MathSquareBrackets({ children: parseParts(inner) });
  if (low && high) {
    return new MathSubSuperScript({ children: [base], subScript: boundParts(low), superScript: boundParts(high) });
  }
  if (low) return new MathSubScript({ children: [base], subScript: boundParts(low) });
  if (high) return new MathSuperScript({ children: [base], superScript: boundParts(high) });
  return base;
}

const INTEGRAL_WITH_BOUNDS = /∫([^∫⟦]*?)\s*⟦([^|⟧]*)\|([^⟧]*)⟧/g;
const BRACKET_WITH_BOUNDS = /\[([^\[\]]*)\]\s*⟦([^|⟧]*)\|([^⟧]*)⟧/g;

/** النص → مكوّنات OMML كاملة (تكاملات، أقواس بحدود، كسور، أسس) */
function mathParts(text) {
  const canon = canonLimits(text);
  const out = [];
  const pushPlain = (chunk) => {
    if (!chunk) return;
    const rest = chunk.replace(/⟦[^⟧]*⟧/g, ' ');
    if (rest.trim()) out.push(...parseParts(rest));
  };

  // نلقط التكاملات والأقواس بالحدود بالترتيب اللي جايين بيه في النص
  const hits = [];
  let m;
  INTEGRAL_WITH_BOUNDS.lastIndex = 0;
  while ((m = INTEGRAL_WITH_BOUNDS.exec(canon))) hits.push({ i: m.index, len: m[0].length, el: buildIntegral(m[1], m[2], m[3]) });
  BRACKET_WITH_BOUNDS.lastIndex = 0;
  while ((m = BRACKET_WITH_BOUNDS.exec(canon))) hits.push({ i: m.index, len: m[0].length, el: buildBracketLimits(m[1], m[2], m[3]) });
  hits.sort((a, b) => a.i - b.i);

  let pos = 0;
  hits.forEach((hit) => {
    if (hit.i < pos) return;
    pushPlain(canon.slice(pos, hit.i));
    out.push(hit.el);
    pos = hit.i + hit.len;
  });
  pushPlain(canon.slice(pos));
  return out;
}

const TOKEN_MATH = /[\u222b\u221a^]|\d\s*\/\s*\d|[\u00b9\u00b2\u00b3\u2070-\u2079\u2080-\u2089]/;

/**
 * يقسّم نص السؤال/الإجابة لمقاطع: نص عادي يتكتب TextRun، ورياضيات تتحول
 * oMath لوحدها. كده الكلمات زي "Evaluate" تفضل نص حقيقي مش جوه المعادلة.
 */
function mathSegments(text) {
  const canon = canonLimits(text);
  const hits = [];
  let m;
  INTEGRAL_WITH_BOUNDS.lastIndex = 0;
  while ((m = INTEGRAL_WITH_BOUNDS.exec(canon))) hits.push({ i: m.index, len: m[0].length, el: buildIntegral(m[1], m[2], m[3]) });
  BRACKET_WITH_BOUNDS.lastIndex = 0;
  while ((m = BRACKET_WITH_BOUNDS.exec(canon))) hits.push({ i: m.index, len: m[0].length, el: buildBracketLimits(m[1], m[2], m[3]) });
  hits.sort((a, b) => a.i - b.i);

  const segs = [];
  const addText = (chunk) => {
    String(chunk || '').replace(/⟦[^⟧]*⟧/g, ' ').split(/(\s+)/).forEach((tok) => {
      if (!tok) return;
      if (!tok.trim()) { segs.push({ t: 'text', v: tok }); return; }
      if (TOKEN_MATH.test(tok)) {
        const last = segs[segs.length - 1];
        if (last && last.t === 'math' && last.open) { last.src += tok; return; }
        segs.push({ t: 'math', src: tok, open: true });
        return;
      }
      segs.push({ t: 'text', v: tok });
    });
    const last = segs[segs.length - 1];
    if (last && last.t === 'math') last.open = false;
  };

  let pos = 0;
  hits.forEach((hit) => {
    if (hit.i < pos) return;
    addText(canon.slice(pos, hit.i));
    segs.push({ t: 'parts', parts: [hit.el] });
    pos = hit.i + hit.len;
  });
  addText(canon.slice(pos));

  return segs.map((sg) => (sg.t === 'math' ? { t: 'parts', parts: parseParts(sg.src) } : sg))
    .filter((sg) => sg.t === 'text' ? sg.v !== '' : (sg.parts && sg.parts.length));
}

/** مقطع رياضي كامل جاهز للفقرة */
function mathElement(src) {
  const text = String(src || '').trim();
  if (!text) return null;
  const parts = mathParts(text);
  if (!parts.length) return null;
  return new OmmlMath({ children: parts });
}

module.exports = { Math: OmmlMath, mathElement, mathParts, mathSegments, parseParts, canonLimits, setDigits };
