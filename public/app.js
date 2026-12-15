/* واجهة الطلب: حساب التكلفة لايف + عرض الملفات + تأكيدات + فورم الأسئلة. */
(function () {
  'use strict';

  const fmt = (n) => new Intl.NumberFormat('en-US').format(n);

  /* ------------------------------ شاشة الإقلاع ----------------------------- */
  (function splash() {
    const el = document.getElementById('splash');
    if (!el) return;
    let seen = false;
    try { seen = sessionStorage.getItem('wrq_splash') === '1'; } catch (e) { seen = false; }
    if (seen) { el.remove(); return; }
    try { sessionStorage.setItem('wrq_splash', '1'); } catch (e) { /* مش مشكلة */ }
    const hide = () => {
      el.classList.add('is-hidden');
      window.setTimeout(() => { if (el.parentNode) el.remove(); }, 500);
    };
    if (document.readyState === 'complete') window.setTimeout(hide, 320);
    else window.addEventListener('load', () => window.setTimeout(hide, 320), { once: true });
    ['pointerdown', 'keydown', 'touchstart'].forEach((ev) =>
      window.addEventListener(ev, hide, { once: true, passive: true }));
    window.setTimeout(hide, 2500);
  })();

  /* ------------------------- تأكيد الإجراءات الحساسة ------------------------ */
  document.addEventListener('submit', (event) => {
    const btn = event.submitter;
    // بعض الحالات (Enter من الكيبورد أو submit من كود) مابيبعتوش submitter —
    // فبنرجع لـdata-confirm على الفورم نفسه عشان التأكيد مايتخطاش أبدًا
    const form = event.target;
    const message = (btn && btn.getAttribute('data-confirm'))
      || (form && form.getAttribute && form.getAttribute('data-confirm'));
    if (message && !window.confirm(message)) event.preventDefault();
  });

  /* --------------------------- حاسبة تكلفة الطلب --------------------------- */
  const form = document.getElementById('request-form');
  if (form) {
    const minPrice = Number(form.dataset.minPrice || 0);
    const balance = Number(form.dataset.balance || 0);

    const rows = Array.from(form.querySelectorAll('[data-type-row]')).map((row) => ({
      row,
      name: row.querySelector('.type-check span') ? row.querySelector('.type-check span').textContent.trim() : 'نوع',
      check: row.querySelector('[data-type-toggle]'),
      count: row.querySelector('[data-cost-input]'),
      price: Number((row.querySelector('[data-price]') || {}).dataset ? row.querySelector('[data-price]').dataset.price : 0) || 0,
      line: document.querySelector(`[data-cost-line="${row.querySelector('[data-cost-input]').name.replace('count_', '')}"]`),
    }));

    const submitBtn = document.getElementById('submit-btn');
    const submitHint = document.getElementById('submit-hint');
    const out = {
      total: document.getElementById('cost-total'),
      summary: document.getElementById('cost-summary'),
      remaining: document.getElementById('cost-remaining'),
      warning: document.getElementById('cost-warning'),
    };

    const readCount = (item) => {
      const enabled = item.check ? item.check.checked : true;
      if (!enabled) return 0;
      const n = parseInt(item.count.value, 10);
      return Number.isFinite(n) && n > 0 ? n : 0;
    };

    function update() {
      let raw = 0;
      let totalQuestions = 0;
      const parts = [];

      rows.forEach((item) => {
        const count = readCount(item);
        const cost = count * item.price;
        raw += cost;
        totalQuestions += count;
        if (count > 0) parts.push(`${count} ${item.name}`);
        if (item.line) {
          const strong = item.line.querySelector('strong');
          if (strong) strong.textContent = `${fmt(cost)} كريديت`;
          item.line.classList.toggle('is-off', count === 0);
        }
      });

      const nothing = totalQuestions === 0;
      const total = Math.max(raw, minPrice);
      const short = total > balance;

      if (out.total) {
        // عيب #14: «0 كريديت» قبل أي اختيار كانت بتتقري كأن التكلفة صفر لكل الأنواع.
        // بنعرض شرطة + الحد الأدنى بدل ما نوهم إن الورقة ببلاش.
        out.total.textContent = nothing
          ? (minPrice > 0 ? `من ${fmt(minPrice)} كريديت` : '—')
          : total + ' كريديت' + (raw < minPrice ? ' (الحد الأدنى)' : '');
      }

      const formula = parts.join(' + ');

      if (out.summary) {
        out.summary.classList.toggle('is-short', short && !nothing);
        if (nothing) {
          out.summary.textContent = 'اختار أنواع الأسئلة وأعدادها عشان تشوف التكلفة.';
        } else if (short) {
          out.summary.textContent =
            `${formula} = ${fmt(total)} كريديت، ورصيدك ${fmt(balance)} — ناقصك ${fmt(total - balance)} كريديت.`;
        } else {
          out.summary.textContent =
            `${formula} = ${fmt(total)} كريديت، رصيدك ${fmt(balance)} → هيتبقى ${fmt(balance - total)}.`;
        }
      }

      if (out.remaining) {
        out.remaining.classList.toggle('is-short', short && !nothing);
        out.remaining.textContent = nothing
          ? `هيتبقى ${fmt(balance)} كريديت`
          : short
            ? `ناقصك ${fmt(total - balance)} كريديت`
            : `هيتبقى ${fmt(balance - total)} كريديت`;
      }

      if (out.warning) {
        out.warning.textContent = nothing
          ? ''
          : short
            ? `رصيدك مش كافي. كلّم الأدمن يشحنلك ${fmt(total - balance)} كريديت على الأقل.`
            : '';
      }

      // الناقص من الحقول: مصدر واحد لقرار الزرار والتلميح
      const missing = [];
      const titleEl = form.querySelector('input[name="title"]');
      if (!titleEl || !titleEl.value.trim()) missing.push('اسم الدرس');
      const pickedMode = (form.querySelector('input[name="source_mode"]:checked') || {}).value || 'content';
      const readyText = form.querySelector('textarea[name="ready_text"]');
      const lessonText = form.querySelector('textarea[name="lesson_text"]');
      const lessonsInput = form.querySelector('input[name="lessons"]');
      const hasFile = !!(lessonsInput && lessonsInput.files && lessonsInput.files.length);
      if (pickedMode === 'ready') {
        if (!(readyText && readyText.value.trim()) && !hasFile) missing.push('نص الأسئلة الجاهزة أو ملفها');
      } else if (!(lessonText && lessonText.value.trim()) && !hasFile) {
        missing.push('ملف الدرس أو نص المحتوى');
      }

      const serverBlocked = !!(submitBtn && submitBtn.dataset.serverDisabled === '1');
      if (submitBtn) {
        submitBtn.disabled = serverBlocked || nothing || short || missing.length > 0;
      }
      if (submitHint) {
        submitHint.classList.toggle('hint-warn', !serverBlocked && (nothing || short || missing.length > 0));
        if (!serverBlocked) {
          submitHint.textContent = short
            ? 'الرصيد مش كافي — الزرار مقفول لحد ما تشحن.'
            : nothing
              ? 'اختار نوع سؤال واحد على الأقل وحدد العدد.'
              : missing.length
                ? 'ناقص: ' + missing.join(' · ')
                : 'جاهز للإرسال — الطلب هيتبعت للأدمن، والكريديت هيتخصم وقت التسليم بس.';
        }
      }
    }

    if (submitBtn && submitBtn.disabled) submitBtn.dataset.serverDisabled = '1';

    form.addEventListener('input', update);
    form.addEventListener('change', update);
    rows.forEach((item) => {
      if (item.count) item.count.addEventListener('input', update);
      if (item.check) {
        item.check.addEventListener('change', () => {
          if (item.check.checked && !(parseInt(item.count.value, 10) > 0)) item.count.value = '1';
          if (!item.check.checked) item.count.value = '0';
          update();
        });
      }
    });

    form.addEventListener('submit', () => {
      if (submitBtn) submitBtn.disabled = true;
      if (submitHint) submitHint.textContent = 'جاري الإرسال…';
    });

    update();
  }

  /* ---------------------------- قائمة الملفات ---------------------------- */
  const fileInput = document.querySelector('input[type="file"][data-max-files]');
  const fileList = document.querySelector('[data-file-list]');
  if (fileInput && fileList) {
    fileInput.addEventListener('change', () => {
      const max = Number(fileInput.dataset.maxFiles || 5);
      const files = Array.from(fileInput.files || []);
      if (files.length > max) {
        fileList.textContent = `اختارت ${files.length} ملفات — الحد ${max} ملفات.`;
        fileList.style.color = '#b91c1c';
        return;
      }
      fileList.style.color = '';
      fileList.innerHTML = '';
      for (const file of files) {
        const row = document.createElement('span');
        const mb = (file.size / (1024 * 1024)).toFixed(1);
        row.textContent = `• ${file.name} (${mb} م.ب)`;
        fileList.appendChild(row);
      }
    });
  }

  /* ------------------------ اسم الملف المختار بالعربي ------------------------ */
  document.querySelectorAll('.file-drop').forEach((drop) => {
    const input = drop.querySelector('input[type=file]');
    const label = drop.querySelector('.file-name');
    if (!input || !label) return;
    input.addEventListener('change', () => {
      const files = Array.from(input.files || []);
      if (!files.length) {
        label.textContent = input.multiple ? 'مفيش ملفات مختارة' : 'مفيش ملف مختار';
        return;
      }
      label.textContent = files.map((f) => `${f.name} (${(f.size / (1024 * 1024)).toFixed(1)} م.ب)`).join(' · ');
    });
  });

  /* --------------------------- فورم إضافة سؤال --------------------------- */
  const questionForm = document.querySelector('[data-question-form]');
  if (questionForm) {
    const select = questionForm.querySelector('[data-qtype]');
    const blocks = questionForm.querySelectorAll('[data-kind-block]');

    function sync() {
      const option = select && select.selectedOptions[0];
      const kind = option ? option.dataset.kind : 'text';
      blocks.forEach((block) => {
        block.hidden = block.getAttribute('data-kind-block') !== kind;
      });
    }

    if (select) {
      select.addEventListener('change', sync);
      sync();
    }
  }
  /* ------------------------------ الوضع الليلي ------------------------------ */
  (function themeToggle() {
    const KEY = 'wrq_theme';
    const root = document.getElementById('wq');
    const box = document.getElementById('wq-theme');
    if (!root || !box) return;
    const apply = (mode) => {
      root.classList.toggle('dark', mode === 'dark');
      box.querySelectorAll('[data-theme]').forEach((el) => {
        const on = el.dataset.theme === mode;
        el.classList.toggle('on', on);
        el.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      try { localStorage.setItem(KEY, mode); } catch (e) {}
    };
    let saved = null;
    try { saved = localStorage.getItem(KEY); } catch (e) {}
    apply(saved === 'dark' ? 'dark' : 'light');
    box.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-theme]');
      if (!btn) return;
      apply(btn.dataset.theme);
    });
  })();

  /* --------------------------- شريط تثبيت التطبيق --------------------------- */
  /* شريط هادي: كارت صغير تحت، مش صف فوق المحتوى، وبيظهر بعد ما المستخدم
     يبدأ يستخدم الصفحة (تمرير أو ٢٠ ثانية)، مرة واحدة في الجلسة،
     ولو قفله ما بيرجعش شهر. لو التطبيق متثبّت خلاص ما بيظهرش خالص. */
  (function installBar() {
    const KEY_OFF = 'wrq_install_off_until';
    const KEY_DONE = 'wrq_install_done';
    const KEY_SHOWN = 'wrq_install_shown';
    const OFF_MS = 30 * 24 * 60 * 60 * 1000; // شهر
    const DWELL_MS = 20000; // أقصى انتظار لو المستخدم واقف مكانه
    const SCROLL_PX = 320; // أو أول ما ينزل في الصفحة
    let deferred = null;
    let bar = null;
    let mode = null; // 'prompt' أو 'hint'
    let armed = false;

    const read = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
    const write = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* مش مشكلة */ } };
    const sread = (k) => { try { return sessionStorage.getItem(k); } catch (e) { return null; } };
    const swrite = (k, v) => { try { sessionStorage.setItem(k, v); } catch (e) { /* مش مشكلة */ } };

    const isStandalone = () => {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.matchMedia && window.matchMedia('(display-mode: fullscreen)').matches) return true;
      return window.navigator.standalone === true;
    };
    const installed = () => read(KEY_DONE) === '1' || isStandalone();
    const muted = () => Number(read(KEY_OFF) || 0) > Date.now();
    const isAndroid = () => /Android/i.test(navigator.userAgent);
    const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
    const isMobile = () => isAndroid() || isIOS();
    // صفحة الدخول مش مكان عرض التطبيق
    const offPage = () => /^\/(login|logout|print)\b/.test(location.pathname);
    const shouldOffer = () => !installed() && !muted() && sread(KEY_SHOWN) !== '1' && !offPage();

    function remove() {
      if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
      bar = null;
      mode = null;
    }

    // يفضل فوق شريط التنقّل السفلي لو ظاهر في الشاشة، ويحترم منطقة الأمان في الآيفون
    function place() {
      const nav = document.querySelector('.wq .nav');
      const vh = window.innerHeight || 0;
      let offset = 12;
      if (nav) {
        const r = nav.getBoundingClientRect();
        if (r.top < vh - 4 && r.bottom > vh - 160) offset = Math.max(12, Math.round(vh - r.top) + 10);
      }
      document.documentElement.style.setProperty('--wrq-install-bottom', offset + 'px');
    }

    let placing = false;
    function placeSoon() {
      if (placing) return;
      placing = true;
      window.requestAnimationFrame(() => { placing = false; if (bar) place(); });
    }

    function mount(node) {
      place();
      document.body.appendChild(node);
      window.addEventListener('resize', place, { passive: true });
      window.addEventListener('scroll', placeSoon, { passive: true });
    }

    function dismiss() {
      write(KEY_OFF, String(Date.now() + OFF_MS));
      remove();
    }

    function buildPromptBar() {
      if (bar || installed() || muted()) return;
      remove();
      mode = 'prompt';
      bar = document.createElement('div');
      bar.className = 'install-bar';
      bar.setAttribute('dir', 'rtl');
      bar.setAttribute('role', 'region');
      bar.setAttribute('aria-label', 'تثبيت التطبيق');
      bar.innerHTML =
        '<span class="install-bar-text">ثبّت ورّاق على جهازك</span>' +
        '<span class="install-bar-actions">' +
        '<button type="button" class="install-bar-btn">تثبيت</button>' +
        '<button type="button" class="install-bar-close" aria-label="إغلاق">×</button>' +
        '</span>';
      mount(bar);

      const btn = bar.querySelector('.install-bar-btn');
      btn.addEventListener('click', async () => {
        const ev = deferred;
        if (!ev) { showHintBar(); return; }
        deferred = null;
        btn.disabled = true;
        try {
          ev.prompt();
        } catch (e) {
          btn.disabled = false;
          showHintBar();
          return;
        }
        let choice = null;
        let settled = false;
        const guard = window.setTimeout(() => {
          if (!settled) showHintBar();
        }, 2500);
        try { choice = await ev.userChoice; } catch (e) { choice = null; }
        settled = true;
        window.clearTimeout(guard);
        if (choice && choice.outcome === 'accepted') {
          write(KEY_DONE, '1');
          remove();
        } else {
          dismiss();
        }
      });

      bar.querySelector('.install-bar-close').addEventListener('click', dismiss);
    }

    function showHintBar(text) {
      if (installed() || muted()) { remove(); return; }
      remove();
      mode = 'hint';
      bar = document.createElement('div');
      bar.className = 'install-bar is-hint';
      bar.setAttribute('dir', 'rtl');
      bar.setAttribute('role', 'region');
      bar.setAttribute('aria-label', 'تثبيت التطبيق');
      bar.innerHTML =
        '<span class="install-bar-text">' + (text || 'ثبّت ورّاق: من ⋮ ← «إضافة إلى الشاشة الرئيسية»') + '</span>' +
        '<span class="install-bar-actions">' +
        '<button type="button" class="install-bar-close" aria-label="إغلاق">×</button>' +
        '</span>';
      mount(bar);
      bar.querySelector('.install-bar-close').addEventListener('click', dismiss);
    }

    // الظهور في وقته: بعد تمرير حقيقي أو بعد شوية وقت، مش أول ما الصفحة تفتح
    function reveal() {
      if (bar || !shouldOffer()) return;
      if (!isMobile()) return; // على الديسكتوب مش بنعرض الشريط
      swrite(KEY_SHOWN, '1');
      if (deferred) buildPromptBar();
      else if (isIOS()) showHintBar('ثبّت ورّاق: زر المشاركة ⤴ ← «إضافة إلى الشاشة الرئيسية»');
      else showHintBar();
    }

    function arm() {
      if (armed || !shouldOffer() || !isMobile()) return;
      armed = true;
      const onScroll = () => {
        if (window.scrollY > SCROLL_PX) {
          window.removeEventListener('scroll', onScroll);
          reveal();
        }
      };
      window.addEventListener('scroll', onScroll, { passive: true });
      window.setTimeout(reveal, DWELL_MS);
    }

    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferred = event;
      if (installed()) return;
      arm();
    });

    window.addEventListener('appinstalled', () => {
      write(KEY_DONE, '1');
      deferred = null;
      remove();
    });

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', arm);
    else arm();
  })();

  /* --------------------------- القائمة الجانبية (ديسكتوب) --------------------------- */
  (function sideToggle() {
    const btn = document.getElementById('wq-side-toggle');
    const side = document.getElementById('wq-side');
    if (!btn) return;
    const root = document.documentElement;

    // على الموبايل (أقل من 900px) القائمة بتبقى drawer: الزرار ظاهر ويفتحها فوق المحتوى
    const isNarrow = () => {
      const w = Math.min(window.innerWidth || 0, document.documentElement.clientWidth || 0);
      return w > 0 && w < 900;
    };
    // الكلاس بيتحط على عنصر الشل #wq نفسه (مش على html) عشان الـselectors تطابقه
    const shell = document.getElementById('wq') || root;
    const scrim = document.getElementById('wq-side-scrim');
    const closeDrawer = () => shell.classList.remove('side-open');
    const sync = () => {
      const open = isNarrow() ? shell.classList.contains('side-open') : !root.classList.contains('side-off');
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    sync();
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', sync);
    btn.addEventListener('click', () => {
      if (isNarrow()) {
        shell.classList.toggle('side-open');
      } else {
        root.classList.toggle('side-off');
        try { localStorage.setItem('wrq_side', root.classList.contains('side-off') ? '0' : '1'); } catch (e) { /* مش مشكلة */ }
      }
      sync();
    });
    if (scrim) scrim.addEventListener('click', () => { closeDrawer(); sync(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeDrawer(); sync(); } });
    // أي لينك في القائمة بيقفل الدراور بعد التنقل
    if (side) side.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => { closeDrawer(); sync(); }));
  })();

  /* --------------------------- طريقة الطلب: محتوى / أسئلة جاهزة --------------------------- */
  (function sourceMode() {
    const form = document.getElementById('request-form');
    if (!form) return;
    const radios = Array.prototype.slice.call(form.querySelectorAll('[data-src-radio]'));
    const block = form.querySelector('[data-src-block="ready"]');
    const contentBlock = form.querySelector('[data-src-block="content"]');
    if (!radios.length || !block) return;
    const sync = () => {
      const picked = (radios.filter((r) => r.checked)[0] || radios[0]).value;
      block.style.display = picked === 'ready' ? '' : 'none';
      if (contentBlock) contentBlock.style.display = picked === 'content' ? '' : 'none';
    };
    radios.forEach((r) => r.addEventListener('change', sync));
    form.addEventListener('input', sync);
    form.addEventListener('change', sync);
    sync();
  })();

  /* --------------------------- حفظ مسودة فورم الطلب --------------------------- */
  (function requestDraft() {
    const form = document.getElementById('request-form');
    const BASE = 'wrq_req_draft_';

    // بعد ما الطلب يتبعت بنجاح السيرفر بيرجّعنا لصفحة الطلب بـflash=request_created
    if (!form) {
      if (/[?&]flash=request_created\b/.test(location.search)) {
        try {
          Object.keys(localStorage).forEach((k) => { if (k.indexOf(BASE) === 0) localStorage.removeItem(k); });
        } catch (e) { /* مش مشكلة */ }
      }
      return;
    }

    const KEY = BASE + (form.getAttribute('data-draft-key') || 'anon');
    const fields = () => Array.prototype.slice.call(form.elements).filter((el) =>
      el.name && el.name !== '_csrf' && el.type !== 'file' && el.type !== 'submit' && !el.disabled);

    const save = () => {
      const data = {};
      fields().forEach((el) => {
        data[el.name] = (el.type === 'checkbox' || el.type === 'radio') ? el.checked : el.value;
      });
      try { localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), data })); } catch (e) { /* مش مشكلة */ }
    };

    const restore = () => {
      let raw = null;
      try { raw = localStorage.getItem(KEY); } catch (e) { return; }
      if (!raw) return;
      let draft = null;
      try { draft = JSON.parse(raw); } catch (e) { return; }
      if (!draft || !draft.data || Date.now() - (draft.at || 0) > 7 * 24 * 60 * 60 * 1000) return;
      fields().forEach((el) => {
        if (!(el.name in draft.data)) return;
        if (el.type === 'checkbox' || el.type === 'radio') el.checked = !!draft.data[el.name];
        else el.value = draft.data[el.name];
      });
      const note = document.createElement('p');
      note.className = 'hint draft-note';
      note.textContent = 'رجّعنا اللي كتبته قبل الريفريش. الملفات مش بتتحفظ في المتصفح — لو كنت مختار ملفات، اختارها تاني قبل ما تبعت.';
      const btn = form.querySelector('button[type="submit"]');
      if (btn) form.insertBefore(note, btn);
      form.dispatchEvent(new Event('input', { bubbles: true }));
    };

    restore();

    let timer = null;
    const queue = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(save, 250);
    };
    form.addEventListener('input', queue);
    form.addEventListener('change', queue);
    window.addEventListener('pagehide', save);
  })();

  /* --------------------------- رسائل تحقق عربية تحت الحقل --------------------------- */
  (function arabicValidation() {
    const MSG = {
      valueMissing: 'الحقل ده مطلوب.',
      typeMismatch: 'الصيغة مش صح — راجع اللي كتبته.',
      tooShort: 'النص قصير أوي.',
      patternMismatch: 'الصيغة مش صح — راجع اللي كتبته.',
      rangeUnderflow: 'الرقم أقل من المسموح.',
      rangeOverflow: 'الرقم أكبر من المسموح.',
      badInput: 'القيمة مش رقم صحيح.',
      fileMissing: 'لازم تختار ملف.',
    };
    const messageFor = (el) => {
      const v = el.validity || {};
      const key = Object.keys(MSG).find((k) => v[k]);
      if (key) return MSG[key];
      const custom = String(el.getAttribute('data-err') || '').trim();
      return custom || 'راجع الحقل ده.';
    };
    const clear = (el) => {
      const wrap = el.closest('.field') || el.parentElement;
      if (wrap) {
        wrap.classList.remove('has-err');
        const old = wrap.querySelector('.field-err');
        if (old) old.remove();
      }
      el.removeAttribute('aria-invalid');
    };
    const show = (el, msg) => {
      clear(el);
      const wrap = el.closest('.field') || el.parentElement;
      if (!wrap) return;
      wrap.classList.add('has-err');
      const tag = document.createElement('span');
      tag.className = 'field-err';
      tag.textContent = msg;
      wrap.appendChild(tag);
      el.setAttribute('aria-invalid', 'true');
    };
    document.querySelectorAll('form').forEach((form) => {
      // بنوقف رسائل المتصفح الإنجليزية ونحط رسايلنا
      form.setAttribute('novalidate', 'novalidate');
      form.addEventListener('input', (e) => { if (e.target && e.target.form === form) clear(e.target); });
      form.addEventListener('submit', (e) => {
        const fields = [...form.querySelectorAll('input, textarea, select')]
          .filter((el) => el.willValidate && !el.disabled && el.type !== 'hidden');
        const bad = fields.filter((el) => !el.checkValidity());
        if (!bad.length) return;
        e.preventDefault();
        e.stopPropagation();
        bad.forEach((el) => show(el, messageFor(el)));
        if (bad[0].focus) bad[0].focus();
      }, true);
    });
  })();

})();
