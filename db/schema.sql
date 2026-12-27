-- ============================================================
--  ورّاق — مكتب الامتحانات
--  سكربت إنشاء الجداول + bucket التخزين على Supabase (Postgres)
--  شغّله مرة واحدة من: Supabase → SQL Editor → New query → Run
-- ============================================================

-- ---------------------------- المستخدمون ----------------------------
create table if not exists public.subjects (
  id         bigserial primary key,
  name       text not null unique,
  created_at timestamptz not null default now()
);

-- أنواع الأسئلة لكل مادة (قابلة للإضافة والتعديل من إعدادات الأدمن)
create table if not exists public.question_types (
  id          bigserial primary key,
  subject_id  bigint not null references public.subjects(id) on delete cascade,
  name        text not null,
  price       integer not null default 1 check (price >= 0),
  answer_kind text not null default 'text' check (answer_kind in ('options', 'truefalse', 'text')),
  sort_order  integer not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (subject_id, name)
);

create table if not exists public.users (
  id            bigserial primary key,
  role          text not null check (role in ('admin', 'teacher')),
  name          text not null,
  username      text not null,
  password_hash text not null,
  phone         text,
  subject_id    bigint references public.subjects(id) on delete set null,
  credits       integer not null default 0 check (credits >= 0),
  is_active     boolean not null default true,
  created_at    timestamptz not null default now()
);

create unique index if not exists users_username_lower_idx
  on public.users (lower(username));

