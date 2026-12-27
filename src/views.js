'use strict';
const { toDigits } = require('./digits');

/**
 * كل صفحات الواجهة بتتبني هنا كـ HTML جاهز من السيرفر (بدون أي build step).
 */

const fs = require('node:fs');
const path = require('node:path');
const { calcCost } = require('./pricing');
const { detectSheetLang, lettersFor, labelsFor, latinName, subjectEn, titleForLang } = require('./sheetlang');
const { kindOf: sectionKindOf, sectionKey, sectionTitle: sectionTitleFor } = require('./sections');

const BRAND = process.env.BRAND_NAME || 'ورّاق';

/* نسخة الأصول: بتتغير مع كل تشغيل (كل ديبلوي) علشان المتصفح ما يخدمش CSS قديم */
const ASSET_V = Date.now().toString(36);

/* ------------------------- هوية المادة والـwatermark ------------------------ */
const WM_FILES = {
  math: 'warraq-wm-math-dd65c5cb.svg',
  social: 'warraq-wm-social-d959c6e0.svg',
  physics: 'warraq-wm-physics-d00fc976.svg',
  chem: 'warraq-wm-chem-da914e42.svg',
  admin: 'warraq-wm-admin-7f00a405.svg',
};
const WM_CACHE = {};

/** بيرجّع الـSVG نفسه (مش <img>) علشان يورث لون المادة عن طريق currentColor */
function watermark(kind) {
  const key = WM_FILES[kind] ? kind : 'admin';
  if (WM_CACHE[key] !== undefined) return WM_CACHE[key];
  let svg = '';
  try {
    svg = fs.readFileSync(path.join(__dirname, '..', 'public', 'wm', WM_FILES[key]), 'utf8')
      .replace(/<svg\b([^>]*)>/, (m, attrs) => `<svg class="wm"${attrs.replace(/\sclass="[^"]*"/, '')}>`);
  } catch (e) {
    svg = '';
  }
  WM_CACHE[key] = svg;
  return svg;
}

/** اسم المادة → كلاس التصميم + شكل الـwatermark */
function subjectTheme(name) {
  const n = String(name || '').trim();
  if (n.includes('رياض')) return { cls: 's-math', wm: 'math', icon: '∑' };
  if (n.includes('دراس') || n.includes('اجتماع')) return { cls: 's-social', wm: 'social', icon: '◎' };
  if (n.includes('فيز')) return { cls: 's-physics', wm: 'physics', icon: '⚛' };
  if (n.includes('كيم')) return { cls: 's-chem', wm: 'chem', icon: '⚗' };
  return { cls: 's-admin', wm: 'admin', icon: 'و' };
}

/* --------------------------------- helpers -------------------------------- */

const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو',
  'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/**
 * النص العربي المخلوط برموز رياضية بيتلخبط في الـbidi (الأقواس والكسور بتتقلب).
 * الدالة دي بتلف كل مقطع رياضي في عنصر LTR معزول، والباقي بيفضل عربي RTL.
 */
const MATH_TOKEN = /[0-9\u0660-\u0669A-Za-z+\-\u2212\u00d7\u00f7\u00b1=<>\u2264\u2265/\\^()\u221a\u03c0\u221e\u2248\u2260\u00b2\u00b3\u00b9\u2190-\u2193\u21d0-\u21d3\u2194\u222b\u222c\u222d\u2211\u220f\u2220\u2032\u2033\u00b0\u2261\u2243\u00bd\u00bc\u00be\u2070-\u209f]/;

let MATH_LANG = 'ar';
const SUP_CH = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁺': '+', '⁻': '−' };
const SUB_CH = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9', '₊': '+', '₋': '−' };
// الأس والحدود السفلية عناصر sup/sub حقيقية (مش حروف Unicode) زي الوورد بالظبط
function mathScripts(html) {
  const wrap = (map, tag) => (m) => `<${tag}>${toDigits([...m].map((c) => map[c]).join(''), MATH_LANG)}</${tag}>`;
  return html
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, wrap(SUP_CH, 'sup'))
    .replace(/[₀₁₂₃₄₅₆₇₈₉₊₋]+/g, wrap(SUB_CH, 'sub'))
    .replace(/\^(\{[^}]*\}|\([^)]*\)|[\w+−-]+)/g, (m, g) => `<sup>${toDigits(g.replace(/^[{(]|[})]$/g, ''), MATH_LANG)}</sup>`)
    .replace(/_(\{[^}]*\}|\([^)]*\)|[\w+−-]+)/g, (m, g) => `<sub>${toDigits(g.replace(/^[{(]|[})]$/g, ''), MATH_LANG)}</sub>`);
}

/* ---------------- رياضيات حقيقية في الـHTML: حدود فوق/تحت وكسور ---------------- */
const LIM_TOK = '[^\\s,.;|⟧]+';
const CANON_LIMIT_RULES = [
  [new RegExp(`\\bfrom\\s+x\\s*=\\s*(${LIM_TOK})\\s+to\\s+x\\s*=\\s*(${LIM_TOK})`, 'gi'), '⟦$1|$2⟧'],
  [new RegExp(`\\bfrom\\s+(${LIM_TOK})\\s+to\\s+(${LIM_TOK})`, 'gi'), '⟦$1|$2⟧'],
  [new RegExp(`من\\s+س\\s*=\\s*(${LIM_TOK})\\s+إلى\\s+س\\s*=\\s*(${LIM_TOK})`, 'g'), '⟦$1|$2⟧'],
  [new RegExp(`من\\s+(${LIM_TOK})\\s+إلى\\s+(${LIM_TOK})`, 'g'), '⟦$1|$2⟧'],
];
function canonLimitsHtml(text) {
  let out = String(text || '');
  CANON_LIMIT_RULES.forEach(([re, rep]) => { out = out.replace(re, rep); });
  return out;
}

/** كسر a/b ككسر فوق بعضه */
function fracHtml(tok) {
  const m = String(tok).match(/^([^/]+)\/([^/]+)$/);
  if (!m) return null;
  return `<span class="frac"><span class="frac-num">${mathScripts(esc(m[1]))}</span><span class="frac-den">${mathScripts(esc(m[2]))}</span></span>`;
}

/** علامة رياضية بحدود فوق وتحت — MathML (كروم بيرسمها صح وبتتطبع vector) */
function limitsHtml(symHtml, low, high) {
  const inner = String(symHtml).replace(/<[^>]+>/g, '');
  return `<math class="nary-math" displaystyle="true" dir="ltr">`
    + `<munderover><mo>${esc(inner)}</mo><mn>${esc(String(low))}</mn><mn>${esc(String(high))}</mn></munderover>`
    + '</math>';
}

/**
 * نص فيه رياضيات → HTML: ∫ بحدود فوق وتحت، [تعبير] بحدود، وكسور فوق بعضها.
 * الكلام العادي بيفضل نص.
 */
function mathHtml(value) {
  const canon = canonLimitsHtml(value);
  const re = /∫\s*([^∫⟦]*?)\s*⟦([^|⟧]*)\|([^⟧]*)⟧|\[([^\[\]]*)\]\s*⟦([^|⟧]*)\|([^⟧]*)⟧/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(canon))) {
    out += plainMathHtml(canon.slice(last, m.index));
    if (m[1] !== undefined) {
      const integrand = plainMathHtml(m[1]);
      out += limitsHtml('∫', m[2], m[3]) + `<span class="math" dir="ltr">${integrand}</span>`;
    } else {
      out += `<math class="nary-math" dir="ltr"><msubsup>`
        + `<mrow><mo>[</mo><mtext>${esc(String(m[4]).trim())}</mtext><mo>]</mo></mrow>`
        + `<mn>${esc(String(m[5]))}</mn><mn>${esc(String(m[6]))}</mn></msubsup></math>`;
    }
    last = m.index + m[0].length;
  }
  out += plainMathHtml(canon.slice(last));
  return out;
}

/** النص العادي جوه تعبير رياضي: كسور + أسس، بدون التفاف */
function plainMathHtml(chunk) {
  const raw = String(chunk || '').replace(/⟦[^⟧]*⟧/g, ' ');
  if (!raw.trim()) return raw ? ' ' : '';
  return raw.split(/(\s+)/).map((tok) => {
    if (!tok) return '';
    if (/^\s+$/.test(tok)) return ' ';
    const f = fracHtml(tok);
    if (f) return f;
    return mathScripts(esc(tok));
  }).join('');
}

function mathSafe(value) {
  const text = String(value ?? '');
  if (!text) return '';
  // رياضيات حقيقية (حدود تكامل فوق/تحت، كسور): تتولي قبل المسار العادي
  if (/∫|from\s+x\s*=|من\s+س\s*=|\d\s*\/\s*\d/.test(text)) {
    return mathHtml(text);
  }

  const tokens = text.split(/(\s+)/);
  let out = '';
  let buffer = [];

  const flush = () => {
    if (!buffer.length) return;
    let content = buffer.join('');
    const trailing = /\s+$/.test(content);
    content = content.replace(/\s+$/, '');
    // المسافات جوه التعبير بتبقى غير قابلة للكسر عشان ما تتشالش في تصوير الـcanvas
    if (content) out += `<span class="math" dir="ltr">${mathScripts(esc(content)).replace(/ /g, '\u00a0')}</span>`;
    if (trailing) out += ' ';
    buffer = [];
  };

  tokens.forEach((token) => {
    if (!token) return;
    if (/^\s+$/.test(token)) {
      if (buffer.length) buffer.push(token);
      else out += token;
      return;
    }
    if (MATH_TOKEN.test(token)) {
      buffer.push(token);
      return;
    }
    flush();
    out += esc(token);
  });
  flush();
  return out;
}

function num(value) {
  return new Intl.NumberFormat('en-US').format(Number(value) || 0);
}

// حروف الاختيارات: الورقة كلها بحروف واحدة (الرياضيات والإنجليزي لاتيني،
// والباقي عربي) — نفس الحروف في المتن وفي سطر الإجابة.
const LETTERS_AR = ['أ', 'ب', 'ج', 'د', 'هـ', 'و'];
const LETTERS_EN = ['A', 'B', 'C', 'D', 'E', 'F'];
function latinDominant(text) {
  const t = String(text || '');
  return (t.match(/[A-Za-z]/g) || []).length > (t.match(/[\u0600-\u06FF]/g) || []).length;
}
function lettersForSheet(subject) { return lettersFor(detectSheetLang({ brand: { subject } })); }
function letterIndex(ch) {
  const c = String(ch || '').trim();
  const en = LETTERS_EN.indexOf(c.toUpperCase());
  return en >= 0 ? en : LETTERS_AR.indexOf(c);
}
function answerHead(L, i) { return `${L[i] || i + 1}${L === LETTERS_AR ? ' - ' : ') '}`; }

// عناوين الورقة بلغة المادة — نفس اللي في ملف الوورد
function pdfLabels(isLatin) {
  if (!isLatin) {
    return {
      answer: 'الإجابة', model: 'نموذج الإجابة', student: 'نسخة الطالب', end: 'انتهت الأسئلة',
      score: 'الدرجة النهائية', sign: 'توقيع المصحح', page: 'صفحة', of: 'من', preparing: 'جاري تجهيز صفحة',
      subject: 'المادة', time: 'الزمن', marks: 'الدرجة',
      marksOf: (n) => `(${num(n)} درجة)`,
    };
  }
  return {
    answer: 'Answer', model: 'Answer key', student: 'Student copy', end: 'End of questions',
    score: 'Total score', sign: 'Examiner signature', page: 'Page', of: 'of', preparing: 'Preparing page',
    subject: 'Subject', time: 'Time', marks: 'Marks',
    marksOf: (n) => `(${num(n)} mark${Number(n) === 1 ? '' : 's'})`,
  };
}

// حرف الاختيار: اللاتيني بيتحط في جزيرة LTR عشان الأقواس ما تتقلبش جوه سطر عربي
// حدود التكامل في الإجابة بتتكتب زي السؤال بالظبط: «from x = 1 to x = 3» مش «from 1 to 3».
// تصحيح عرض وقت الرندر بس — بيانات الطلب ما بتتغيرش.
const LIMITS_RE = /\bfrom\s+(−?-?\d+(?:\s*\/\s*\d+)?)\s+to\s+(−?-?\d+(?:\s*\/\s*\d+)?)/g;
function limitsMatch(answer, questionText) {
  const q = String(questionText || '');
  if (!/from\s+x\s*=/.test(q)) return answer;
  return String(answer).replace(LIMITS_RE, (m, a, b) => `from x = ${a} to x = ${b}`);
}

function optHead(L, i) {
  const letter = L[i] || String(i + 1);
  return L === LETTERS_AR
    ? `<span class="pdf-circle">${esc(letter)}</span> `
    : `<span class="pdf-circle math" dir="ltr">${esc(letter)}</span> `;
}

/** يحوّل وقت قاعدة البيانات لوقت القاهرة بصيغة عربية. */
function fmtDate(value, { withTime = true } = {}) {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return '—';
  const cairo = new Date(d.getTime() + 2 * 60 * 60 * 1000);
  const date = `${cairo.getUTCDate()} ${AR_MONTHS[cairo.getUTCMonth()]} ${cairo.getUTCFullYear()}`;
  if (!withTime) return date;
  let h = cairo.getUTCHours();
  const m = String(cairo.getUTCMinutes()).padStart(2, '0');
  const suffix = h < 12 ? 'ص' : 'م';
  h = h % 12 || 12;
  return `${date} · ${h}:${m} ${suffix}`;
}

function fmtSize(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} بايت`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} ك.ب`;
  return `${(b / (1024 * 1024)).toFixed(1)} م.ب`;
}

const STATUS = {
  pending: { label: 'جديد', cls: 'pending' },
  in_progress: { label: 'جاري التنفيذ', cls: 'progress' },
  delivered: { label: 'جاهز للتحميل', cls: 'delivered' },
  completed: { label: 'مكتمل', cls: 'completed' },
  rejected: { label: 'مرفوض', cls: 'rejected' },
};

const ANSWER_KINDS = {
  options: 'اختيارات',
  truefalse: 'صح/خطأ',
  text: 'إجابة نصية',
};

const FLASH = {
  login_failed: ['err', 'اسم المستخدم أو كلمة السر غلط.'],
  logged_out: ['ok', 'تم تسجيل الخروج.'],
  request_created: ['ok', 'تم إرسال الطلب. اتقبل على طول، واتحجز مبلغه من رصيدك لحد ما يتسلّم.'],
  request_started: ['ok', 'الطلب بقى «جاري التنفيذ».'],
  reaped: ['ok', 'تم فحص الطلبات المتعطلة.'],
  delivery_qa_failed: ['err', 'الملفات مانجحتش الفحص (خط/cantSplit/حجم خط) — الطلب مااتسلّمش.'],
  request_delivered: ['ok', 'تم التسليم وخصم الكريديت من رصيد المدرس.'],
  delivery_started: ['ok', 'بدأنا تجهيز الملفات في الخلفية — هتظهر هنا خلال دقيقة أو دقيقتين، والصفحة بتتحدّث لوحدها.'],
  delivery_running: ['ok', 'الملفات بتتجهّز دلوقتي — استنى شوية والصفحة هتتحدّث لوحدها.'],
  request_rejected: ['ok', 'تم رفض الطلب. مفيش أي خصم.'],
  request_archived: ['ok', 'الطلب اتأرشف. الكريديت والملفات زي ما هما، وتقدر ترجّعه من الأرشيف.'],
  request_deleted: ['ok', 'الطلب اتحذف نهائيًا هو وملفاته من التخزين.'],
  delete_confirm_required: ['err', 'الحذف محتاج تأكيد: اكتب رقم الطلب في الخانة وبعدها اضغط حذف.'],
  request_restored: ['ok', 'الطلب رجع من الأرشيف.'],
  credit_added: ['ok', 'تم شحن رصيد المدرس.'],
  teacher_created: ['ok', 'تم إنشاء حساب المدرس.'],
  teacher_is_test: ['ok', 'الحساب بقى حساب اختبار — التسليم منه مش بيخصم كريديت.'],
  teacher_not_test: ['ok', 'الحساب رجع حساب عادي — التسليم بيخصم كريديت.'],
  teacher_blocked: ['ok', 'تم إيقاف استقبال الطلبات من المدرس.'],
  teacher_unblocked: ['ok', 'تم تشغيل استقبال الطلبات من المدرس.'],
  global_off: ['ok', 'تم إيقاف استقبال الطلبات من الكل.'],
  global_on: ['ok', 'تم تشغيل استقبال الطلبات من الكل.'],
  settings_saved: ['ok', 'تم حفظ الإعدادات.'],
  insufficient_credits: ['err', 'رصيدك المتاح مش كافي. الطلب محتاج {1} كريديت والمتاح عندك {2} كريديت.'],
  ready_empty: ['err', 'اختارت «أسئلة جاهزة» — الزق نص الأسئلة أو ارفع ملفها الأول.'],
  content_empty: ['err', 'الطلب محتاج محتوى — ارفع ملف الدرس أو الزق نص المحتوى الأول.'],
  source_unreadable: ['err', 'مقدرناش نقرأ الملف اللي رفعته (يمكن سكان أو صور). ارفع نسخة فيها نص (Word أو PDF نصي) أو الزق المحتوى في الخانة.'],
  question_edited: ['ok', 'نص السؤال اتعدّل.'],
  delivery_incomplete: ['err', 'التسليم الكامل محتاج كل الأسئلة مسجلة الأول — كمّل الأسئلة الناقصة أو استخدم التسليم الجزئي.'],
  account_blocked: ['err', 'استقبال الطلبات موقوف لحسابك مؤقتًا. كلّم الأدمن.'],
  requests_closed: ['err', 'استقبال الطلبات متوقف حاليًا من إدارة المنصة.'],
  delivery_no_credits: ['err', 'رصيد المدرس مش كافي لتسليم الطلب ده. لازم شحن الأول.'],
  delivery_reissued: ['ok', 'تمت إعادة التسليم: السيرفر ولّد Word + PDF من الأسئلة المسجلة واستبدل النسخ المولّدة القديمة.'],
  delivery_reissue_failed: ['err', 'إعادة التسليم ماكملتش — راجع الطلب وحاول تاني.'],
  delivery_pdf_required: ['err', 'التسليم لازم يطلع Word + PDF مع بعض. نزّل الـPDF من صفحة الطباعة (زرار تحميل PDF) وارفعه مع التسليم.'],
  invalid_input: ['err', 'راجع البيانات المدخلة وحاول تاني.'],
  slogan_required: ['err', 'السلوجان مطلوب — اكتب سلوجان المدرس (حتى 40 حرف) قبل الحفظ.'],
  not_found: ['err', 'الطلب مش موجود.'],
  no_change: ['err', 'الإجراء ده مش متاح على الطلب في حالته الحالية — مفيش حاجة اتغيرت.'],
  password_changed: ['ok', 'تم تغيير كلمة السر.'],
  weak_password: ['err', 'كلمة السر لازم تكون 8 حروف على الأقل.'],
  username_taken: ['err', 'اسم الدخول ده مستخدم بالفعل.'],
  password_wrong: ['err', 'كلمة السر الحالية غلط.'],
  password_mismatch: ['err', 'كلمة السر الجديدة وتأكيدها مش متطابقين.'],
  teacher_password_set: ['ok', 'تم تعيين كلمة سر جديدة للمدرس.'],
  teacher_archived: ['ok', 'تمت أرشفة المدرس — الدخول اتقفل، وكل طلباته وسجل الكريديت وملفاته زي ما هي.'],
  teacher_restored: ['ok', 'تم استرجاع المدرس — يقدر يدخل ويستقبل طلبات تاني.'],
  account_archived: ['err', 'الحساب ده مؤرشف. كلّم إدارة المنصة لو محتاج ترجعه.'],
  progress_saved: ['ok', 'تم تحديث تقدّم الشغل على الطلب.'],
  question_added: ['ok', 'تمت إضافة السؤال.'],
  question_duplicate: ['err', 'السؤال ده موجود بالفعل في نفس الورقة بنفس النص.'],
  question_invalid_answer: ['err', 'الإجابة الصحيحة لازم تكون موجودة وجوّه الاختيارات (أو صح/خطأ للسؤال الصح والخطأ).'],
  delivery_questions_invalid: ['err', 'مش هينفع التسليم: الورقة فيها أسئلة مكررة أو إجابة صحيحة ناقصة/برّه الاختيارات. صلّح الأسئلة الأول.'],
  question_deleted: ['ok', 'تم حذف السؤال.'],
  stop_requested: ['ok', 'تم إرسال طلب الاكتفاء للأدمن.'],
  stop_rejected: ['ok', 'تم رفض الاكتفاء — الطلب رجع يكمل عادي.'],
  request_completed: ['ok', 'تم إغلاق الطلب كمكتمل.'],
  subject_added: ['ok', 'تمت إضافة المادة.'],
  type_added: ['ok', 'تمت إضافة نوع السؤال.'],
  type_exists: ['err', 'فيه نوع سؤال بنفس الاسم في مادتك بالفعل.'],
  no_subject: ['err', 'مادتك مش متحددة عند الأدمن — كلّم الأدمن يحددها الأول.'],
  type_saved: ['ok', 'تم حفظ نوع السؤال.'],
  type_deleted: ['ok', 'تم حذف نوع السؤال.'],
  type_toggled: ['ok', 'تم تغيير حالة نوع السؤال.'],
  no_subjects: ['err', 'لازم تضيف مادة الأول من الإعدادات.'],
  login_throttled: ['err', 'محاولات دخول كتير. استنى ربع ساعة وحاول تاني.'],
  brand_saved: ['ok', 'تم حفظ هويتك البصرية.'],
  logo_removed: ['ok', 'تم حذف اللوغو.'],
  branding_locked: ['err', 'تعديل الهوية مقفول لحسابك — كلّم الأدمن.'],
  template_added: ['ok', 'تمت إضافة القالب.'],
  template_saved: ['ok', 'تم حفظ القالب.'],
  template_deleted: ['ok', 'تم حذف القالب.'],
  reference_added: ['ok', 'تم رفع صورة التصميم المرجعي.'],
  reference_removed: ['ok', 'تم حذف صورة التصميم المرجعي.'],
  design_saved: ['ok', 'تم حفظ قالب الديزاين — الورق الجاي هيتولّد بيه.'],
  design_reset: ['ok', 'رجّعت الورق للقالب المعتمد.'],
  design_invalid: ['err', 'قالب الديزاين مش مفهوم — جرّب تاني.'],
};

function flashBlock(code) {
  if (!code) return '';
  const parts = String(code).split('|');
  const base = parts.shift();
  const extra = String(base || '').split('+').filter(Boolean);
  const main = extra.shift() || '';
  const blocks = [];
  if (FLASH[main]) {
    const [kind, raw] = FLASH[main];
    const text = parts.reduce((acc, val, i) => acc.split(`{${i + 1}}`).join(val), raw);
    blocks.push(`<div class="flash flash-${kind}" role="status">${esc(text)}</div>`);
  }
  // تحذيرات إضافية بتيجي مع نفس الـflash (زي ملف مش مقروء)
  extra.forEach((code2) => {
    if (!FLASH[code2]) return;
    const [kind2, raw2] = FLASH[code2];
    blocks.push(`<div class="flash flash-${kind2}" role="status">${esc(raw2)}</div>`);
  });
  return blocks.join('');
}

function statusBadge(status) {
  const meta = STATUS[status] || { label: status, cls: 'pending' };
  return `<span class="badge badge-${meta.cls}"><i></i>${esc(meta.label)}</span>`;
}

function stopBadge(req) {
  if (!req.stop_requested_at) return '';
  return '<span class="badge badge-stop"><i></i>طلب اكتفاء</span>';
}

function itemsSummary(items, key = 'requested') {
  const parts = (items || [])
    .filter((item) => Number(item[key]) > 0)
    .map((item) => `${num(item[key])} ${item.type_name}`);
  return parts.join(' + ') || '—';
}

function sumBy(items, key) {
  return (items || []).reduce((sum, item) => sum + (Number(item[key]) || 0), 0);
}

function progressPct(items) {
  const total = sumBy(items, 'requested');
  if (!total) return 0;
  return Math.max(0, Math.min(100, Math.round((sumBy(items, 'generated') / total) * 100)));
}

/* ---------------------------------- layout -------------------------------- */

