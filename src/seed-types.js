'use strict';

/**
 * أنواع الأسئلة الافتراضية لكل مادة.
 * بيشتغل مرة واحدة بشكل idempotent: بيضيف الناقص بس، ومابيمسحش ولا بيغيّر
 * أي نوع موجود ولا سعره (عشان شغل الأدمن يفضل زي ما هو).
 */

const ALIASES = {
  'رياضيات': ['رياضيات', 'الرياضيات', 'رياضة'],
  'دراسات اجتماعية': ['دراسات اجتماعية', 'الدراسات', 'دراسات', 'الدراسات الاجتماعية', 'تاريخ', 'جغرافيا'],
  'فيزياء': ['فيزياء', 'الفيزياء'],
  'كيمياء': ['كيمياء', 'الكيمياء'],
  'لغة عربية': ['لغة عربية', 'اللغة العربية', 'عربي', 'العربي'],
  'إنجليزي': ['إنجليزي', 'الانجليزي', 'الإنجليزية', 'english', 'لغة إنجليزية'],
};

const DEFAULT_TYPES = [
  {
    subject: 'رياضيات',
    types: [
      ['اختيار من متعدد', 'options', 'سؤال بأربع اختيارات وإجابة واحدة صح'],
      ['أكمل', 'text', 'جملة ناقصة والطالب يكتب الجزء الناقص'],
      ['مسائل', 'text', 'مسألة بيطلب حل كامل بالخطوات'],
      ['رسومات بيانية', 'text', 'سؤال بيرسم أو يقرأ رسم بياني'],
      ['صح وخطأ', 'truefalse', 'عبارة والطالب يحدد صح ولا خطأ'],
    ],
  },
  {
    subject: 'دراسات اجتماعية',
    types: [
      ['اختيار من متعدد', 'options', 'سؤال بأربع اختيارات وإجابة واحدة صح'],
      ['أكمل', 'text', 'جملة ناقصة والطالب يكتب الجزء الناقص'],
      ['صح وخطأ', 'truefalse', 'عبارة والطالب يحدد صح ولا خطأ'],
      ['علل', 'text', 'سؤال بيطلب تفسير السبب في جملة'],
      ['ما النتائج', 'text', 'سؤال بيطلب نتيجة حدث أو ظاهرة'],
      ['ماذا لو', 'text', 'سؤال بيفترض موقف ويسأل عن نتيجته'],
    ],
  },
  {
    subject: 'فيزياء',
    types: [
      ['اختيار من متعدد', 'options', 'سؤال بأربع اختيارات وإجابة واحدة صح'],
      ['أكمل', 'text', 'جملة ناقصة والطالب يكتب الجزء الناقص'],
      ['مسائل', 'text', 'مسألة بيطلب حل كامل بالخطوات'],
      ['رسومات بيانية', 'text', 'سؤال بيرسم أو يقرأ رسم بياني'],
      ['صح وخطأ', 'truefalse', 'عبارة والطالب يحدد صح ولا خطأ'],
      ['علل', 'text', 'سؤال بيطلب تفسير السبب في جملة'],
    ],
  },
  {
    subject: 'كيمياء',
    types: [
      ['اختيار من متعدد', 'options', 'سؤال بأربع اختيارات وإجابة واحدة صح'],
      ['أكمل', 'text', 'جملة ناقصة والطالب يكتب الجزء الناقص'],
      ['مسائل', 'text', 'مسألة بيطلب حل كامل بالخطوات'],
      ['معادلات كيميائية', 'text', 'سؤال بيطلب كتابة أو وزن معادلة'],
      ['صح وخطأ', 'truefalse', 'عبارة والطالب يحدد صح ولا خطأ'],
      ['علل', 'text', 'سؤال بيطلب تفسير السبب في جملة'],
    ],
  },
  {
    subject: 'لغة عربية',
    types: [
      ['اختيار من متعدد', 'options', 'سؤال بأربع اختيارات وإجابة واحدة صح'],
      ['أكمل', 'text', 'جملة ناقصة والطالب يكتب الجزء الناقص'],
      ['صح وخطأ', 'truefalse', 'عبارة والطالب يحدد صح ولا خطأ'],
      ['إعراب', 'text', 'سؤال بيطلب إعراب كلمة أو جملة'],
      ['مفردات', 'text', 'معنى كلمة أو مرادف'],
      ['تعبير', 'text', 'سؤال بيطلب كتابة فقرة تعبير'],
    ],
  },
  {
    subject: 'إنجليزي',
    types: [
      ['اختيار من متعدد', 'options', 'سؤال بأربع اختيارات وإجابة واحدة صح'],
      ['أكمل', 'text', 'جملة ناقصة والطالب يكتب الجزء الناقص'],
      ['صح وخطأ', 'truefalse', 'عبارة والطالب يحدد صح ولا خطأ'],
      ['ترجمة', 'text', 'ترجمة جملة من أو إلى الإنجليزية'],
      ['تعبير', 'text', 'كتابة فقرة قصيرة بالإنجليزي'],
    ],
  },
];

/** توحيد الاسم العربي: نشيل التشكيل و«ال» التعريف والمسافات الزيادة. */
function norm(value) {
  return String(value || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/^ال/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

async function seedDefaultQuestionTypes(db) {
  const summary = { subjectsCreated: 0, typesCreated: 0, typesSkipped: 0, subjects: [] };

  for (const group of DEFAULT_TYPES) {
    const rows = await db.q('select id, name from subjects');
    const names = (ALIASES[group.subject] || [group.subject]).map(norm);
    let subject = rows.find((s) => names.includes(norm(s.name))) || null;

    if (!subject) {
      subject = await db.one('insert into subjects (name) values ($1) returning id, name', [group.subject]);
      summary.subjectsCreated += 1;
    }

    const existing = await db.q('select name from question_types where subject_id = $1', [subject.id]);
    const taken = new Set(existing.map((r) => norm(r.name)));
    let nextOrder = await db.one(
      'select coalesce(max(sort_order), 0)::int + 1 as n from question_types where subject_id = $1',
      [subject.id]
    );
    let order = nextOrder ? nextOrder.n : 1;

    for (const [name, kind, note] of group.types) {
      if (taken.has(norm(name))) {
        summary.typesSkipped += 1;
        continue;
      }
      await db.q(
        'insert into question_types (subject_id, name, price, answer_kind, sort_order, note) values ($1, $2, 1, $3, $4, $5)',
        [subject.id, name, kind, order, note]
      );
      taken.add(norm(name));
      order += 1;
      summary.typesCreated += 1;
    }

    summary.subjects.push({ id: Number(subject.id), name: subject.name });
  }

  return summary;
}

module.exports = { seedDefaultQuestionTypes, DEFAULT_TYPES, norm };
