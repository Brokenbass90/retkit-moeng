/*
 * mailgun-driver.js — инбокс-тесты через ВХОД человека в его Mailgun (без API-ключа).
 *
 * Как это работает:
 *  • На наших страницах (студия, UCC, MoEngage) модуль кладёт в страницу объект
 *    window.RetKitMailgun = { version, status(), run(job, onUpdate), login() }.
 *  • status()/run() открывают фоновую вкладку app.mailgun.com. Там этот же модуль
 *    делает то же, что человек руками: New test → From HTML → клиенты (Custom, только
 *    на этот тест) → тема + код письма → «Test email» → ждёт скриншоты → отдаёт их назад.
 *  • Вкладки общаются через хранилище Tampermonkey (GM_setValue / GM_addValueChangeListener).
 *  • Пароль, cookie и токены Mailgun модуль не читает и никуда не передаёт: только
 *    кнопки и поля обычной страницы, как у человека.
 *  • У нас ничего не хранится: результат забирается и ключи удаляются.
 */
(function () {
  'use strict';
  const PW = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const HAS_GM = typeof GM_setValue === 'function' && typeof GM_getValue === 'function';
  const MG_HOST = 'app.mailgun.com';
  const NEW_TEST = `https://${MG_HOST}/inspect/email-testing/new-test?testType=html`;
  const PENDING = 'retkit.mg.pending';
  const JOB = (id) => `retkit.mg.job.${id}`;
  const RES = (id) => `retkit.mg.res.${id}`;
  const SHOT_W = 1080; // полный скриншот Mailgun (Full) — всё письмо, без потери качества
  const ALIVE = 'retkit.mg.alive'; // вкладка Mailgun жива и свободна — следующий тест идёт в неё
  const NEXT = 'retkit.mg.next';
  const CATALOG = 'retkit.mg.catalog'; // список клиентов и остаток превью — чтобы окно открывалось сразу

  // ─── чистые помощники (их проверяют тесты) ───────────────────────────────
  const num = (s) => { const n = Number(String(s || '').replace(/[\s  ,.]/g, '')); return Number.isFinite(n) ? n : null; };
  function parseQuota(text) {
    const t = String(text || '');
    const left = t.match(/You have\s+([\d\s  ,.]+?)\s+email previews? remaining/i);
    const used = t.match(/You['’]ve used\s+([\d\s  ,.]+?)\s+of\s+([\d\s  ,.]+?)\s+email previews/i);
    const price = t.match(/charged at\s+([\d]+(?:[.,]\d+)?)\s*\$|charged at\s+\$\s*([\d]+(?:[.,]\d+)?)/i);
    const out = {};
    if (left) out.left = num(left[1]);
    if (used) { out.used = num(used[1]); out.total = num(used[2]); if (out.left == null && out.total != null) out.left = out.total - out.used; }
    if (price) out.overage = Number(String(price[1] || price[2]).replace(',', '.'));
    return out;
  }
  // Клиент — по коду Mailgun (android12_gmailapp_pixel6_dm…); без кода — по названию и ОС.
  const clientKey = (c) => (c.id ? String(c.id) : `${String(c.name || '').trim()}|${String(c.os || '').trim()}`).toLowerCase();
  const isDark = (c) => /dark mode/i.test(c.os || '');
  // По умолчанию 5 превью на язык: Gmail iPhone, Outlook 365, Apple Mail (Mac), почта iPhone + Gmail в тёмной теме.
  const DEFAULTS = [/^gmail app iphone/i, /^outlook (microsoft|office) 365/i, /^apple mail/i, /^iphone 1\d$/i, /^gmail app pixel/i];
  function pickDefaults(clients) {
    const out = [];
    for (const re of DEFAULTS) {
      const light = clients.find((c) => re.test(c.name) && !isDark(c) && !out.includes(c));
      if (light) out.push(light);
      if (out.length >= 4) break;
    }
    const dark = clients.find((c) => /^gmail app/i.test(c.name) && isDark(c));
    if (dark) out.push(dark);
    return out.map(clientKey);
  }

  // ─── наша сторона: студия / UCC / MoEngage ───────────────────────────────
  function caller() {
    if (!HAS_GM || PW.RetKitMailgun?.version) return;
    // Одна вкладка Mailgun на всю серию тестов: следующий тест уходит в неё же (вторую фоновую вкладку Arc может не загрузить).
    let driverTab = null; let closeTimer = null;
    const activeJobs = new Set(); // незавершённые задания: «Остановить» прерывает все
    const closeTab = () => { try { driverTab?.close?.(); } catch {} driverTab = null; };
    const tabFree = () => { const a = GM_getValue(ALIVE, null); return !!(driverTab && !driverTab.closed && a && a.free && Date.now() - a.at < 6000); };
    const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    function start(kind, payload, onUpdate, { timeoutMs = 12 * 60 * 1000, active = false, popup = null } = {}) {
      return new Promise((resolve, reject) => {
        const id = uid();
        GM_setValue(JOB(id), { id, kind, ...payload, at: Date.now() });
        GM_setValue(PENDING, { id, at: Date.now() });
        let tab = null;
        const url = `${NEW_TEST}#retkit-mg=${id}`;
        clearTimeout(closeTimer);
        // Окно поверх страницы: видимое окно Mailgun рендерит скриншоты (скрытая вкладка — нет, особенно в Arc).
        if (popup && !popup.closed) { try { popup.location.href = url; tab = popup; } catch {} }
        let reused = false;
        if (!tab && tabFree()) { GM_setValue(NEXT, { id, at: Date.now() }); tab = driverTab; reused = true; }
        const startedAt = Date.now();
        if (!tab) { try { tab = GM_openInTab(url, { active, insert: true, setParent: true }); driverTab = tab; } catch {} }
        let done = false; let listener = null; let lastSeen = Date.now();
        const finish = (fn, v) => {
          if (done) return; done = true;
          activeJobs.delete(stopper);
          clearInterval(watch);
          try { if (listener != null) GM_removeValueChangeListener(listener); } catch {}
          try { GM_deleteValue(RES(id)); GM_deleteValue(JOB(id)); } catch {}
          const p = GM_getValue(PENDING, null); if (p?.id === id) GM_setValue(PENDING, null);
          // Вкладку не закрываем сразу: если следом идёт ещё тест — он уйдёт в неё же. Без новых тестов — закроется через 12 с.
          if (!popup && !(v && v.state === 'need_login')) { clearTimeout(closeTimer); closeTimer = setTimeout(closeTab, activeJobs.size ? 60000 : 12000); }
          fn(v);
        };
        const stopper = () => { GM_setValue(`retkit.mg.stop.${id}`, Date.now()); finish(reject, new Error('остановлено')); clearTimeout(closeTimer); closeTab(); };
        activeJobs.add(stopper);
        const onRes = (r) => {
          if (!r) return;
          lastSeen = Date.now();
          try { onUpdate?.(r); } catch {}
          if (r.state === 'done') {
            if (kind === 'test' && r.quota) { const c = GM_getValue(CATALOG, null); if (c) GM_setValue(CATALOG, { ...c, quota: r.quota }); }
            finish(resolve, r);
          }
          else if (r.state === 'error') finish(reject, Object.assign(new Error(r.error || 'Mailgun: ошибка'), { result: r }));
          else if (r.state === 'need_login') {
            // Вкладку не закрываем: человек входит в неё, после входа работа продолжится сама.
            try { tab?.focus?.(); } catch {}
          }
        };
        try { listener = GM_addValueChangeListener(RES(id), (_k, _o, v) => onRes(v)); } catch {}
        const watch = setInterval(() => {
          const r = GM_getValue(RES(id), null);
          // Старая вкладка не взяла тест за 20 с — открываем новую.
          if (reused && !r && Date.now() - startedAt > 20000) { reused = false; try { tab = GM_openInTab(url, { active, insert: true, setParent: true }); driverTab = tab; } catch {} }
          if (r && r.at && r.at > lastSeen - 1) onRes(r);
          const quiet = Date.now() - lastSeen;
          const st = r?.state;
          if (st !== 'need_login' && quiet > timeoutMs) finish(reject, new Error('Mailgun не ответил вовремя — откройте вкладку Mailgun и проверьте, что вы вошли'));
          if (tab && tab.closed && !done) finish(reject, new Error('Вкладку Mailgun закрыли — тест остановлен'));
        }, 1500);
      });
    }
    PW.RetKitMailgun = {
      version: 1,
      extVersion: (typeof GM_info !== 'undefined' && GM_info?.script?.version) || '',
      pickDefaults,
      clientKey,
      // Остаток превью и список клиентов. Ничего не создаёт.
      status: (onUpdate) => start('status', {}, onUpdate, { timeoutMs: 90 * 1000 }).then((r) => { GM_setValue(CATALOG, { clients: r.clients, quota: r.quota, at: Date.now() }); return r; }),
      // job = { name, subject, html, clients: [{name, os}] } → { shots:[{name, os, data}], testUrl, quota }
      // Тест — на переднем плане: скриншоты Mailgun догружает только в видимой вкладке. Закроется сама.
      run: (job, onUpdate) => start('test', { name: job.name, subject: job.subject, html: job.html, clients: job.clients }, onUpdate, { active: false, popup: job.popup || null }),
      // «Догрузить в окне»: открыть готовый тест видимым окном (по клику), работа продолжится там же.
      showResults: (testUrl, jobId) => { try { return PW.open(`${testUrl}#retkit-mg=${jobId}`, 'retkit-mailgun', 'popup,width=520,height=820,left=40,top=40'); } catch { return null; } },
      // Окно Mailgun открывается по клику человека (иначе браузер его заблокирует) — студия зовёт это сразу в обработчике кнопки.
      openWindow: () => { try { const w = PW.open('about:blank', 'retkit-mailgun', 'popup,width=520,height=820,left=40,top=40'); try { w.document.write('<p style="font:14px system-ui;padding:16px">Открываю Mailgun…</p>'); } catch {} return w; } catch { return null; } },
      cached: () => GM_getValue(CATALOG, null),
      // Остановить все идущие тесты и закрыть вкладку Mailgun (тест в Mailgun, если уже создан, там и останется).
      stop: () => { for (const f of [...activeJobs]) f(); closeTab(); },
      login: () => { try { GM_openInTab(`https://${MG_HOST}/inspect/email-testing`, { active: true }); } catch { PW.open(`https://${MG_HOST}/inspect/email-testing`, '_blank'); } },
    };
    try { PW.dispatchEvent(new PW.CustomEvent('retkit:mailgun-ready')); } catch {}
  }

  // ─── сторона Mailgun: делаем руками человека ─────────────────────────────
  function driver() {
    if (!HAS_GM) return;
    const doc = document;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const text = () => doc.body?.innerText || '';
    async function until(fn, ms = 20000, step = 250) {
      const end = Date.now() + ms;
      for (;;) { let v; try { v = fn(); } catch { v = null; } if (v) return v; if (Date.now() > end) return null; await sleep(step); }
    }
    const visible = (el) => !!el && el.getClientRects().length > 0;
    const byText = (sel, re) => [...doc.querySelectorAll(sel)].find((el) => visible(el) && re.test((el.textContent || '').trim()));
    function setValue(el, value) {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const loginPage = () => /\/(login|sign-?in|sessions\/new|auth)/i.test(location.pathname) || !!doc.querySelector('input[type=password]');

    let jobId = (location.hash.match(/retkit-mg=([\w]+)/) || [])[1];
    if (!jobId) {
      const p = GM_getValue(PENDING, null);
      if (p && Date.now() - p.at < 20 * 60 * 1000 && !GM_getValue(RES(p.id), null)?.state?.match(/done|error/)) jobId = p.id;
    }
    if (!jobId) return;
    const job = GM_getValue(JOB(jobId), null);
    if (!job) return;
    const lockKey = `retkit.mg.lock.${jobId}`;
    let free = false;
    const report = (state, extra = {}) => { free = state === 'done' || state === 'error'; GM_setValue(RES(jobId), { state, at: Date.now(), job: jobId, ...extra }); };
    // Пульс вкладки и следующий тест: работа сделана — берём новую из той же вкладки.
    let idleSince = 0;
    const startPulse = () => setInterval(() => {
      try { GM_setValue(ALIVE, { at: Date.now(), free }); } catch {}
      if (GM_getValue(`retkit.mg.stop.${jobId}`, 0)) { try { GM_deleteValue(`retkit.mg.stop.${jobId}`); } catch {} try { window.close(); } catch {} return; }
      if (!free) { idleSince = 0; return; }
      // Без новых тестов 20 с — вкладка закрывает себя сама (если студия не смогла её закрыть).
      if (!idleSince) idleSince = Date.now();
      else if (Date.now() - idleSince > 20000 && !GM_getValue(NEXT, null)) { try { window.close(); } catch {} }
      const nx = GM_getValue(NEXT, null);
      if (nx && nx.id !== jobId && Date.now() - nx.at < 60000) {
        GM_setValue(NEXT, null);
        if (location.pathname + location.search === '/inspect/email-testing/new-test?testType=html') { location.hash = `retkit-mg=${nx.id}`; location.reload(); }
        else location.replace(`${NEW_TEST}#retkit-mg=${nx.id}`);
      }
    }, 1000);
    // «Теневая» работа: в фоновой вкладке браузер (особенно Arc) тормозит отрисовку, и Mailgun не догружает скриншоты.
    // Только в вкладке нашего задания говорим странице «ты видна» и даём ей кадры отрисовки без экрана.
    const realHidden = () => { try { return Object.getOwnPropertyDescriptor(Document.prototype, 'hidden').get.call(doc); } catch { return false; } };
    try {
      Object.defineProperty(doc, 'hidden', { get: () => false, configurable: true });
      Object.defineProperty(doc, 'visibilityState', { get: () => 'visible', configurable: true });
      doc.addEventListener('visibilitychange', (e) => e.stopImmediatePropagation(), true);
      const rafReal = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => (realHidden() ? setTimeout(() => cb(performance.now()), 16) : rafReal(cb));
      const IO = window.IntersectionObserver;
      window.IntersectionObserver = class extends IO {
        constructor(cb, opt) { super(cb, opt); this.__cb = cb; }
        observe(el) { super.observe(el); if (realHidden()) setTimeout(() => { try { const r = el.getBoundingClientRect(); this.__cb([{ target: el, isIntersecting: true, intersectionRatio: 1, boundingClientRect: r, intersectionRect: r, rootBounds: null, time: performance.now() }], this); } catch {} }, 50); }
      };
    } catch {}

    async function collect(resUrl, quota, ticked) {
    report('rendering', { quota, ticked, testUrl: resUrl });
    byText('button', /^Full$/)?.click();
    // Ждём, пока появятся все скриншоты (обычно 30–90 с).
    // Сначала Mailgun показывает обрезанную миниатюру (~340 px), полный скриншот (~1080 px) догружает после «Full».
    const isFull = (i) => i.complete && i.naturalWidth >= 600; // миниатюра Cropped — 340 px
    const shotsReady = () => {
      const fullBtn = byText('button', /^Full$/);
      if (fullBtn && !/active|selected|primary/i.test(fullBtn.className) && fullBtn.getAttribute('aria-pressed') !== 'true') { try { fullBtn.click(); } catch {} }
      const imgs = [...doc.querySelectorAll('main img[alt]')].filter(isFull);
      return imgs.length >= ticked ? imgs : null;
    };
    // Скриншоты грузятся по мере появления карточек на экране: листаем их и просим показать вкладку, если она скрыта.
    const t0 = Date.now();
    const nudge = setInterval(() => {
      // Скриншотов нет 90 с, а вкладка по-настоящему скрыта — студия предложит «Догрузить в окне» (тест уже создан, превью не тратятся).
      if (realHidden() && Date.now() - t0 > 90 * 1000) report('need_focus', { quota, ticked, testUrl: resUrl });
      else report('rendering', { quota, ticked, testUrl: resUrl, ready: [...doc.querySelectorAll('main img[alt]')].filter(isFull).length });
      for (const card of doc.querySelectorAll('main img[alt], main [class*=pin]')) { try { card.scrollIntoView({ block: 'center' }); } catch {} }
      try { window.scrollTo(0, 0); } catch {}
    }, 4000);
    // Ждём все скриншоты до 2,5 мин; дальше отдаём готовые, остальные — по ссылке «открыть в Mailgun».
    let imgs = await until(() => (GM_getValue(`retkit.mg.stop.${jobId}`, 0) ? [] : shotsReady()), 150 * 1000, 1500);
    clearInterval(nudge);
    if (!imgs) { const full = [...doc.querySelectorAll('main img[alt]')].filter(isFull); imgs = full.length ? full : [...doc.querySelectorAll('main img[alt]')].filter((i) => i.complete && i.naturalWidth > 50); }
    await sleep(1500);
    const shots = [];
    for (const i of imgs) {
      let card = i.parentElement;
      for (let k = 0; k < 6 && card && !(card.textContent || '').includes(i.alt); k += 1) card = card.parentElement;
      const os = (card?.textContent || '').replace(i.alt, '').trim().slice(0, 60);
      const scale = Math.min(1, SHOT_W / i.naturalWidth);
      const c = doc.createElement('canvas');
      c.width = Math.round(i.naturalWidth * scale); c.height = Math.round(i.naturalHeight * scale);
      c.getContext('2d').drawImage(i, 0, 0, c.width, c.height);
      shots.push({ name: i.alt, os, data: c.toDataURL('image/jpeg', 0.86) });
      report('rendering', { quota, ticked, testUrl: resUrl, ready: shots.length });
    }
    const after = quota.left != null ? { ...quota, left: quota.left - ticked } : quota;
    report('done', { quota: after, testUrl: resUrl, shots, missing: Math.max(0, ticked - shots.length) });
    if (window.opener) setTimeout(() => { try { window.close(); } catch {} }, 800); // окно «догрузить» закрывается само
    }

    (async () => {
      await sleep(800);
      if (loginPage()) {
        report('need_login', { note: 'Войдите в Mailgun в этой вкладке — тест продолжится сам' });
        return;
      }
      startPulse();
      // Залогинены, но не на нужной странице (после входа Mailgun ведёт на дашборд) — идём сами.
      // Окно «догрузить»: открыт уже готовый тест — только собираем скриншоты, новый тест не создаём.
      if (/\/test-results\/\w+/.test(location.pathname)) {
        const last = GM_getValue(RES(jobId), null) || {};
        if (last.state === 'done') return;
        return collect(location.href.split('?')[0].split('#')[0], last.quota || {}, (job.clients || []).length || 1).catch((e) => report('error', { error: String(e?.message || e) }));
      }
      if (!/\/inspect\/email-testing\/new-test/.test(location.pathname)) { location.replace(`${NEW_TEST}#retkit-mg=${jobId}`); return; }
      const lock = GM_getValue(lockKey, 0);
      if (lock && Date.now() - lock < 60 * 1000) return; // эту работу уже делает другая вкладка
      GM_setValue(lockKey, Date.now());
      try {
        report('opening');
        const nameInput = await until(() => [...doc.querySelectorAll('input[type=text]')].find((i) => /test name/i.test(i.closest('div')?.parentElement?.textContent || '') && visible(i)), 30000);
        if (!nameInput) { if (loginPage()) return report('need_login'); throw new Error('не нашёл форму New test — возможно, Mailgun обновил страницу'); }
        const quota = parseQuota(text());
        // Список клиентов: Manage → Custom (выбор «только на этот тест», в профили не сохраняется).
        const manage = await until(() => byText('button', /^Manage$/));
        if (!manage) throw new Error('не нашёл кнопку Manage');
        manage.click();
        const custom = await until(() => byText('div,span,button,[role=tab]', /^Custom( Selection)?$/));
        if (!custom) throw new Error('не нашёл вкладку Custom');
        custom.click();
        await until(() => doc.querySelectorAll('input[type=checkbox]').length > 5, 10000);
        // Чекбокс клиента: id = «<название>-<код клиента Mailgun>», подпись — label[for=id], ОС — строка под ней.
        const boxes = () => [...doc.querySelectorAll('input[type=checkbox][id]')].filter((cb) => !/-select-all$/.test(cb.id)).map((cb) => {
          const name = (doc.querySelector(`label[for="${CSS.escape(cb.id)}"]`)?.textContent || '').trim();
          const id = name && cb.id.startsWith(`${name}-`) ? cb.id.slice(name.length + 1) : '';
          const os = (cb.parentElement?.parentElement?.textContent || '').trim().replace(name, '').trim();
          return { cb, id, name, os };
        }).filter((x) => x.id && x.name);
        const catalog = boxes().map(({ id, name, os }) => ({ id, name, os }));
        if (job.kind === 'status') {
          byText('button', /^Cancel$/)?.click();
          return report('done', { quota, clients: catalog });
        }
        // Тест: снимаем всё и отмечаем выбранных.
        byText('button,a,span', /^Clear all$/)?.click();
        await sleep(300);
        const want = new Set((job.clients || []).map(clientKey));
        let ticked = 0;
        for (const b of boxes()) {
          const on = want.has(clientKey(b));
          if (on !== b.cb.checked) { b.cb.scrollIntoView({ block: 'center' }); b.cb.click(); await sleep(60); }
          if (on) ticked += 1;
        }
        if (!ticked) throw new Error('ни один из выбранных клиентов не найден в Mailgun');
        const apply = await until(() => { const b = byText('button', /^Apply to test$/); return b && !b.disabled ? b : null; }, 5000);
        if (!apply) throw new Error('кнопка «Apply to test» не активна');
        apply.click();
        await sleep(400);
        setValue(nameInput, String(job.name || 'RetKit test').slice(0, 120));
        const cont = await until(() => byText('button', /^Continue$/));
        cont?.click();
        const subj = await until(() => doc.querySelector('input[placeholder="Add subject line"]'));
        if (!subj) throw new Error('не открылся шаг Test content');
        setValue(subj, String(job.subject || job.name || 'RetKit test').slice(0, 200));
        const ed = await until(() => doc.querySelector('.cm-content'));
        if (!ed) throw new Error('не нашёл редактор кода');
        ed.focus();
        const dt = new DataTransfer(); dt.setData('text/plain', String(job.html || ''));
        ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        const go = await until(() => { const b = byText('button', /^Test email$/); return b && !b.disabled ? b : null; }, 8000);
        if (!go) throw new Error('кнопка «Test email» не активна — Mailgun не принял код письма');
        report('running', { quota, ticked });
        go.click();
        const resUrl = await until(() => (/\/test-results\/\w+/.test(location.pathname) ? location.href.split('?')[0] : null), 60000);
        if (!resUrl) throw new Error('Mailgun не открыл результат теста');
        await collect(resUrl, quota, ticked);
      } catch (error) {
        report('error', { error: String(error?.message || error) });
      } finally {
        GM_setValue(lockKey, 0);
      }
    })();
  }

  PW.__retkitMailgunHelpers = { parseQuota, pickDefaults, clientKey };
  if (location.host === MG_HOST) driver(); else caller();
})();