function layout({ title, user, active = '', body, flash = '', csrf = '', theme = null }) {
  if (!theme && user && user.role === 'admin') theme = subjectTheme(null);
  const nav = user && user.role === 'admin'
    ? [
      { href: '/admin', label: 'الطلبات', key: 'requests' },
      { href: '/admin/teachers', label: 'المدرسون', key: 'teachers' },
      { href: '/admin/ledger', label: 'سجل الكريديت', key: 'ledger' },
      { href: '/admin/settings', label: 'الإعدادات', key: 'settings' },
      { href: '/admin/templates', label: 'القوالب', key: 'templates' },
      { href: '/account', label: 'الحساب', key: 'account' },
    ]
    : user
      ? [
        { href: '/teacher', label: 'طلباتي', key: 'home' },
        { href: '/teacher/new', label: 'طلب جديد', key: 'new' },
        { href: '/teacher/subject', label: 'مادتي', key: 'subject' },
        { href: '/teacher/brand', label: 'هويتي', key: 'brand' },
        { href: '/account', label: 'الحساب', key: 'account' },
      ]
      : [];

  const navHtml = nav.map((item) => `
      <a class="nav-link ${active === item.key ? 'is-active' : ''}" href="${item.href}">${esc(item.label)}</a>`).join('');

  const userChip = user ? `
    <div class="user-chip">
      <span class="avatar">${esc((user.name || '?').trim().charAt(0))}</span>
      <span class="user-meta">
        <strong>${esc(user.name)}</strong>
        <small>${user.role === 'admin' ? 'أدمن' : 'مدرس'}</small>
      </span>
      <form method="post" action="/logout" class="logout-form">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <button class="btn btn-ghost btn-sm" type="submit">خروج</button>
      </form>
    </div>` : '';

  if (theme) {
    const tabs = user && user.role === 'admin'
      ? [
        { href: '/admin', label: 'الطلبات', key: 'requests', icon: 'M4 2.6h7l3.2 3.2v12H4zM11 2.6v3.2h3.2' },
        { href: '/admin/teachers', label: 'المدرسون', key: 'teachers', icon: 'M9 6.4a2.9 2.9 0 1 0 0-5.8 2.9 2.9 0 0 0 0 5.8zM3.4 16c.7-3 2.9-4.6 5.6-4.6s4.9 1.6 5.6 4.6' },
        { href: '/admin/ledger', label: 'الكريديت', key: 'ledger', icon: 'M3 4.6h12M3 9h12M3 13.4h8' },
        { href: '/admin/settings', label: 'الإعدادات', key: 'settings', icon: 'M9 11.4a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8zM9 2.6v1.8M9 13.6v1.8M2.6 9h1.8M13.6 9h1.8' },
        { href: '/account', label: 'الحساب', key: 'account', icon: 'M9 6.4a2.9 2.9 0 1 0 0-5.8 2.9 2.9 0 0 0 0 5.8zM3.4 16c.7-3 2.9-4.6 5.6-4.6s4.9 1.6 5.6 4.6' },
      ]
      : [
        { href: '/teacher', label: 'طلباتي', key: 'home', icon: 'M4 2.6h7l3.2 3.2v12H4zM11 2.6v3.2h3.2' },
        { href: '/teacher/new', label: 'طلب جديد', key: 'new', icon: 'M9 5.9v6.2M5.9 9h6.2M9 2.6a6.4 6.4 0 1 0 0 12.8A6.4 6.4 0 0 0 9 2.6z' },
        { href: '/teacher/subject', label: 'مادتي', key: 'subject', icon: 'M3 4.6h5v10.8H3zM10 4.6h5v10.8h-5z' },
        { href: '/teacher/brand', label: 'هويتي', key: 'brand', icon: 'M9 2.6a6.4 6.4 0 0 0 0 12.8c1.2 0 1.6-.9 1.3-1.8-.4-1.1.4-1.9 1.5-1.9h1.3c1.2 0 2-.9 1.9-2.1A6.4 6.4 0 0 0 9 2.6z' },
        { href: '/account', label: 'الحساب', key: 'account', icon: 'M9 6.4a2.9 2.9 0 1 0 0-5.8 2.9 2.9 0 0 0 0 5.8zM3.4 16c.7-3 2.9-4.6 5.6-4.6s4.9 1.6 5.6 4.6' },
      ];
    const bottomNav = tabs.map((t) => `
      <a class="${active === t.key ? 'on' : ''}" href="${t.href}">
        <svg viewBox="0 0 18 18"><path d="${t.icon}"/></svg>
        <span>${esc(t.label)}</span>
        <span class="u"></span>
      </a>`).join('');

    const sideNav = tabs.map((t) => `
      <a class="${active === t.key ? 'on' : ''}" href="${t.href}">
        <svg viewBox="0 0 18 18"><path d="${t.icon || 'M3 4.6h12M3 9h12M3 13.4h8'}"/></svg>
        <span>${esc(t.label)}</span>
      </a>`).join('');

    return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#0e1f3a">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="${esc(BRAND)}">
  <link rel="manifest" href="/manifest.webmanifest">
  <title>${esc(title)} · ${esc(BRAND)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Reem+Kufi:wght@500;700&family=Inter:wght@500;600;700&family=Amiri:wght@400&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/assets/app.css?v=${ASSET_V}">
  <link rel="stylesheet" href="/assets/dash.css?v=${ASSET_V}">
  <link rel="icon" href="/assets/icons/icon-16.png" sizes="16x16" type="image/png">
  <link rel="icon" href="/assets/icons/icon-48.png" sizes="48x48" type="image/png">
  <link rel="apple-touch-icon" sizes="180x180" href="/assets/icons/apple-touch-icon.png">
  <script>try{if(localStorage.getItem('wrq_side')==='0')document.documentElement.classList.add('side-off');}catch(e){}</script>
</head>
<body>
  <div class="wq d ${theme.cls}" id="wq">
    <header class="top">
      <div class="brand">${esc(BRAND)}<span>مكتب الامتحانات</span></div>
      <button class="side-toggle" id="wq-side-toggle" type="button" aria-label="القائمة الجانبية" aria-expanded="true">
        <svg viewBox="0 0 18 18"><path d="M3 4.6h12M3 9h12M3 13.4h12"/></svg>
      </button>
      <div class="sp"></div>
      <!-- عيب #24: أزرار حقيقية بدل <i> — بتشتغل بالكيبورد وليها aria-pressed -->
      <div class="tgl" id="wq-theme" role="group" aria-label="الوضع الليلي">
        <button class="on" type="button" data-theme="light" title="نهاري" aria-label="الوضع النهاري" aria-pressed="true"><svg viewBox="0 0 18 18"><circle cx="9" cy="9" r="3.1"/><path d="M9 1.6v1.8M9 14.6v1.8M1.6 9h1.8M14.6 9h1.8M3.8 3.8l1.3 1.3M12.9 12.9l1.3 1.3M14.2 3.8l-1.3 1.3M5.1 12.9l-1.3 1.3"/></svg></button>
        <button type="button" data-theme="dark" title="ليلي" aria-label="الوضع الليلي" aria-pressed="false"><svg viewBox="0 0 18 18"><path d="M14.6 11.2A6.6 6.6 0 0 1 6.8 3.4a6.6 6.6 0 1 0 7.8 7.8z"/></svg></button>
      </div>
      <div class="av">${esc((user && user.name ? user.name.trim().charAt(0) : '?'))}</div>
      <form method="post" action="/logout">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <button class="lang" type="submit">خروج</button>
      </form>
    </header>
    ${flashBlock(flash)}
    <main class="wq-main">
      ${body}
    </main>
    <button class="side-scrim" id="wq-side-scrim" type="button" aria-label="إغلاق القائمة" tabindex="-1"></button>
    <aside class="wq-side" id="wq-side" aria-label="القائمة الجانبية">
      ${watermark(theme.wm)}
      <div class="side-in">
        <div class="side-brand">${esc(BRAND)}<span>مكتب الامتحانات</span></div>
        <nav class="side-links">${sideNav}</nav>
        <div class="side-user">
          <span class="av">${esc((user && user.name ? user.name.trim().charAt(0) : '?'))}</span>
          <span>
            <strong>${esc(user ? user.name : '')}</strong>
            <small>${user && user.role === 'admin' ? 'أدمن' : 'مدرس'}</small>
          </span>
        </div>
      </div>
    </aside>
    <nav class="nav">${bottomNav}</nav>
  </div>
  <script src="/assets/app.js?v=${ASSET_V}" defer></script>
  <script>
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('/sw.js').catch(function () {});
      });
    }
  </script>
</body>
</html>`;
  }

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#0e1f3a">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="default">
  <meta name="apple-mobile-web-app-title" content="${esc(BRAND)}">
  <link rel="manifest" href="/manifest.webmanifest">
  <title>${esc(title)} · ${esc(BRAND)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;500;600;700;800&family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Reem+Kufi:wght@500;700&family=Inter:wght@500;600;700&family=Amiri:wght@400&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/assets/app.css?v=${ASSET_V}">
  <link rel="stylesheet" href="/assets/dash.css?v=${ASSET_V}">
  <link rel="icon" href="/assets/icons/icon-16.png" sizes="16x16" type="image/png">
  <link rel="icon" href="/assets/icons/icon-48.png" sizes="48x48" type="image/png">
  <link rel="icon" href="/assets/icons/quill.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" sizes="180x180" href="/assets/icons/apple-touch-icon.png">
</head>
<body>
  ${splashBlock()}
  <header class="topbar">
    <div class="topbar-inner">
      <a class="brand" href="${user ? (user.role === 'admin' ? '/admin' : '/teacher') : '/login'}">
        <span class="brand-mark brand-mark-img"><img src="/assets/icons/icon-48.png" alt="" width="42" height="42"></span>
        <span class="brand-text">
          <strong>${esc(BRAND)}</strong>
          <small>مكتب الامتحانات</small>
        </span>
      </a>
      <nav class="nav">${navHtml}</nav>
      ${userChip}
    </div>
  </header>
  <main class="page">
    ${flashBlock(flash)}
    ${body}
  </main>
  <footer class="foot">
    <span>${esc(BRAND)} — مكتب الامتحانات</span>
    <span>نظام داخلي لإدارة طلبات الامتحانات بالكريديت</span>
  </footer>
  <script src="/assets/app.js?v=${ASSET_V}" defer></script>
  <script>
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('/sw.js').catch(function () { /* مش مشكلة لو فشل */ });
      });
    }
  </script>
</body>
</html>`;
}

/* ---------------------------------- splash -------------------------------- */

/** شاشة إقلاع قصيرة بهوية ورّاق — بتظهر أول فتحة في الجلسة بس. */
function splashBlock() {
  return `<div class="splash" id="splash" aria-hidden="true">
    <div class="splash-inner">
      <img class="splash-art" src="/assets/img/hero-warraq.png" alt="" width="659" height="655" fetchpriority="high">
      <div class="splash-bar"><span></span></div>
    </div>
  </div>
  <script>
    /* شبكة أمان مضمّنة في الصفحة نفسها: بتشتغل حتى لو ملفات الـJS القديمة متخزنة */
    (function () {
      var s = document.getElementById('splash');
      if (!s) return;
      var gone = false;
      function kill() {
        if (gone) return;
        gone = true;
        s.style.transition = 'opacity .35s ease';
        s.style.opacity = '0';
        s.style.pointerEvents = 'none';
        setTimeout(function () { if (s.parentNode) s.remove(); }, 400);
      }
      setTimeout(kill, 2200);
      ['pointerdown', 'keydown', 'touchstart', 'wheel'].forEach(function (ev) {
        window.addEventListener(ev, kill, { once: true, passive: true });
      });
    })();
  </script>`;
}

/* ---------------------------------- login --------------------------------- */