-- ----------------------------- الجلسات ------------------------------
create table if not exists public.sessions (
  token_hash text primary key,
  user_id    bigint not null references public.users(id) on delete cascade,
  csrf       text not null,
  ip         text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists sessions_expires_idx on public.sessions (expires_at);
create index if not exists sessions_user_idx    on public.sessions (user_id);

-- ------------------------------ الطلبات -----------------------------
create table if not exists public.requests (
  id                 bigserial primary key,
  teacher_id         bigint not null references public.users(id) on delete restrict,
  subject_id         bigint references public.subjects(id) on delete set null,
  title              text not null,
  duration_min       integer not null check (duration_min between 5 and 300),
  total_marks        integer not null check (total_marks between 1 and 200),
  credits_quoted     integer not null default 0 check (credits_quoted >= 0),
  notes              text,
  status             text not null default 'pending'
                     check (status in ('pending', 'in_progress', 'delivered', 'completed', 'rejected')),
  -- طلب «اكتفاء بهذا القدر» من المدرس
  stop_requested_at  timestamptz,
  -- التسليم
  partial             boolean not null default false,
  delivered_questions integer not null default 0,
  credits_charged     integer not null default 0,
  reject_reason       text,
  deliver_note        text,
  created_at          timestamptz not null default now(),
  started_at          timestamptz,
  delivered_at        timestamptz,
  completed_at        timestamptz,
  rejected_at         timestamptz,
  -- التسليم الخلفي: الملفات بتتولد بعد ما الرد يرجع، والحالة دي هي اللي
  -- بتخلي الأدمن والمدرس يشوفوا إن الشغل ماشي (أو وقف ليه).
  deliver_state       text,
  deliver_started_at  timestamptz,
  deliver_attempts    integer not null default 0,
  deliver_mode        text default 'full'
);

create index if not exists requests_teacher_idx on public.requests (teacher_id, created_at desc);
create index if not exists requests_status_idx  on public.requests (status, created_at desc);

-- بنود الطلب: نوع السؤال + العدد المطلوب/المتولّد/المسلّم + سعره وقت الطلب
create table if not exists public.request_items (
  id               bigserial primary key,
  request_id       bigint not null references public.requests(id) on delete cascade,
  question_type_id bigint references public.question_types(id) on delete set null,
  type_name        text not null,
  answer_kind      text not null default 'text' check (answer_kind in ('options', 'truefalse', 'text')),
  price            integer not null default 1 check (price >= 0),
  requested        integer not null default 0 check (requested >= 0),
  generated        integer not null default 0 check (generated >= 0),
  delivered        integer not null default 0 check (delivered >= 0),
  unique (request_id, question_type_id)
);

create index if not exists request_items_request_idx on public.request_items (request_id);

-- ---------------------------- بنك أسئلة الطلب ----------------------------
create table if not exists public.questions (
  id               bigserial primary key,
  request_id       bigint not null references public.requests(id) on delete cascade,
  position         integer not null default 1,
  question_type_id bigint references public.question_types(id) on delete set null,
  type_name        text not null,
  answer_kind      text not null default 'text' check (answer_kind in ('options', 'truefalse', 'text')),
  text             text not null,
  options          jsonb not null default '[]'::jsonb,
  correct_index    integer,
  model_answer     text,
  marks            integer not null default 1 check (marks > 0),
  created_at       timestamptz not null default now()
);

create index if not exists questions_request_idx on public.questions (request_id, position);

-- ------------------------------ الملفات -----------------------------
create table if not exists public.files (
  id            bigserial primary key,
  request_id    bigint not null references public.requests(id) on delete cascade,
  kind          text not null check (kind in ('lesson', 'result', 'reference')),
  original_name text not null,
  storage_path  text not null,
  mime          text not null,
  size          integer not null,
  uploaded_by   bigint not null references public.users(id),
  created_at    timestamptz not null default now()
);

create index if not exists files_request_idx on public.files (request_id);

-- --------------------------- سجل الكريديت ---------------------------
create table if not exists public.credit_ledger (
  id            bigserial primary key,
  teacher_id    bigint not null references public.users(id) on delete cascade,
  delta         integer not null check (delta <> 0),
  balance_after integer not null check (balance_after >= 0),
  reason        text not null,
  request_id    bigint references public.requests(id) on delete set null,
  admin_id      bigint references public.users(id) on delete set null,
  note          text,
  created_at    timestamptz not null default now()
);

create index if not exists ledger_teacher_idx on public.credit_ledger (teacher_id, created_at desc);

-- ----------------------------- الإعدادات -----------------------------
create table if not exists public.settings (
  key   text primary key,
  value text not null
);

insert into public.settings (key, value) values
  ('min_exam_price', '10'),
  ('accepting_requests', '1')
on conflict (key) do nothing;

-- ------------------------- bucket التخزين ---------------------------
-- الملفات بتتخزن في bucket خاص (private) اسمه exam-files،
-- والتطبيق بيوصل له بمفتاح service_role من السيرفر بس.
do $$
begin
  if exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    insert into storage.buckets (id, name, public)
    values ('exam-files', 'exam-files', false)
    on conflict (id) do nothing;
  end if;
end $$;

-- ------------------------------ RLS ---------------------------------
-- التطبيق بيستخدم service_role (بيتخطى RLS)، والقفل ده بيمنع أي
-- وصول بمفتاح anon من المتصفح. مفيش policies = مفيش وصول عام.
alter table public.subjects       enable row level security;
alter table public.question_types enable row level security;
alter table public.users          enable row level security;
alter table public.sessions       enable row level security;
alter table public.requests       enable row level security;
alter table public.request_items  enable row level security;
alter table public.questions      enable row level security;
alter table public.files          enable row level security;
alter table public.credit_ledger  enable row level security;
alter table public.settings       enable row level security;

-- ------------------------- الهوية البصرية للمدرس -------------------------
-- كل مدرس له اسم ظاهر وسلوجان ولون ولوغو وقالب تصميم، وكل ده بيتطبع
-- في هيدر وفوتر ملفات Word اللي بتتصدّر.
alter table public.users add column if not exists tagline        text;
alter table public.users add column if not exists archived_at    timestamptz;

-- أرشفة الطلبات: الطلب بيتشال من قوايم الأدمن ويرجع من الأرشيف، من غير حذف ولا لمس للكريديت
alter table public.requests add column if not exists archived_at timestamptz;
alter table public.users add column if not exists brand_color    text default '#1a73a7';
alter table public.users add column if not exists logo_path      text;
alter table public.users add column if not exists logo_mime      text;
alter table public.users add column if not exists template_key   text;
alter table public.users add column if not exists allow_self_branding boolean not null default true;
alter table public.users add column if not exists reference_path text;
alter table public.users add column if not exists reference_mime text;
alter table public.users add column if not exists design_template jsonb;

create table if not exists public.brand_templates (
  id          bigserial primary key,
  key         text not null check (key in ('classic', 'modern', 'minimal')),
  name        text not null,
  description text,
  subject_id  bigint references public.subjects(id) on delete cascade,
  is_active   boolean not null default true,
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now()
);

create unique index if not exists brand_templates_key_subject_idx
  on public.brand_templates (key, coalesce(subject_id, 0));

insert into public.brand_templates (key, name, description, sort_order)
values
  ('classic', 'كلاسيك', 'ترويسة موسّطة وخط فاصل — الأنسب للامتحانات الرسمية', 1),
  ('modern',  'عصري',   'شريط لون على الجنب وعنوان على الشمال', 2),
  ('minimal', 'بسيط',   'مساحة بيضا وترويسة صغيرة هادية', 3)
on conflict do nothing;

insert into public.settings (key, value) values ('allow_self_branding', '1')
on conflict (key) do nothing;

alter table public.brand_templates add column if not exists reference_file_id bigint references public.files(id) on delete set null;

alter table public.brand_templates enable row level security;

-- وصف قصير لكل نوع سؤال (اختياري)
alter table public.question_types add column if not exists note text;
alter table public.question_types add column if not exists created_by bigint references public.users(id) on delete set null;

-- حجز الكريديت وقت إرسال الطلب (الخصم الفعلي عند التسليم)
alter table public.users    add column if not exists reserved_credits integer not null default 0;
alter table public.requests add column if not exists credits_reserved integer not null default 0;

-- طريقة الطلب: محتوى (نطلع منه الأسئلة) أو أسئلة جاهزة (تتكتب بالحرف)
alter table public.requests add column if not exists source_mode text not null default 'content';
alter table public.requests add column if not exists ready_text text;
alter table public.requests add column if not exists lesson_text text;
alter table public.requests drop constraint if exists requests_source_mode_check;
alter table public.requests add constraint requests_source_mode_check check (source_mode in ('content','ready'));

-- لغة المصدر (من الملف المرفوع أو الملاحظات) — بتحدد لغة الورقة كلها
alter table public.requests add column if not exists source_lang text;
alter table public.requests add column if not exists source_lang_src text;
alter table public.requests add column if not exists source_lang_estimated boolean not null default false;
alter table public.requests add column if not exists source_text text;

-- بصمة الأسئلة اللي ملفات التسليم المخزّنة اتبنت منها — لو الأسئلة اتغيّرت بنعيد التوليد
alter table public.requests add column if not exists results_fingerprint text;

-- صور صفحات PDF المرندرة (المولّد بيقراها بصريًا)
alter table public.files drop constraint if exists files_kind_check;
alter table public.files add constraint files_kind_check check (kind in ('lesson', 'result', 'reference', 'page'));

-- بند 27: الطلب بيتسجل «draft» قبل رفع أي ملف (عشان ما يضيعش لو السيرفر وقع)،
-- و«failed» لو الرفع نفسه فشل. لازم نوسّع قيد الحالة الأول.
alter table public.requests drop constraint if exists requests_status_check;
alter table public.requests add constraint requests_status_check
  check (status in ('draft', 'pending', 'in_progress', 'delivered', 'completed', 'rejected', 'failed'));

-- بند 30: سجل حذف الطلبات — مين حذف إيه وإمتى وكام ملف اتشال من التخزين.
create table if not exists public.request_deletions (
  id            bigserial primary key,
  request_id    bigint not null,
  teacher_id    bigint,
  title         text,
  deleted_by    bigint references public.users(id) on delete set null,
  files_removed integer not null default 0,
  files_failed  integer not null default 0,
  snapshot      jsonb,
  created_at    timestamptz not null default now()
);

-- ترقية قواعد البيانات القديمة (idempotent): أعمدة حالة التسليم الخلفي
alter table public.requests add column if not exists deliver_state text;
alter table public.requests add column if not exists deliver_started_at timestamptz;
alter table public.requests add column if not exists deliver_attempts integer not null default 0;
alter table public.requests add column if not exists deliver_mode text default 'full';