function loginPage({ flash = '' } = {}) {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#0e1f3a">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="${esc(BRAND)}">
  <title>تسجيل الدخول · ${esc(BRAND)}</title>
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="icon" href="/assets/icons/icon-16.png" sizes="16x16" type="image/png">
  <link rel="icon" href="/assets/icons/icon-48.png" sizes="48x48" type="image/png">
  <link rel="icon" href="/assets/icons/quill.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" sizes="180x180" href="/assets/icons/apple-touch-icon.png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;500;600;700;800&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/assets/app.css?v=${ASSET_V}">
</head>
<body class="login-body">
  ${splashBlock()}
  <div class="login-wrap">
    <section class="login-art">
      <img class="login-hero" src="/assets/img/hero-warraq.png" alt="ورّاق — مكتب الامتحانات" width="659" height="655">
      <h1>${esc(BRAND)}</h1>
      <p>مكتب امتحانات رقمي: المدرس يطلب، والأدمن يجهّز ويسلّم، والكريديت بيتحسب بعدد الأسئلة.</p>
      <ul class="login-points">
        <li>طلب امتحان بمواصفته في دقيقة</li>
        <li>تسليم الملفات جوه النظام</li>
        <li>رصيد كريديت واضح لكل مدرس</li>
      </ul>
      <span class="login-art-foot">Grade 11 · منهج مصري</span>
    </section>
    <section class="login-card">
      <h2>تسجيل الدخول</h2>
      <p class="muted">ادخل ببيانات حسابك للوصول للوحة التحكم.</p>
      ${flashBlock(flash)}
      <div class="flash flash-err" id="login-note" role="alert" style="display:none"></div>
      <form method="post" action="/login" class="stack" autocomplete="on">
        <label class="field">
          <span>اسم المستخدم</span>
          <input name="username" type="text" required autofocus autocomplete="username" placeholder="مثال: rabeeh">
        </label>
        <label class="field">
          <span>كلمة السر</span>
          <input name="password" type="password" required autocomplete="current-password" placeholder="••••••••">
        </label>
        <button class="btn btn-primary btn-block" type="submit">دخول</button>
      </form>
    </section>
  </div>
  <script>
    /* الدخول: حالة واضحة أثناء الإرسال، ورسالة حقيقية لو الطلب فشل.
       قبل كده لو الطلب علّق أو رجع خطأ، الصفحة كانت تفضل زي ما هي برسالة
       «تم تسجيل الخروج» وكأن الزرار مش شغال. */
    (function () {
      var form = document.querySelector('form[action="/login"]');
      if (!form) return;
      var btn = form.querySelector('button[type="submit"]');
      var note = document.getElementById('login-note');
      var slow = null;

      function setNote(kind, text) {
        if (!note) return;
        if (!text) { note.style.display = 'none'; note.textContent = ''; return; }
        note.className = 'flash flash-' + kind;
        note.textContent = text;
        note.style.display = '';
      }

      function busy(on) {
        if (!btn) return;
        btn.disabled = on;
        btn.textContent = on ? 'جارٍ الدخول…' : 'دخول';
      }

      /* رسالة الخروج/الخطأ بتيجي في الرابط وبتفضل مع أي تحديث للصفحة.
         بنشيلها من الرابط بعد ما الصفحة رسمتها. */
      try {
        if (window.location.search.indexOf('flash=') >= 0 && window.history.replaceState) {
          var u = new URL(window.location.href);
          u.searchParams.delete('flash');
          window.history.replaceState(null, '', u.pathname + (u.search ? u.search : ''));
        }
      } catch (e) { /* مش مشكلة */ }

      form.addEventListener('submit', function (ev) {
        if (!window.fetch) return; /* من غير fetch الفورم بيمشي طبيعي */
        ev.preventDefault();
        setNote('', '');
        busy(true);
        slow = window.setTimeout(function () {
          setNote('ok', 'السيرفر بيصحى، ممكن ياخد دقيقة. استنى من غير ما تعيد.');
        }, 8000);

        fetch('/login', {
          method: 'POST',
          body: new URLSearchParams(new FormData(form)),
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' }
        }).then(function (res) {
          window.clearTimeout(slow);
          if (!res.ok) {
            busy(false);
            setNote('err', 'السيرفر رد بخطأ (' + res.status + '). جرّب تاني بعد لحظة.');
            return;
          }
          /* res.url = آخر عنوان بعد التحويل: اللوحة لو نجح، أو صفحة الدخول
             لو كلمة السر غلط (والسيرفر بيحط رسالته هناك). */
          window.location.replace(res.url || '/');
        }).catch(function () {
          window.clearTimeout(slow);
          busy(false);
          setNote('err', 'مش عارفين نوصل للسيرفر. اتأكد من النت وجرّب تاني.');
        });
      });
    })();
  </script>
</body>
</html>`;
}

/* --------------------------------- widgets -------------------------------- */

function statCard({ label, value, hint, tone = 'teal' }) {
  return `
    <article class="stat stat-${tone}">
      <strong class="stat-value">${String(value).indexOf('<span') === 0 ? value : esc(value)}</strong>
      <span class="stat-label">${esc(label)}</span>
      ${hint ? `<span class="stat-hint">${esc(hint)}</span>` : ''}
    </article>`;
}

function fileChip(file, { canDownload }) {
  const icon = file.mime.includes('pdf') ? 'PDF'
    : file.mime.startsWith('image/') ? 'IMG'
      : file.mime.includes('word') ? 'DOC' : 'FILE';
  const fullName = String(file.original_name || 'ملف');
  const dot = fullName.lastIndexOf('.');
  const baseName = dot > 0 ? fullName.slice(0, dot) : fullName;
  const extName = dot > 0 ? fullName.slice(dot) : '';
  const inner = `
    <span class="file-icon">${icon}</span>
    <span class="file-meta">
      <strong><span class="file-base">${esc(baseName)}</span><span class="file-ext">${esc(extName)}</span></strong>
      <small>${fmtSize(file.size)} · ${fmtDate(file.created_at, { withTime: false })}</small>
    </span>`;
  return canDownload
    ? `<a class="file-chip" href="/files/${file.id}">${inner}<span class="file-dl">تحميل</span></a>`
    : `<div class="file-chip">${inner}</div>`;
}

function timeline(req) {
  const steps = [
    { label: 'تم الطلب', at: req.created_at },
    { label: 'جاري التنفيذ', at: req.started_at },
    { label: 'جاهز للتحميل', at: req.delivered_at },
    { label: 'مكتمل', at: req.completed_at },
  ];
  const order = { pending: 0, in_progress: 1, delivered: 2, completed: 3, rejected: 1 };
  const reached = order[req.status] ?? 0;
  const items = steps.map((step, i) => {
    const state = req.status === 'rejected' ? (i === 0 ? 'done' : 'idle') : i <= reached ? 'done' : 'idle';
    return `<li class="step ${state}">
      <span class="step-dot"></span>
      <span class="step-label">${step.label}</span>
      <span class="step-date">${step.at ? fmtDate(step.at) : '—'}</span>
    </li>`;
  }).join('');
  const rejected = req.status === 'rejected'
    ? `<li class="step rejected"><span class="step-dot"></span><span class="step-label">مرفوض</span><span class="step-date">${fmtDate(req.rejected_at)}</span></li>`
    : '';
  return `<ol class="timeline">${items}${rejected}</ol>`;
}

/* ------------------------------ admin: dashboard -------------------------- */

/** الوقت المستغرق من القبول للتسليم — أحمر لو عدّى ٢٠ دقيقة (للطلبات المفتوحة بس). */
function elapsedBadge(r) {
  const open = ['pending', 'in_progress', 'draft'].includes(r.status);
  const from = new Date(r.created_at).getTime();
  const to = r.delivered_at ? new Date(r.delivered_at).getTime() : Date.now();
  const mins = Math.max(0, Math.round((to - from) / 60000));
  // عيب #3: طلب مرفوض من زمان كان العداد بيكبر عليه ويفضل أحمر — العداد للمفتوح بس
  const late = open && mins > 20;
  const label = mins >= 60 ? `${Math.floor(mins / 60)} س ${mins % 60} د` : `${mins} د`;
  return late
    ? ` style="color:#C8102E;font-weight:700" title="عدّى ٢٠ دقيقة">${label} ⚠`
    : `>${label}`;
}

function adminDashboard({ requests, itemsByRequest = {}, stats, teachers, user, csrf, flash, filter = 'all', show = 'active', archivedCount = 0, accepting }) {
  const tabs = [
    ['all', 'الكل'], ['pending', 'جديد'], ['in_progress', 'جاري التنفيذ'],
    ['delivered', 'جاهز للتحميل'], ['completed', 'مكتمل'], ['rejected', 'مرفوض'],
  ];

  const tabHref = (key) => show === 'archived' ? `/admin?show=archived&status=${key}` : `/admin?status=${key}`;
  const rows = requests.length ? requests.map((r) => {
    const items = itemsByRequest[r.id] || [];
    return `
    <tr>
      <td class="cell-id">#${r.id}</td>
      <td>
        <div class="cell-strong">${esc(r.teacher_name)}</div>
        <div class="cell-sub">${esc(r.subject_name || '—')}</div>
      </td>
      <td>
        <a class="cell-link" href="/admin/requests/${r.id}">${esc(r.title)}</a>
        <div class="cell-sub">${esc(itemsSummary(items))} · ${num(r.duration_min)} دقيقة · ${num(r.total_marks)} درجة</div>
      </td>
      <td class="cell-cost"><strong>${num(r.credits_quoted)}</strong><span>كريديت</span></td>
      <td>${statusBadge(r.status)}${stopBadge(r)}${r.archived_at ? ' <span class="badge badge-rejected"><i></i>مؤرشف</span>' : ''}</td>
      <td class="cell-date">${fmtDate(r.created_at)}</td>
      <td class="cell-date"${elapsedBadge(r)}</td>
      <td class="cell-actions">
        <a class="btn btn-ghost btn-sm" href="/admin/requests/${r.id}">فتح</a>
      </td>
    </tr>`;
  }).join('') : `<tr><td colspan="8" class="empty empty-state">
      <svg viewBox="0 0 48 48" aria-hidden="true"><rect x="9" y="7" width="30" height="34" rx="4"/><path d="M16 17h16M16 24h16M16 31h10"/></svg>
      <div class="empty-title">مفيش طلبات في القسم ده لحد دلوقتي</div>
      <div class="empty-sub">لما مدرس يبعت طلب جديد هتلاقيه هنا على طول.</div>
      <a class="btn btn-ghost btn-sm" href="/admin">عرض كل الطلبات</a>
    </td></tr>`;

  const teacherRows = teachers.map((t) => `
    <tr>
      <td>
        <div class="cell-strong">${esc(t.name)}</div>
        <div class="cell-sub">${esc(t.subject_name || '—')}</div>
      </td>
      <td class="cell-id">${esc(t.username)}</td>
      <td class="cell-cost"><strong>${num(t.credits)}</strong><span>كريديت</span></td>
      <td>${num(t.active_requests)} طلب</td>
      <td>${t.is_active ? '<span class="badge badge-delivered"><i></i>نشط</span>' : '<span class="badge badge-rejected"><i></i>موقوف</span>'}</td>
      <td class="cell-actions">
        <a class="btn btn-ghost btn-sm" href="/admin/teachers/${t.id}">تفاصيل</a>
      </td>
    </tr>`).join('');

  const body = `
    <section class="page-head">
      <div>
        <h1>لوحة التحكم</h1>
        <p class="muted">كل الطلبات وحسابات المدرسين وأرصدة الكريديت في مكان واحد.</p>
      </div>
      <div class="head-actions">
        <a class="quick-nav" href="/admin/teachers">المدرسون والأرصدة ←</a>
        <a class="quick-filter" href="/admin?status=pending">الطلبات الجديدة <b>${num(stats.pending)}</b></a>
      </div>
    </section>

    <section class="stats-grid">
      ${statCard({ label: 'طلبات جديدة', value: num(stats.pending), hint: 'مستنية بدء العمل', tone: 'amber' })}
      ${statCard({ label: 'جاري التنفيذ', value: num(stats.in_progress), hint: 'شغال عليها دلوقتي', tone: 'blue' })}
      ${statCard({ label: 'جاهزة للتحميل', value: num(stats.delivered), hint: 'اتسلّمت واتخصم كريديت', tone: 'teal' })}
      ${statCard({ label: 'مكتملة', value: num(stats.completed), hint: 'المدرس استلم', tone: 'violet' })}
      ${statCard({ label: 'مرفوضة', value: num(stats.rejected), hint: 'بدون خصم', tone: 'red' })}
      ${statCard({ label: 'رصيد المدرسين', value: num(stats.creditPool), hint: 'إجمالي الكريديت المتاح', tone: 'teal' })}
    </section>

    <section class="card switch-card ${accepting ? '' : 'is-off'}">
      <div class="switch-info">
        <span class="pulse ${accepting ? 'on' : 'off'}"></span>
        <div>
          <strong>${accepting ? 'استقبال الطلبات شغّال' : 'استقبال الطلبات متوقف للكل'}</strong>
          <p class="muted">${accepting
            ? 'المدرسين بيقدروا يبعتوا طلبات جديدة طالما رصيدهم كافي.'
            : 'محدش هيقدر يبعت طلب جديد لحد ما ترجّعه تاني.'}</p>
        </div>
      </div>
      <form method="post" action="/admin/settings/kill-switch" data-confirm="${accepting ? 'إيقاف استقبال الطلبات من كل المدرسين؟' : ''}">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <input type="hidden" name="value" value="${accepting ? '0' : '1'}">
        <button class="btn ${accepting ? 'btn-danger' : 'btn-primary'}" type="submit" data-confirm="${accepting ? 'إيقاف استقبال الطلبات من كل المدرسين؟' : ''}">
          ${accepting ? 'إيقاف الكل' : 'تشغيل الاستقبال'}
        </button>
      </form>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>الطلبات</h2>
        <div class="tabs">
          ${tabs.map(([key, label]) => `
            <a class="tab ${filter === key ? 'is-active' : ''}" href="${tabHref(key)}">${label}</a>`).join('')}
          <a class="tab ${show === 'archived' ? 'is-active' : ''}" href="/admin?show=archived">الأرشيف${archivedCount ? ` (${num(archivedCount)})` : ''}</a>
        </div>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr><th>#</th><th>المدرس</th><th>الدرس / المواصفات</th><th>التكلفة</th><th>الحالة</th><th>التاريخ</th><th>الوقت المستغرق</th><th></th></tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>المدرسون والأرصدة</h2>
        <a class="btn btn-ghost btn-sm" href="/admin/teachers">إضافة مدرس / شحن</a>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>المدرس</th><th>اسم الدخول</th><th>الرصيد</th><th>طلبات نشطة</th><th>الحالة</th><th></th></tr></thead>
          <tbody>${teacherRows || '<tr><td colspan="6" class="empty">مفيش مدرسين بعد.</td></tr>'}</tbody>
        </table>
      </div>
    </section>`;

  return layout({ title: 'لوحة التحكم', user, csrf, active: 'requests', flash, body });
}

/* ------------------------------ admin: teachers --------------------------- */

function adminTeachers({ teachers, subjects, show = 'active', archivedCount = 0, user, csrf, flash }) {
  const rows = teachers.map((t) => `
    <tr>
      <td>
        <div class="cell-strong">${esc(t.name)}</div>
        <div class="cell-sub">${esc(t.subject_name || '—')}${t.phone ? ' · ' + esc(t.phone) : ''}</div>
      </td>
      <td class="cell-id">${esc(t.username)}</td>
      <td class="cell-cost"><strong>${num(t.credits)}</strong><span>كريديت</span></td>
      <td>${num(t.active_requests)}</td>
      <td>${t.archived_at ? '<span class="badge badge-rejected"><i></i>مؤرشف</span>' : t.is_active ? '<span class="badge badge-delivered"><i></i>نشط</span>' : '<span class="badge badge-rejected"><i></i>موقوف</span>'}</td>
      <td class="cell-actions">
        <a class="btn btn-ghost btn-sm" href="/admin/teachers/${t.id}">تفاصيل وشحن</a>
        ${t.archived_at
          ? `<form method="post" action="/admin/teachers/${t.id}/restore"><input type="hidden" name="_csrf" value="${esc(csrf)}"><button class="btn btn-primary btn-sm" type="submit">استرجاع</button></form>`
          : `<form method="post" action="/admin/teachers/${t.id}/archive"><input type="hidden" name="_csrf" value="${esc(csrf)}"><button class="btn btn-ghost btn-sm" type="submit" data-confirm="تأرشف المدرس ده؟ حسابه هيتقفل ومش هيقدر يدخل، لكن طلباته وسجل الكريديت وملفاته بتفضل زي ما هي.">أرشفة</button></form>`}
      </td>
    </tr>`).join('');

  const subjectOptions = subjects.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');

  const body = `
    <section class="page-head">
      <div>
        <h1>المدرسون والكريديت</h1>
        <p class="muted">أضف حساب مدرس، اربطه بمادة، اشحن رصيده، ووقّف استقبال الطلبات منه وقت ما تحب.</p>
      </div>
      <div class="head-actions"><a class="btn btn-ghost" href="/admin/settings">إدارة المواد وأنواع الأسئلة</a></div>
    </section>

    <section class="card">
      <div class="card-head"><h2>حسابات المدرسين</h2></div>
      <div class="tabs">
        <a class="tab${show === 'archived' ? '' : ' is-active'}" href="/admin/teachers">النشطون</a>
        <a class="tab${show === 'archived' ? ' is-active' : ''}" href="/admin/teachers?show=archived">المؤرشفون${archivedCount ? ` <b>${num(archivedCount)}</b>` : ''}</a>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>المدرس</th><th>اسم الدخول</th><th>الرصيد</th><th>طلبات نشطة</th><th>الحالة</th><th></th></tr></thead>
          <tbody>${rows || `<tr><td colspan="6" class="empty">${show === 'archived' ? 'مفيش مدرسين مؤرشفين.' : 'مفيش مدرسين بعد.'}</td></tr>`}</tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>إضافة مدرس</h2></div>
      <form method="post" action="/admin/teachers" class="stack">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <div class="grid-2">
          <label class="field"><span>اسم المدرس</span>
            <input name="name" required placeholder="مستر عبد الرحيم طه"></label>
          <label class="field"><span>المادة</span>
            <select name="subject_id" ${subjects.length ? '' : 'disabled'}>
              ${subjectOptions || '<option value="">مفيش مواد — ضيفها من الإعدادات</option>'}
            </select></label>
        </div>
        <div class="grid-2">
          <label class="field"><span>اسم الدخول</span>
            <input name="username" required placeholder="rabeeh" autocomplete="off"></label>
          <label class="field"><span>كلمة السر</span>
            <input name="password" type="text" required minlength="8" placeholder="8 حروف على الأقل" autocomplete="new-password"></label>
        </div>
        <label class="field"><span>السلوجان (إجباري — بيظهر في هيدر الورقة)</span>
          <input name="slogan" required maxlength="40" placeholder="مثال: the top">
          <span class="hint">حتى 40 حرف. بيتعدّل بعد كده في أي وقت.</span></label>
        <div class="grid-2">
          <label class="field"><span>رقم الموبايل (اختياري)</span>
            <input name="phone" placeholder="01000000000"></label>
          <label class="field"><span>رصيد ابتدائي بالكريديت</span>
            <input name="credits" type="number" min="0" step="1" value="0" placeholder="مثال: 20"></label>
        </div>
        <button class="btn btn-primary" type="submit" ${subjects.length ? '' : 'disabled'}>إنشاء الحساب</button>
        ${subjects.length ? '' : '<p class="hint">لازم تضيف مادة الأول من الإعدادات.</p>'}
      </form>
    </section>`;

  return layout({ title: 'المدرسون', user, csrf, active: 'teachers', flash, body });
}

function adminTeacher({ teacher, requests, itemsByRequest = {}, ledger, user, csrf, flash }) {
  const ledgerRows = ledger.map((l) => `
    <tr>
      <td class="${l.delta > 0 ? 'pos' : 'neg'}"><span dir="ltr">${l.delta > 0 ? '+' : ''}${num(l.delta)}</span></td>
      <td>${num(l.balance_after)}</td>
      <td>${esc(l.reason)}${l.request_id ? ` <a class="cell-link" href="/admin/requests/${l.request_id}">#${l.request_id}</a>` : ''}</td>
      <td class="cell-sub">${esc(l.note || '—')}</td>
      <td class="cell-sub">${esc(l.admin_name || 'النظام')}</td>
      <td class="cell-date">${fmtDate(l.created_at)}</td>
    </tr>`).join('');

  const requestRows = requests.map((r) => `
    <tr>
      <td class="cell-id">#${r.id}</td>
      <td>
        <a class="cell-link" href="/admin/requests/${r.id}">${esc(r.title)}</a>
        <div class="cell-sub">${esc(itemsSummary(itemsByRequest[r.id] || []))}</div>
      </td>
      <td>${num(r.credits_quoted)} كريديت</td>
      <td>${statusBadge(r.status)}${stopBadge(r)}${r.archived_at ? ' <span class="badge badge-rejected"><i></i>مؤرشف</span>' : ''}</td>
      <td class="cell-date">${fmtDate(r.created_at)}</td>
    </tr>`).join('');

  const body = `
    <section class="page-head">
      <div>
        <a class="back" href="/admin/teachers">→ كل المدرسين</a>
        <h1>${esc(teacher.name)}</h1>
        <p class="muted">${esc(teacher.subject_name || '—')} · اسم الدخول: <strong>${esc(teacher.username)}</strong></p>
      </div>
      <form method="post" action="/admin/teachers/${teacher.id}/test-account">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <button class="btn ${teacher.is_test ? 'btn-primary' : ''}" type="submit">
          ${teacher.is_test ? 'حساب اختبار — التسليم من غير خصم (مفعّل)' : 'تحويل لحساب اختبار (بدون خصم كريديت)'}
        </button>
      </form>
      <form method="post" action="/admin/teachers/${teacher.id}/toggle">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <button class="btn ${teacher.is_active ? 'btn-danger' : 'btn-primary'}" type="submit"
          data-confirm="${teacher.is_active ? 'إيقاف استقبال الطلبات من المدرس ده؟' : ''}">
          ${teacher.is_active ? 'إيقاف استقبال الطلبات منه' : 'تشغيل استقبال الطلبات منه'}
        </button>
      </form>
      ${teacher.archived_at
        ? `<form method="post" action="/admin/teachers/${teacher.id}/restore">
             <input type="hidden" name="_csrf" value="${esc(csrf)}">
             <button class="btn btn-primary" type="submit">استرجاع الحساب من الأرشيف</button>
           </form>`
        : `<form method="post" action="/admin/teachers/${teacher.id}/archive">
             <input type="hidden" name="_csrf" value="${esc(csrf)}">
             <button class="btn btn-ghost" type="submit" data-confirm="تأرشف المدرس ده؟ حسابه هيتقفل ومش هيقدر يدخل، لكن طلباته وسجل الكريديت وملفاته بتفضل زي ما هي.">أرشفة الحساب</button>
           </form>`}
    </section>

    <div class="two-col">
      <section class="card credit-hero">
        <span class="credit-label">الرصيد الحالي</span>
        <div class="credit-number">${num(teacher.credits)}<span>كريديت</span></div>
        <p class="credit-note">${teacher.archived_at ? 'الحساب مؤرشف — الدخول مقفول، والطلبات والسجل محفوظين' : teacher.is_active ? 'الحساب نشط' : 'الحساب موقوف — مش هيقدر يبعت طلبات'}</p>
      </section>

      <section class="card" id="credit">
        <div class="card-head"><h2>شحن كريديت</h2></div>
        <form method="post" action="/admin/teachers/${teacher.id}/credit" class="stack">
          <input type="hidden" name="_csrf" value="${esc(csrf)}">
          <div class="grid-2">
            <label class="field"><span>عدد الكريديت</span>
              <input name="amount" type="number" step="1" required placeholder="50"></label>
            <label class="field"><span>ملاحظة (اختياري)</span>
              <input name="note" placeholder="تحويل فودافون كاش"></label>
          </div>
          <p class="hint">اكتب رقم موجب للشحن، أو رقم سالب لخصم تصحيحي.</p>
          <button class="btn btn-primary" type="submit">شحن الرصيد</button>
        </form>
      </section>
    </div>

    <section class="card">
      <div class="card-head"><h2>إعادة تعيين كلمة السر</h2></div>
      <form method="post" action="/admin/teachers/${teacher.id}/password" class="inline-form-row">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <label class="field field-inline">
          <span>كلمة سر جديدة</span>
          <input name="password" type="text" required minlength="8" placeholder="8 حروف على الأقل" autocomplete="new-password">
        </label>
        <button class="btn btn-ghost" type="submit">تعيين</button>
      </form>
    </section>

    <section class="card">
      <div class="card-head"><h2>طلبات المدرس</h2></div>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>#</th><th>الدرس</th><th>التكلفة</th><th>الحالة</th><th>التاريخ</th></tr></thead>
          <tbody>${requestRows || '<tr><td colspan="5" class="empty">مفيش طلبات لسه.</td></tr>'}</tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>سجل الكريديت</h2></div>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>الحركة</th><th>الرصيد بعدها</th><th>السبب</th><th>ملاحظة</th><th>بواسطة</th><th>التاريخ</th></tr></thead>
          <tbody>${ledgerRows || '<tr><td colspan="6" class="empty">مفيش حركات كريديت لسه.</td></tr>'}</tbody>
        </table>
      </div>
    </section>`;

  return layout({ title: teacher.name, user, csrf, active: 'teachers', flash, body });
}

/* ------------------------------- admin: ledger ---------------------------- */

function adminLedger({ rows, totals, teachers = [], filters = {}, user, csrf, flash }) {
  const arDate = (iso) => {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso || '');
  };
  const tableRows = rows.map((l) => `
    <tr>
      <td>
        <div class="cell-strong">${esc(l.teacher_name)}</div>
        <div class="cell-sub">${esc(l.teacher_username)}</div>
      </td>
      <td class="${l.delta > 0 ? 'pos' : 'neg'}"><span dir="ltr">${l.delta > 0 ? '+' : ''}${num(l.delta)}</span></td>
      <td>${num(l.balance_after)}</td>
      <td>${esc(l.reason)}${l.request_id ? ` <a class="cell-link" href="/admin/requests/${l.request_id}">#${l.request_id}</a>` : ''}</td>
      <td class="cell-sub">${esc(l.note || '—')}</td>
      <td class="cell-sub">${esc(l.admin_name || 'النظام')}</td>
      <td class="cell-date">${fmtDate(l.created_at)}</td>
    </tr>`).join('');

  const body = `
    <section class="page-head">
      <div>
        <h1>سجل الكريديت</h1>
        <p class="muted">كل حركة كريديت: مين، امتى، كام، وليه.</p>
      </div>
    </section>

    <section class="stats-grid stats-grid-3">
      ${statCard({ label: 'إجمالي المشحون', value: '<span dir="ltr">+' + num(totals.charged) + '</span>', tone: 'teal' })}
      ${statCard({ label: 'إجمالي المستهلك', value: num(totals.consumed), tone: 'blue' })}
      ${statCard({ label: 'الرصيد المتاح حاليًا', value: num(totals.pool), tone: 'violet' })}
    </section>

    <section class="card">
      <div class="card-head"><h2>الحركات</h2><span class="muted small">${num(rows.length)} حركة</span></div>
      <form method="get" action="/admin/ledger" class="filter-row">
        <label class="field">
          <span>المدرس</span>
          <select name="teacher">
            <option value="">كل المدرسين</option>
            ${teachers.map((s) => `<option value="${s.id}" ${String(filters.teacher || '') === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
          </select>
        </label>
        <label class="field">
          <span>من تاريخ</span>
          <input name="from" type="text" inputmode="numeric" dir="ltr" placeholder="يوم/شهر/سنة" value="${esc(arDate(filters.from))}">
        </label>
        <label class="field">
          <span>إلى تاريخ</span>
          <input name="to" type="text" inputmode="numeric" dir="ltr" placeholder="يوم/شهر/سنة" value="${esc(arDate(filters.to))}">
        </label>
        <div class="filter-actions">
          <button class="btn btn-primary" type="submit">اعرض</button>
          ${(filters.teacher || filters.from || filters.to) ? '<a class="btn btn-ghost" href="/admin/ledger">امسح الفلتر</a>' : ''}
        </div>
      </form>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>المدرس</th><th>الحركة</th><th>الرصيد بعدها</th><th>السبب</th><th>ملاحظة</th><th>بواسطة</th><th>التاريخ</th></tr></thead>
          <tbody>${tableRows || '<tr><td colspan="7" class="empty">مفيش حركات كريديت لسه.</td></tr>'}</tbody>
        </table>
      </div>
    </section>`;

  return layout({ title: 'سجل الكريديت', user, csrf, active: 'ledger', flash, body });
}

/* ------------------------------ admin: settings --------------------------- */

function typesCountLabel(n) {
  const c = Number(n) || 0;
  if (c === 0) return 'مفيش أنواع أسئلة';
  if (c === 1) return 'نوع سؤال واحد';
  if (c === 2) return 'نوعان';
  if (c <= 10) return `${c} أنواع أسئلة`;
  return `${c} نوع سؤال`;
}

function adminSettings({ subjects, types, selectedSubject, minPrice, accepting, allTypes, user, csrf, flash }) {
  const kindLabel = (k) => ANSWER_KINDS[k] || ANSWER_KINDS.text;

  const subjectRows = subjects.map((s) => {
    const isActive = selectedSubject && Number(s.id) === Number(selectedSubject.id);
    return `
      <a class="subject-row ${isActive ? 'is-active' : ''}" href="/admin/settings?subject=${s.id}">
        <span class="subject-row-main">
          <span class="subject-row-name">${esc(s.name)}</span>
          ${isActive ? '<span class="subject-badge">معروضة دلوقتي</span>' : ''}
        </span>
        <span class="subject-row-count">${typesCountLabel(s.types_count)}</span>
        <span class="subject-row-go">إدارة الأنواع ←</span>
      </a>`;
  }).join('');

  const typeRows = types.map((t) => `
    <div class="qt-row">
      <div class="qt-main">
        <strong class="qt-name">${esc(t.name)}</strong>
        ${t.note ? `<span class="qt-note">${esc(t.note)}</span>` : ''}
        <span class="qt-meta">
          <span class="qt-badge">${esc(kindLabel(t.answer_kind))}</span>
          <span class="qt-state ${t.is_active ? 'is-on' : 'is-off'}">${t.is_active ? 'متاح للمدرس' : 'موقوف'}</span>
        </span>
      </div>
      <div class="qt-price">سعر السؤال: <b>${num(t.price)}</b> كريدت</div>
      <form class="qt-form" method="post" action="/admin/question-types/${t.id}">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <label class="qt-field">
          <span>السعر (كريدت)</span>
          <input name="price" type="number" min="0" max="1000" step="1" value="${num(t.price)}" placeholder="مثال: 1">
        </label>
        <label class="qt-field">
          <span>الاسم</span>
          <input name="name" value="${esc(t.name)}" required maxlength="60" placeholder="مثال: علل">
        </label>
        <label class="qt-field">
          <span>وصف سطر واحد</span>
          <input name="note" value="${esc(t.note || '')}" maxlength="120" placeholder="مثال: بيطلب تفسير السبب">
        </label>
        <label class="qt-field">
          <span>نوع الإجابة</span>
          <select name="answer_kind">
            ${Object.entries(ANSWER_KINDS).map(([value, label]) =>
              `<option value="${value}" ${t.answer_kind === value ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
        </label>
        <div class="qt-actions">
          <button class="btn btn-primary btn-sm" type="submit">حفظ التعديل</button>
          <button class="btn btn-ghost btn-sm" type="submit"
            formaction="/admin/question-types/${t.id}/toggle">${t.is_active ? 'إيقاف' : 'تشغيل'}</button>
          <button class="btn btn-ghost btn-sm btn-delete" type="submit"
            formaction="/admin/question-types/${t.id}/delete"
            data-confirm="حذف نوع السؤال ده؟ الطلبات القديمة هتفضل محتفظة باسمه.">حذف</button>
        </div>
      </form>
    </div>`).join('');

  const priceRows = (allTypes || []).map((t) => `
    <tr>
      <td>${esc(t.subject_name)}</td>
      <td class="cell-strong">${esc(t.name)}</td>
      <td>${esc(kindLabel(t.answer_kind))}</td>
      <td>
        <form class="price-form" method="post" action="/admin/question-types/${t.id}">
          <input type="hidden" name="_csrf" value="${esc(csrf)}">
          <label class="price-field">
            <span class="visually-hidden">سعر السؤال بالكريدت</span>
            <input name="price" type="number" min="0" max="1000" step="1" value="${num(t.price)}" placeholder="مثال: 1">
          </label>
          <span class="price-unit">كريدت</span>
          <button class="btn btn-ghost btn-sm" type="submit">حفظ</button>
        </form>
      </td>
    </tr>`).join('');

  const body = `
    <section class="page-head">
      <div>
        <h1>الإعدادات</h1>
        <p class="muted">من هنا بتحدد المواد، وأنواع الأسئلة اللي المدرس بيطلبها، وسعر كل نوع بالكريدت.</p>
      </div>
    </section>

    <div class="steps-strip">
      <span class="step-chip"><b>١</b> ضيف المادة</span>
      <span class="step-arrow">←</span>
      <span class="step-chip"><b>٢</b> ضيف أنواع الأسئلة</span>
      <span class="step-arrow">←</span>
      <span class="step-chip"><b>٣</b> حدد سعر كل نوع</span>
    </div>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>المواد</h2>
          <p class="card-sub">كل مادة ليها أنواع أسئلتها وسعرها. اضغط على المادة عشان تشوف أنواعها.</p>
        </div>
      </div>
      ${subjectRows ? `<div class="subject-list">${subjectRows}</div>`
        : '<p class="empty-state">مفيش مواد لسه — اكتب اسم أول مادة في الخانة اللي تحت واضغط «إضافة مادة».</p>'}
      <form method="post" action="/admin/subjects" class="add-form">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <label class="field">
          <span>اسم المادة</span>
          <input name="name" required maxlength="60" placeholder="مثال: دراسات اجتماعية">
        </label>
        <button class="btn btn-primary" type="submit">إضافة مادة</button>
      </form>
    </section>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>أنواع الأسئلة ${selectedSubject ? '— ' + esc(selectedSubject.name) : ''}</h2>
          <p class="card-sub">كل نوع سؤال له سعر بالكريدت، والمدرس بيشوف أنواع مادته بس.</p>
        </div>
      </div>

      ${selectedSubject ? `
        ${typeRows ? `<div class="qt-list">${typeRows}</div>`
          : '<p class="empty-state">مفيش أنواع أسئلة للمادة دي — اضغط «+ إضافة نوع سؤال» وضيف أول نوع.</p>'}

        <details class="add-box">
          <summary class="btn btn-primary add-toggle">+ إضافة نوع سؤال</summary>
          <form method="post" action="/admin/question-types" class="add-type-form">
            <input type="hidden" name="_csrf" value="${esc(csrf)}">
            <input type="hidden" name="subject_id" value="${selectedSubject.id}">
            <label class="field">
              <span>اسم النوع</span>
              <input name="name" required maxlength="60" placeholder="مثال: علل">
            </label>
            <label class="field">
              <span>السعر بالكريدت</span>
              <input name="price" type="number" min="0" max="1000" step="1" value="1" placeholder="مثال: 1">
            </label>
            <label class="field">
              <span>نوع الإجابة</span>
              <select name="answer_kind" required>
                <option value="" disabled selected>اختر نوع الإجابة</option>
                ${Object.entries(ANSWER_KINDS).map(([value, label]) =>
                  `<option value="${value}">${label}</option>`).join('')}
              </select>
            </label>
            <label class="field field-wide">
              <span>وصف سطر واحد (اختياري)</span>
              <input name="note" maxlength="120" placeholder="مثال: سؤال بيطلب تفسير السبب في جملة">
            </label>
            <div class="add-actions">
              <button class="btn btn-primary" type="submit">إضافة النوع للقائمة</button>
              <span class="hint">هيظهر في القائمة فوق على طول، والمدرس هيشوفه في طلبه الجديد.</span>
            </div>
          </form>
        </details>` : '<p class="empty-state">اختار مادة من كارت «المواد» فوق الأول، وبعدها هتقدر تضيف أنواع أسئلتها هنا.</p>'}
    </section>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>الأسعار</h2>
          <p class="card-sub">سعر كل نوع سؤال بالكريدت في كل المواد. عدّل الرقم واضغط حفظ.</p>
        </div>
      </div>
      ${priceRows ? `
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>المادة</th><th>نوع السؤال</th><th>نوع الإجابة</th><th>سعر السؤال (كريدت)</th></tr></thead>
            <tbody>${priceRows}</tbody>
          </table>
        </div>` : '<p class="empty-state">مفيش أسعار لسه — ضيف أنواع أسئلة الأول، وبعدها هتظهر هنا بأسعارها.</p>'}
    </section>

    <div class="two-col">
      <section class="card">
        <div class="card-head">
          <div>
            <h2>الحد الأدنى لسعر الامتحان</h2>
            <p class="card-sub">أقل عدد كريديت بيتخصم على أي امتحان، مهما كان عدد أسئلته.</p>
          </div>
        </div>
        <form method="post" action="/admin/settings/min-price" class="stack">
          <input type="hidden" name="_csrf" value="${esc(csrf)}">
          <label class="field"><span>الحد الأدنى (كريدت)</span>
            <input name="min_exam_price" type="number" min="0" max="1000" step="1" value="${num(minPrice)}" placeholder="مثال: 10"></label>
          <p class="hint">بيتطبق على التسليم الكامل. التسليم الجزئي (اكتفاء) بيتحسب على الأسئلة المسلّمة بس.</p>
          <button class="btn btn-primary" type="submit">حفظ الحد الأدنى</button>
        </form>
      </section>

      <section class="card">
        <div class="card-head">
          <div>
            <h2>استقبال الطلبات</h2>
            <p class="card-sub">مفتاح عام بيوقف استقبال الطلبات من كل المدرسين مرة واحدة.</p>
          </div>
        </div>
        <div class="switch-card switch-card-inline ${accepting ? '' : 'is-off'}">
          <div class="switch-info">
            <span class="pulse ${accepting ? 'on' : 'off'}"></span>
            <div><strong>${accepting ? 'الاستقبال شغّال' : 'الاستقبال متوقف'}</strong></div>
          </div>
          <form method="post" action="/admin/settings/kill-switch">
            <input type="hidden" name="_csrf" value="${esc(csrf)}">
            <input type="hidden" name="value" value="${accepting ? '0' : '1'}">
            <button class="btn ${accepting ? 'btn-danger' : 'btn-primary'}" type="submit" data-confirm="${accepting ? 'إيقاف استقبال الطلبات من كل المدرسين؟' : ''}">
              ${accepting ? 'إيقاف الكل' : 'تشغيل الاستقبال'}
            </button>
          </form>
        </div>
      </section>
    </div>`;

  return layout({ title: 'الإعدادات', user, csrf, active: 'settings', flash, body });
}

/* ----------------------------- request detail ----------------------------- */

function progressBlock(items) {
  const total = sumBy(items, 'requested');
  const done = sumBy(items, 'generated');
  const pct = progressPct(items);
  const rows = items.map((item) => `
    <span class="progress-type"><b>${esc(item.type_name)}</b> <bdi dir="ltr">${num(item.generated)} / ${num(item.requested)}</bdi></span>`).join('');
  return `
    <div class="progress-head">
      <strong>اتعمل ${num(done)} من ${num(total)} سؤال</strong>
      <span class="progress-pct">${pct}%</span>
    </div>
    <div class="progress"><span class="progress-fill" style="width:${pct}%"></span></div>
    <div class="progress-types">${rows}</div>`;
}

function questionItem(question, index, { isAdmin, csrf }) {
  const options = Array.isArray(question.options) ? question.options : [];
  const letters = ['أ', 'ب', 'ج', 'د', 'هـ', 'و'];
  const optionsHtml = options.map((opt, i) => `
      <span class="option ${Number(question.correct_index) === i ? 'is-correct' : ''}">
        ${letters[i] || i + 1}) ${mathSafe(opt)}
      </span>`).join('');

  const answer = question.answer_kind === 'truefalse'
    ? (question.model_answer === 'false' ? 'خطأ' : 'صح')
    : question.answer_kind === 'text'
      ? (question.model_answer || '—')
      : '';

  return `
    <li class="question-item">
      <div class="question-head">
        <span class="q-num">${index + 1}</span>
        <span class="q-type">${esc(question.type_name)}</span>
        <span class="q-marks">${num(question.marks)} درجة</span>
        ${isAdmin ? `
          <details class="q-edit">
            <summary class="btn btn-ghost btn-xs">تعديل</summary>
            <form method="post" action="/admin/questions/${question.id}/edit" class="stack q-edit-form">
              <input type="hidden" name="_csrf" value="${esc(csrf)}">
              <label class="field"><span>نص السؤال</span>
                <textarea name="text" rows="3" dir="rtl" required>${esc(question.text || '')}</textarea></label>
              ${question.answer_kind === 'text' ? `
              <label class="field"><span>الإجابة النموذجية</span>
                <textarea name="model_answer" rows="2" dir="rtl">${esc(question.model_answer || '')}</textarea></label>` : ''}
              <button class="btn btn-primary btn-xs" type="submit">حفظ التعديل</button>
            </form>
          </details>
          <form method="post" action="/admin/questions/${question.id}/delete" class="q-delete">
            <input type="hidden" name="_csrf" value="${esc(csrf)}">
            <button class="btn btn-danger btn-xs" type="submit" data-confirm="حذف السؤال ده؟">حذف السؤال</button>
          </form>` : ''}
      </div>
      <p class="q-text">${mathSafe(question.text)}</p>
      ${options.length ? `<div class="q-options">${optionsHtml}</div>` : ''}
      ${answer ? `<div class="q-answer"><span>الإجابة:</span> ${mathSafe(answer)}</div>` : ''}
    </li>`;
}

function requestPage({ req, items = [], lessonFiles, resultFiles, referenceFiles = [], pageFiles = [], questions = [], isAdmin, teacher, user, csrf, flash, minPrice, rendering }) {
  const active = ['pending', 'in_progress'].includes(req.status);
  const sourceMode = req.source_mode === 'ready' ? 'ready' : 'content';
  const fullCost = calcCost(items.map((i) => ({ count: i.requested, price: i.price })), minPrice);
  const partialCost = calcCost(
    items.map((i) => ({ count: i.generated, price: i.price })), minPrice, { partial: true }
  );
  const generatedTotal = sumBy(items, 'generated');
  const hasQuestions = questions.length > 0;

  const progressForm = isAdmin && active ? `
    <form method="post" action="/admin/requests/${req.id}/progress" class="stack progress-form">
      <input type="hidden" name="_csrf" value="${esc(csrf)}">
      <div class="progress-inputs">
        ${items.map((item) => `
          <label class="field"><span>${esc(item.type_name)} خلص</span>
            <input name="gen_${item.id}" type="number" min="0" max="${item.requested}" value="${item.generated}"></label>`).join('')}
      </div>
      <button class="btn btn-ghost" type="submit">تحديث التقدّم</button>
    </form>` : '';

  const stopCard = isAdmin && req.stop_requested_at && active ? `
    <section class="card stop-card">
      <div class="card-head"><h2>المدرس طلب الاكتفاء</h2></div>
      <p class="muted small">
        طلب يقف عند ${num(generatedTotal)} سؤال من ${num(sumBy(items, 'requested'))}، ويتحسب عليه
        <strong>${num(partialCost)} كريديت</strong> بدل ${num(req.credits_quoted)}.
        وافق بتسليم جزئي من فورم التسليم، أو ارفض وكمّل عادي.
      </p>
      <form method="post" action="/admin/requests/${req.id}/stop/reject">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <button class="btn btn-ghost btn-sm" type="submit">رفض الاكتفاء والمتابعة</button>
      </form>
    </section>` : '';

  const stillOpen = ['pending', 'in_progress'].includes(req.status);
  const generating = stillOpen && req.deliver_state === 'running';
  const deliverStopped = stillOpen && req.deliver_state === 'failed';
  const deliverForm = isAdmin && active ? `
    <section class="card">
      <div class="card-head"><h2>التسليم</h2></div>
      <form method="post" action="/admin/requests/${req.id}/deliver" enctype="multipart/form-data" class="stack">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <label class="field"><span>ملفات النتيجة (Word / PDF)</span>
          <span class="file-drop">
            <span class="file-cta">اختار ملفات النتيجة</span>
            <span class="file-name">مفيش ملفات مختارة</span>
            <input type="file" name="results" multiple accept=".pdf,.doc,.docx" class="file-native">
          </span>
          <small class="hint">${hasQuestions
            ? 'النظام هيولّد نسختين Word من الأسئلة المسجلة تلقائيًا (بالحل / بدون حل) ويضيفهم للتسليم. لازم معاهم PDF — لو السيرفر مش محوّل تلقائي، نزّل الـPDF من صفحة الطباعة وارفعه هنا.'
            : 'مفيش أسئلة مسجلة على الطلب — ارفع ملفات التسليم بنفسك (Word + PDF).'}</small>
        </label>
        <label class="field"><span>ملاحظة للمدرس (اختياري)</span>
          <textarea name="note" rows="2" placeholder="نموذج الإجابة + نسخة الطالب"></textarea>
        </label>

        <div class="deliver-mode">
          <label class="mode-option">
            <input type="radio" name="mode" value="full" ${req.stop_requested_at ? '' : 'checked'}>
            <span><strong>تسليم كامل</strong> — كل الأسئلة المطلوبة · خصم ${num(fullCost)} كريديت</span>
          </label>
          <label class="mode-option">
            <input type="radio" name="mode" value="partial" ${req.stop_requested_at ? 'checked' : ''}>
            <span><strong>تسليم جزئي (اكتفاء)</strong> — ${num(generatedTotal)} سؤال متولّد · خصم ${num(partialCost)} كريديت</span>
          </label>
        </div>

        <p class="hint">رصيد ${esc(teacher.name)} الحالي: <strong>${num(teacher.credits)} كريديت</strong>.</p>
        <button class="btn btn-primary" type="submit" ${generating ? 'disabled' : ''} data-confirm="تسليم الطلب وخصم الكريديت من رصيد المدرس؟">${generating ? 'الملفات بتتجهّز…' : 'تسليم الطلب'}</button>
      </form>
    </section>` : '';

  // الملفات بتتولد في الخلفية — بنقول للمدرس والأدمن إن الشغل ماشي، والصفحة
  // بتتحدّث لوحدها بدل ما الزرار يبان كأنه علّق.
  const generatingBanner = generating ? `
    <div class="wq-alert" style="margin-bottom:12px">
      <strong>الملفات بتتجهّز دلوقتي.</strong>
      <span>${isAdmin
        ? 'التوليد بيدور في الخلفية — الصفحة هتتحدّث لوحدها أول ما الملفات تجهز، ومش محتاج تدوس تاني.'
        : 'ورقتك بتتجهّز — الملفات هتظهر هنا خلال دقيقة أو دقيقتين، والصفحة هتتحدّث لوحدها.'}</span>
    </div>
    <script>setTimeout(function () { window.location.reload(); }, 15000);</script>` : '';
  const deliverStoppedBanner = deliverStopped ? `
    <div class="wq-alert wq-alert-warn" style="margin-bottom:12px">
      <strong>${isAdmin ? 'التجهيز وقف قبل ما يخلص.' : 'حصلت مشكلة في تجهيز الملفات.'}</strong>
      <span>${isAdmin
        ? `${esc(req.qa_error || 'delivery_failed')} — جرّب «تسليم الطلب» تاني، ولو اتكرر بلّغني بالسبب ده.`
        : 'الأدمن بيتابع المشكلة، وملفاتك هتظهر هنا أول ما تتجهّز.'}</span>
    </div>` : '';

  const qaBanner = isAdmin && req.qa_error ? `
    <div class="wq-alert wq-alert-warn" style="margin-bottom:12px">
      <strong>آخر محاولة تسليم اتوقفت بفحص الملفات:</strong>
      <span>${esc(req.qa_error)}</span>
    </div>` : '';

  const adminActions = isAdmin ? `
    <section class="card">
      <div class="card-head"><h2>إجراءات</h2></div>
      ${req.status === 'pending' ? `
        <form method="post" action="/admin/requests/${req.id}/start" class="inline-form">
          <input type="hidden" name="_csrf" value="${esc(csrf)}">
          <button class="btn btn-primary" type="submit">بدء العمل على الطلب</button>
        </form>` : ''}
      ${active ? `
        <form method="post" action="/admin/requests/${req.id}/reject" class="stack reject-form">
          <input type="hidden" name="_csrf" value="${esc(csrf)}">
          <label class="field"><span>سبب الرفض</span>
            <input name="reason" required placeholder="مثال: المواصفات مش واضحة"></label>
          <button class="btn btn-ghost" type="submit" data-confirm="رفض الطلب؟ مفيش كريديت هيتخصم.">رفض الطلب</button>
        </form>` : '<p class="muted small">الطلب خلص — مفيش إجراءات متاحة.</p>'}
      ${req.status === 'delivered' ? `
        <form method="post" action="/admin/requests/${req.id}/complete" class="inline-form">
          <input type="hidden" name="_csrf" value="${esc(csrf)}">
          <button class="btn btn-ghost btn-sm" type="submit">تأكيد إن المدرس استلم</button>
        </form>` : ''}
      <form method="post" action="/admin/requests/${req.id}/delete" class="inline-form danger-zone">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <label class="field"><span>حذف نهائي — اكتب رقم الطلب (${req.id}) للتأكيد</span>
          <input name="confirm" inputmode="numeric" autocomplete="off" placeholder="${req.id}"></label>
        <button class="btn btn-danger btn-sm" type="submit" data-confirm="حذف الطلب نهائيًا مع كل ملفاته من التخزين؟ مفيش رجوع بعد كده.">حذف الطلب وملفاته</button>
      </form>
      <form method="post" action="/admin/requests/${req.id}/${req.archived_at ? 'restore' : 'archive'}" class="inline-form">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <button class="btn btn-ghost btn-sm" type="submit" data-confirm="${req.archived_at ? 'استرجاع الطلب من الأرشيف؟' : 'أرشفة الطلب؟ الكريديت والملفات مش هيتلمسوا.'}">
          ${req.archived_at ? 'استرجاع من الأرشيف' : 'أرشفة الطلب'}
        </button>
      </form>
    </section>` : '';

  const teacherActions = !isAdmin ? `
    <section class="card">
      <div class="card-head"><h2>إجراءات</h2></div>
      ${['delivered', 'completed'].includes(req.status) ? `
        <div class="pdf-links">
          <span class="muted small">نسخة PDF جاهزة للطباعة:</span>
          <a class="btn btn-ghost btn-sm" href="/teacher/requests/${req.id}/print?with=0">PDF بدون حل</a>
          <a class="btn btn-ghost btn-sm" href="/teacher/requests/${req.id}/print?with=1">PDF بالحل</a>
        </div>` : ''}
      ${req.status === 'delivered' ? `
        <form method="post" action="/teacher/requests/${req.id}/complete" class="inline-form">
          <input type="hidden" name="_csrf" value="${esc(csrf)}">
          <button class="btn btn-primary" type="submit">استلمت الملفات — إكمال الطلب</button>
        </form>` : ''}
      ${active ? (req.stop_requested_at ? `
        <div class="banner banner-info">
          <strong>طلبت الاكتفاء بهذا القدر</strong>
          <span>مستني موافقة الأدمن. لو وافق، هيتسلّم اللي اتولد ويتحسب عليه
            <strong>${num(partialCost)} كريديت</strong>.</span>
        </div>` : `
        <p class="muted small">لو اللي اتولد كفاية، اطلب الاكتفاء — الكريديت هيتحسب على اللي اتسلم فعلًا بس.</p>
        <form method="post" action="/teacher/requests/${req.id}/stop" class="inline-form">
          <input type="hidden" name="_csrf" value="${esc(csrf)}">
          <button class="btn btn-ghost" type="submit"
            data-confirm="تطلب الاكتفاء عند ${num(generatedTotal)} سؤال؟ الأدمن هو اللي هيوافق.">اكتفاء بهذا القدر</button>
        </form>`)
        : ''}
      ${!active && req.status !== 'delivered' ? '<p class="muted small">مفيش إجراءات متاحة.</p>' : ''}
    </section>` : '';

  const typeOptions = items.map((item) => `
    <option value="${item.id}" data-kind="${esc(item.answer_kind)}" data-name="${esc(item.type_name)}">
      ${esc(item.type_name)}
    </option>`).join('');

  const questionsCard = isAdmin ? `
    <section class="card">
      <div class="card-head">
        <h2>أسئلة الامتحان (${num(questions.length)})</h2>
        <div class="head-actions">
          ${hasQuestions ? `
            <a class="btn btn-ghost btn-sm" href="/admin/requests/${req.id}/export?with=1">Word بالحل</a>
            <a class="btn btn-ghost btn-sm" href="/admin/requests/${req.id}/export?with=0">Word بدون حل</a>
            <a class="btn btn-ghost btn-sm" href="/admin/requests/${req.id}/print?with=1">PDF بالحل</a>
            <a class="btn btn-ghost btn-sm" href="/admin/requests/${req.id}/print?with=0">PDF بدون حل</a>` : ''}
        </div>
      </div>
      <p class="muted small">الأسئلة اللي بتتسجل هنا هي اللي بتطلع في ملفات Word المسلّمة (نسختين: بالحل وبدون حل).</p>
      <ul class="question-list">
        ${questions.map((q, i) => questionItem(q, i, { isAdmin, csrf })).join('') || '<li class="empty">مفيش أسئلة مسجلة لسه.</li>'}
      </ul>

      <details class="question-add" ${hasQuestions ? '' : 'open'}>
        <summary>+ إضافة سؤال</summary>
        <form method="post" action="/admin/requests/${req.id}/questions" class="stack" data-question-form>
          <input type="hidden" name="_csrf" value="${esc(csrf)}">
          <div class="grid-2">
            <label class="field"><span>نوع السؤال</span>
              <select name="item_id" data-qtype>${typeOptions}</select></label>
            <label class="field"><span>الدرجة</span>
              <input name="marks" type="number" min="1" max="20" value="1"></label>
          </div>
          <label class="field"><span>نص السؤال</span>
            <textarea name="text" rows="2" required maxlength="1000" placeholder="مثال: أوجد قيمة النهاية ..."></textarea></label>

          <div class="q-fields" data-kind-block="options">
            <div class="grid-2">
              <label class="field"><span>اختيار أ</span><input name="opt1" maxlength="200"></label>
              <label class="field"><span>اختيار ب</span><input name="opt2" maxlength="200"></label>
              <label class="field"><span>اختيار ج</span><input name="opt3" maxlength="200"></label>
              <label class="field"><span>اختيار د</span><input name="opt4" maxlength="200"></label>
            </div>
            <label class="field"><span>الإجابة الصحيحة</span>
              <select name="correct_index">
                <option value="0">أ</option><option value="1">ب</option>
                <option value="2">ج</option><option value="3">د</option>
              </select></label>
          </div>

          <label class="field q-fields" data-kind-block="truefalse"><span>الإجابة الصحيحة</span>
            <select name="tf_answer"><option value="true">صح</option><option value="false">خطأ</option></select></label>

          <label class="field q-fields" data-kind-block="text"><span>نموذج الإجابة (لنسخة الحل)</span>
            <textarea name="model_answer" rows="2" maxlength="1000"></textarea></label>

          <button class="btn btn-primary" type="submit">إضافة السؤال</button>
        </form>
      </details>
    </section>` : '';

  const theme = !isAdmin ? subjectTheme(teacher && teacher.subject_name) : null;
  const headBlock = theme
    ? `<div class="heroband">
        ${watermark(theme.wm)}
        <div class="thero">
          <a class="back" href="/teacher">→ رجوع</a>
          <span class="chip2">طلب #${num(req.id)} · ${esc((STATUS[req.status] || {}).label || req.status)}</span>
          <h1>${esc(req.title)}</h1>
          <div class="sub">${esc(req.teacher_name)} · ${fmtDate(req.created_at)}</div>
        </div>
      </div>`
    : `<section class="page-head">
      <div>
        <a class="back" href="/admin">→ رجوع</a>
        <h1>${esc(req.title)}</h1>
        <p class="muted">طلب #${req.id} · ${esc(req.teacher_name)} · ${fmtDate(req.created_at)}</p>
      </div>
      <div class="head-actions">${rendering && (rendering.queued || rendering.generating) ? '<span class="badge badge-progress"><i></i>جاري تجهيز الملفات</span> ' : ''}${statusBadge(req.status)}${stopBadge(req)}${isAdmin && req.archived_at ? ' <span class="badge badge-rejected"><i></i>مؤرشف</span>' : ''}</div>
    </section>`;

  const reissueCard = isAdmin && !active && ['delivered', 'completed'].includes(req.status) && hasQuestions ? `
    <section class="card">
      <div class="card-head"><h2>إعادة التسليم</h2></div>
      <p class="muted small">بيعيد توليد نسختي Word + PDF من الأسئلة المسجلة بنفس القالب، ويستبدل النسخ المولّدة القديمة. أي ملف رفعته بإيدك بيفضل زي ما هو.</p>
      <form method="post" action="/admin/requests/${req.id}/reissue">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <button class="btn btn-ghost" type="submit">إعادة تسليم وتوليد الملفات</button>
      </form>
    </section>` : '';

  const body = `${generatingBanner}${deliverStoppedBanner}${qaBanner}
    ${headBlock}

    <div class="request-grid">
      <div class="request-main">
        <section class="card">
          <div class="card-head"><h2>مواصفات الامتحان</h2></div>
          <dl class="spec-grid">
            ${items.map((item) => `
              <div><dt>${esc(item.type_name)}</dt><dd>${num(item.requested)}</dd></div>`).join('')}
            <div><dt>الزمن</dt><dd>${num(req.duration_min)} دقيقة</dd></div>
            <div><dt>الدرجة الكلية</dt><dd>${num(req.total_marks)}</dd></div>
            <div class="spec-cost"><dt>تكلفة الطلب</dt><dd>${num(req.credits_quoted)} كريديت</dd></div>
          </dl>
          ${req.notes ? `<div class="note-box"><strong>ملاحظات المدرس</strong><p>${esc(req.notes)}</p></div>` : ''}
        </section>

        <section class="card">
          <div class="card-head"><h2>طريقة الطلب</h2>
            <span class="chip ${sourceMode === 'ready' ? 'chip-w' : 'chip-n'}">${sourceMode === 'ready' ? 'أسئلة جاهزة' : 'محتوى'}</span>
          </div>
          ${sourceMode === 'ready'
            ? `<p class="muted small">المدرس بعت الأسئلة جاهزة — تتكتب زي ما هي بالحرف، ومفيش إعادة صياغة. التغيير في التصميم بس.</p>
               ${lessonFiles.some((f) => String(f.mime || '').includes('pdf'))
                 ? '<div class="note-box"><strong>تنبيه</strong><p>الأسئلة مرفوعة PDF — الصفحات بتتصوّر والنسخ بالحرف بيتم من الصور (مش من النص المستخرج)، وهتتراجع يدوي قبل التسليم.</p></div>'
                 : ''}
               ${req.ready_text
                 ? `<pre class="src-text">${esc(req.ready_text)}</pre>`
                 : '<p class="muted small">مفيش نص ملزوق — الأسئلة جوه ملفات الدرس تحت.</p>'}`
            : `<p class="muted small">المدرس بعت محتوى الدرس — الأسئلة بتتطلع منه. الملفات تحت في «ملفات الدرس».</p>`
               + (req.lesson_text ? `<pre class="src-text">${esc(req.lesson_text)}</pre>` : '')}
        </section>

        <section class="card">
          <div class="card-head"><h2>التقدّم</h2><span class="muted small">${num(generatedTotal)} من ${num(sumBy(items, 'requested'))}</span></div>
          ${progressBlock(items)}
          ${progressForm}
        </section>

        ${questionsCard}

        <section class="card reference-card">
          <div class="card-head">
            <h2>صورة التصميم المرجعي</h2>
            <span class="muted small">${isAdmin ? 'طابق شكل التسليم على الصورة دي' : 'ارفع صورة لأي امتحان عاجبك ونعمل زيه'}</span>
          </div>
          ${referenceFiles.length ? `
            <div class="reference-grid">
              ${referenceFiles.map((f) => `
                <a class="reference-item" href="/files/${f.id}?view=1" target="_blank" rel="noopener">
                  ${String(f.mime || '').startsWith('image/')
                    ? `<img src="/files/${f.id}?view=1" alt="${esc(f.original_name)}">`
                    : `<span class="reference-file">${esc(f.original_name)}</span>`}
                  <span class="reference-name">${esc(f.original_name)}</span>
                </a>`).join('')}
            </div>` : '<p class="muted small">مفيش صورة مرجعية على الطلب ده.</p>'}

          ${isAdmin && referenceFiles.length ? `
            <details class="reference-build">
              <summary>+ بناء قالب جديد من المرجع ده</summary>
              <form method="post" action="/admin/requests/${req.id}/template-from-reference" class="stack">
                <input type="hidden" name="_csrf" value="${esc(csrf)}">
                <div class="grid-2">
                  <label class="field"><span>اسم القالب</span>
                    <input name="name" required maxlength="60" placeholder="مثال: قالب مستر عبد الرحيم"></label>
                  <label class="field"><span>أساس التخطيط</span>
                    <select name="key">
                      ${Object.keys(LAYOUTS).map((k) => `<option value="${k}">${esc(LAYOUTS[k])}</option>`).join('')}
                    </select></label>
                </div>
                <input type="hidden" name="file_id" value="${referenceFiles[0].id}">
                <label class="field"><span>وصف</span>
                  <input name="description" maxlength="120" placeholder="قالب على روح التصميم المرجعي"></label>
                <p class="hint">القالب هيبقى متاح لمادة الطلب (${esc(req.subject_name || '—')}) وتقدر تعدّله من صفحة القوالب.</p>
                <button class="btn btn-primary btn-sm" type="submit">حفظ كقالب</button>
              </form>
            </details>` : ''}

          ${!isAdmin && active ? `
            <form method="post" action="/teacher/requests/${req.id}/reference" enctype="multipart/form-data" class="inline-form-row" style="margin-top:12px">
              <input type="hidden" name="_csrf" value="${esc(csrf)}">
              <span class="file-drop">
                <span class="file-cta">اختار صورة</span>
                <span class="file-name">مفيش ملف مختار</span>
                <input type="file" name="reference" accept=".png,.jpg,.jpeg,.webp,.pdf" required class="file-native">
              </span>
              <button class="btn btn-ghost btn-sm" type="submit">رفع الصورة المرجعية</button>
            </form>` : ''}
        </section>

        <section class="card">
          <div class="card-head"><h2>ملفات الدرس</h2><span class="muted small">${num(lessonFiles.length)} ملف</span></div>
          <div class="file-list">
            ${lessonFiles.map((f) => fileChip(f, { canDownload: true })).join('') || '<p class="muted small">مفيش ملفات مرفوعة.</p>'}
          </div>
        </section>

        ${isAdmin ? `
        <section class="card">
          <div class="card-head">
            <h2>نص الملفات المرفوعة</h2>
            <span class="muted small">${
              req.source_lang
                ? `${req.source_lang === 'en' ? 'إنجليزي' : 'عربي'}${req.source_lang_src === 'notes' ? ' (من ملاحظات المدرس)' : ' (من الملف)'}${req.source_lang_estimated ? ' — تقديرية' : ''}`
                : 'لسه مش متحددة'
            }</span>
          </div>
          ${(pageFiles && pageFiles.length)
            ? `<div class="page-thumbs" style="display:flex;gap:8px;overflow-x:auto;margin:8px 0 0">
                 ${pageFiles.map((f) => `<a href="/api/files/${f.id}" target="_blank" rel="noopener" title="${esc(f.original_name)}">
                   <img src="/api/files/${f.id}" alt="${esc(f.original_name)}" style="height:180px;border:1px solid #ddd;border-radius:6px;display:block">
                 </a>`).join('')}
               </div>
               <p class="muted small">${num(pageFiles.length)} صفحة مصوّرة — المولّد بيقراها بصريًا.</p>`
            : ''
          }
          ${isAdmin && !(pageFiles && pageFiles.length) && [...(lessonFiles || []), ...(referenceFiles || [])].some((f) => String(f.mime || '').includes('pdf'))
            ? `<form method="post" action="/admin/requests/${req.id}/pages" class="inline-form" style="margin:8px 0 0">
                 <input type="hidden" name="_csrf" value="${esc(csrf)}">
                 <button class="btn btn-ghost btn-sm" type="submit">صوّر صفحات الـPDF</button>
               </form>`
            : ''}
            : ''}
          ${req.source_text
            ? `<details><summary class="small">عرض النص المستخرج (${num(String(req.source_text).length)} حرف)</summary>
                 <pre class="source-text" style="white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:1.7;max-height:280px;overflow:auto;margin:8px 0 0">${esc(String(req.source_text).slice(0, 20000))}</pre></details>`
            : `<p class="muted small">مفيش نص مستخرج من الملفات — يمكن الملف سكان/صورة: <strong>محتاج قراءة بصرية</strong>.</p>`}
        </section>` : ''}

        <section class="card">
          <div class="card-head"><h2>ملفات التسليم</h2><span class="muted small">${num(resultFiles.length)} ملف</span></div>
          ${['delivered', 'completed'].includes(req.status) || isAdmin
            ? `<div class="file-list">${resultFiles.map((f) => fileChip(f, { canDownload: true })).join('') || '<p class="muted small">لسه مفيش ملفات تسليم.</p>'}</div>`
            : '<p class="muted small">ملفات التسليم بتظهر بعد ما الأدمن يسلّم الطلب.</p>'}
          ${req.deliver_note ? `<div class="note-box"><strong>ملاحظة التسليم</strong><p>${esc(req.deliver_note)}</p></div>` : ''}
          ${req.status === 'rejected' && req.reject_reason
            ? `<div class="note-box reject"><strong>سبب الرفض</strong><p>${esc(req.reject_reason)}</p></div>` : ''}
        </section>
      </div>

      <aside class="request-side">
        <section class="card">
          <div class="card-head"><h2>مسار الطلب</h2></div>
          ${timeline(req)}
          <div class="credit-mini">
            <span>${['delivered', 'completed'].includes(req.status) ? 'المخصوم' : 'التكلفة'}</span>
            <strong>${num(['delivered', 'completed'].includes(req.status) ? req.credits_charged : req.credits_quoted)} كريديت</strong>
            <small>${['delivered', 'completed'].includes(req.status)
              ? (req.partial ? 'تسليم جزئي — الخصم على الأسئلة المسلّمة' : 'اتخصمت عند التسليم')
              : req.status === 'rejected'
                ? 'الطلب مرفوض — مفيش خصم'
                : 'هتتخصم عند التسليم بس'}</small>
          </div>
        </section>
        ${isAdmin ? stopCard : ''}
        ${isAdmin ? deliverForm : ''}
        ${isAdmin ? reissueCard : ''}
        ${isAdmin ? adminActions : teacherActions}
      </aside>
    </div>`;

  return layout({ title: `طلب #${req.id}`, user, csrf, active: isAdmin ? 'requests' : 'home', flash, body, theme });
}

/* ------------------------------ teacher pages ----------------------------- */

function teacherSubjectPage({ teacher, subject, types, user, csrf, flash }) {
  const kindLabel = (k) => ANSWER_KINDS[k] || ANSWER_KINDS.text;

  const rows = types.map((t) => `
    <div class="qt-row">
      <div class="qt-main">
        <strong class="qt-name">${esc(t.name)}</strong>
        ${t.note ? `<span class="qt-note">${esc(t.note)}</span>` : ''}
        <span class="qt-meta">
          <span class="qt-badge">${esc(kindLabel(t.answer_kind))}</span>
          <span class="qt-state ${t.is_active ? 'is-on' : 'is-off'}">${t.is_active ? 'متاح' : 'موقوف من الأدمن'}</span>
        </span>
      </div>
      <div class="qt-price">سعر السؤال: <b>${num(t.price)}</b> كريدت</div>
    </div>`).join('');

  const body = `
    <section class="page-head">
      <div>
        <h1>مادتي${subject ? ' — ' + esc(subject.name) : ''}</h1>
        <p class="muted">دي أنواع الأسئلة اللي تقدر تطلبها في مادتك. ضيف اللي ناقص، والأدمن بيشوفه ويحدد سعره لو حب.</p>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>أنواع الأسئلة في مادتك</h2>
          <p class="card-sub">كل نوع بيظهر في صفحة «طلب جديد» بسعر الكريدت بتاعه.</p>
        </div>
      </div>

      ${!subject ? '<p class="empty-state">مادتك مش متحددة. كلّم الأدمن يحدد مادتك من صفحة المدرسين، وبعدها هتقدر تضيف أنواع الأسئلة.</p>' : `
        ${rows ? `<div class="qt-list">${rows}</div>`
          : '<p class="empty-state">مفيش أنواع أسئلة في مادتك لسه — اضغط «+ إضافة نوع سؤال» وضيف أول نوع.'}

        <details class="add-box">
          <summary class="btn btn-primary add-toggle">+ إضافة نوع سؤال</summary>
          <form method="post" action="/teacher/question-types" class="add-type-form">
            <input type="hidden" name="_csrf" value="${esc(csrf)}">
            <label class="field">
              <span>اسم النوع</span>
              <input name="name" required maxlength="60" placeholder="مثال: علل">
            </label>
            <label class="field">
              <span>السعر بالكريدت</span>
              <input name="price" type="number" min="0" max="1000" step="1" value="1" placeholder="مثال: 1">
            </label>
            <label class="field">
              <span>نوع الإجابة</span>
              <select name="answer_kind">
                ${Object.entries(ANSWER_KINDS).map(([value, label]) =>
                  `<option value="${value}">${label}</option>`).join('')}
              </select>
            </label>
            <label class="field field-wide">
              <span>وصف سطر واحد (اختياري)</span>
              <input name="note" maxlength="120" placeholder="مثال: سؤال بيطلب تفسير السبب في جملة">
            </label>
            <div class="add-actions">
              <button class="btn btn-primary" type="submit">إضافة النوع لمادتي</button>
              <span class="hint">النوع ده هيبان لمادتك بس، والأدمن هيشوفه في الإعدادات.</span>
            </div>
          </form>
        </details>`}
    </section>`;

  return layout({ title: 'مادتي', user, csrf, active: 'subject', flash, body, theme: subjectTheme(subject && subject.name) });
}

function teacherDashboard({ teacher, requests, itemsByRequest = {}, stats, user, csrf, flash, accepting, blocked }) {
  const canRequest = accepting && teacher.is_active && teacher.credits > 0;
  const theme = subjectTheme(teacher.subject_name);
  const openCount = (stats.pending || 0) + (stats.in_progress || 0);
  const deliveredCount = (stats.delivered || 0) + (stats.completed || 0);
  const spent = stats.spent || 0;

  const CHIP = {
    pending: { cls: 'chip-w', label: 'جديد' },
    in_progress: { cls: 'chip-w', label: 'جاري التنفيذ' },
    delivered: { cls: 'chip-n', label: 'جاهز للتحميل' },
    completed: { cls: 'chip-n', label: 'مكتمل' },
    rejected: { cls: 'chip-d', label: 'مرفوض' },
  };

  const banner = blocked
    ? `<div class="wq-alert wq-alert-warn">
        <strong>استقبال الطلبات موقوف لحسابك.</strong>
        <span>تقدر تشوف طلباتك القديمة وتنزّل الملفات، لكن مش هتقدر تبعت طلب جديد لحد ما الأدمن يرجّعه.</span>
      </div>`
    : !accepting
      ? `<div class="wq-alert wq-alert-warn">
          <strong>المنصة متوقفة مؤقتًا عن استقبال الطلبات.</strong>
          <span>جرّب تاني بعد شوية أو كلّم الإدارة.</span>
        </div>`
      : '';

  const rows = requests.map((r) => {
    const items = itemsByRequest[r.id] || [];
    const chip = CHIP[r.status] || { cls: 'chip-d', label: r.status };
    const showProgress = ['pending', 'in_progress'].includes(r.status);
    const pct = progressPct(items);
    const files = ['delivered', 'completed'].includes(r.status)
      ? `<div class="files"><a class="file" href="/teacher/requests/${r.id}">
           <svg viewBox="0 0 18 18"><path d="M9 3v8.4"/><path d="M5.6 8.6L9 12l3.4-3.4"/><path d="M3.4 14.6h11.2"/></svg>
           تحميل الملفات</a></div>`
      : '';
    return `
    <div class="row">
      <div class="mono">#${num(r.id)}</div>
      <div>
        <div class="t"><a href="/teacher/requests/${r.id}">${esc(r.title)}</a></div>
        <div class="s">${esc(itemsSummary(items))} · ${num(r.duration_min)} دقيقة · ${num(r.total_marks)} درجة</div>
        ${showProgress ? `<div class="s">${pct}% خلص · ${num(sumBy(items, 'generated'))} من ${num(sumBy(items, 'requested'))} سؤال</div>` : ''}
        ${files}
      </div>
      <div class="end">
        <span class="chip ${chip.cls}">${chip.label}</span>
        <div class="cr">${num(r.credits_quoted)} كريديت</div>
      </div>
    </div>`;
  }).join('');

  const brandLine = teacher.brand_color || teacher.tagline
    ? `${teacher.tagline ? esc(teacher.tagline) : 'بدون شعار نصي'}${teacher.brand_color ? ' · لون ' + esc(teacher.brand_color) : ''}`
    : 'لسه ما ظبطتش الشعار والألوان';

  const body = `
    <div class="heroband">
      ${watermark(theme.wm)}
      <div class="thero">
        <span class="chip2">${esc(teacher.subject_name || 'مادتك')}</span>
        <h1>${esc(teacher.name)}</h1>
        <div class="sub">رصيدك ${num(teacher.credits)} كريديت · ${num(requests.length)} طلب</div>
      </div>
    </div>

    ${banner}

    <section class="card lead">
      <div class="lbl">رصيدك من الكريديت</div>
      <div class="bal"><b>${num(Number(teacher.credits) - Number(teacher.reserved_credits || 0))}</b><span>كريديت متاح</span><span class="pill">الخصم عند التسليم</span></div>
      ${Number(teacher.reserved_credits || 0) > 0
        ? `<div class="hint">محجوز لطلبات شغالة: ${num(teacher.reserved_credits)} كريديت · إجمالي رصيدك ${num(teacher.credits)} كريديت.</div>`
        : ''}
      <div class="hint">${teacher.credits > 0
        ? 'المتاح هو اللي تقدر تبعت بيه. الخصم الفعلي بيتم عند تسليم الطلب بس.'
        : 'رصيدك صفر. كلّم الأدمن لشحن رصيدك قبل ما تبعت طلب جديد.'}</div>
      ${canRequest
        ? `<a class="btn" href="/teacher/new" style="margin-top:12px;text-decoration:none">
             <svg viewBox="0 0 18 18"><circle cx="9" cy="9" r="6.4"/><path d="M9 5.9v6.2M5.9 9h6.2"/></svg>
             طلب امتحان جديد</a>`
        : `<button class="btn" type="button" disabled style="margin-top:12px;width:100%;opacity:.55;cursor:not-allowed">
             <svg viewBox="0 0 18 18"><circle cx="9" cy="9" r="6.4"/><path d="M9 5.9v6.2M5.9 9h6.2"/></svg>
             طلب امتحان جديد</button>`}
    </section>

    <div class="trio">
      <div><div class="v">${num(openCount)}</div><div class="l">طلبات مفتوحة</div></div>
      <div><div class="v">${num(deliveredCount)}</div><div class="l">طلب مسلَّم</div></div>
      <div><div class="v">${num(spent)}</div><div class="l">كريديت مستهلك</div></div>
    </div>

    <section class="card">
      <div class="hd"><h2>طلباتي <span class="sm">${num(requests.length)} طلب</span></h2></div>
      ${rows || '<p class="hint" style="margin-top:0">لسه مبعتش أي طلب. ابدأ بطلب امتحان جديد.</p>'}
    </section>

    <section class="card">
      <div class="idcard">
        <div class="sw"><svg viewBox="0 0 18 18"><path d="M9 2.6a6.4 6.4 0 0 0 0 12.8c1.2 0 1.6-.9 1.3-1.8-.4-1.1.4-1.9 1.5-1.9h1.3c1.2 0 2-.9 1.9-2.1A6.4 6.4 0 0 0 9 2.6z"/><circle cx="6.6" cy="7" r=".9" fill="currentColor" stroke="none"/><circle cx="9.6" cy="5.8" r=".9" fill="currentColor" stroke="none"/><circle cx="6" cy="10.2" r=".9" fill="currentColor" stroke="none"/></svg></div>
        <div>
          <div class="idt">هويتك البصرية</div>
          <div class="ids">${brandLine}</div>
        </div>
        <a class="idl" href="/teacher/brand">تعديل</a>
      </div>
    </section>
    <p class="note">الهوية بتتطبع على كل ورقة بتسلّمها — الترويسة والخط والفاصل.</p>`;

  return layout({ title: 'طلباتي', user, csrf, active: 'home', flash, body, theme });
}

function newRequestPage({ teacher, types, user, csrf, flash, minPrice, accepting, blocked }) {
  const canSubmit = accepting && teacher.is_active && teacher.credits > 0;

  const typeRow = (type) => `
    <div class="type-row" data-type-row>
      <label class="type-check">
        <input type="checkbox" name="type_${type.id}" value="1" data-type-toggle>
        <span>${esc(type.name)}</span>
      </label>
      <input class="type-count" name="count_${type.id}" type="number" min="0" max="200" step="1"
             value="0" placeholder="0" aria-label="عدد أسئلة ${esc(type.name)}" data-cost-input>
      <span class="type-price" data-price="${type.price}">× ${num(type.price)} كريديت</span>
    </div>`;

  const theme = subjectTheme(teacher.subject_name);
  const body = `
    <div class="heroband">
      ${watermark(theme.wm)}
      <div class="thero">
        <a class="back" href="/teacher">→ رجوع</a>
        <span class="chip2">المتاح ${num(Number(teacher.credits) - Number(teacher.reserved_credits || 0))} كريديت${Number(teacher.reserved_credits || 0) > 0 ? ` · محجوز ${num(teacher.reserved_credits)}` : ''}</span>
        <h1>طلب امتحان جديد</h1>
        <div class="sub">ارفع محتوى الدرس أو الزق أسئلتك الجاهزة، حدد الأعداد، وشوف التكلفة قبل الإرسال.</div>
      </div>
    </div>

    ${blocked || !accepting ? `<div class="banner banner-warn"><strong>${blocked ? 'حسابك موقوف' : 'الاستقبال متوقف'}</strong><span>مش هتقدر تبعت طلب جديد دلوقتي.</span></div>` : ''}

    <div class="request-grid">
      <form class="card request-main stack" method="post" action="/teacher/requests" enctype="multipart/form-data"
        id="request-form"
        data-min-price="${esc(minPrice)}"
        data-draft-key="u${esc(teacher.id)}"
        data-balance="${esc(Number(teacher.credits) - Number(teacher.reserved_credits || 0))}">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">

        <div class="card-head"><h2>بيانات الطلب</h2></div>

        <div class="field">
          <span>طريقة الطلب</span>
          <div class="src-cards">
            <label class="src-card">
              <input type="radio" name="source_mode" value="content" checked data-src-radio>
              <span><strong>محتوى الدرس</strong><small>ارفع ملف الدرس أو الزق النص، وإحنا نطلع منه الأسئلة.</small></span>
            </label>
            <label class="src-card">
              <input type="radio" name="source_mode" value="ready" data-src-radio>
              <span><strong>أسئلة جاهزة</strong><small>هتتكتب زي ما هي بالحرف — مفيش إعادة صياغة، التغيير في التصميم بس.</small></span>
            </label>
          </div>
        </div>

        <div data-src-block="content">
          <label class="field"><span>نص الدرس (بديل عن الملف)</span>
            <textarea name="lesson_text" rows="6" maxlength="20000" placeholder="الزق محتوى الدرس هنا — الشرح أو الأسئلة اللي عايزها تتغطى."></textarea></label>
        </div>

        <div data-src-block="ready" style="display:none">
          <label class="field"><span>نص الأسئلة الجاهزة</span>
            <textarea name="ready_text" rows="6" maxlength="20000" placeholder="الزق الأسئلة هنا بالترتيب اللي عايزه — بالحل أو من غير حل."></textarea></label>
          <p class="hint hint-strong">النص ده هيتم كتابته زي ما هو بالحرف. راجع الإملاء والترتيب والرموز قبل الإرسال — التغيير الوحيد في التصميم.</p>
          <p class="hint hint-strong">ارفع ورقة الأسئلة PDF أو Word — إحنا بنصوّر صفحات الـPDF ونقراها بنفسنا، فالنص العربي بيوصل صح.</p>
        </div>

        <label class="field"><span>اسم الدرس / الامتحان</span>
          <input name="title" required maxlength="120" placeholder="مثال: امتحان على الوحدة الأولى — الموارد والأنشطة الاقتصادية"></label>

        <label class="field"><span>ملفات الدرس (PDF أو صور)</span>
          <span class="file-drop">
            <span class="file-cta">اختار ملفات الدرس</span>
            <span class="file-name" data-file-list>مفيش ملفات مختارة</span>
            <input type="file" name="lessons" multiple accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.webp" data-max-files="5" class="file-native">
          </span>
          <small class="hint">لحد 5 ملفات، كل ملف 10 م.ب كحد أقصى — PDF أو Word أو صور. في وضع «أسئلة جاهزة» ارفع ورقة الأسئلة Word لو تقدر.</small>
          <small class="hint">لازم ملف درس أو نص — واحد منهم على الأقل. لو رفعت الملف مش لازم تلزق النص.</small>
          <span class="file-picked" data-file-list></span>
        </label>

        <label class="field"><span>صورة تصميم مرجعي (اختياري)</span>
          <span class="file-drop">
            <span class="file-cta">اختار صورة</span>
            <span class="file-name">مفيش ملف مختار</span>
            <input type="file" name="reference" accept=".png,.jpg,.jpeg,.webp,.pdf" class="file-native">
          </span>
          <small class="hint">لو عندك امتحان عاجبك شكله، ارفع صورته ونحاول نطلع بنفس الروح والألوان.</small>
        </label>

        <div class="field">
          <span>أنواع الأسئلة والأعداد</span>
          <div class="type-table">
            ${types.map(typeRow).join('') || '<p class="muted small">مفيش أنواع أسئلة متاحة لمادتك — كلّم الأدمن.</p>'}
          </div>
          <small class="hint">علّم على الأنواع اللي عايزها، واكتب العدد جنب كل نوع. الحد الأدنى لسعر الامتحان ${num(minPrice)} كريديت.</small>
        </div>

        <div class="grid-2">
          <label class="field"><span>زمن الامتحان (دقيقة)</span>
            <input name="duration_min" type="number" min="5" max="300" step="1" required value="60"></label>
          <label class="field"><span>الدرجة الكلية</span>
            <input name="total_marks" type="number" min="1" max="200" step="1" required value="40"></label>
        </div>

        <label class="field"><span>ملاحظات إضافية (اختياري)</span>
          <textarea name="notes" rows="3" maxlength="1000" placeholder="مثال: الأسئلة تكون على مستوى الامتحان النهائي، ومحتاج نموذج إجابة. لو عايز حاجة مختلفة اكتبها هنا."></textarea></label>

        <button class="btn btn-primary btn-lg" type="submit" id="submit-btn" ${canSubmit ? '' : 'disabled'}>
          إرسال الطلب
        </button>
        <p class="hint hint-strong" id="submit-hint" aria-live="polite">${canSubmit ? 'الطلب هيتبعت للأدمن، والكريديت هيتخصم وقت التسليم بس.' : 'مش هتقدر تبعت طلب دلوقتي.'}</p>
      </form>

      <aside class="request-side">
        <section class="card cost-card" id="cost-card">
          <div class="card-head"><h2>تكلفة الطلب</h2></div>
          <div class="cost-lines" id="cost-lines">
            ${types.map((type) => `
              <div class="cost-line" data-cost-line="${type.id}">
                <span>${esc(type.name)}</span><strong>0 كريديت</strong>
              </div>`).join('')}
            <div class="cost-line cost-total"><span>الإجمالي</span><strong id="cost-total">0 كريديت</strong></div>
          </div>
          <p class="cost-summary" id="cost-summary">اختار أنواع الأسئلة وأعدادها عشان تشوف التكلفة.</p>
          <div class="cost-balance">
            <span>المتاح</span><strong>${num(Number(teacher.credits) - Number(teacher.reserved_credits || 0))} كريديت</strong>
            <span id="cost-remaining">هيتبقى ${num(Number(teacher.credits) - Number(teacher.reserved_credits || 0))} كريديت</span>
          </div>
          <p class="hint" id="cost-warning"></p>
          <div class="example-box">
            السعر بيتحدد لكل نوع من إعدادات الأدمن. الحد الأدنى للامتحان ${num(minPrice)} كريديت،
            والتسليم الجزئي بيتحسب على الأسئلة المسلّمة بس.
          </div>
        </section>
      </aside>
    </div>`;

  return layout({ title: 'طلب جديد', user, csrf, active: 'new', flash, body, theme });
}

/* --------------------------------- account -------------------------------- */

function accountPage({ user, csrf, flash, row = null, subjectName = null, lastLogin = null }) {
  const isTeacher = user.role === 'teacher';
  const credits = Number((row && row.credits) ?? (user && user.credits) ?? 0);
  const reserved = Number((row && row.reserved_credits) || 0);
  const available = Math.max(credits - reserved, 0);
  const status = row && row.is_active === false ? 'موقوف' : 'نشط';

  const chips = isTeacher
    ? [
      ['الاسم', user.name],
      ['اسم الدخول', user.username],
      ['المادة', subjectName || 'مش متحددة'],
      ['الحالة', status],
    ]
    : [
      ['الاسم', user.name],
      ['اسم الدخول', user.username],
      ['الدور', 'أدمن'],
      ['الحالة', status],
    ];

  const meta = [
    row && row.created_at ? ['على المنصة من', fmtDate(row.created_at, { withTime: false })] : null,
    lastLogin ? ['آخر دخول', fmtDate(lastLogin)] : null,
    isTeacher && reserved > 0 ? ['محجوز لطلبات شغالة', `${num(reserved)} كريديت`] : null,
  ].filter(Boolean);

  const body = `
    <section class="page-head">
      <div>
        <h1>حسابي</h1>
        <p class="muted">${esc(user.name)} · اسم الدخول: <strong>${esc(user.username)}</strong></p>
      </div>
      <div class="head-actions"><span class="pill">${isTeacher ? 'مدرس' : 'أدمن'}</span></div>
    </section>

    <div class="two-col two-col-stretch">
      <section class="card">
        <div class="card-head"><h2>تغيير كلمة السر</h2></div>
        <form method="post" action="/account/password" class="stack">
          <input type="hidden" name="_csrf" value="${esc(csrf)}">
          <label class="field"><span>كلمة السر الحالية</span>
            <input name="current_password" type="password" required autocomplete="current-password" placeholder="اكتب كلمة السر اللي بتدخل بيها دلوقتي"></label>
          <div class="grid-2">
            <label class="field"><span>كلمة السر الجديدة</span>
              <input name="new_password" type="password" required minlength="8" autocomplete="new-password" placeholder="8 حروف على الأقل"></label>
            <label class="field"><span>تأكيد كلمة السر</span>
              <input name="confirm_password" type="password" required minlength="8" autocomplete="new-password" placeholder="اكتبها تاني"></label>
          </div>
          <p class="hint">الحد الأدنى 8 حروف. لو نسيت كلمة السر الحالية، الأدمن يقدر يعيّنلك واحدة جديدة من صفحة المدرسين.</p>
          <button class="btn btn-primary" type="submit">حفظ كلمة السر</button>
        </form>
      </section>

      <aside class="card account-side">
        <div class="card-head"><h2>تفاصيل الحساب</h2></div>
        <dl class="spec-grid">
          ${chips.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}
          ${isTeacher ? `<div class="spec-cost"><dt>الرصيد المتاح</dt><dd>${num(available)} كريديت</dd></div>` : ''}
        </dl>
        ${meta.length ? `<ul class="account-meta">
          ${meta.map(([label, value]) => `<li><span>${esc(label)}</span><strong>${esc(value)}</strong></li>`).join('')}
        </ul>` : ''}
        ${isTeacher && reserved > 0
          ? '<p class="hint">الخصم الفعلي بيتم عند تسليم الطلب بس.</p>'
          : ''}
      </aside>
    </div>`;

  return layout({ title: 'حسابي', user, csrf, active: 'account', flash, body, theme: subjectTheme(isTeacher ? subjectName : null) });
}

/* ---------------------------------- error --------------------------------- */

function errorPage({ code = 500, message = 'حصل خطأ غير متوقع.' }) {
  return layout({
    title: `خطأ ${code}`,
    user: null,
    body: `<section class="card error-card">
      <h1>${code}</h1>
      <p>${esc(message)}</p>
      <a class="btn btn-primary" href="/">الصفحة الرئيسية</a>
    </section>`,
  });
}

module.exports = {
  esc,
  num,
  fmtDate,
  fmtSize,
  STATUS,
  ANSWER_KINDS,
  layout,
  loginPage,
  adminDashboard,
  adminTeachers,
  adminTeacher,
  adminLedger,
  adminSettings,
  requestPage,
  teacherDashboard,
  teacherSubjectPage,
  newRequestPage,
  accountPage,
  errorPage,
  flashBlock,
};

/* ------------------------------ brand: teacher ---------------------------- */

const LAYOUTS = {
  classic: 'كلاسيك — هيدر بخط فاصل وترويسة موسّطة',
  modern: 'عصري — شريط ملوّن على الجنب وعنوان على الشمال',
  minimal: 'بسيط — مساحة بيضا وترويسة صغيرة هادية',
};

/**
 * حد أدنى 12px لكل نص في الورقة/القالب (طلب أحمد).
 * الستايل هنا مش في app.css عشان ما نلمسش ملفات حد تاني — وبيتحقن في
 * آخر الصفحة فبيكسب ترتيب المستند على قواعد app.css.
 */
const PAPER_CSS = `
    <style>
      .sheet-id span, .sheet-meta, .sheet-foot { font-size: 12.5px; }
      .q-opts { font-size: 13px; }
      .q-marks, .q-type { font-size: 12.5px; }
      .pdf-q-marks, .pdf-meta, .pdf-foot, .pdf-end-box span { font-size: 9pt; }
      .pdf-hint { display: inline-block; max-width: 240px; line-height: 1.5; }
      /* رياضيات حقيقية: حدود فوق وتحت العلامة، وكسور فوق بعضها */
      .nary {
        display: inline-grid; grid-template-rows: auto auto auto; justify-items: center;
        direction: ltr; unicode-bidi: isolate; vertical-align: -0.3em; line-height: 1;
        margin: 0 0.18em; text-align: center;
      }
      .nary-sup, .nary-sub { font-size: 0.58em; line-height: 1.1; }
      .nary-math { font-family: 'Cambria Math', 'STIX Two Math', 'Latin Modern Math', 'DejaVu Serif', serif; font-size: 1.05em; margin: 0 0.12em; vertical-align: -0.3em; }
      .nary-math munderover > mo, .nary-math msubsup > mo { font-size: 1.75em; line-height: 1; }
      .nary-math mn { font-size: 0.72em; }
      /* نفس شكل الوورد: اختيارين في السطر عشان الورقة تتملي */
      .pdf-opts { grid-template-columns: 1fr 1fr !important; }
      .frac { display: inline-flex; flex-direction: column; align-items: center; vertical-align: -0.42em; line-height: 1; margin: 0 0.12em; }
      .frac-num { padding: 0 0.18em 0.04em; border-bottom: 1px solid currentColor; }
      .frac-den { padding: 0.04em 0.18em 0; }
      /* خط الورقة الوحيد في المعاينة والطباعة: IBM Plex Sans Arabic */
      .pdf-page, .pdf-page * { font-family: 'Amiri', 'Cairo', system-ui, sans-serif !important; }
      /* الطباعة/الحفظ كـPDF: صفحة A4 بدون هوامش المتصفح، وكل .pdf-page لوحدها */
      @media print {
        @page { size: A4; margin: 0; }
        html, body { background: #fff !important; }
        .pdf-stack { gap: 0 !important; margin: 0 !important; padding: 0 !important; }
        .pdf-page {
          box-shadow: none !important; border: none !important; margin: 0 !important;
          break-after: page; page-break-after: always;
          -webkit-print-color-adjust: exact; print-color-adjust: exact;
        }
        .pdf-page:last-child { break-after: auto; page-break-after: auto; }
      }
      /* الورقة اللاتينية: السؤال بلوك LTR — الرقم والدرجة على الشمال ورا بعض */
      .pdf-ltr .pdf-q-line, .pdf-ltr .pdf-opts, .pdf-ltr .pdf-answer { direction: ltr; text-align: left; }
      /* ══ تصميم «الطارق»: شريط بنفسجي بخط ذهبي، عنوان بشريط، دوائر أرقام، فوتر ملوّن ══ */
      .pdf-page {
        padding: 0 0 15mm; overflow: hidden;
        border: none; box-shadow: 0 10px 30px rgba(40,20,70,.16);
      }
      /* ===== القالب المعتمد ===== */
      .pdf-head { display: flex; align-items: center; gap: 4mm; padding: 4mm 10mm; }
      /* الصفحات بعد الأولى: هيدر مصغّر سطر واحد (اسم المدرس + المادة + السلوجان) */
      .pdf-page.is-mini .pdf-head { padding: 1.4mm 10mm; gap: 2.5mm; }
      .pdf-page.is-mini .pdf-globe { width: 6mm; height: 6mm; }
      .pdf-page.is-mini .pdf-head .pdf-id strong { font-size: 10pt; }
      .pdf-page.is-mini .pdf-head .pdf-id .pdf-sep,
      .pdf-page.is-mini .pdf-head .pdf-id .pdf-subj { font-size: 8.5pt; }
      .pdf-globe { width: 9mm; height: 9mm; border-radius: 50%; background: #fff; flex: 0 0 auto; }
      .pdf-head .pdf-id { display: flex; flex-direction: row; align-items: center; gap: 2.5mm; flex: 1; min-width: 0; flex-wrap: nowrap; white-space: nowrap; overflow: hidden; }
      .pdf-head .pdf-id strong { color: #fff; font-size: 12.5pt; font-weight: 700; }
      .pdf-head .pdf-id .pdf-sep { color: rgba(255,255,255,.55); font-size: 11pt; }
      .pdf-head .pdf-id .pdf-subj { color: #F3E9FA; font-size: 11pt; font-weight: 600; }
      .pdf-title {
        display: flex; align-items: stretch; gap: 0; margin: 0; padding: 0;
        border: 0; background: #fff; height: 13mm;
      }
      .pdf-title .pdf-flag { width: 24mm; background: #2E5F8A; flex: 0 0 auto; height: 100%; }
      .pdf-title strong {
        flex: 1; text-align: center; color: #2E5F8A; font-size: 15pt; font-weight: 700;
        border-top: .7mm solid #2E5F8A; border-bottom: .7mm solid #2E5F8A; padding: 2.2mm 4mm;
      }
      .pdf-info {
        display: flex; justify-content: space-between; gap: 4mm;
        background: #F4EFF8; margin: 4mm 10mm 0; padding: 2.2mm 4mm;
        font-size: 9.5pt; color: #3b2b47;
      }
      .pdf-info-cell { display: inline-flex; align-items: baseline; gap: 1.5mm; min-width: 0; white-space: nowrap; }
      .pdf-info-cell b { font-weight: 700; }
      .pdf-dots { display: inline-block; width: 16mm; min-width: 8mm; border-bottom: .3mm dotted #9a93a8; height: 3mm; }
      .pdf-sec { display: flex; align-items: stretch; margin: 0 0 2.5mm; }
      .pdf-sec-num {
        width: 10mm; display: flex; align-items: center; justify-content: center;
        border: .5mm solid #111; background: #fff; font-weight: 700; font-size: 11pt; color: #111;
      }
      .pdf-sec-bar { flex: 1; color: #fff; font-weight: 700; font-size: 10.5pt; padding: 2.2mm 4mm; }
      .pdf-card { display: flex; align-items: stretch; flex: 1; background: #FBEDE8; }
      .pdf-card-body { flex: 1; padding: 1.6mm 4mm 1.8mm; }
      .pdf-q-text { font-size: 10.5pt; font-weight: 700; color: #111; line-height: 1.6; }
      .pdf-tf { margin-inline-start: 4mm; font-weight: 700; unicode-bidi: isolate; white-space: nowrap; }
      .pdf-q-num {
        width: 10mm; display: flex; align-items: center; justify-content: center;
        color: #fff; font-weight: 700; font-size: 10.5pt; border-radius: 0;
      }
      .pdf-head, .pdf-head-classic, .pdf-head-modern, .pdf-head-minimal {
        margin: 0; padding: 6mm 12mm 5mm; gap: 3mm;
        background: linear-gradient(100deg, #4a1e6e 0%, #6b2e9b 55%, #4a1e6e 100%);
        color: #fff; border: none; position: relative;
      }
      .pdf-head:after {
        content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 1.4mm;
        background: linear-gradient(90deg, #d4a32c 0%, #f2ce6b 50%, #d4a32c 100%);
      }
      .pdf-logo {
        width: 11mm; height: 11mm; border-radius: 50%; flex: 0 0 auto;
        background: radial-gradient(circle at 35% 30%, #f2ce6b, #d4a32c); color: #3a2a05;
        box-shadow: 0 0 0 .7mm rgba(255,255,255,.22);
      }
      .pdf-id strong { color: #fff; font-size: 13.5pt; }
      .pdf-id span { color: rgba(255,255,255,.82); font-size: 8.5pt; }
      .pdf-chips { margin-inline-start: auto; display: flex; gap: 2.5mm; align-items: center; }
      .pdf-chip {
        border: .35mm solid rgba(212,163,44,.7); background: rgba(255,255,255,.12);
        border-radius: 2mm; padding: 1.2mm 2.6mm; font-size: 8.5pt; color: #fff; white-space: nowrap;
      }
      .pdf-chip b { color: #f2ce6b; font-weight: 700; }
      .pdf-title strong { white-space: nowrap; }
      .pdf-id strong, .pdf-id .pdf-subj { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pdf-body { padding: 0 10mm; row-gap: 3.5mm; }
      .pdf-q-line { line-height: 1.65; gap: 2.6mm; }
      .pdf-q-num {
        display: inline-flex; align-items: center; justify-content: center;
        width: 6.4mm; height: 6.4mm; border-radius: 50%; flex: 0 0 auto;
        background: #4a1e6e; color: #fff; font-size: 8.5pt; font-weight: 700;
        line-height: 1; vertical-align: middle; margin-top: .6mm;
      }
      .pdf-opts {
        display: flex; flex-wrap: wrap; gap: 1mm 5mm; justify-content: space-between;
        padding: 1.2mm 0 0 0; font-size: 10pt; line-height: 1.45;
      }
      .pdf-circle {
        display: inline-flex; align-items: center; justify-content: center;
        width: 4.6mm; height: 4.6mm; border-radius: 50%; border: .3mm solid #2E5F8A;
        color: #2E5F8A; font-size: 8pt; font-weight: 700; vertical-align: middle;
      }
      /* الخيارات الطويلة بتلتف على سطرين بدل ما تتراكب على اللي جنبها */
      .pdf-opt { white-space: normal; overflow-wrap: anywhere; flex: 1 1 calc(50% - 3mm); min-width: 0; }
      .pdf-opt.is-correct { color: #4a1e6e; font-weight: 700; }
      .pdf-answer { padding-inline-start: 9mm; font-size: 9.5pt; }
      .pdf-answer b { color: #4a1e6e; }
      .pdf-lines { padding: 2.5mm 0 0 9mm; }
      .pdf-lines i { display: block; border-bottom: .35mm dotted #9a93a8; height: 8mm; }
      .pdf-foot {
        position: absolute; left: 0; right: 0; bottom: 0; height: 11mm;
        padding: 0 0; border: none; color: #fff; font-size: 9pt;
        background: transparent;
        display: flex; align-items: center; justify-content: space-between;
      }
      .pdf-foot-name, .pdf-foot-phone {
        background: #6B7C8D; height: 100%; display: flex; align-items: center;
        padding: 0 8mm; font-weight: 700; font-size: 9pt;
      }
      .pdf-foot-name { flex: 0 0 34%; justify-content: flex-start; }
      .pdf-foot-phone { flex: 0 0 26%; justify-content: flex-end; }
      .pdf-foot:before {
        content: ''; position: absolute; left: 0; right: 0; top: 0; height: .8mm;
        background: linear-gradient(90deg, #d4a32c 0%, #f2ce6b 50%, #d4a32c 100%);
      }
      .pdf-foot-num {
        background: #d4a32c; color: #3a2a05; font-weight: 700;
        border-radius: 1.2mm; padding: .7mm 3mm;
      }
      /* قواعد بتغلب ستايل اللوحة القديم (app.css) جوه صفحة الورقة */
      .pdf-page .pdf-title {
        display: flex; flex-direction: row; align-items: stretch; gap: 0;
        margin: 0; padding: 0; border: 0; background: #fff; height: 13mm;
      }
      .pdf-page .pdf-title .pdf-flag { width: 24mm; background: #2E5F8A; flex: 0 0 auto; height: 100%; }
      .pdf-page .pdf-title strong {
        flex: 1; display: flex; align-items: center; justify-content: center;
        color: #2E5F8A; font-size: 15pt; font-weight: 700; white-space: nowrap;
        border-top: .7mm solid #2E5F8A; border-bottom: .7mm solid #2E5F8A; padding: 0 4mm;
      }
      .pdf-page .pdf-info {
        display: flex; flex-direction: row; justify-content: space-between; gap: 4mm;
        background: #F4EFF8; margin: 4mm 10mm 0; padding: 2.2mm 4mm; font-size: 9.5pt; color: #3b2b47;
      }
      .pdf-page .pdf-body { padding: 0 10mm; row-gap: 3.5mm; }
      .pdf-page .pdf-sec { display: flex; flex-direction: row; align-items: stretch; margin: 0 0 2.5mm; }
      .pdf-page .pdf-card { display: flex; flex-direction: row; align-items: stretch; flex: 1; background: #FBEDE8; }
      .pdf-page .pdf-q-num { width: 10mm; display: flex; align-items: center; justify-content: center; color: #fff; font-weight: 700; font-size: 10.5pt; }
      .pdf-page .pdf-foot { display: flex; flex-direction: row; background: transparent; }
      .pdf-ltr .pdf-head, .pdf-ltr .pdf-foot, .pdf-ltr .pdf-chips { direction: ltr; }
      .pdf-end-rule { background: #d4a32c; opacity: .55; }
      .pdf-end-text { color: #4a1e6e; }
    </style>`;

function withPaperCss(html) {
  return String(html).replace('</body>', `${PAPER_CSS}\n  </body>`);
}

function examSheet({ brand, template = 'classic', sample = true }) {
  const color = brand.brand_color || '#1a73a7';
  const name = brand.name || 'اسم المدرس';
  const tagline = brand.tagline || 'سلوجان المدرس';
  const subject = brand.subject_name || 'المادة';

  const questions = sample ? `
    <div class="sheet-q">
      <div class="q-line"><span class="q-mark">(٢)</span> اختر الإجابة الصحيحة: نهاية الدالة عند النقطة موجودة إذا …</div>
      <div class="q-opts"><span>أ) كانت الدالة متصلة</span><span>ب) كانت الدالة معرفة</span>
        <span>ج) تساوت النهايتان من اليمين واليسار</span><span>د) كانت الدالة خطية</span></div>
    </div>
    <div class="sheet-q">
      <div class="q-line"><span class="q-mark">(٣)</span> اكتب فقرة قصيرة تشرح فيها خطوات إيجاد النهاية جبريًا.</div>
    </div>` : '';

  return `
    <div class="sheet sheet-${template}" style="--brand:${esc(color)}">
      <header class="sheet-head">
        <div class="sheet-logo">${brand.logo_url
          ? `<img src="${esc(brand.logo_url)}" alt="">`
          : `<span>${esc((name || 'م').trim().charAt(0))}</span>`}</div>
        <div class="sheet-id">
          <strong>${esc(name)}</strong>
          <span>${esc(tagline)}</span>
        </div>
        <div class="sheet-meta">
          <span>${esc(subject)}</span>
          <span>الزمن: ٦٠ دقيقة · الدرجة: ٤٠</span>
        </div>
      </header>
      <div class="sheet-title">امتحان تجريبي — الوحدة الأولى</div>
      <div class="sheet-body">
        ${questions || '<p class="sheet-empty">هنا هتظهر الأسئلة اللي اتولدت في الطلب.</p>'}
      </div>
      <footer class="sheet-foot">
        <span>${esc(name)} — ${esc(subject)}</span>
        <span>صفحة ١ من ١</span>
      </footer>
    </div>`;
}

function brandPage({ teacher, templates, user, csrf, flash, canEdit, subjectName, design }) {
  const selectedTemplate = teacher.template_key || (templates[0] && templates[0].key) || 'classic';

  const templateCards = templates.map((t) => `
    <label class="template-card ${t.key === selectedTemplate ? 'is-active' : ''}" data-template-card>
      <input type="radio" name="template_key" value="${esc(t.key)}" ${t.key === selectedTemplate ? 'checked' : ''} ${canEdit ? '' : 'disabled'}>
      <div class="template-thumb thumb-${esc(t.key)}" style="--brand:${esc(teacher.brand_color || '#1a73a7')}">
        <span class="thumb-bar"></span>
        <span class="thumb-line"></span>
        <span class="thumb-line short"></span>
        <span class="thumb-line"></span>
      </div>
      <div class="template-name">${esc(t.name)}</div>
      <div class="template-desc">${esc(t.description || LAYOUTS[t.key] || '')}</div>
    </label>`).join('');

  const body = `
    <section class="page-head">
      <div>
        <h1>هويتي البصرية</h1>
        <p class="muted">اسمك وسلوجانك ولونك ولوغو — كل ده بيظهر في هيدر وفوتر كل ملف بتسلّمه.</p>
      </div>
      <div class="head-actions">
        <a class="btn btn-ghost" href="/teacher">→ رجوع</a>
      </div>
    </section>

    ${canEdit ? '' : `<div class="banner banner-warn"><strong>تعديل الهوية مقفول لحسابك.</strong>
      <span>الأدمن قافل التعديل. كلّم الإدارة لو محتاج تغيّر الاسم أو اللون.</span></div>`}

    <div class="request-grid brand-grid">
      <form class="card stack" method="post" action="/teacher/brand" enctype="multipart/form-data" id="brand-form">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <div class="card-head"><h2>بيانات الهوية</h2></div>

        <div class="grid-2">
          <label class="field"><span>الاسم الظاهر في الملفات</span>
            <input name="name" value="${esc(teacher.name)}" required maxlength="80" ${canEdit ? '' : 'disabled'} data-brand-name></label>
          <label class="field"><span>المادة</span>
            <input value="${esc(subjectName || '—')}" disabled></label>
        </div>

        <label class="field"><span>السلوجان (إجباري — بيظهر في هيدر الورقة)</span>
          <input name="tagline" value="${esc(teacher.tagline || '')}" required maxlength="40"
            placeholder="مثال: the top" ${canEdit ? '' : 'disabled'} data-brand-tagline>
          <span class="hint">${teacher.tagline ? 'حتى 40 حرف.' : 'الحساب ده ملوش سلوجان — لازم تكتبه قبل الحفظ.'}</span></label>

        <div class="grid-2">
          <label class="field"><span>اللون الأساسي</span>
            <div class="color-row">
              <input name="brand_color" type="color" value="${esc(teacher.brand_color || '#1a73a7')}"
                ${canEdit ? '' : 'disabled'} data-brand-color>
              <span class="color-hint">بيستخدم في الهيدر والفوتر والعناوين</span>
            </div></label>
          <label class="field"><span>اللوغو (اختياري)</span>
            <span class="file-drop">
              <span class="file-cta">${teacher.logo_path ? 'تغيير الشعار' : 'اختار شعار'}</span>
              <span class="file-name">${teacher.logo_path ? 'عندك شعار محفوظ' : 'مفيش ملف مختار'}</span>
              <input type="file" name="logo" accept=".png,.jpg,.jpeg,.webp,.svg" ${canEdit ? '' : 'disabled'} class="file-native">
            </span>
            <small class="hint">صورة مربعة أفضل حاجة، لحد 2 م.ب.${teacher.logo_path ? ' — عندك لوغو محفوظ.' : ''}</small></label>
        </div>

        <div class="field">
          <span>قالب التصميم</span>
          <div class="template-grid">${templateCards || '<p class="muted small">مفيش قوالب متاحة لمادتك.</p>'}</div>
        </div>

        <div class="field">
          <span>صورة تصميم مرجعي لبروفايلك (اختياري)</span>
          ${teacher.reference_url ? `
            <div class="reference-grid">
              <a class="reference-item" href="${esc(teacher.reference_url)}" target="_blank" rel="noopener">
                ${String(teacher.reference_mime || '').startsWith('image/')
                  ? `<img src="${esc(teacher.reference_url)}" alt="التصميم المرجعي">`
                  : '<span class="reference-file">ملف PDF — اضغط للمعاينة</span>'}
                <span class="reference-name">التصميم المرجعي الحالي</span>
              </a>
            </div>` : '<small class="hint">ارفع صورة امتحان عاجبك تصميمه، وهنراعيها في التسليم.</small>'}
          <div class="inline-form-row">
            <span class="file-drop">
              <span class="file-cta">اختار صورة</span>
              <span class="file-name">مفيش ملف مختار</span>
              <input type="file" name="reference" accept=".png,.jpg,.jpeg,.webp,.pdf" ${canEdit ? '' : 'disabled'} form="brand-reference-form" class="file-native">
            </span>
            <button class="btn btn-ghost btn-sm" type="submit" form="brand-reference-form" ${canEdit ? '' : 'disabled'}>رفع المرجع</button>
          </div>
          ${teacher.reference_url && canEdit ? `
            <button class="btn btn-ghost btn-sm" type="submit" formaction="/teacher/brand/reference/remove"
              data-confirm="تحذف صورة التصميم المرجعي؟">حذف المرجع</button>` : ''}
        </div>

        <button class="btn btn-primary btn-lg" type="submit" ${canEdit ? '' : 'disabled'}>حفظ الهوية</button>
        ${teacher.logo_path && canEdit ? `
          <button class="btn btn-ghost btn-sm" type="submit" formaction="/teacher/brand/logo/remove"
            data-confirm="تحذف اللوغو الحالي؟">حذف اللوغو</button>` : ''}
      </form>


      <form class="card stack" method="post" action="/teacher/brand/design" id="design-form">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <input type="hidden" name="design_json" id="design-json" value="">
        <div class="card-head"><h2>قالب الديزاين</h2><span class="muted small">ارفع صورة ورقة عاجبانك، وهنطلع منها القالب</span></div>

        <label class="field"><span>صورة الديزاين (اختياري — بتتقرا هنا في المتصفح ومابتترفعش)</span>
          <span class="file-drop">
            <span class="file-cta">اختار صورة الديزاين</span>
            <span class="file-name" id="design-file-name">مفيش ملف مختار</span>
            <input type="file" id="design-image" accept="image/*" ${canEdit ? '' : 'disabled'} class="file-native">
          </span>
          <span class="hint">بعد ما تختار الصورة بنقرا الألوان والهيدر تلقائيًا، وتقدر تعدّل أي رقم بإيدك.</span></label>

        <div class="grid-2">
          <label class="field"><span>اسم القالب</span>
            <input name="design_name" value="${esc((design && design.name) || 'قالبي')}" maxlength="40" ${canEdit ? '' : 'disabled'} data-d="name"></label>
          <label class="field"><span>حرف الشعار جوه الدايرة</span>
            <input name="badge_text" value="${esc((design && design.header && design.header.badgeText) || '')}" maxlength="2" ${canEdit ? '' : 'disabled'} data-d="header.badgeText"></label>
        </div>

        <div class="grid-2">
          <label class="field"><span>لون الهيدر</span>
            <input type="color" value="${esc((design && design.colors && design.colors.primary) || '#2E5F8A')}" ${canEdit ? '' : 'disabled'} data-d="colors.primary"></label>
          <label class="field"><span>اللون الذهبي (الشريط والخط)</span>
            <input type="color" value="${esc((design && design.colors && design.colors.gold) || '#2E5F8A')}" ${canEdit ? '' : 'disabled'} data-d="colors.gold"></label>
          <label class="field"><span>لون النص</span>
            <input type="color" value="${esc((design && design.colors && design.colors.ink) || '#12242E')}" ${canEdit ? '' : 'disabled'} data-d="colors.ink"></label>
          <label class="field"><span>خلفية صناديق البيانات</span>
            <input type="color" value="${esc((design && design.colors && design.colors.band) || '#F4F8F8')}" ${canEdit ? '' : 'disabled'} data-d="colors.band"></label>
          <label class="field"><span>لون الحدود</span>
            <input type="color" value="${esc((design && design.colors && design.colors.border) || '#CFD8DD')}" ${canEdit ? '' : 'disabled'} data-d="colors.border"></label>
          <label class="field"><span>لون النص الخفيف</span>
            <input type="color" value="${esc((design && design.colors && design.colors.muted) || '#7A8B96')}" ${canEdit ? '' : 'disabled'} data-d="colors.muted"></label>
        </div>

        <div class="grid-2">
          <label class="field"><span>ارتفاع الهيدر (مم)</span>
            <input type="number" min="10" max="60" step="0.1" value="${esc((design && design.header && design.header.heightMm) || 38)}" ${canEdit ? '' : 'disabled'} data-d="header.heightMm"></label>
          <label class="field"><span>سُمك الشريط الذهبي (مم)</span>
            <input type="number" min="0.5" max="8" step="0.1" value="${esc((design && design.header && design.header.stripeMm) || 2.8)}" ${canEdit ? '' : 'disabled'} data-d="header.stripeMm"></label>
          <label class="field"><span>قطر دايرة الشعار (مم)</span>
            <input type="number" min="8" max="40" step="0.1" value="${esc((design && design.header && design.header.badgeMm) || 22)}" ${canEdit ? '' : 'disabled'} data-d="header.badgeMm"></label>
          <label class="field"><span>قطر دايرة رقم القسم (مم)</span>
            <input type="number" min="5" max="20" step="0.1" value="${esc((design && design.section && design.section.circleMm) || 10)}" ${canEdit ? '' : 'disabled'} data-d="section.circleMm"></label>
          <label class="field"><span>أعمدة الاختيارات</span>
            <select ${canEdit ? '' : 'disabled'} data-d="options.columns">
              ${[1, 2, 3, 4].map((n) => `<option value="${n}" ${Number((design && design.options && design.options.columns) || 2) === n ? 'selected' : ''}>${n}</option>`).join('')}
            </select></label>
          <label class="field"><span>سطور الإجابة لكل سؤال</span>
            <input type="number" min="1" max="8" value="${esc((design && design.answers && design.answers.lines) || 3)}" ${canEdit ? '' : 'disabled'} data-d="answers.lines"></label>
        </div>

        <label class="field field-inline"><span>خط ذهبي تحت عنوان القسم</span>
          <input type="checkbox" ${((design && design.section && design.section.underline) || !design) ? 'checked' : ''} ${canEdit ? '' : 'disabled'} data-d="section.underline"></label>

        <div class="card-head"><h2>معاينة القالب</h2><span class="muted small">شكل تقريبي — الملف النهائي بيتولّد بنفس الأرقام دي</span></div>
        <div class="design-preview" id="design-preview"></div>

        <button class="btn btn-primary btn-lg" type="submit" ${canEdit ? '' : 'disabled'}>حفظ قالب الديزاين</button>
        ${design ? `<button class="btn btn-ghost btn-sm" type="submit" formaction="/teacher/brand/design/reset"
          data-confirm="ترجّع الورق للقالب المعتمد؟">رجّع القالب المعتمد</button>` : ''}
      </form>


    <script>
      (function () {
        var form = document.getElementById('design-form');
        if (!form) return;
        var hidden = document.getElementById('design-json');
        var preview = document.getElementById('design-preview');
        var imgInput = document.getElementById('design-image');
        var fileName = document.getElementById('design-file-name');
        var MM = 2.2; // بكسل لكل مليمتر في المعاينة

        function field(path) { return form.querySelector('[data-d="' + path + '"]'); }
        function get(path) {
          var el = field(path);
          if (!el) return null;
          if (el.type === 'checkbox') return el.checked;
          if (el.type === 'number') return Number(el.value) || 0;
          if (el.tagName === 'SELECT') return Number(el.value) || 1;
          return el.value;
        }
        function set(path, val) {
          var el = field(path);
          if (!el) return;
          if (el.type === 'checkbox') { el.checked = !!val; return; }
          // القيم اللي بنقراها من الصورة بتتقص على حدود الحقل نفسه، وإلا المتصفح
          // بيرفض الفورم كله في صمت (زرار الحفظ يبان كأنه مابيعملش حاجة)
          if (el.type === 'number') {
            var n = Number(val);
            if (isFinite(n)) {
              if (el.min !== '' && n < Number(el.min)) n = Number(el.min);
              if (el.max !== '' && n > Number(el.max)) n = Number(el.max);
              var step = Number(el.step) || 0;
              if (step > 0) n = Math.round(n / step) * step;
              n = Math.round(n * 100) / 100;
            }
            el.value = n;
            return;
          }
          el.value = val;
        }

        function collect() {
          var primary = get('colors.primary');
          return {
            id: 'custom',
            name: get('name') || 'قالبي',
            colors: {
              primary: primary,
              accent: primary,
              gold: get('colors.gold'),
              ink: get('colors.ink'),
              band: get('colors.band'),
              border: get('colors.border'),
              muted: get('colors.muted'),
              sections: [primary]
            },
            header: {
              heightMm: get('header.heightMm'),
              stripeMm: get('header.stripeMm'),
              badgeMm: get('header.badgeMm'),
              badgeText: get('header.badgeText'),
              badgeColor: get('colors.gold')
            },
            section: { circleMm: get('section.circleMm'), underline: get('section.underline') },
            options: { columns: get('options.columns') },
            answers: { lines: get('answers.lines') }
          };
        }

        function render() {
          var d = collect();
          hidden.value = JSON.stringify(d);
          var nameEl = form.querySelector('[data-brand-name]');
          var tagEl = form.querySelector('[data-brand-tagline]');
          var name = (nameEl && nameEl.value) || 'اسم المدرسة';
          var sub = (tagEl && tagEl.value) || 'اسم القسم';
          var letter = d.header.badgeText || name.trim().charAt(0);
          var badge = d.header.badgeMm * MM;
          var cols = d.options.columns;
          var lines = '';
          for (var i = 0; i < d.answers.lines; i += 1) {
            lines += '<div style="border-bottom:1px dotted #9AA6B2;height:9px"></div>';
          }
          var opts = ['أ) أفريقيا', 'ب) أستراليا', 'ج) آسيا', 'د) أوروبا'].slice(0, cols * 2).map(function (t) {
            return '<div style="border:1px solid ' + d.colors.border + ';border-radius:3px;padding:4px 6px;font-size:11px;color:' + d.colors.ink + '">' + t + '</div>';
          }).join('');
          preview.innerHTML =
            '<div style="border:1px solid #E3E8EA;background:#fff;overflow:hidden">' +
              '<div style="background:' + d.colors.primary + ';height:' + (d.header.heightMm * MM) + 'px;display:flex;align-items:center;justify-content:space-between;padding:0 12px">' +
                '<div style="color:#fff"><div style="font-weight:700;font-size:14px">' + name + '</div>' +
                '<div style="font-size:10px;color:#D9E8E5;margin-top:2px">' + sub + '</div></div>' +
                '<div style="width:' + badge + 'px;height:' + badge + 'px;border-radius:50%;background:' + d.header.badgeColor + ';color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:' + (badge * 0.5) + 'px">' + letter + '</div>' +
              '</div>' +
              '<div style="height:' + (d.header.stripeMm * MM) + 'px;background:' + d.colors.gold + '"></div>' +
              '<div style="padding:10px">' +
                '<div style="border:1px solid ' + d.colors.accent + ';border-radius:4px;padding:8px;text-align:center">' +
                  '<div style="color:' + d.colors.accent + ';font-weight:700;font-size:13px">امتحان نهاية الفصل الدراسي</div>' +
                  '<div style="color:' + d.colors.muted + ';font-size:10px;margin-top:2px">مادة — الصف</div>' +
                '</div>' +
                '<div style="display:flex;gap:6px;margin-top:8px">' +
                  ['الاسم: ......', 'الفصل: ......', 'الدرجة: ٤٠'].map(function (t) {
                    return '<div style="flex:1;background:' + d.colors.band + ';border:1px solid ' + d.colors.border + ';border-radius:3px;padding:5px 6px;font-size:10px;color:' + d.colors.ink + '">' + t + '</div>';
                  }).join('') +
                '</div>' +
                '<div style="display:flex;align-items:center;gap:8px;justify-content:flex-end;margin-top:10px">' +
                  '<div style="color:' + d.colors.primary + ';font-weight:700;font-size:12px">' + (d.section.underline ? 'أكمل ما يأتي' : 'أكمل ما يأتي') + '</div>' +
                  '<div style="width:' + (d.section.circleMm * MM) + 'px;height:' + (d.section.circleMm * MM) + 'px;border-radius:50%;background:' + d.colors.primary + ';color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:11px">1</div>' +
                '</div>' +
                (d.section.underline ? '<div style="height:2px;background:' + d.colors.gold + ';margin:2px 0 8px 40%"></div>' : '<div style="height:6px"></div>') +
                '<div style="font-size:11px;color:' + d.colors.ink + ';margin-bottom:6px">١) اتخذ الملك مينا مدينة ...... عاصمة لمصر الموحدة.</div>' +
                '<div style="border:1px solid ' + d.colors.border + ';border-radius:3px;padding:6px 8px">' + lines + '</div>' +
                '<div style="display:grid;grid-template-columns:repeat(' + cols + ',1fr);gap:6px;margin-top:8px">' + opts + '</div>' +
              '</div>' +
            '</div>';
        }

        function rgb(c) { return 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')'; }
        function hexOf(c) {
          return '#' + [c[0], c[1], c[2]].map(function (v) { return ('0' + v.toString(16)).slice(-2); }).join('').toUpperCase();
        }
        function lum(c) { return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]; }
        function near(a, b) { return Math.abs(a[0] - b[0]) < 24 && Math.abs(a[1] - b[1]) < 24 && Math.abs(a[2] - b[2]) < 24; }

        function rowMode(data, width, y) {
          var counts = {};
          for (var x = 0; x < width; x += 2) {
            var i = (y * width + x) * 4;
            var key = (data[i] >> 3) + ',' + (data[i + 1] >> 3) + ',' + (data[i + 2] >> 3);
            counts[key] = (counts[key] || 0) + 1;
          }
          var best = null, bestN = -1;
          for (var k in counts) if (counts[k] > bestN) { bestN = counts[k]; best = k; }
          var p = best.split(',').map(function (v) { return Number(v) * 8 + 4; });
          return { color: p, share: bestN / Math.ceil(width / 2) };
        }

        function analyse(file) {
          var img = new Image();
          img.onload = function () {
            var w = Math.min(700, img.width);
            var h = Math.round(img.height * (w / img.width));
            var canvas = document.createElement('canvas');
            canvas.width = w; canvas.height = h;
            var ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, w, h);
            var data = ctx.getImageData(0, 0, w, h).data;
            var mmPerPx = 297 / h;

            // الهيدر: صفوف ملونة متتالية من فوق
            var headRows = 0, primary = null;
            for (var y = 0; y < h; y += 1) {
              var m = rowMode(data, w, y);
              if (lum(m.color) > 245) break;
              if (!primary) primary = m.color;
              if (!near(m.color, primary)) break;
              headRows += 1;
            }
            // لون الهيدر: الأكثر تكرارًا في كل صفوفه، مش أول صف — أول صف
            // ساعات بيكون إطار الصورة أو صف انتقال مخلوط.
            if (headRows > 0) {
              var hc = {};
              for (var hy = 0; hy < headRows; hy += 1) {
                for (var hx = 0; hx < w; hx += 2) {
                  var hi = (hy * w + hx) * 4;
                  var hk = (data[hi] >> 3) + ',' + (data[hi + 1] >> 3) + ',' + (data[hi + 2] >> 3);
                  hc[hk] = (hc[hk] || 0) + 1;
                }
              }
              var hKey = null, hN = -1;
              for (var hk2 in hc) if (hc[hk2] > hN) { hN = hc[hk2]; hKey = hk2; }
              if (hKey) primary = hKey.split(',').map(function (v) { return Number(v) * 8 + 4; });
            }

            // الشريط: الصفوف اللي بعده بلون مختلف عن الهيدر. مابنوقفش عند أول
            // اختلاف في اللون، لأن صف الانتقال بين الهيدر والشريط لونه مخلوط
            // (ذهبي + أخضر = زيتوني) — الشريط بيكمّل لحد ما الأبيض يرجع.
            var stripeRows = 0, gold = null;
            for (var y2 = headRows; y2 < Math.min(h, headRows + 40); y2 += 1) {
              var m2 = rowMode(data, w, y2);
              if (lum(m2.color) > 245) break;
              if (primary && near(m2.color, primary)) break;
              if (!gold) gold = m2.color;
              stripeRows += 1;
            }
            // لون الشريط نفسه: الأكثر تكرارًا في كل صفوفه. صف الانتقال بين
            // الهيدر والشريط لونه مخلوط (ذهبي + أخضر = زيتوني)، فلو أخدناه
            // الشريط بيطلع زيتوني بدل الذهبي.
            if (stripeRows > 0) {
              var sc = {};
              for (var sy = headRows; sy < headRows + stripeRows; sy += 1) {
                for (var sx = 0; sx < w; sx += 2) {
                  var si = (sy * w + sx) * 4;
                  var sk = (data[si] >> 3) + ',' + (data[si + 1] >> 3) + ',' + (data[si + 2] >> 3);
                  sc[sk] = (sc[sk] || 0) + 1;
                }
              }
              var sKey = null, sN = -1;
              for (var sk2 in sc) if (sc[sk2] > sN) { sN = sc[sk2]; sKey = sk2; }
              if (sKey) gold = sKey.split(',').map(function (v) { return Number(v) * 8 + 4; });
            }

            // ألوان الجسم: أكتر ألوان متكررة بعد الهيدر
            var counts = {};
            for (var yy = headRows + stripeRows + 4; yy < h; yy += 3) {
              for (var xx = 0; xx < w; xx += 3) {
                var i = (yy * w + xx) * 4;
                var key = (data[i] >> 3) + ',' + (data[i + 1] >> 3) + ',' + (data[i + 2] >> 3);
                counts[key] = (counts[key] || 0) + 1;
              }
            }
            var list = Object.keys(counts).map(function (k) {
              return { c: k.split(',').map(function (v) { return Number(v) * 8 + 4; }), n: counts[k] };
            }).sort(function (a, b) { return b.n - a.n; });
            var ink = null, band = null, border = null, muted = null;
            list.forEach(function (item) {
              var L = lum(item.c);
              if (L > 245) return;
              if (L < 90 && !ink) ink = item.c;
              else if (L >= 235 && !band) band = item.c;
              else if (L >= 195 && L < 235 && !border) border = item.c;
              else if (L >= 90 && L < 195 && !muted) muted = item.c;
            });

            // دايرة الشعار: أطول مقطع بلون الشريط في نص الهيدر
            var badgePx = 0;
            if (gold && headRows > 4) {
              var my = Math.round(headRows / 2);
              var run = 0, best = 0;
              for (var x3 = 0; x3 < w; x3 += 1) {
                var i3 = (my * w + x3) * 4;
                if (near([data[i3], data[i3 + 1], data[i3 + 2]], gold)) { run += 1; if (run > best) best = run; }
                else run = 0;
              }
              badgePx = best;
            }

            if (primary) set('colors.primary', hexOf(primary));
            if (gold) { set('colors.gold', hexOf(gold)); }
            if (ink) set('colors.ink', hexOf(ink));
            if (band) set('colors.band', hexOf(band));
            if (border) set('colors.border', hexOf(border));
            if (muted) set('colors.muted', hexOf(muted));
            if (headRows) set('header.heightMm', Math.round(headRows * mmPerPx * 10) / 10);
            if (stripeRows) set('header.stripeMm', Math.round(stripeRows * mmPerPx * 10) / 10);
            if (badgePx > 6) set('header.badgeMm', Math.round(badgePx * mmPerPx * 10) / 10);
            render();
          };
          img.src = URL.createObjectURL(file);
        }

        if (imgInput) {
          imgInput.addEventListener('change', function () {
            var file = imgInput.files && imgInput.files[0];
            if (!file) return;
            fileName.textContent = file.name;
            analyse(file);
          });
        }

        form.querySelectorAll('[data-d]').forEach(function (el) {
          el.addEventListener('input', render);
          el.addEventListener('change', render);
        });
        var nameInput = form.querySelector('[data-brand-name]');
        var tagInput = form.querySelector('[data-brand-tagline]');
        [nameInput, tagInput].forEach(function (el) { if (el) el.addEventListener('input', render); });
        render();
      })();
    </script>
      <form id="brand-reference-form" method="post" action="/teacher/brand/reference" enctype="multipart/form-data">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
      </form>

      <aside class="request-side">
        <section class="card preview-card">
          <div class="card-head">
            <h2>معاينة حقيقية</h2>
            <span class="muted small">نفس اللي هيطلع في الملف</span>
          </div>
          <div id="brand-preview">
            ${examSheet({
              brand: {
                name: teacher.name, tagline: teacher.tagline, brand_color: teacher.brand_color,
                subject_name: subjectName, logo_url: teacher.logo_url,
              },
              template: selectedTemplate,
            })}
          </div>
        </section>
      </aside>
    </div>

    <script>
      (function () {
        var form = document.getElementById('brand-form');
        var preview = document.getElementById('brand-preview');
        if (!form || !preview) return;
        var nameInput = form.querySelector('[data-brand-name]');
        var taglineInput = form.querySelector('[data-brand-tagline]');
        var colorInput = form.querySelector('[data-brand-color]');

        function update() {
          var sheet = preview.querySelector('.sheet');
          if (!sheet) return;
          sheet.style.setProperty('--brand', colorInput ? colorInput.value : '#1a73a7');
          var n = preview.querySelector('.sheet-id strong');
          var t = preview.querySelector('.sheet-id span');
          if (n && nameInput) n.textContent = nameInput.value || 'اسم المدرس';
          if (t && taglineInput) t.textContent = taglineInput.value || 'سلوجان المدرس';
          var f = preview.querySelector('.sheet-foot span');
          if (f && nameInput) f.textContent = (nameInput.value || 'اسم المدرس') + ' — ' + (f.dataset.subject || f.textContent.split('—').pop().trim());
        }

        [nameInput, taglineInput, colorInput].forEach(function (el) {
          if (el) el.addEventListener('input', update);
        });

        form.querySelectorAll('[data-template-card]').forEach(function (card) {
          card.addEventListener('click', function () {
            var input = card.querySelector('input');
            if (!input || input.disabled) return;
            form.querySelectorAll('[data-template-card]').forEach(function (c) { c.classList.remove('is-active'); });
            card.classList.add('is-active');
            var sheet = preview.querySelector('.sheet');
            if (sheet) {
              sheet.className = 'sheet sheet-' + input.value;
            }
          });
        });

        var logoInput = form.querySelector('input[name="logo"]');
        if (logoInput) {
          logoInput.addEventListener('change', function () {
            var file = logoInput.files && logoInput.files[0];
            if (!file) return;
            var url = URL.createObjectURL(file);
            var box = preview.querySelector('.sheet-logo');
            if (box) box.innerHTML = '<img src="' + url + '" alt="">';
          });
        }
      })();
    </script>`;

  return withPaperCss(layout({ title: 'هويتي البصرية', user, csrf, active: 'brand', flash, body, theme: subjectTheme(subjectName || (teacher && teacher.subject_name)) }));
}

/* ------------------------------ admin: templates --------------------------- */

function adminTemplates({ templates, subjects, selectedSubject, user, csrf, flash, allowSelf }) {
  const rows = templates.map((t) => `
    <form class="type-row-form template-row" method="post" action="/admin/templates/${t.id}">
      <input type="hidden" name="_csrf" value="${esc(csrf)}">
      <label class="qt-field">
        <span>اسم القالب</span>
        <input name="name" value="${esc(t.name)}" required maxlength="60" placeholder="مثال: قالب المراجعة">
      </label>
      <label class="qt-field">
        <span>متاح لمادة</span>
        <select name="subject_id">
          <option value="">كل المواد</option>
          ${subjects.map((s) => `<option value="${s.id}" ${Number(t.subject_id) === Number(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
        </select>
      </label>
      <label class="qt-field">
        <span>وصف قصير</span>
        <input name="description" value="${esc(t.description || '')}" maxlength="120" placeholder="مثال: هيدر غامق وفوتر رمادي">
      </label>
      <div class="qt-field">
        <span>أساس التخطيط</span>
        <span class="qt-badge">${esc(LAYOUTS[t.key] || t.key)}</span>
      </div>
      <div class="qt-actions">
        <button class="btn btn-ghost btn-sm" type="submit">حفظ التعديل</button>
        <button class="btn btn-ghost btn-sm btn-delete" type="submit" formaction="/admin/templates/${t.id}/delete"
          data-confirm="حذف القالب ده؟">حذف</button>
      </div>
    </form>`).join('');

  const body = `
    <section class="page-head">
      <div>
        <h1>قوالب التصميم</h1>
        <p class="muted">القوالب اللي المدرس بيختار منها، والمتاح لكل مادة، وقفل تعديل الهوية.</p>
      </div>
      <div class="head-actions"><a class="btn btn-ghost" href="/admin/settings">→ الإعدادات</a></div>
    </section>

    <section class="card">
      <div class="card-head"><h2>تعديل المدرس لهويته</h2></div>
      <div class="switch-card switch-card-inline ${allowSelf ? '' : 'is-off'}">
        <div class="switch-info">
          <span class="pulse ${allowSelf ? 'on' : 'off'}"></span>
          <div>
            <strong>${allowSelf ? 'المدرسين يقدروا يعدّلوا هويتهم' : 'تعديل الهوية مقفول على كل المدرسين'}</strong>
            <p class="muted small">لو قفلته، الاسم والسلوجان واللون والقالب بيبقوا من عندك بس. (الإعداد الافتراضي لكل مدرس، وتقدر تغيّره من صفحة المدرس.)</p>
          </div>
        </div>
        <form method="post" action="/admin/templates/allow-self">
          <input type="hidden" name="_csrf" value="${esc(csrf)}">
          <input type="hidden" name="value" value="${allowSelf ? '0' : '1'}">
          <button class="btn ${allowSelf ? 'btn-danger' : 'btn-primary'}" type="submit">
            ${allowSelf ? 'قفل التعديل' : 'السماح بالتعديل'}
          </button>
        </form>
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>القوالب</h2><span class="muted small">${num(templates.length)} قالب</span></div>
      <div class="template-grid template-grid-admin">
        ${templates.map((t) => `
          <div class="template-card is-active">
            <div class="template-thumb thumb-${esc(t.key)}" style="--brand:#1a73a7">
              <span class="thumb-bar"></span><span class="thumb-line"></span>
              <span class="thumb-line short"></span><span class="thumb-line"></span>
            </div>
            <div class="template-name">${esc(t.name)}</div>
            <div class="template-desc">${esc(t.subject_name || 'كل المواد')} · ${esc(t.key)}</div>
            <div class="template-actions">
              <a class="btn btn-ghost btn-xs" href="/admin/templates/${t.id}/preview">معاينة</a>
              ${t.ref_file_id ? `<a class="btn btn-ghost btn-xs" href="/files/${t.ref_file_id}?view=1" target="_blank" rel="noopener">المرجع</a>` : ''}
            </div>
          </div>`).join('')}
      </div>
      <div class="type-list" style="margin-top:18px">${rows}</div>

      <form method="post" action="/admin/templates" class="type-row-form is-new" style="margin-top:14px">
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <input name="name" required maxlength="60" placeholder="اسم القالب — مثال: قالب المراجعة">
        <select name="subject_id">
          <option value="">كل المواد</option>
          ${subjects.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}
        </select>
        <select name="key">
          ${Object.keys(LAYOUTS).map((k) => `<option value="${k}">${esc(LAYOUTS[k])}</option>`).join('')}
        </select>
        <input name="description" value="" maxlength="120" placeholder="وصف قصير">
        <span class="type-state">جديد</span>
        <div class="type-actions"><button class="btn btn-primary btn-sm" type="submit">إضافة القالب</button></div>
      </form>
    </section>`;

  return withPaperCss(layout({ title: 'القوالب', user, csrf, active: 'templates', flash, body }));
}

function templatePreviewPage({ template, brand, user, csrf, flash }) {
  const body = `
    <section class="page-head">
      <div>
        <a class="back" href="/admin/templates">→ رجوع للقوالب</a>
        <h1>معاينة: ${esc(template.name)}</h1>
        <p class="muted">دي نفس شكل الملف اللي بيتصدّر — الهيدر والفوتر واللون.</p>
      </div>
      <div class="head-actions">
        <a class="btn btn-ghost" href="/admin?status=delivered">طلبات جاهزة للتجربة</a>
      </div>
    </section>
    <section class="card preview-card">
      ${examSheet({ brand, template: template.key })}
    </section>`;
  return withPaperCss(layout({ title: template.name, user, csrf, active: 'templates', flash, body }));
}

Object.assign(module.exports, { brandPage, adminTemplates, templatePreviewPage, examSheet, LAYOUTS, mathSafe });

/* ------------------------------ PDF من المتصفح ---------------------------- */

/**
 * صفحة الطباعة: نفس تصميم المعاينة بالظبط، لكن بكل الأسئلة وبتقسيم صفحات A4.
 * زرار التحميل بيستخدم html2canvas + jsPDF (مستضافين محليًا) عشان العربي
 * والألوان والخطوط تطلع زي الشاشة بالظبط.
 */

function pdfHeader({ brand, template, T = pdfLabels(false), lang = 'ar' }) {
  // هيدر القالب المعتمد: بار بنفسجي، الجلوب، اسم المدرس | المادة — السلوجان
  const shownName = lang === 'en'
    ? (brand.teacher_name_en || latinName(brand.name || '') || brand.name || '')
    : (brand.name || '');
  const subject = toDigits(lang === 'en' ? subjectEn(brand.subject || '') : (brand.subject || ''), lang);
  const tagline = brand.tagline ? String(brand.tagline) : '';
  const right = [subject, tagline].filter(Boolean).join(' — '); // الهيدر: اسم المدرس | المادة — السلوجن
  return `
    <header class="pdf-head">
      <img class="pdf-globe" src="/assets/assets/globe.png" alt="">
      <div class="pdf-id">
        <strong>${esc(shownName || 'اسم المدرس')}</strong>
        ${right ? `<span class="pdf-sep">|</span><span class="pdf-subj">${esc(right)}</span>` : ''}
      </div>
    </header>`;
}

function questionBlock(question, counter, withAnswers, L = LETTERS_AR, T = pdfLabels(false), opts = {}) {
  const letters = L;
  const options = Array.isArray(question.options) ? question.options : [];
  const color = opts.color || '#2E5F8A';
  const section = opts.section
    ? `<div class="pdf-sec">
         <div class="pdf-sec-num">${opts.section.number}</div>
         <div class="pdf-sec-bar" style="background:${color}">${esc(opts.section.title)}</div>
       </div>`
    : '';
  const optionsHtml = options.length ? `
      <div class="pdf-opts">
        ${options.map((opt, i) => `
          <div class="pdf-opt ${withAnswers && Number(question.correct_index) === i ? 'is-correct' : ''}">
            ${optHead(letters, i)}${mathSafe(opt)}
          </div>`).join('')}
      </div>` : '';

  let answer = '';
  if (withAnswers) {
    const correctIdx = Number(question.correct_index);
    if (options.length >= 2 && Number.isFinite(correctIdx) && options[correctIdx]) {
      answer = `${optHead(letters, correctIdx)}${mathSafe(limitsMatch(options[correctIdx], question.text))}`;
    } else if (question.answer_kind === 'truefalse') {
      answer = question.model_answer === 'false' ? 'خطأ' : 'صح';
    } else if (question.answer_kind === 'text') {
      const raw = String(question.model_answer || '').trim();
      const m = raw.match(/^([A-Za-z]|[أ-ي])\s*([)\-.])?\s*(.+)$/);
      const idx = m ? letterIndex(m[1]) : -1;
      answer = idx >= 0 ? `${optHead(letters, idx)}${mathSafe(limitsMatch(m[3].trim(), question.text))}` : mathSafe(limitsMatch(raw, question.text));
    }
  }

  const isEssay = !options.length && (question.answer_kind === 'text' || question.answer_kind === 'long' || question.type === 'essay');
  const isTf = question.answer_kind === 'truefalse' && !options.length;
  const essayLines = isEssay && !withAnswers
    ? '<div class="pdf-lines"><i></i><i></i></div>'
    : '';
  // صح/خطأ: قوس واحد في آخر العبارة، والطالب يحط جواه ✓ أو ✗
  const tfBox = isTf
    ? `<span class="pdf-tf" dir="ltr">(${withAnswers ? (question.model_answer === 'false' ? '✗' : '✓') : '&nbsp;&nbsp;&nbsp;'})</span>`
    : '';

  return `
      <div class="pdf-q">
        ${section}
        <div class="pdf-card">
          <div class="pdf-q-num" style="background:${color}">${toDigits(counter, L === LETTERS_AR ? 'ar' : 'en')}</div>
          <div class="pdf-card-body">
            <div class="pdf-q-text">${mathSafe(question.text)}${tfBox}</div>
            ${optionsHtml}
            ${essayLines}
            ${withAnswers && answer ? `<div class="pdf-answer"><b>${T.answer}:</b> ${answer}</div>` : ''}
          </div>
        </div>
      </div>`;
}

/** ختام الورقة — بيتحط في آخر صفحة عشان المساحة الباقية تبقى ليها معنى. */
function endBlock(withAnswers, T = pdfLabels(false)) {
  return `
    <div class="pdf-end">
      <div class="pdf-end-rule"></div>
      <p class="pdf-end-text">${T.end}</p>
      ${withAnswers ? '' : `
      <div class="pdf-end-boxes">
        <div class="pdf-end-box"><span>${T.score}</span><i></i></div>
        <div class="pdf-end-box"><span>${T.sign}</span><i></i></div>
      </div>`}
    </div>`;
}

/** هيكل صفحة A4 فاضية — المتصفح هو اللي بيقسّم الأسئلة عليها بعدين. */
function pageShell({ brand, template, title, withAnswers, T = labelsFor('ar'), lang = 'ar', req = {} }) {
  const ar = lang !== 'en';
  const L4 = ar
    ? { name: 'الاسم', cls: 'الفصل', time: 'الزمن', marks: 'الدرجة', min: 'دقيقة' }
    : { name: 'Name', cls: 'Class', time: 'Time', marks: 'Marks', min: 'min' };
  const dots = (label) => `<span class="pdf-info-cell"><b>${label}:</b> <i class="pdf-dots"></i></span>`;
  const time = ''; // مفيش زمن امتحان مطبوع في الورقة
  const marks = req.total_marks ? `<span class="pdf-info-cell"><b>${L4.marks}:</b> ${toDigits(req.total_marks, lang)}</span>` : '';
  const phone = brand.phone ? toDigits(brand.phone, 'en') : '—';
  return `
    <section class="pdf-page pdf-page-${template} ${lang === 'en' ? 'pdf-ltr' : 'pdf-rtl'}" style="--brand:${esc(brand.color || '#1a73a7')}">
      ${pdfHeader({ brand, template, T, lang })}
      <div class="pdf-title">
        <span class="pdf-flag"></span>
        <strong>${esc(title)}</strong>
        <span class="pdf-flag"></span>
      </div>
      <div class="pdf-info">
        ${dots(L4.name)}
        ${dots(L4.cls)}
        ${time}
        ${marks}
      </div>
      <div class="pdf-body"></div>
      <footer class="pdf-foot">
        <span class="pdf-foot-name">${esc(lang === 'en' ? (brand.teacher_name_en || latinName(brand.name || '') || brand.name || '') : (brand.name || ''))}</span>
        <span class="pdf-foot-num">${T.page} 1 ${T.of} 1</span>
        <span class="pdf-foot-phone">${esc(phone)}</span>
      </footer>
    </section>`;
}

function printPage({ req, brand, questions, withAnswers, template, isAdmin, user, csrf, flash }) {
  // الأسئلة بتترندر كلها في مخزن مخفي، والمتصفح بيقسّمها على صفحات A4
  // حسب طول كل سؤال فعليًا (مش عدد ثابت لكل صفحة).
  const lang = detectSheetLang({ request: req, questions, brand });
  const L = lettersFor(lang);
  const T = labelsFor(lang);
  // أرقام الورقة بلغتها (عربي ٠-٩ / إنجليزي 0-9) في كل نص بيتعرض
  MATH_LANG = lang;
  const dg = (v) => toDigits(v, lang);
  questions = questions.map((q) => ({
    ...q,
    text: dg(q.text),
    options: Array.isArray(q.options) ? q.options.map(dg) : q.options,
    model_answer: dg(q.model_answer),
  }));
  req = { ...req, title: dg(titleForLang(req.title, lang)) };
  // تجميع الأسئلة في أقسام زي القالب المعتمد، وكل قسم بلونه وباره
  const SEC_COLORS = ['#2E5F8A', '#2E5F8A', '#6B7C8D', '#6B7C8D'];
  const AR_ORD = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس'];
  const kindOf = (q) => sectionKindOf(q);
  const secTitle = (kind, gi, typeName) => sectionTitleFor(kind, gi, typeName, lang !== 'en');
  let gi = -1;
  let lastKey = null;
  let counter = 0;
  const blocks = questions.map((q) => {
    const kind = kindOf(q);
    const key = sectionKey(q);
    let section = null;
    if (key !== lastKey) {
      gi += 1;
      lastKey = key;
      counter = 0;
      section = { number: toDigits(gi + 1, lang), title: secTitle(kind, gi, String(q.type_name || '').trim()) };
    }
    counter += 1;
    return questionBlock(q, counter, withAnswers, L, T, { section, color: SEC_COLORS[gi % SEC_COLORS.length] });
  }).join('');
  const shell = pageShell({ brand, template, title: req.title, withAnswers, T, lang, req });

  const fileName = `${req.title} - ${withAnswers ? 'بالحل' : 'بدون حل'}`;

  const body = `
    <section class="page-head print-head">
      <div>
        <a class="back" href="${isAdmin ? `/admin/requests/${req.id}` : `/teacher/requests/${req.id}`}">→ رجوع للطلب</a>
        <h1>${esc(req.title)} — ${withAnswers ? 'بالحل' : 'بدون حل'}</h1>
        <p class="muted">معاينة PDF بنفس شكل التسليم. التحميل بيتم من المتصفح (مفيش أي تحويل على السيرفر).</p>
      </div>
      <div class="head-actions">
        <button class="btn btn-primary" type="button" data-pdf-download data-filename="${esc(fileName)}">تحميل PDF</button>
        <span class="muted small pdf-hint">هتفتح نافذة الطباعة — اختار «حفظ كـPDF» (الملف بيطلع نص حقيقي بخط الورقة).</span>
        <span class="pdf-status" data-pdf-status></span>
      </div>
    </section>

    <style>.math sup,.math sub{font-size:.7em;line-height:0}</style>
    <div class="pdf-stack" id="pdf-stack"></div>
    <div id="pdf-source" hidden>${blocks}</div>
    <div id="pdf-end" hidden>${endBlock(withAnswers, T)}</div>
    <div id="pdf-shell" hidden>${shell}</div>

    <script src="/assets/vendor/html2canvas.min.js"></script>
    <script src="/assets/vendor/modern-screenshot.js"></script>
    <script src="/assets/vendor/jspdf.umd.min.js"></script>
    <script>
      (function () {
        var stack = document.getElementById('pdf-stack');
        var status = document.querySelector('[data-pdf-status]');
        var downloadBtn = document.querySelector('[data-pdf-download]');
        var printBtn = document.querySelector('[data-pdf-print]');
        var source = document.getElementById('pdf-source');
        var shellBox = document.getElementById('pdf-shell');

        // توزيع الأسئلة على صفحات A4 بحسب الطول الحقيقي لكل سؤال بعد الرندر،
        // والصفحة اللي فيها مساحة فاضية بتتوزع أسئلتها بمسافات متساوية.
        var DIGLANG = '${lang}';
        function dig(n) { var s = String(n); return DIGLANG === 'ar' ? s.replace(/[0-9]/g, function (d) { return String.fromCharCode(0x660 + Number(d)); }) : s; }
        function fitPages() {
          var blocks = Array.prototype.slice.call(source.querySelectorAll('.pdf-q'));
          var shell = shellBox.firstElementChild;
          var holder = document.createElement('div');
          holder.style.cssText = 'position:absolute;left:-10000px;top:0;width:210mm;';
          document.body.appendChild(holder);

          function makePage(first) {
            var node = shell.cloneNode(true);
            if (!first) {
              node.classList.add('is-mini');
              var t = node.querySelector('.pdf-title');
              if (t) t.parentNode.removeChild(t);
              // صف البيانات (الاسم/الفصل/الدرجة) بتاع الصفحة الأولى بس
              var info = node.querySelector('.pdf-info');
              if (info) info.parentNode.removeChild(info);
            }
            holder.appendChild(node);
            return node;
          }

          // قياس ارتفاع كل سؤال مرة واحدة، وبعدين توزيع متوازن على الصفحات:
          // التوزيع الجشع بيسيب آخر صفحة بسؤالين — فبنجرّب حد أقصى متساوي لكل صفحة
          // (6/7/7 بدل 5/5/8/2) وبنسيبه لو مانفعش.
          var probe = makePage(true);
          var probeBody = probe.querySelector('.pdf-body');
          var capacity = probeBody.clientHeight;
          var gap = parseFloat(getComputedStyle(probeBody).rowGap) || 0;
          var heights = blocks.map(function (block) {
            var node = block.cloneNode(true);
            probeBody.appendChild(node);
            var h = node.offsetHeight;
            probeBody.removeChild(node);
            return h;
          });
          holder.removeChild(probe);

          function pack(limit) {
            var out = [];
            var cur = [];
            var curH = 0;
            blocks.forEach(function (block, i) {
              var h = heights[i] || 0;
              var add = cur.length ? h + gap : h;
              var full = cur.length && (curH + add > capacity - 2 || (limit && cur.length >= limit));
              if (full) {
                out.push(cur);
                cur = [block];
                curH = h;
              } else {
                cur.push(block);
                curH += add;
              }
            });
            if (cur.length) out.push(cur);
            return out;
          }

          // توزيع جشع: كل صفحة تتملي لآخرها والسؤال اللي مش لاقي مكان ينزل اللي بعدها
          var packed = pack(0);

          var pages = [];
          var body = null;
          packed.forEach(function (group, pi) {
            var page = makePage(pi === 0);
            body = page.querySelector('.pdf-body');
            group.forEach(function (block) { body.appendChild(block.cloneNode(true)); });
            pages.push(page);
          });

          var endTpl = document.getElementById('pdf-end');
          if (endTpl && pages.length) {
            var endNode = endTpl.firstElementChild.cloneNode(true);
            var lastBody = pages[pages.length - 1].querySelector('.pdf-body');
            lastBody.appendChild(endNode);
            if (lastBody.scrollHeight - lastBody.clientHeight > 1) {
              lastBody.removeChild(endNode);
              var extra = makePage(false);
              var extraBody = extra.querySelector('.pdf-body');
              // صفحة فيها «انتهت الأسئلة» بس ممنوعة: بننقل معاها آخر سؤال
              var lastQ = lastBody.lastElementChild;
              if (lastQ && lastQ.classList.contains('pdf-q') && lastBody.children.length > 1) {
                lastBody.removeChild(lastQ);
                extraBody.appendChild(lastQ);
              }
              extraBody.appendChild(endNode);
              pages.push(extra);
            }
            endTpl.parentNode.removeChild(endTpl);
          }

          pages.forEach(function (p, i) {
            var n = p.querySelector('.pdf-foot-num');
            if (n) n.textContent = '${T.page} ' + dig(i + 1) + ' ${T.of} ' + dig(pages.length);
            // الفراغ الميت: لو الصفحة فيها مساحة زيادة، الأسئلة تتوزّع عليها
            // بدل ما تتراكم كلها فوق ويفضل فراغ كبير تحت.
            var b = p.querySelector('.pdf-body');
            if (b && b.children.length > 1) {
              var spare = b.clientHeight - b.scrollHeight;
              if (spare > 6) b.style.justifyContent = 'space-between';
            }
            stack.appendChild(p);
          });

          holder.parentNode.removeChild(holder);
          source.parentNode.removeChild(source);
          shellBox.parentNode.removeChild(shellBox);
        }

        function whenReady() {
          var jobs = [];
          if (document.fonts && document.fonts.ready) jobs.push(document.fonts.ready.catch(function () {}));
          Array.prototype.forEach.call(document.images, function (im) {
            if (im.complete) return;
            jobs.push(new Promise(function (res) { im.onload = res; im.onerror = res; }));
          });
          return Promise.all(jobs);
        }

        var layoutDone = null;
        function ensureLayout() {
          if (!layoutDone) layoutDone = whenReady().then(function () { fitPages(); });
          return layoutDone;
        }

        // modern-screenshot بيرسم النص عن طريق SVG foreignObject — يعني المتصفح هو اللي
        // بيعمل تشكيل العربي والـbidi، فالرموز الرياضية بتطلع زي الشاشة بالظبط.
        async function renderPage(el) {
          var lib = window.modernScreenshot;
          if (lib && lib.domToCanvas) {
            return lib.domToCanvas(el, { scale: 2, backgroundColor: '#ffffff', width: el.offsetWidth, height: el.offsetHeight });
          }
          return html2canvas(el, {
            scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false,
            windowWidth: el.scrollWidth, windowHeight: el.scrollHeight,
          });
        }

        async function buildPdf() {
          var pages = Array.prototype.slice.call(stack.querySelectorAll('.pdf-page'));
          if (!pages.length) throw new Error('مفيش صفحات');
          if (document.fonts && document.fonts.ready) await document.fonts.ready;

          var jsPDF = window.jspdf.jsPDF;
          var pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });

          for (var i = 0; i < pages.length; i += 1) {
            if (status) status.textContent = '${T.preparing} ' + (i + 1) + ' ${T.of} ' + pages.length + '…';
            var canvas = await renderPage(pages[i]);
            var img = canvas.toDataURL('image/jpeg', 0.94);
            if (i > 0) pdf.addPage();
            pdf.addImage(img, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
          }
          return pdf;
        }

        // التحميل بقى من نافذة الطباعة بتاعة المتصفح: كروم بيعمل PDF نص حقيقي
        // (vector) وبيضمّن الخط جواه، بدل صورة raster من jsPDF مالهاش خط.
        if (downloadBtn) {
          downloadBtn.addEventListener('click', async function () {
            downloadBtn.disabled = true;
            try {
              await ensureLayout();
              if (document.fonts && document.fonts.ready) await document.fonts.ready;
              if (status) status.textContent = 'اختار «حفظ كـPDF» من نافذة الطباعة';
              document.body.classList.add('printing-sheet');
              window.print();
            } catch (err) {
              if (status) status.textContent = 'حصل خطأ — جرّب تاني.';
              console.error(err);
            } finally {
              downloadBtn.disabled = false;
              setTimeout(function () { document.body.classList.remove('printing-sheet'); }, 0);
            }
          });
        }

        if (printBtn) {
          printBtn.addEventListener('click', function () { window.print(); });
        }

        // للاختبارات وللتحميل التلقائي: بيرجّع الـ PDF كـ base64
        window.__makeExamPdf = async function () {
          await ensureLayout();
          var pdf = await buildPdf();
          return pdf.output('datauristring');
        };

        // الصفحات بتتبني أول ما الصفحة تحمّل، عشان المعاينة تبان صح.
        ensureLayout();
      })();
    </script>`;

  return withPaperCss(layout({ title: `PDF — ${req.title}`, user, csrf, active: isAdmin ? 'requests' : 'home', flash, body }));
}

Object.assign(module.exports, { printPage });
