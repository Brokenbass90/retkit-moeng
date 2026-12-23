// ==UserScript==
// @name         RetKit for MoEngage
// @namespace    https://github.com/Brokenbass90/retkit-moeng
// @version      0.13.19
// @retkit-news  Кнопки RK и «Из UCC» спрятаны в язычок «RK» у правого края; ⚙ — угол экрана или перетащить, × — снова в язычок.
// @description  RetKit workspace with native MoEngage locale tabs, RTL and Test Campaign bridge.
// @match        https://dashboard-02.moengage.com/*
// @updateURL    https://raw.githubusercontent.com/Brokenbass90/retkit-moeng/main/dist/retkit-moengage.user.js
// @downloadURL  https://raw.githubusercontent.com/Brokenbass90/retkit-moeng/main/dist/retkit-moengage.user.js
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function (root) {
  'use strict';

  const STORAGE_KEY = 'retkit-diagnostics-incidents-v1';
  const DEFAULT_TTL = 7 * 24 * 60 * 60 * 1000;
  const DEFAULT_MAX_BREADCRUMBS = 200;
  const DEFAULT_MAX_INCIDENTS = 25;
  const DEFAULT_MAX_BYTES = 1536 * 1024;
  const DEFAULT_DEDUPE_WINDOW = 60 * 1000;

  function safeJsonParse(value, fallback) {
    try { return JSON.parse(String(value || '')); } catch { return fallback; }
  }

  function hashText(value) {
    const text = String(value ?? '');
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function sanitizeMeta(input, depth = 0) {
    if (depth > 5) return '[truncated]';
    if (input == null || typeof input === 'number' || typeof input === 'boolean') return input;
    if (typeof input === 'string') return input.length > 600 ? `${input.slice(0, 600)}…` : input;
    if (Array.isArray(input)) return input.slice(0, 40).map((item) => sanitizeMeta(item, depth + 1));
    if (typeof input !== 'object') return String(input);
    const output = {};
    for (const [key, value] of Object.entries(input)) {
      if (/(?:html|content|source|body|subjectValue|rawText)$/i.test(key) && typeof value === 'string') {
        const stringValue = String(value ?? '');
        output[`${key}Length`] = stringValue.length;
        output[`${key}Hash`] = hashText(stringValue);
        continue;
      }
      output[key] = sanitizeMeta(value, depth + 1);
    }
    return output;
  }

  function utf8Bytes(value) {
    const text = String(value ?? '');
    try { return new TextEncoder().encode(text).length; } catch { return text.length * 2; }
  }

  function createRecorder(options = {}) {
    const storage = options.storage || root.localStorage || null;
    const now = typeof options.now === 'function' ? options.now : () => Date.now();
    const key = options.storageKey || STORAGE_KEY;
    const versionKey = options.versionKey || `${key}-version`;
    let activeVersion = '';
    const maxBreadcrumbs = Math.max(1, Number(options.maxBreadcrumbs) || DEFAULT_MAX_BREADCRUMBS);
    const maxIncidents = Math.max(1, Number(options.maxIncidents) || DEFAULT_MAX_INCIDENTS);
    const ttlMs = Math.max(1000, Number(options.ttlMs) || DEFAULT_TTL);
    const maxBytes = Math.max(50000, Number(options.maxBytes) || DEFAULT_MAX_BYTES);
    const dedupeWindowMs = Math.max(0, Number(options.dedupeWindowMs ?? DEFAULT_DEDUPE_WINDOW) || 0);
    const getLocation = typeof options.getLocation === 'function'
      ? options.getLocation
      : () => String(root.location?.pathname || '');
    const breadcrumbs = [];
    const listeners = new Set();

    function setVersion(version) {
      const next = String(version || '').trim();
      if (!next || next === activeVersion) return false;
      const previous = String(storage?.getItem?.(versionKey) || '').trim();
      if (previous && previous !== next) {
        try { storage?.removeItem?.(key); } catch {}
      }
      try { storage?.setItem?.(versionKey, next); } catch {}
      activeVersion = next;
      if (previous && previous !== next) notify();
      return Boolean(previous && previous !== next);
    }

    function readIncidents() {
      const parsed = safeJsonParse(storage?.getItem?.(key), []);
      return Array.isArray(parsed) ? parsed : [];
    }

    function trimToLimits(items) {
      const cutoff = now() - ttlMs;
      let next = items.filter((item) => Number(item?.time) >= cutoff).slice(-maxIncidents);
      while (next.length > 1 && utf8Bytes(JSON.stringify(next)) > maxBytes) next.shift();
      return next;
    }

    function writeIncidents(items) {
      if (!storage?.setItem) return;
      const next = trimToLimits(items);
      try { storage.setItem(key, JSON.stringify(next)); } catch {
        // If quota is unexpectedly tight, retain only the newest incident.
        try { storage.setItem(key, JSON.stringify(next.slice(-1))); } catch {}
      }
    }

    function notify() {
      const summary = getSummary();
      for (const listener of listeners) {
        try { listener(summary); } catch {}
      }
    }

    function cleanup() {
      writeIncidents(readIncidents());
      notify();
    }

    function breadcrumb(type, meta = {}) {
      breadcrumbs.push({ time: now(), type: String(type || 'event'), meta: sanitizeMeta(meta) });
      if (breadcrumbs.length > maxBreadcrumbs) breadcrumbs.splice(0, breadcrumbs.length - maxBreadcrumbs);
    }

    function incident(type, message, meta = {}) {
      const items = readIncidents();
      const incidentTime = now();
      const incidentType = String(type || 'unknown');
      const incidentMessage = String(message || type || 'RetKit anomaly');
      const page = String(getLocation() || '').split('?')[0];
      const sanitizedMeta = sanitizeMeta(meta);
      const previous = items.at(-1);
      const previousTime = Number(previous?.lastTime || previous?.time || 0);
      const canMerge = Boolean(previous)
        && dedupeWindowMs > 0
        && previous.type === incidentType
        && previous.message === incidentMessage
        && String(previous.page || '') === page
        && incidentTime >= previousTime
        && (incidentTime - previousTime) <= dedupeWindowMs;

      if (canMerge) {
        previous.repeatCount = Math.max(1, Number(previous.repeatCount) || 1) + 1;
        previous.firstTime = Number(previous.firstTime || previous.time || incidentTime);
        previous.time = incidentTime;
        previous.lastTime = incidentTime;
        previous.lastMeta = sanitizedMeta;
        previous.context = breadcrumbs.slice(-40);
        writeIncidents(items);
        notify();
        return previous;
      }

      const created = {
        id: `${incidentTime.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        time: incidentTime,
        firstTime: incidentTime,
        lastTime: incidentTime,
        repeatCount: 1,
        page,
        type: incidentType,
        message: incidentMessage,
        meta: sanitizedMeta,
        context: breadcrumbs.slice(-40),
        ...(activeVersion ? { version: activeVersion } : {}),
      };
      items.push(created);
      writeIncidents(items);
      notify();
      return created;
    }

    function getBreadcrumbs() { return breadcrumbs.map((item) => ({ ...item, meta: sanitizeMeta(item.meta) })); }
    function getIncidents() { return trimToLimits(readIncidents()); }
    // Отчёты об успешной работе (массовая замена прошла и проверена) хранятся
    // как доказательство, но тревогой не считаются: ⚠ на кнопке — только сбои.
    const INFO_TYPES = new Set(['multilocale_apply_report', 'original_restored']);
    function getSummary() {
      const incidents = getIncidents();
      const problems = incidents.filter((item) => !INFO_TYPES.has(item.type));
      return { count: problems.length, reports: incidents.length - problems.length, total: incidents.length, latest: problems.at(-1) || null };
    }
    function clear() {
      try { storage?.removeItem?.(key); } catch {}
      breadcrumbs.length = 0;
      notify();
    }
    function exportReport(extra = {}) {
      cleanup();
      return {
        schema: 1,
        generatedAt: now(),
        retkitVersion: String(extra.retkitVersion || ''),
        environment: sanitizeMeta(extra.environment || {}),
        incidents: getIncidents(),
        breadcrumbs: getBreadcrumbs().slice(-80),
        // Вторая колонка отчёта: как устроена страница MoEngage (без значений).
        ...(root.__RetKitFunctionMap?.export && extra.includeFunctionality !== false
          ? { functionality: root.__RetKitFunctionMap.export() } : {}),
        ...(extra.includeHtml && typeof extra.html === 'string' ? { html: extra.html } : {}),
      };
    }
    function subscribe(listener) {
      listeners.add(listener);
      try { listener(getSummary()); } catch {}
      return () => listeners.delete(listener);
    }

    cleanup();
    return { breadcrumb, incident, cleanup, clear, exportReport, getSummary, getIncidents, getBreadcrumbs, subscribe, setVersion };
  }

  const recorder = (typeof document !== 'undefined') ? createRecorder({}) : null;

  function environmentSnapshot() {
    return {
      userAgent: String(root.navigator?.userAgent || ''),
      platform: String(root.navigator?.platform || ''),
      language: String(root.navigator?.language || ''),
      viewport: { width: Number(root.innerWidth || 0), height: Number(root.innerHeight || 0) },
      url: String(root.location?.href || '').split('?')[0],
    };
  }

  function downloadJson(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  let uiUnsubscribe = null;

  function ensureUi(workspace, options = {}) {
    if (!workspace || typeof document === 'undefined' || !recorder) return;
    try { recorder.setVersion?.(String(options.version || '')); } catch {}
    const bar = workspace.querySelector('.rk-topbar');
    if (!bar || document.getElementById('retkit-diagnostics-button')) return;

    const button = document.createElement('button');
    button.id = 'retkit-diagnostics-button';
    button.className = 'rk-btn';
    button.type = 'button';
    button.title = 'RetKit anomaly detector and diagnostic reports';
    const renderBadge = (summary) => {
      const count = Number(summary?.count || 0);
      button.textContent = count ? `⚠ Logs ${count}` : '✓ Logs';
      button.title = `${count} problem(s)` + (summary?.reports ? ` · ${summary.reports} report(s) of successful bulk work` : '');
      button.classList.toggle('rk-active', count > 0);
    };
    try { uiUnsubscribe?.(); } catch {}
    uiUnsubscribe = recorder.subscribe(renderBadge);

    button.addEventListener('click', () => {
      const open = document.getElementById('retkit-diagnostics-popover');
      if (open) { open.remove(); return; }
      const pop = document.createElement('div');
      pop.id = 'retkit-diagnostics-popover';
      pop.style.cssText = 'position:fixed;top:58px;right:76px;z-index:2147483646;width:360px;max-height:70vh;overflow:auto;background:#111b28;border:1px solid #334155;border-radius:12px;padding:12px;color:#dce6f4;box-shadow:0 16px 40px rgba(0,0,0,.45);font:12px/1.45 Inter,system-ui,sans-serif';
      const summary = recorder.getSummary();
      pop.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px"><strong>Diagnostics</strong><button data-close style="border:0;background:transparent;color:#9fb0c4;font-size:18px;cursor:pointer">×</button></div>
        <div style="color:#8fa2b8;margin-bottom:10px">Only anomalies are stored. Normal editor events are kept briefly as context.</div>
        <div style="margin-bottom:10px"><b>${summary.count}</b> problem(s)${summary.reports ? ` · ${summary.reports} success report(s)` : ""} · auto-clean after 7 days</div>
        <div data-recent style="display:grid;gap:5px;margin-bottom:10px"></div>
        <div data-fmap style="padding:7px;border:1px solid #263140;border-radius:7px;background:#0c141f;color:#aebdd0;margin-bottom:10px"></div>
        <label style="display:flex;gap:7px;align-items:center;margin-bottom:10px"><input type="checkbox" data-html> Include current HTML in exported report</label>
        <div style="display:flex;gap:7px;flex-wrap:wrap">
          <button class="rk-btn" data-copy>Copy report</button>
          <button class="rk-btn" data-download>Download .json</button>
          <button class="rk-btn" data-clear>Clear</button>
        </div>`;
      const recent = recorder.getIncidents().slice(-5).reverse();
      const recentHost = pop.querySelector('[data-recent]');
      for (const item of recent) {
        const row = document.createElement('div');
        row.style.cssText = 'padding:6px 7px;border:1px solid #263140;border-radius:7px;background:#0c141f;color:#aebdd0';
        const repeats = Number(item.repeatCount || 1) > 1 ? ` ×${Number(item.repeatCount)}` : '';
        row.textContent = `${item.type}${repeats} · ${item.message}`;
        row.title = `${new Date(Number(item.lastTime || item.time || 0)).toLocaleString()} · ${item.page || ''}`;
        recentHost?.appendChild(row);
      }
      const fmapHost = pop.querySelector('[data-fmap]');
      const renderFmap = () => {
        const m = root.__RetKitFunctionMap?.summary?.();
        if (!fmapHost) return;
        if (!m) { fmapHost.remove(); return; }
        fmapHost.innerHTML = `<b>Functionality map</b> · ${m.endpoints} requests · ${m.controls} controls · ${m.screens} screens`
          + '<div style="color:#8fa2b8;margin:3px 0 6px">Shapes only: no tokens, emails or email texts. Goes into the downloaded report.</div>'
          + '<button class="rk-btn" data-fmap-snap>Snapshot screen</button> <button class="rk-btn" data-fmap-clear>Clear map</button>'
          + ' <button class="rk-btn" data-dom-fixture title="Обезличенный HTML страницы для автотестов (без текстов писем, ссылок и картинок)">Слепок для тестов</button>';
        fmapHost.querySelector('[data-fmap-snap]')?.addEventListener('click', () => { root.__RetKitFunctionMap?.snapshotNow?.(); renderFmap(); });
        fmapHost.querySelector('[data-dom-fixture]')?.addEventListener('click', (e) => {
          let size = 0; try { size = root.__RetKitDomFixture?.download?.('moengage-fixture') || 0; } catch {}
          e.currentTarget.textContent = size ? `Скачано ✓ (${Math.round(size / 1024)} КБ)` : 'Не вышло';
        });
        fmapHost.querySelector('[data-fmap-clear]')?.addEventListener('click', () => { root.__RetKitFunctionMap?.clear?.(); renderFmap(); });
      };
      renderFmap();
      const makeReport = () => recorder.exportReport({
        retkitVersion: String(options.version || ''),
        environment: environmentSnapshot(),
        includeHtml: Boolean(pop.querySelector('[data-html]')?.checked),
        html: pop.querySelector('[data-html]')?.checked ? String(options.getHtml?.() || '') : '',
      });
      // Окно закрывается само: после «Скачать» / «Скопировать» / «Очистить»,
      // по клику мимо него и по Esc — крестик больше не единственный выход.
      const onOutside = (event) => {
        if (pop.contains(event.target) || button.contains(event.target)) return;
        closePop();
      };
      const onKey = (event) => { if (event.key === 'Escape') closePop(); };
      function closePop() {
        pop.remove();
        document.removeEventListener('pointerdown', onOutside, true);
        document.removeEventListener('keydown', onKey, true);
      }
      setTimeout(() => {
        document.addEventListener('pointerdown', onOutside, true);
        document.addEventListener('keydown', onKey, true);
      }, 0);
      pop.querySelector('[data-close]')?.addEventListener('click', closePop);
      pop.querySelector('[data-clear]')?.addEventListener('click', () => { recorder.clear(); closePop(); });
      // Сначала закрываем, потом работаем: если отчёт по какой-то причине
      // не соберётся, окно всё равно не останется висеть.
      pop.querySelector('[data-copy]')?.addEventListener('click', () => {
        let text = '';
        try { text = JSON.stringify(makeReport(), null, 2); } catch (error) { text = String(error?.message || error); }
        closePop();
        try { navigator.clipboard.writeText(text).catch(() => {}); } catch {}
      });
      pop.querySelector('[data-download]')?.addEventListener('click', () => {
        let report = null;
        try { report = makeReport(); } catch (error) { report = { error: String(error?.message || error) }; }
        closePop();
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        try { downloadJson(`retkit-diagnostics-${stamp}.json`, report); } catch (error) { console.error('[RetKit] download failed', error); }
      });
      document.body.appendChild(pop);
    });

    const spacer = bar.querySelector('.rk-spacer');
    bar.insertBefore(button, spacer || bar.lastChild);
  }

  const api = {
    createRecorder,
    recorder,
    hashText,
    sanitizeMeta,
    breadcrumb: (...args) => recorder?.breadcrumb(...args),
    incident: (...args) => recorder?.incident(...args),
    ensureUi,
  };
  root.__RetKitDiagnostics = api;

  if (recorder && typeof root.setInterval === 'function') {
    const cleanupTimer = root.setInterval(() => recorder.cleanup(), 30 * 60 * 1000);
    root.addEventListener?.('beforeunload', () => {
      try { root.clearInterval?.(cleanupTimer); } catch {}
      try { uiUnsubscribe?.(); } catch {}
    }, { once: true });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

(function (root) {
  'use strict';

  /*
   * RetKit · карта функционала MoEngage.
   *
   * Тихо, без панели и без кнопок, запоминает, КАК устроена страница письма:
   *  – какие запросы она шлёт на сервер (метод, адрес-шаблон, имена полей и
   *    типы того, что ушло и пришло) и после какого нажатия;
   *  – какие кнопки нажимались (подпись + где на странице);
   *  – какие элементы управления есть на каждом экране (без значений).
   *
   * Значения НЕ хранятся: токены, cookie, email, тексты писем заменяются на
   * «<hidden>», «<email>», «<text len=42>», «<html len=…>». Запросы страницы не
   * меняются — обёртка отдаёт их дальше как есть и читает только копию ответа.
   * Ничего никуда не отправляется: карта лежит в localStorage этой вкладки и
   * уходит только в отчёт Logs, который человек скачивает сам.
   */

  const STORAGE_KEY = 'retkit-function-map-v1';
  const MAX_ENDPOINTS = 300;
  const MAX_CONTROLS = 500;
  const MAX_SCREENS = 40;
  const MAX_BYTES = 900 * 1024;
  const MAX_DEPTH = 7;
  const MAX_KEYS = 80;
  const ACTION_WINDOW_MS = 2500;
  const IGNORE_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i; // мост RetKit и прочее локальное
  const IGNORE_PATH = /\.(js|css|png|jpe?g|gif|svg|webp|woff2?|ttf|ico|map)$/i;

  /* ── Обезличивание ─────────────────────────────────────────────── */
  const LOCALE = /^[a-z]{2,3}([-_][A-Za-z]{2,4})?$/;
  const ID = /^([0-9a-f]{24}|[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{6,})$/i;
  const ENUMISH = /^[A-Z][A-Z0-9_]{1,40}$|^[a-z][a-z0-9]*_[a-z0-9_]+$/;
  const SECRET_KEY = /token|secret|password|passwd|authorization|cookie|session|api[_-]?key|csrf|xsrf|signature/i;

  function describeString(s) {
    s = String(s);
    if (s === '') return '';
    if (LOCALE.test(s)) return s;
    if (ID.test(s)) return '<id>';
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return '<email>';
    if (/^https?:\/\//i.test(s)) {
      try { const u = new URL(s); return `<url ${u.host}${routeOf(u.pathname)}>`; } catch { return '<url>'; }
    }
    if (/^\d{4}-\d\d-\d\d(T|$)/.test(s)) return '<date>';
    if (/<[a-z!][^>]*>/i.test(s)) return `<html len=${s.length}>`;
    if (/^(true|false)$/.test(s)) return s;
    if (s.length <= 40 && ENUMISH.test(s)) return `<enum ${s}>`;
    return `<text len=${s.length}>`;
  }

  function shape(value, depth = 0) {
    if (value === null || value === undefined) return null;
    const t = typeof value;
    if (t === 'string') return describeString(value);
    if (t === 'number') return '<number>';
    if (t === 'boolean') return value;
    if (t !== 'object') return `<${t}>`;
    if (depth >= MAX_DEPTH) return '<…>';
    if (Array.isArray(value)) return value.length ? { '<array>': value.length, first: shape(value[0], depth + 1) } : [];
    const out = {};
    const keys = Object.keys(value);
    for (const k of keys.slice(0, MAX_KEYS)) out[k] = SECRET_KEY.test(k) ? '<hidden>' : shape(value[k], depth + 1);
    if (keys.length > MAX_KEYS) out['<more keys>'] = keys.length - MAX_KEYS;
    return out;
  }

  /** Слить две формы: объединение ключей, чтобы видеть все поля, что встречались. */
  function mergeShape(a, b, depth = 0) {
    if (a == null) return b;
    if (b == null || depth > MAX_DEPTH) return a;
    const plain = (x) => x && typeof x === 'object' && !Array.isArray(x);
    if (plain(a) && plain(b)) {
      if ('<array>' in a && '<array>' in b) return { '<array>': Math.max(a['<array>'], b['<array>']), first: mergeShape(a.first, b.first, depth + 1) };
      const out = { ...a };
      for (const [k, v] of Object.entries(b)) out[k] = k in out ? mergeShape(out[k], v, depth + 1) : v;
      return out;
    }
    return a;
  }

  function shapeBody(body, contentType = '') {
    try {
      if (body == null || body === '') return null;
      if (typeof body === 'string') {
        const s = body.trim();
        if (/json/i.test(contentType) || /^[{[]/.test(s)) {
          try { return { json: shape(JSON.parse(s)) }; } catch { /* не JSON */ }
        }
        if (/x-www-form-urlencoded/i.test(contentType) || /^[\w.%[\]-]+=/.test(s)) {
          const form = {};
          for (const [k, v] of new URLSearchParams(s)) form[k] = SECRET_KEY.test(k) ? '<hidden>' : shape(v);
          return { form };
        }
        return { text: describeString(s) };
      }
      if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
        const form = {}; for (const [k, v] of body) form[k] = SECRET_KEY.test(k) ? '<hidden>' : shape(v); return { form };
      }
      if (typeof FormData !== 'undefined' && body instanceof FormData) {
        const form = {};
        for (const [k, v] of body) {
          form[k] = (typeof File !== 'undefined' && v instanceof File) ? `<file ${v.type || '?'}>` : (SECRET_KEY.test(k) ? '<hidden>' : shape(v));
        }
        return { multipart: form };
      }
      if (typeof Blob !== 'undefined' && body instanceof Blob) return { blob: `<${body.type || 'blob'}>` };
      if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return { binary: true };
      return { other: Object.prototype.toString.call(body) };
    } catch (error) {
      return { error: String(error && error.message || error).slice(0, 120) };
    }
  }

  function routeOf(pathname) {
    return String(pathname || '')
      .replace(/\/([0-9a-f]{12,}|[0-9a-f]{8}-[0-9a-f-]{27}|\d{4,})(?=\/|$)/gi, '/:id')
      .replace(/\/[^/]*@[^/]*(?=\/|$)/g, '/:email');
  }

  function parseUrl(raw) {
    try {
      const u = new URL(String(raw), root.location?.href || 'https://x/');
      return { host: u.host, route: routeOf(u.pathname), queryKeys: [...new Set([...u.searchParams.keys()])].slice(0, 30), path: u.pathname };
    } catch { return null; }
  }

  function cleanLabel(text) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    if (/@|\d{6,}/.test(s) || s.length > 60) return describeString(s);
    return s;
  }

  /* ── Хранилище ─────────────────────────────────────────────────── */
  function createFunctionMap(options = {}) {
    const storage = options.storage || root.localStorage || null;
    const now = typeof options.now === 'function' ? options.now : () => Date.now();
    let state = load();
    let saveTimer = null;
    let lastAction = null; // { label, time }

    function blank() { return { schema: 1, startedAt: now(), endpoints: {}, controls: {}, screens: {} }; }
    function load() {
      try {
        const parsed = JSON.parse(String(storage?.getItem?.(STORAGE_KEY) || ''));
        if (parsed && parsed.schema === 1) return parsed;
      } catch { /* пусто или повреждено */ }
      return blank();
    }
    function trim() {
      const cap = (obj, max) => {
        const keys = Object.keys(obj);
        if (keys.length <= max) return;
        keys.sort((a, b) => Number(obj[a].lastAt || 0) - Number(obj[b].lastAt || 0));
        for (const k of keys.slice(0, keys.length - max)) delete obj[k];
      };
      cap(state.endpoints, MAX_ENDPOINTS);
      cap(state.controls, MAX_CONTROLS);
      cap(state.screens, MAX_SCREENS);
      let text = JSON.stringify(state);
      // Сначала теряем самые большие формы ответов, а не сами ручки.
      while (text.length > MAX_BYTES) {
        const big = Object.values(state.endpoints).filter((e) => e.response).sort((a, b) => JSON.stringify(b.response).length - JSON.stringify(a.response).length)[0];
        if (!big) break;
        big.response = '<dropped: too large>';
        text = JSON.stringify(state);
      }
      return text;
    }
    function saveNow() {
      saveTimer = null;
      try { storage?.setItem?.(STORAGE_KEY, trim()); } catch { /* квота — карта не важнее страницы */ }
    }
    function save() {
      if (saveTimer) return;
      saveTimer = (root.setTimeout || setTimeout)(saveNow, 1500);
    }

    function noteAction(label, selector, extra = {}) {
      const time = now();
      const clean = cleanLabel(label);
      lastAction = { label: clean || selector || '(без подписи)', time };
      const key = `${clean}|${selector}`.slice(0, 300);
      const c = state.controls[key] || (state.controls[key] = { label: clean, selector, count: 0, firstAt: time, ...extra });
      c.count += 1;
      c.lastAt = time;
      c.screen = routeOf(root.location?.pathname || '');
      save();
    }

    function noteRequest({ method, url, request, status, response, ms, via }) {
      const parsed = parseUrl(url);
      if (!parsed || IGNORE_HOST.test(parsed.host) || IGNORE_PATH.test(parsed.path)) return null;
      const time = now();
      const key = `${method} ${parsed.host}${parsed.route}`;
      const e = state.endpoints[key] || (state.endpoints[key] = {
        method, host: parsed.host, route: parsed.route, via, count: 0, firstAt: time,
        statuses: {}, queryKeys: [], actions: [], screens: [],
      });
      e.count += 1;
      e.lastAt = time;
      e.statuses[String(status)] = (e.statuses[String(status)] || 0) + 1;
      e.queryKeys = [...new Set([...e.queryKeys, ...parsed.queryKeys])].slice(0, 40);
      e.request = mergeShape(e.request, request);
      if (response && (Number(status) < 400)) e.response = mergeShape(e.response, response);
      if (response && Number(status) >= 400) e.errorResponse = mergeShape(e.errorResponse, response);
      if (ms != null) e.maxMs = Math.max(Number(e.maxMs || 0), Number(ms));
      const screen = routeOf(root.location?.pathname || '');
      if (!e.screens.includes(screen)) e.screens = [...e.screens, screen].slice(-8);
      if (lastAction && time - lastAction.time <= ACTION_WINDOW_MS && !e.actions.includes(lastAction.label)) {
        e.actions = [...e.actions, lastAction.label].slice(-8);
      }
      save();
      return e;
    }

    function noteScreen(route, controls) {
      const time = now();
      const prev = state.screens[route];
      // Перезаписываем, только если экран заметно изменился: та же страница
      // не должна гонять localStorage на каждом переходе.
      if (prev && Math.abs((prev.controls?.length || 0) - controls.length) < 3) { prev.lastAt = time; prev.visits = (prev.visits || 1) + 1; save(); return; }
      state.screens[route] = { route, firstAt: prev?.firstAt || time, lastAt: time, visits: (prev?.visits || 0) + 1, controls };
      save();
    }

    function summary() {
      return {
        endpoints: Object.keys(state.endpoints).length,
        controls: Object.keys(state.controls).length,
        screens: Object.keys(state.screens).length,
      };
    }
    function exportMap() {
      if (saveTimer) { (root.clearTimeout || clearTimeout)(saveTimer); saveNow(); }
      return JSON.parse(JSON.stringify(state));
    }
    function clear() {
      state = blank();
      try { storage?.removeItem?.(STORAGE_KEY); } catch { /* */ }
    }

    return { noteAction, noteRequest, noteScreen, summary, export: exportMap, clear };
  }

  /* ── Подключение к странице ────────────────────────────────────── */
  function selectorOf(el) {
    if (!el || !el.tagName) return '';
    const parts = [];
    let node = el;
    for (let i = 0; node && node.nodeType === 1 && i < 5; i += 1) {
      let part = node.tagName.toLowerCase();
      const testId = node.getAttribute('data-testid') || node.getAttribute('data-test-id') || node.getAttribute('data-cy') || node.getAttribute('data-qa');
      if (node.id && !/\d{3,}/.test(node.id)) { parts.unshift(`${part}#${node.id}`); break; }
      if (testId) part += `[data-testid="${testId}"]`;
      else if (node.classList && node.classList.length) {
        const cls = [...node.classList].filter((c) => !/\d{3,}|^ng-|^css-|^sc-|^rk-/.test(c)).slice(0, 2);
        if (cls.length) part += `.${cls.join('.')}`;
      }
      parts.unshift(part);
      node = node.parentElement;
    }
    return parts.join(' > ');
  }
  function labelOf(el) {
    return (el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || el.value || '').trim();
  }
  const isOurs = (el) => Boolean(el && el.closest && el.closest('[class*="rk-"], [id^="retkit"], #rk-workspace, .rk-workspace'));

  function controlsOf(doc, frame = 'top', out = []) {
    let nodes = [];
    try { nodes = doc.querySelectorAll('button, a[href], [role=button], [role=tab], [role=menuitem], [role=option], [role=switch], input, select, textarea, [contenteditable=true], iframe'); } catch { return out; }
    for (const el of nodes) {
      if (out.length >= 400) break;
      if (isOurs(el)) continue;
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 1, height: 1 };
      const tag = el.tagName.toLowerCase();
      const isField = tag === 'input' || tag === 'textarea' || tag === 'select';
      out.push({
        frame, tag,
        type: el.getAttribute('type') || '',
        role: el.getAttribute('role') || '',
        name: el.getAttribute('name') || '',
        label: cleanLabel(isField ? (el.getAttribute('placeholder') || el.getAttribute('aria-label') || '') : labelOf(el)),
        visible: rect.width > 0 && rect.height > 0,
        disabled: Boolean(el.disabled),
        selector: selectorOf(el),
      });
      if (tag === 'iframe') {
        try { if (el.contentDocument) controlsOf(el.contentDocument, `${frame} > iframe`, out); } catch { /* чужой домен */ }
      }
    }
    return out;
  }

  function install(map, win = root) {
    if (!win || win.__retkitFunctionMapInstalled) return false;
    win.__retkitFunctionMapInstalled = true;

    // fetch
    const originalFetch = win.fetch;
    if (typeof originalFetch === 'function') {
      win.fetch = function retkitObservedFetch(input, init) {
        const started = Date.now();
        let method = 'GET'; let url = ''; let body = null; let contentType = '';
        try {
          const req = (typeof Request !== 'undefined' && input instanceof Request) ? input : null;
          url = req ? req.url : String(input);
          method = String((init && init.method) || (req && req.method) || 'GET').toUpperCase();
          body = init && 'body' in init ? init.body : null;
          contentType = new Headers((init && init.headers) || (req && req.headers) || {}).get('content-type') || '';
        } catch { /* не мешаем странице */ }
        const promise = originalFetch.apply(this, arguments);
        promise.then((response) => {
          let type = '';
          try { type = response.headers.get('content-type') || ''; } catch { /* */ }
          const finish = (responseShape) => {
            try { map.noteRequest({ via: 'fetch', method, url, request: shapeBody(body, contentType), status: response.status, response: responseShape, ms: Date.now() - started }); } catch { /* */ }
          };
          if (/json/i.test(type)) response.clone().text().then((t) => finish(shapeBody(t, type)), () => finish(null));
          else finish(type ? { type: type.split(';')[0] } : null);
          if (response.status >= 500) root.__RetKitDiagnostics?.breadcrumb?.('moengage.request.failed', { method, route: parseUrl(url)?.route, status: response.status });
        }, (error) => {
          try { map.noteRequest({ via: 'fetch', method, url, request: shapeBody(body, contentType), status: 'network-error', response: null }); } catch { /* */ }
          root.__RetKitDiagnostics?.breadcrumb?.('moengage.request.network', { method, route: parseUrl(url)?.route, error: String(error && error.message || error).slice(0, 120) });
        });
        return promise;
      };
    }

    // XMLHttpRequest
    const XHR = win.XMLHttpRequest && win.XMLHttpRequest.prototype;
    if (XHR) {
      const open = XHR.open; const send = XHR.send; const setHeader = XHR.setRequestHeader;
      XHR.open = function (method, url) {
        try { this.__rkMap = { method: String(method || 'GET').toUpperCase(), url: String(url), type: '' }; } catch { /* */ }
        return open.apply(this, arguments);
      };
      XHR.setRequestHeader = function (name, value) {
        try { if (this.__rkMap && /^content-type$/i.test(name)) this.__rkMap.type = String(value); } catch { /* */ }
        return setHeader.apply(this, arguments);
      };
      XHR.send = function (body) {
        const meta = this.__rkMap;
        if (meta) {
          const started = Date.now();
          let request = null;
          try { request = shapeBody(body, meta.type); } catch { /* */ }
          this.addEventListener('loadend', () => {
            try {
              let response = null;
              const type = this.getResponseHeader('content-type') || '';
              if ((this.responseType === '' || this.responseType === 'text') && /json/i.test(type)) response = shapeBody(this.responseText, type);
              else if (this.responseType === 'json') response = { json: shape(this.response) };
              else if (type) response = { type: type.split(';')[0] };
              map.noteRequest({ via: 'xhr', method: meta.method, url: meta.url, request, status: this.status || 'network-error', response, ms: Date.now() - started });
              if (!this.status || this.status >= 500) root.__RetKitDiagnostics?.breadcrumb?.('moengage.request.failed', { method: meta.method, route: parseUrl(meta.url)?.route, status: this.status || 0 });
            } catch { /* */ }
          });
        }
        return send.apply(this, arguments);
      };
    }

    // Нажатия: только подпись кнопки и её место, без содержимого полей.
    win.document?.addEventListener?.('click', (event) => {
      try {
        const el = event.target && event.target.closest
          ? event.target.closest('button, a, [role=button], [role=tab], [role=menuitem], [role=option], [role=switch], input[type=checkbox], input[type=radio], select, label')
          : null;
        if (!el || isOurs(el)) return;
        map.noteAction(labelOf(el), selectorOf(el), { tag: el.tagName.toLowerCase(), role: el.getAttribute('role') || '' });
      } catch { /* */ }
    }, true);

    // Экраны: после загрузки и каждой смены адреса — какие элементы управления есть.
    let lastRoute = '';
    let snapTimer = null;
    const snap = () => {
      snapTimer = null;
      try {
        const route = routeOf(win.location?.pathname || '');
        map.noteScreen(route, controlsOf(win.document));
      } catch { /* */ }
    };
    const watch = () => {
      const route = routeOf(win.location?.pathname || '');
      if (route !== lastRoute) {
        lastRoute = route;
        if (snapTimer) win.clearTimeout(snapTimer);
        snapTimer = win.setTimeout(snap, 3000);
      }
    };
    watch();
    win.setInterval?.(watch, 2000);
    return true;
  }

  const map = (typeof document !== 'undefined') ? createFunctionMap({}) : null;
  root.__RetKitFunctionMap = {
    createFunctionMap, install, shape, shapeBody, describeString, mergeShape, routeOf, controlsOf,
    summary: () => map?.summary() || { endpoints: 0, controls: 0, screens: 0 },
    export: () => map?.export() || null,
    clear: () => map?.clear(),
    snapshotNow: () => { try { map?.noteScreen(routeOf(root.location?.pathname || ''), controlsOf(root.document)); } catch { /* */ } },
  };
  if (map && /moengage\.com$/i.test(String(root.location?.hostname || ''))) install(map, root);
})(typeof globalThis !== 'undefined' ? globalThis : this);

/**
 * src/diagnostics/dom-fixture.js — обезличенный слепок DOM страницы MoEngage для автотестов.
 *
 * Кнопка Diagnostics → «Слепок для тестов» скачивает HTML, в котором сохранена только
 * разметка: теги, классы, id, role, aria-*, data-testid и короткие подписи (вкладки локалей,
 * кнопки). Всё остальное вычищено: тексты длиннее 40 символов, ссылки, картинки, значения полей,
 * содержимое редактора и превью письма, скрипты и стили. Такой слепок можно класть в
 * tests/fixtures/moengage/ — на нём тесты проверяют поиск вкладок и окна «+ Locale».
 */
(function retkitDomFixture(root) {
  const KEEP_ATTR = /^(id|class|role|type|name|disabled|checked|tabindex|for|aria-[\w-]+|data-testid|data-test|data-selected|data-active|data-state|placeholder)$/i;
  const SECRET = /eyJ[\w-]{10,}|Bearer\s+\S+|[\w.+-]+@[\w-]+\.[\w.]+/g;
  const MAX_TEXT = 40;

  function clean(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) return '';
    if (t.length > MAX_TEXT) return `<text len=${t.length}>`;
    return t.replace(SECRET, '<hidden>');
  }

  function sanitize(source) {
    const clone = source.cloneNode(true);
    clone.querySelectorAll('script,style,link,noscript,iframe,img,video,canvas,svg,object,embed').forEach((el) => {
      if (el.matches('svg')) el.replaceChildren(); else el.remove();
    });
    // Редактор и превью письма — только метка, без HTML письма.
    clone.querySelectorAll('textarea,.CodeMirror,.cm-editor,.fr-element,[contenteditable="true"]').forEach((el) => {
      el.replaceChildren(el.ownerDocument.createTextNode('<EDITOR_CONTENT>'));
    });
    const walker = clone.ownerDocument.createTreeWalker(clone, 1 | 4);
    const texts = [];
    for (let n = walker.currentNode; n; n = walker.nextNode()) {
      if (n.nodeType === 3) { texts.push(n); continue; }
      for (const attr of [...(n.attributes || [])]) {
        if (!KEEP_ATTR.test(attr.name)) { n.removeAttribute(attr.name); continue; }
        const v = attr.value.replace(SECRET, '<hidden>');
        if (/^(placeholder|aria-label|aria-description)$/i.test(attr.name)) n.setAttribute(attr.name, clean(v));
        else if (v !== attr.value) n.setAttribute(attr.name, v);
      }
      if (/^input$/i.test(n.tagName) && !/^(checkbox|radio)$/i.test(n.getAttribute('type') || '')) n.removeAttribute('value');
    }
    for (const t of texts) {
      if (t.nodeValue === '<EDITOR_CONTENT>') continue;
      const v = clean(t.nodeValue);
      if (v) t.nodeValue = v; else t.remove();
    }
    return clone;
  }

  /** Обезличенный HTML документа (или узла) — строка. */
  function capture(source = root.document?.body) {
    if (!source) return '';
    const cleanBody = sanitize(source);
    const page = String(root.location?.pathname || '').replace(/[0-9a-f]{24}/gi, ':id').replace(/\d{3,}/g, ':n');
    return `<!-- RetKit DOM fixture · ${page} · ${new Date().toISOString().slice(0, 10)} · обезличено: тексты >${MAX_TEXT} симв., ссылки, картинки, редактор -->\n<!DOCTYPE html>\n<html><body>${cleanBody.innerHTML}</body></html>\n`;
  }

  function download(name = 'moengage-fixture') {
    const html = capture();
    const blob = new root.Blob([html], { type: 'text/html' });
    const a = root.document.createElement('a');
    a.href = root.URL.createObjectURL(blob);
    a.download = `${name}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.html`;
    a.click();
    setTimeout(() => root.URL.revokeObjectURL(a.href), 3000);
    return html.length;
  }

  root.__RetKitDomFixture = { capture, sanitize, download, clean };
})(typeof window !== 'undefined' ? window : globalThis);

/*
 * dock.js — все кнопки RetKit в одном месте экрана, которое выбирает человек.
 *
 * Как устроено. Плавающие кнопки RetKit (RK, «Из UCC», «RetKit ▾») переносятся
 * в ОДИН контейнер у края экрана — двигается только он, поэтому кнопки не
 * разъезжаются и не «летают», когда какая-то из них появляется или исчезает.
 * Над кнопками две крошечные:
 *   ⚙ — клик: меню (четыре угла, свернуть, как было); потянуть — передвинуть всё;
 *   × — свернуть в язычок «RK» у края экрана; клик по язычку — вернуть.
 * С самого начала всё свёрнуто в язычок справа — RetKit не закрывает страницу,
 * пока его не позвали. Положение и «свёрнуто» запоминаются для сайта.
 * Окна RetKit (opts.windows) открываются рядом с кнопками: справа — справа,
 * наверху — под ними.
 *
 *   RetKitDock.mount({ ids: [кнопки по порядку сверху вниз], windows: [окна] })
 */
var RetKitDock = (function () {
  'use strict';
  const KEY_HIDDEN = 'retkit.dock.hidden';   // нет ключа — свёрнуто (так задумано с самого начала)
  const KEY_PLACE = 'retkit.dock.place';     // { corner: 'tl'|'tr'|'bl'|'br' } или { fx, fy } — центр контейнера в долях экрана
  const DOCK_ID = 'retkit-dock';
  const BAR_ID = 'retkit-dock-bar';
  const TAB_ID = 'retkit-dock-tab';
  const MENU_ID = 'retkit-dock-menu';
  const STYLE_ID = 'retkit-dock-style';
  const PAD = 12;
  let opts = null;
  let timer = 0;
  let dragging = false;

  const read = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
  const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const isHidden = () => read(KEY_HIDDEN, true) !== false;
  const html = () => document.documentElement;

  function style() {
    if (document.getElementById(STYLE_ID)) return;
    const inDock = opts.ids.map((id) => `#${DOCK_ID} > #${id}`).join(',');
    const wins = opts.windows.map((id) => `#${id}`).join(',');
    const s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = `
      #${DOCK_ID}{position:fixed;z-index:2147483646;display:flex;flex-direction:column;gap:8px;align-items:flex-start;pointer-events:none;width:max-content;white-space:nowrap}
      #${DOCK_ID}.r{align-items:flex-end}
      #${DOCK_ID} > *{pointer-events:auto}
      ${inDock}{position:static!important;left:auto!important;right:auto!important;top:auto!important;bottom:auto!important;margin:0!important;translate:none!important}
      html.rk-dock-hidden #${DOCK_ID}, html.rk-dock-hidden #${MENU_ID}${wins ? `, html.rk-dock-hidden :is(${wins})` : ''}{display:none!important}
      ${wins ? `:is(${wins}){left:var(--rk-wl,auto)!important;right:var(--rk-wr,auto)!important;top:var(--rk-wt,auto)!important;bottom:var(--rk-wb,auto)!important}` : ''}
      #${BAR_ID}{display:flex;gap:4px}
      #${BAR_ID} button{width:18px;height:18px;border-radius:50%;border:1px solid #334155;background:#0f1722;color:#a9b6c8;padding:0;
        font:700 11px/16px -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;text-align:center;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,.35);opacity:.85;touch-action:none}
      #${BAR_ID} button:hover{opacity:1;color:#fff;border-color:#64748b}
      #${BAR_ID} [data-a="gear"]{cursor:grab}
      #${MENU_ID}{position:fixed;z-index:2147483647;width:190px;padding:8px;border-radius:10px;background:#0f1722;color:#e6edf7;
        border:1px solid #334155;box-shadow:0 12px 30px rgba(0,0,0,.45);font:12px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif}
      #${MENU_ID} .t{color:#8b97ab;margin:0 2px 6px}
      #${MENU_ID} .g{display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:6px}
      #${MENU_ID} button{border:1px solid #2a3647;background:#152030;color:#e6edf7;border-radius:7px;padding:6px 4px;cursor:pointer;font:12px -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif}
      #${MENU_ID} button:hover{border-color:#3b82f6}
      #${MENU_ID} .w{display:block;width:100%;margin-top:4px;text-align:left;padding:6px 8px}
      #${TAB_ID}{position:fixed;z-index:2147483647;width:20px;height:44px;border:0;background:#3b5bfd;color:#fff;
        font:700 10px/1 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;cursor:pointer;padding:0;opacity:.7;writing-mode:vertical-rl;letter-spacing:1px;box-shadow:0 2px 8px rgba(0,0,0,.3)}
      #${TAB_ID}:hover{opacity:1}
      html:not(.rk-dock-hidden) #${TAB_ID}{display:none}`;
    (document.head || html()).appendChild(s);
  }

  /** Где контейнер: левый верхний угол в px по сохранённому месту (по умолчанию — справа внизу). */
  function target(dock) {
    const W = innerWidth; const H = innerHeight;
    const w = dock.offsetWidth || 60; const h = dock.offsetHeight || 60;
    const place = read(KEY_PLACE, { corner: 'br' });
    let x; let y;
    if (place && place.corner) {
      x = /r$/.test(place.corner) ? W - PAD - w : PAD;
      y = /^t/.test(place.corner) ? PAD + 48 : H - PAD - h;
    } else {
      x = (Number(place?.fx) || 0.9) * W - w / 2;
      y = (Number(place?.fy) || 0.9) * H - h / 2;
    }
    return { x: Math.round(Math.max(PAD, Math.min(W - PAD - w, x))), y: Math.round(Math.max(PAD, Math.min(H - PAD - h, y))), w, h };
  }

  function place(dock, pos) {
    const p = pos || target(dock);
    dock.style.left = `${p.x}px`;
    dock.style.top = `${p.y}px`;
    const right = p.x + p.w / 2 > innerWidth / 2;
    const top = p.y + p.h / 2 < innerHeight / 2;
    dock.classList.toggle('r', right);
    // Окна RetKit — рядом с кнопками, со стороны экрана, где они стоят.
    const st = html().style;
    st.setProperty('--rk-wl', right ? 'auto' : `${Math.max(PAD, p.x)}px`);
    st.setProperty('--rk-wr', right ? `${Math.max(PAD, innerWidth - p.x - p.w)}px` : 'auto');
    st.setProperty('--rk-wt', top ? `${p.y + p.h + 8}px` : 'auto');
    st.setProperty('--rk-wb', top ? 'auto' : `${Math.max(PAD, innerHeight - p.y + 8)}px`);
    const tab = document.getElementById(TAB_ID);
    if (tab) {
      tab.style.left = right ? 'auto' : '0';
      tab.style.right = right ? '0' : 'auto';
      tab.style.borderRadius = right ? '9px 0 0 9px' : '0 9px 9px 0';
      tab.style.top = `${Math.max(PAD, Math.min(innerHeight - 56, p.y + p.h / 2 - 22))}px`;
    }
  }

  function apply() {
    html().classList.toggle('rk-dock-hidden', isHidden());
    const dock = document.getElementById(DOCK_ID);
    if (dock && !dragging) place(dock);
  }

  let away = null;
  function closeMenu() {
    document.getElementById(MENU_ID)?.remove();
    if (away) { document.removeEventListener('pointerdown', away, true); away = null; }
  }

  function openMenu(anchorEl) {
    closeMenu();
    const m = document.createElement('div');
    m.id = MENU_ID;
    m.innerHTML = '<div class="t">Кнопки RetKit — где на экране</div><div class="g">'
      + '<button data-c="tl">↖ вверху слева</button><button data-c="tr">↗ вверху справа</button>'
      + '<button data-c="bl">↙ внизу слева</button><button data-c="br">↘ внизу справа</button></div>'
      + '<div class="t" style="margin-top:2px">Или потяните ⚙ — куда угодно.</div>'
      + '<button class="w" data-a="hide">▸ Свернуть в язычок «RK»</button>';
    document.body.appendChild(m);
    const r = anchorEl.getBoundingClientRect();
    const mw = 206; const mh = m.offsetHeight || 170;
    m.style.left = `${Math.max(8, Math.min(innerWidth - mw - 8, r.left - mw / 2))}px`;
    m.style.top = `${r.top - mh - 8 > 8 ? r.top - mh - 8 : Math.min(innerHeight - mh - 8, r.bottom + 8)}px`;
    m.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      e.stopPropagation();
      if (b.dataset.c) write(KEY_PLACE, { corner: b.dataset.c });
      if (b.dataset.a === 'hide') write(KEY_HIDDEN, true);
      dragging = false;
      closeMenu(); apply();
    });
    // Клик мимо меню закрывает его. Обработчик живёт ровно столько, сколько это меню
    // (раньше старый оставался и закрывал следующее меню до нажатия на угол).
    setTimeout(() => {
      if (document.getElementById(MENU_ID) !== m) return;
      away = (e) => { if (!m.contains(e.target) && !e.target.closest?.(`#${BAR_ID}`)) closeMenu(); };
      document.addEventListener('pointerdown', away, true);
    }, 0);
  }

  /**
   * ⚙: клик — меню; потянули — двигаем контейнер (сохраняем центр в долях экрана).
   * Движение и отпускание ловим на всём окне: на странице MoEngage pointerup до
   * самой ⚙ доходит не всегда, и раньше перетаскивание «застревало» — после этого
   * не работали ни углы из меню, ни новое перетаскивание.
   */
  function wireGear(gear) {
    gear.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const dock = document.getElementById(DOCK_ID);
      if (!dock) return;
      const t0 = target(dock);
      const start = { cx: e.clientX, cy: e.clientY, x0: t0.x, y0: t0.y, w: t0.w, h: t0.h };
      let moved = false;
      const move = (ev) => {
        const dx = ev.clientX - start.cx; const dy = ev.clientY - start.cy;
        if (!moved && Math.hypot(dx, dy) < 4) return;
        if (!moved) { moved = true; dragging = true; closeMenu(); gear.style.cursor = 'grabbing'; }
        const nx = Math.max(PAD, Math.min(innerWidth - PAD - start.w, start.x0 + dx));
        const ny = Math.max(PAD, Math.min(innerHeight - PAD - start.h, start.y0 + dy));
        place(dock, { x: nx, y: ny, w: start.w, h: start.h });
      };
      const finish = (ev) => {
        removeEventListener('pointermove', move, true);
        removeEventListener('pointerup', finish, true);
        removeEventListener('pointercancel', finish, true);
        removeEventListener('blur', finish, true);
        gear.style.cursor = '';
        const wasDrag = moved;
        dragging = false;
        if (!wasDrag) {
          if (ev && ev.type === 'pointerup') (document.getElementById(MENU_ID) ? closeMenu() : openMenu(gear));
          return;
        }
        const x = parseFloat(dock.style.left) || 0; const y = parseFloat(dock.style.top) || 0;
        write(KEY_PLACE, { fx: (x + start.w / 2) / innerWidth, fy: (y + start.h / 2) / innerHeight });
        apply();
      };
      addEventListener('pointermove', move, true);
      addEventListener('pointerup', finish, true);
      addEventListener('pointercancel', finish, true);
      addEventListener('blur', finish, true);
    });
  }

  function sync() {
    if (!opts || !document.body) return;
    const present = opts.ids.map((id) => document.getElementById(id)).filter(Boolean);
    let dock = document.getElementById(DOCK_ID);
    let tab = document.getElementById(TAB_ID);
    if (!present.length) { dock?.remove(); tab?.remove(); closeMenu(); return; }
    style();
    if (!dock) {
      dock = document.createElement('div');
      dock.id = DOCK_ID;
      const bar = document.createElement('div');
      bar.id = BAR_ID;
      bar.innerHTML = '<button type="button" data-a="gear" title="Где на экране: клик — меню, потянуть — передвинуть кнопки RetKit">⚙</button>'
        + '<button type="button" data-a="hide" title="Свернуть кнопки RetKit в язычок у края экрана">×</button>';
      wireGear(bar.querySelector('[data-a="gear"]'));
      bar.querySelector('[data-a="hide"]').addEventListener('click', (e) => { e.stopPropagation(); write(KEY_HIDDEN, true); closeMenu(); apply(); });
      dock.appendChild(bar);
      document.body.appendChild(dock);
    }
    // Кнопки — в контейнер и в заданном порядке (только если порядок нарушен: не дёргаем DOM зря).
    const want = [dock.firstElementChild, ...present];
    const have = [...dock.children];
    if (want.length !== have.length || want.some((el, i) => el !== have[i])) for (const el of present) dock.appendChild(el);
    if (!tab) {
      tab = document.createElement('button');
      tab.id = TAB_ID; tab.type = 'button'; tab.textContent = 'RK';
      tab.title = 'Показать кнопки RetKit';
      tab.addEventListener('click', (e) => { e.stopPropagation(); write(KEY_HIDDEN, false); apply(); });
      document.body.appendChild(tab);
    }
    apply();
  }

  function mount(options) {
    opts = { ids: [], windows: [], ...options };
    sync();
    if (!timer) timer = setInterval(sync, 1000);
    try {
      addEventListener('resize', () => apply());
      addEventListener('storage', (e) => { if (e.key === KEY_HIDDEN || e.key === KEY_PLACE) apply(); });
    } catch {}
  }

  return { mount, sync, apply, isHidden };
})();

(function (root) {
  'use strict';

  // Подпись локали как во вкладке MoEngage (Default, en_US, ar_KW).
  const localeLabel = (locale) => {
    try { return root.__RetKitMoEngageBridgeCore?.localeUiLabel?.(locale) || String(locale || ''); }
    catch { return String(locale || ''); }
  };

  const VOID_TAGS = new Set([
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
    'link', 'meta', 'param', 'source', 'track', 'wbr',
  ]);

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }


  function decodeHtmlText(value) {
    return String(value || '')
      .replace(/&nbsp;|&#160;|&#xA0;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
  }

  function normalizeComparableText(value) {
    return decodeHtmlText(value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function findSourceIndex(source, needle) {
    if (!source || !needle) return -1;
    const candidates = [
      needle,
      needle.replaceAll('&', '&amp;'),
      needle.replaceAll('&amp;', '&'),
      needle.replaceAll('"', '&quot;'),
      needle.replaceAll("'", '&#39;'),
    ];
    for (const candidate of candidates) {
      const index = source.indexOf(candidate);
      if (index !== -1) return index;
    }
    return -1;
  }

  function findOccurrenceIndex(source, needle, occurrence = 0) {
    if (!source || !needle) return -1;
    const target = Math.max(0, Number(occurrence) || 0);
    const candidates = [
      needle,
      needle.replaceAll('&', '&amp;'),
      needle.replaceAll('&amp;', '&'),
      needle.replaceAll('"', '&quot;'),
      needle.replaceAll("'", '&#39;'),
    ];
    for (const candidate of [...new Set(candidates)]) {
      let from = 0;
      let seen = 0;
      while (from <= source.length) {
        const index = source.indexOf(candidate, from);
        if (index === -1) break;
        if (seen === target) return index;
        seen += 1;
        from = index + Math.max(1, candidate.length);
      }
    }
    return -1;
  }

  function findTextOccurrenceRange(source, value, occurrence = 0) {
    if (!source || value == null) return null;
    const raw = String(value);
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const candidates = [
      trimmed,
      trimmed.replaceAll('&', '&amp;'),
      trimmed.replaceAll('&amp;', '&'),
      trimmed.replaceAll('"', '&quot;'),
      trimmed.replaceAll("'", '&#39;'),
    ];
    const target = Math.max(0, Number(occurrence) || 0);
    for (const candidate of [...new Set(candidates)]) {
      let from = 0;
      let seen = 0;
      while (from <= source.length) {
        const index = source.indexOf(candidate, from);
        if (index === -1) break;
        if (seen === target) return { start: index, end: index + candidate.length };
        seen += 1;
        from = index + Math.max(1, candidate.length);
      }
    }
    return null;
  }

  function findTagOccurrenceStart(source, tagName, occurrence = 0) {
    const tag = String(tagName || '').toLowerCase();
    if (!source || !tag) return -1;
    const re = new RegExp(`<${escapeRegExp(tag)}\\b[^>]*>`, 'gi');
    const target = Math.max(0, Number(occurrence) || 0);
    let seen = 0;
    let match;
    while ((match = re.exec(source))) {
      if (seen === target) return match.index;
      seen += 1;
    }
    return -1;
  }

  function findTextNodeRangeInElement(source, descriptor) {
    if (!source || !descriptor?.pointText) return null;
    const tag = String(descriptor.tag || descriptor.ancestorTag || '').toLowerCase();
    if (!tag) return null;
    const elementOccurrence = Math.max(0, Number(descriptor.tagOccurrence ?? descriptor.ancestorOccurrence ?? 0) || 0);
    const openingStart = findTagOccurrenceStart(source, tag, elementOccurrence);
    if (openingStart === -1) return null;
    const elementRange = findElementRange(source, openingStart, tag);
    if (!elementRange) return null;
    const openingEnd = source.indexOf('>', openingStart);
    const closingStart = VOID_TAGS.has(tag) ? elementRange.end : source.lastIndexOf(`</${tag}`, elementRange.end);
    const contentStart = openingEnd === -1 ? elementRange.start : openingEnd + 1;
    const contentEnd = closingStart >= contentStart ? closingStart : elementRange.end;
    const segment = source.slice(contentStart, contentEnd);
    const directTextSegments = [];
    let depth = 0;
    let cursor = 0;
    const tokenRe = /<\/?[a-zA-Z0-9:-]+\b[^>]*>|[^<]+/g;
    let token;
    while ((token = tokenRe.exec(segment))) {
      const value = token[0];
      if (value.startsWith('<')) {
        const tokenTag = parseTagName(value);
        const closing = /^<\//.test(value);
        const selfClosing = /\/\s*>$/.test(value) || VOID_TAGS.has(tokenTag);
        if (closing) depth = Math.max(0, depth - 1);
        else if (!selfClosing) depth += 1;
      } else if (depth === 0 && value.trim()) {
        directTextSegments.push({ start: token.index, end: token.index + value.length, value });
      }
      cursor = tokenRe.lastIndex;
    }
    const ordinal = Math.max(0, Number(descriptor.pointTextOrdinal ?? descriptor.ancestorTextOrdinal ?? 0) || 0);
    const direct = directTextSegments[ordinal];
    if (direct) {
      const expected = normalizeComparableText(descriptor.pointText);
      const actual = normalizeComparableText(direct.value);
      if (!expected || actual.includes(expected) || expected.includes(actual)) {
        const leading = (direct.value.match(/^\s*/) || [''])[0].length;
        const trailing = (direct.value.match(/\s*$/) || [''])[0].length;
        return {
          start: contentStart + direct.start + leading,
          end: contentStart + direct.end - trailing,
        };
      }
    }

    const raw = String(descriptor.pointText);
    const localIndex = findOccurrenceIndex(segment, raw, 0);
    if (localIndex === -1) return null;
    const actualNeedleIndex = contentStart + localIndex;
    const candidates = [raw, raw.replaceAll('&', '&amp;'), raw.replaceAll('&amp;', '&')];
    const actualNeedle = candidates.find((candidate) => source.startsWith(candidate, actualNeedleIndex)) || raw;
    return { start: actualNeedleIndex, end: actualNeedleIndex + actualNeedle.length };
  }

  function findElementRange(source, openingTagStart, tagName) {
    const tag = String(tagName || '').toLowerCase();
    if (!source || openingTagStart < 0 || !tag) return null;

    const openingEnd = source.indexOf('>', openingTagStart);
    if (openingEnd === -1) return null;
    if (VOID_TAGS.has(tag) || /\/\s*>$/.test(source.slice(openingTagStart, openingEnd + 1))) {
      return { start: openingTagStart, end: openingEnd + 1 };
    }

    const re = new RegExp(`<\\/?${escapeRegExp(tag)}\\b[^>]*>`, 'gi');
    re.lastIndex = openingTagStart;
    let depth = 0;
    let match;
    while ((match = re.exec(source))) {
      const token = match[0];
      const isClosing = /^<\//.test(token);
      const isSelfClosing = /\/\s*>$/.test(token);
      if (isClosing) {
        depth -= 1;
        if (depth === 0) return { start: openingTagStart, end: match.index + token.length };
      } else if (!isSelfClosing) {
        depth += 1;
      }
    }
    return { start: openingTagStart, end: openingEnd + 1 };
  }

  function findElementContentRange(source, openingTagStart, tagName) {
    const range = findElementRange(source, openingTagStart, tagName);
    if (!range) return null;
    const tag = String(tagName || '').toLowerCase();
    if (VOID_TAGS.has(tag)) return range;
    const openingEnd = source.indexOf('>', openingTagStart);
    if (openingEnd === -1) return range;
    const closingStart = source.lastIndexOf(`</${tag}`, range.end);
    if (closingStart === -1 || closingStart < openingEnd) return range;
    return { start: openingEnd + 1, end: closingStart };
  }

  function findEnclosingElementContentRangeAtIndex(source, index, tagName) {
    const tag = String(tagName || '').toLowerCase();
    if (!source || index < 0 || !tag || VOID_TAGS.has(tag)) return null;

    const re = new RegExp(`<${escapeRegExp(tag)}\\b[^>]*>`, 'gi');
    const openings = [];
    let match;
    while ((match = re.exec(source))) {
      if (match.index > index) break;
      openings.push(match.index);
    }

    for (let i = openings.length - 1; i >= 0; i -= 1) {
      const range = findElementContentRange(source, openings[i], tag);
      if (range && index >= range.start && index <= range.end) return range;
    }
    return null;
  }

  function findOpeningTagStart(source, attributeIndex) {
    if (attributeIndex < 0) return -1;
    return source.lastIndexOf('<', attributeIndex);
  }

  function findRangeFromDescriptor(source, descriptor) {
    if (!source || !descriptor) return null;

    // Images are special: clicking an image should jump straight to its src URL.
    if (String(descriptor.tag || '').toUpperCase() === 'IMG' && descriptor.src) {
      const start = findOccurrenceIndex(source, descriptor.src, descriptor.srcOccurrence || 0);
      if (start !== -1) return { kind: 'src', start, end: start + descriptor.src.length };
    }

    // Prefer the exact text-node occurrence from the rendered preview.
    // Browser table repair / MoEngage rendering can change element ordinals,
    // especially after responsive reflow. Text occurrence is therefore more
    // stable than "the Nth <p>/<a> in the DOM".
    const rawPointText = String(descriptor.pointText || '');
    if (rawPointText.trim().length >= 1 && rawPointText.length <= 640) {
      const first = findTextOccurrenceRange(source, rawPointText, 0);
      const second = findTextOccurrenceRange(source, rawPointText, 1);
      const constrained = findTextNodeRangeInElement(source, descriptor);
      const exactPointRange = Number.isInteger(descriptor.pointTextGlobalOccurrence) && descriptor.pointTextGlobalOccurrence >= 0
        ? findTextOccurrenceRange(source, rawPointText, descriptor.pointTextGlobalOccurrence)
        : null;
      const shortPointText = rawPointText.trim().length <= 4;

      // In mixed copy (<p>plain <b>bold</b> plain</p>) a click on the plain
      // paragraph text should select the paragraph content including inline
      // markup. A click inside the <b>/<strong> remains an exact text click.
      // Prefer the clicked element's structural occurrence here: a raw global
      // occurrence can be shifted by the same word/number appearing in CSS.
      const pointParentTag = String(descriptor.pointParentTag || '').toLowerCase();
      if (descriptor.pointParentHasElementChildren === true && pointParentTag === 'p') {
        const pointRange = constrained || exactPointRange || first;
        if (pointRange) {
          const parentRange = findEnclosingElementContentRangeAtIndex(source, pointRange.start, pointParentTag);
          if (parentRange) return { kind: 'mixedParent', ...parentRange };
        }
      }

      // Tiny/repeated visible values such as step numbers "1" and "2" are
      // especially unsafe to resolve as the Nth raw substring in the source.
      // CSS, URLs and attributes may contain the same characters. In that case
      // use the clicked tag occurrence first.
      if (constrained && shortPointText) {
        return { kind: 'pointText', ...constrained };
      }

      if (exactPointRange) return { kind: 'pointText', ...exactPointRange };

      // If the visible text is unique in source, it is safer than tag order.
      if (first && !second) return { kind: 'pointText', ...first };

      if (constrained) return { kind: 'pointText', ...constrained };

      if (first) return { kind: 'pointText', ...first };
    }

    // For visible copy, prefer the text itself over the surrounding tag, href,
    // class or background. This makes preview -> source useful for copy editing.
    const text = String(descriptor.text || '').replace(/\s+/g, ' ').trim();
    if (text.length >= 1 && text.length <= 240) {
      const index = source.indexOf(text);
      if (index !== -1 && source.indexOf(text, index + 1) === -1) {
        return { kind: 'text', start: index, end: index + text.length };
      }
    }

    const direct = [
      ['href', descriptor.href, descriptor.hrefOccurrence || 0],
      ...((descriptor.backgroundUrls || []).map((value, index) => ['background', value, descriptor.backgroundOccurrences?.[index] || 0])),
    ];

    for (const [kind, needle, occurrence] of direct) {
      if (!needle) continue;
      const start = findOccurrenceIndex(source, needle, occurrence);
      if (start !== -1) return { kind, start, end: start + needle.length };
    }

    if (descriptor.id) {
      for (const quote of ['"', "'"]) {
        const needle = `id=${quote}${descriptor.id}${quote}`;
        const attrIndex = source.indexOf(needle);
        if (attrIndex !== -1) {
          const tagStart = findOpeningTagStart(source, attrIndex);
          const tag = descriptor.tag?.toLowerCase();
          const range = tagStart !== -1 && tag ? findElementRange(source, tagStart, tag) : null;
          if (range) return { kind: 'id', ...range };
          return { kind: 'id', start: attrIndex, end: attrIndex + needle.length };
        }
      }
    }

    const tag = descriptor.tag?.toLowerCase();
    if (tag && Array.isArray(descriptor.classes) && descriptor.classes.length) {
      for (const cls of descriptor.classes) {
        const escaped = escapeRegExp(cls);
        const re = new RegExp(`<${escapeRegExp(tag)}\\b[^>]*class=["'][^"']*\\b${escaped}\\b[^"']*["'][^>]*>`, 'gi');
        const matches = [...source.matchAll(re)];
        if (matches.length === 1) {
          const range = findElementContentRange(source, matches[0].index, tag);
          return range ? { kind: 'class', ...range } : {
            kind: 'class', start: matches[0].index, end: matches[0].index + matches[0][0].length,
          };
        }
      }
    }

    return null;
  }

  function writeNativeEditorValue(editor, next) {
    if (!editor || typeof editor.getValue !== 'function') return false;
    const current = editor.getValue();
    if (current === next) return false;

    const apply = () => {
      if (typeof editor.replaceRange === 'function' && typeof editor.lastLine === 'function' && typeof editor.getLine === 'function') {
        const firstLine = typeof editor.firstLine === 'function' ? editor.firstLine() : 0;
        const lastLine = editor.lastLine();
        const lastText = editor.getLine(lastLine) || '';
        editor.replaceRange(
          next,
          { line: firstLine, ch: 0 },
          { line: lastLine, ch: lastText.length },
          '+input',
        );
      } else if (typeof editor.setValue === 'function') {
        editor.setValue(next);
      } else {
        return false;
      }
      return true;
    };

    if (typeof editor.operation === 'function') {
      let changed = false;
      editor.operation(() => { changed = apply(); });
      return changed;
    }
    return apply();
  }

  function shouldAcceptRenderedPreview(state, renderedHtml, now = Date.now()) {
    if (!state?.awaiting) return true;
    if (now < Number(state.localPreviewUntil || 0)) return false;
    return Boolean(renderedHtml && renderedHtml !== state.renderedBeforeEdit);
  }

  function getPreviewDocumentHeight(doc) {
    if (!doc) return 0;
    const html = doc.documentElement || {};
    const body = doc.body || {};
    return Math.max(
      Number(html.scrollHeight) || 0,
      Number(html.offsetHeight) || 0,
      Number(html.clientHeight) || 0,
      Number(body.scrollHeight) || 0,
      Number(body.offsetHeight) || 0,
      Number(body.clientHeight) || 0,
    );
  }

  const STRUCTURAL_TAGS = new Set([
    'html', 'head', 'body', 'center', 'table', 'thead', 'tbody', 'tfoot',
    'tr', 'td', 'th', 'div', 'section', 'header', 'footer', 'main', 'article',
  ]);

  function parseTagName(token) {
    const match = String(token || '').match(/^<\/?\s*([a-zA-Z0-9:-]+)/);
    return match ? match[1].toLowerCase() : '';
  }

  function beautifyEmailHtml(source, indent = '  ') {
    const input = String(source || '');
    if (!input.trim()) return input;

    const opaque = [];
    const protectedSource = input.replace(
      /<(style|script|pre|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>|<!--\[if[\s\S]*?<!\[endif\]-->/gi,
      (block) => {
        const key = `__RETKIT_OPAQUE_${opaque.length}__`;
        opaque.push(block);
        return key;
      },
    );

    const tokens = protectedSource.match(/<!--[\s\S]*?-->|<![^>]*>|<[^>]+>|[^<]+/g) || [protectedSource];
    const lines = [];
    let depth = 0;
    let current = '';

    const flush = () => {
      if (!current) return;
      const value = current.replace(/^\s+|\s+$/g, '');
      if (value) lines.push(`${indent.repeat(Math.max(0, depth))}${value}`);
      current = '';
    };

    for (const token of tokens) {
      if (!token) continue;
      if (/^__RETKIT_OPAQUE_\d+__$/.test(token.trim())) {
        flush();
        lines.push(`${indent.repeat(Math.max(0, depth))}${token.trim()}`);
        continue;
      }

      if (!token.startsWith('<')) {
        current += token;
        continue;
      }

      if (/^<!--/.test(token) || /^<!DOCTYPE/i.test(token) || /^<\?/.test(token) || /^<!\[/.test(token)) {
        flush();
        lines.push(`${indent.repeat(Math.max(0, depth))}${token.trim()}`);
        continue;
      }

      const tag = parseTagName(token);
      const closing = /^<\//.test(token);
      const selfClosing = /\/\s*>$/.test(token) || VOID_TAGS.has(tag);
      const structural = STRUCTURAL_TAGS.has(tag);

      if (!structural) {
        current += token;
        continue;
      }

      if (closing) {
        flush();
        depth = Math.max(0, depth - 1);
        lines.push(`${indent.repeat(depth)}${token.trim()}`);
      } else {
        flush();
        lines.push(`${indent.repeat(depth)}${token.trim()}`);
        if (!selfClosing) depth += 1;
      }
    }
    flush();

    let output = lines.join('\n');
    output = output.replace(/__RETKIT_OPAQUE_(\d+)__/g, (_, index) => opaque[Number(index)] || '');
    return output;
  }

  // ---------------------------------------------------------------------------
  // Source-whitespace preservation.
  //
  // RetKit edits a beautified working copy (see beautifyEmailHtml), but MoEngage
  // must receive the author's original formatting. Beautify only changes
  // whitespace between tokens, so the token sequence of the original HTML and of
  // the working copy is the same except where the user actually edited. We keep
  // the original whitespace for the unchanged prefix/suffix and take the edited
  // middle verbatim from the working copy. That keeps email size stable and
  // never adds whitespace between inline-block columns the user did not touch.
  // ---------------------------------------------------------------------------
  function tokenizeHtmlForWhitespace(source) {
    const text = String(source ?? '');
    const tokens = [];
    const gaps = [];
    const re = /<!--[\s\S]*?-->|<![^>]*>|<[^>]+>|[^<]+/g;
    let pendingGap = '';
    let match;
    while ((match = re.exec(text))) {
      const piece = match[0];
      if (piece[0] === '<') {
        gaps.push(pendingGap);
        tokens.push(piece);
        pendingGap = '';
        continue;
      }
      const words = piece.split(/(\s+)/);
      for (const part of words) {
        if (!part) continue;
        if (/^\s+$/.test(part)) { pendingGap += part; continue; }
        gaps.push(pendingGap);
        tokens.push(part);
        pendingGap = '';
      }
    }
    return { tokens, gaps, tail: pendingGap };
  }

  function isStructuralToken(token) {
    if (!token || token[0] !== '<') return false;
    return STRUCTURAL_TAGS.has(parseTagName(token));
  }

  // A gap is "layout-neutral" when it touches a structural tag: beautify adds or
  // removes whitespace there, so only its presence between inline content counts.
  function gapKey(tokens, gaps, index) {
    const gap = gaps[index] || '';
    if (isStructuralToken(tokens[index]) || isStructuralToken(tokens[index - 1])) return '';
    return gap ? ' ' : '';
  }

  function preserveSourceWhitespace(originalHtml, editedHtml) {
    const original = String(originalHtml ?? '');
    const edited = String(editedHtml ?? '');
    if (!original || !edited || original === edited) return edited;
    const a = tokenizeHtmlForWhitespace(original);
    const b = tokenizeHtmlForWhitespace(edited);
    if (!a.tokens.length || !b.tokens.length) return edited;

    const same = (i, j) => a.tokens[i] === b.tokens[j] && gapKey(a.tokens, a.gaps, i) === gapKey(b.tokens, b.gaps, j);
    const maxPrefix = Math.min(a.tokens.length, b.tokens.length);
    let prefix = 0;
    while (prefix < maxPrefix && same(prefix, prefix)) prefix += 1;
    let suffix = 0;
    while (
      suffix < maxPrefix - prefix
      && same(a.tokens.length - 1 - suffix, b.tokens.length - 1 - suffix)
    ) suffix += 1;

    // Nothing in common: a full rewrite. Send the working copy as-is.
    if (prefix === 0 && suffix === 0) return edited;

    let out = '';
    for (let i = 0; i < prefix; i += 1) out += a.gaps[i] + a.tokens[i];
    const bMiddleEnd = b.tokens.length - suffix;
    const aSuffixStart = a.tokens.length - suffix;
    // At the two edges of the edit, a layout-neutral gap (next to a structural
    // tag) keeps the original whitespace; an inline gap follows the edit.
    const edgeGap = (j, i) => {
      const neutral = isStructuralToken(b.tokens[j]) || isStructuralToken(b.tokens[j - 1]);
      return neutral && i <= a.tokens.length ? (a.gaps[i] ?? b.gaps[j]) : b.gaps[j];
    };
    for (let j = prefix; j < bMiddleEnd; j += 1) {
      out += (j === prefix ? edgeGap(j, prefix) : b.gaps[j]) + b.tokens[j];
    }
    for (let i = aSuffixStart; i < a.tokens.length; i += 1) {
      const isFirstSuffix = i === aSuffixStart;
      const touchedEdit = isFirstSuffix && (bMiddleEnd > prefix || aSuffixStart > prefix);
      out += (touchedEdit ? edgeGap(bMiddleEnd, i) : a.gaps[i]) + a.tokens[i];
    }
    const untouchedEnd = suffix > 0 || (prefix === a.tokens.length && prefix === b.tokens.length);
    out += untouchedEnd ? a.tail : b.tail;
    return out;
  }

  function htmlEquivalentForSync(left, right) {
    const a = String(left ?? '');
    const b = String(right ?? '');
    if (a === b) return true;
    // RetKit edits a beautified working copy while Froala/React can persist the
    // same email with different structural whitespace. Re-beautify both sides
    // with the same deterministic formatter before deciding that MoEngage
    // reverted content. Inline text and opaque style/script/pre blocks are kept.
    return beautifyEmailHtml(a).replace(/\r\n?/g, '\n').trim() === beautifyEmailHtml(b).replace(/\r\n?/g, '\n').trim();
  }

  // Is there anything in <body>? (tags with content, images, text, MoEngage
  // blocks). A document that is only <head><style> is an empty email.
  function htmlBodyHasContent(html) {
    const source = String(html ?? '');
    const match = source.match(/<body\b[^>]*>([\s\S]*?)(?:<\/body>|$)/i);
    const body = match ? match[1] : (/<html\b/i.test(source) ? '' : source);
    const stripped = body.replace(/<!--[\s\S]*?-->/g, '').replace(/<(?:script|style)\b[\s\S]*?<\/(?:script|style)>/gi, '');
    if (/<(?:img|table|a|p|div|td|span|center|h[1-6])\b/i.test(stripped)) return true;
    return /\S/.test(stripped.replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' '));
  }

  function shouldBlockEmptyNativeCommit({ localHtml = '', nativeHtml = '', previewHtml = '' } = {}) {
    const local = String(localHtml ?? '').trim();
    const native = String(nativeHtml ?? '').trim();
    if (!local) return Boolean(native) || htmlBodyHasContent(previewHtml);
    // An email whose body is empty must never overwrite one that has content —
    // also when MoEngage's code view itself came up empty but its preview
    // still shows the email (seen on pt_PT: <body></body> in code, full preview).
    return !htmlBodyHasContent(local) && (htmlBodyHasContent(native) || htmlBodyHasContent(previewHtml));
  }

  // Видимый текст письма — словами, без тегов и стилей.
  function emailTextWords(html) {
    const source = String(html ?? '');
    const match = source.match(/<body\b[^>]*>([\s\S]*?)(?:<\/body>|$)/i);
    const body = (match ? match[1] : source)
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(?:script|style)\b[\s\S]*?<\/(?:script|style)>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&[a-z#0-9]+;/gi, ' ')
      .toLowerCase();
    return body.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 2);
  }

  // Доля общих слов (0…1). EN против AR — около 0, та же локаль после
  // правки или переформатирования MoEngage — около 1.
  function emailTextSimilarity(a, b) {
    const left = emailTextWords(a);
    const right = emailTextWords(b);
    if (!left.length && !right.length) return 1;
    if (!left.length || !right.length) return 0;
    const counts = new Map();
    for (const word of left) counts.set(word, (counts.get(word) || 0) + 1);
    let common = 0;
    for (const word of right) {
      const n = counts.get(word) || 0;
      if (n > 0) { common += 1; counts.set(word, n - 1); }
    }
    return common / Math.max(left.length, right.length);
  }

  /**
   * Можно ли писать правку RetKit в редактор MoEngage прямо сейчас.
   *
   * RetKit держит текст той локали, к которой привязан (boundLocale). Если
   * MoEngage за это время переключился на другую вкладку (клик по вкладке,
   * поиск по локалям, перерисовка React), запись положила бы, например, EN в
   * AR — ровно так арабская локаль оказалась английской. Пишем только поверх
   * того, что видели в этой локали: редактор MoEngage не менялся, или менялся,
   * но это всё ещё та же вкладка и тот же текст.
   *
   * @returns '' — писать можно; иначе причина отказа.
   */
  function nativeSwitchedUnderUs({ knownHtml = '', nativeHtml = '', sameAsKnown = false, boundLocale = '', tabLocale = '' } = {}) {
    if (!knownHtml || sameAsKnown) return '';
    const bound = String(boundLocale || '').toUpperCase();
    const tab = String(tabLocale || '').toUpperCase();
    const lang = (value) => (['DEFAULT'].includes(value) ? 'EN' : value.split('_')[0]);
    const sameLocale = bound === tab
      || (lang(bound) === lang(tab) && (!bound.includes('_') || !tab.includes('_')))
      || (lang(bound) === 'EN' && lang(tab) === 'EN' && (bound === 'DEFAULT' || tab === 'DEFAULT'));
    if (bound && tab && !sameLocale) {
      return `MoEngage is on ${tab}, RetKit holds ${bound}`;
    }
    const similarity = emailTextSimilarity(knownHtml, nativeHtml);
    if (similarity < 0.5) {
      return `MoEngage now shows a different email (${Math.round(similarity * 100)}% same text) — another locale?`;
    }
    return '';
  }

  function shouldSkipNativeCommit({ localHtml = '', nativeHtml = '' } = {}) {
    // Dirty only means the overlay changed since the last bookkeeping update.
    // Cmd/Ctrl+Z can restore the exact native content while dirty stays true.
    // Never wake Froala/React for a semantic no-op: unnecessary commits are a
    // major source of controlled-editor reverts in MoEngage.
    return htmlEquivalentForSync(localHtml, nativeHtml);
  }

  function findAllLiteral(source, query) {
    const input = String(source || '');
    const needle = String(query || '');
    if (!needle) return [];
    const result = [];
    let offset = 0;
    while (offset <= input.length) {
      const index = input.indexOf(needle, offset);
      if (index === -1) break;
      result.push(index);
      offset = index + Math.max(1, needle.length);
    }
    return result;
  }

  function replaceAllLiteral(source, query, replacement) {
    const input = String(source || '');
    const needle = String(query || '');
    if (!needle) return { value: input, count: 0 };
    const count = findAllLiteral(input, needle).length;
    return { value: input.split(needle).join(String(replacement ?? '')), count };
  }

  function buildLocaleReplacePlan(htmlByLocale, query, replacement, locales = []) {
    const sourceMap = htmlByLocale && typeof htmlByLocale === 'object' ? htmlByLocale : {};
    const wanted = Array.isArray(locales) && locales.length ? locales : Object.keys(sourceMap);
    const seen = new Set();
    const plan = [];
    for (const rawLocale of wanted) {
      const locale = String(rawLocale || '').trim().toUpperCase();
      if (!locale || seen.has(locale)) continue;
      seen.add(locale);
      const before = String(sourceMap[rawLocale] ?? sourceMap[locale] ?? '');
      const result = replaceAllLiteral(before, query, replacement);
      plan.push({ locale, count: result.count, changed: result.count > 0, before, after: result.value });
    }
    return plan;
  }

  function summarizeLocaleReplacePlan(plan = []) {
    const items = Array.isArray(plan) ? plan : [];
    const changed = items.filter((item) => Number(item?.count || 0) > 0);
    return {
      localeCount: items.length,
      matchedLocales: changed.length,
      totalMatches: changed.reduce((sum, item) => sum + Number(item.count || 0), 0),
      changedLocales: changed.map((item) => String(item.locale || '')),
    };
  }



  function validateEmailHtml(source) {
    const input = String(source || '');
    if (!input) return [];
    const issues = [];
    const lineFor = (index) => input.slice(0, Math.max(0, index)).split('\n').length;
    const add = (severity, code, message, index) => issues.push({ severity, code, message, index, line: lineFor(index) });

    // Mask regions that may contain tag-looking text while preserving string
    // offsets so issue indices still point to the original HTML.
    const chars = [...input];
    const maskRange = (start, end) => {
      for (let i = start; i < end; i += 1) if (chars[i] !== '\n') chars[i] = ' ';
    };
    const protectedRe = /<!--\[if[\s\S]*?<!\[endif\]-->|<!--[\s\S]*?-->|<(style|script|pre|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
    let protectedMatch;
    while ((protectedMatch = protectedRe.exec(input))) maskRange(protectedMatch.index, protectedRe.lastIndex);
    const scan = chars.join('');

    // Catch lexically incomplete tags before the structural tag regex runs.
    // Browsers auto-repair these aggressively, which used to hide typos such
    // as `<td` or `<img src="...>` from RetKit's validator.
    for (let start = 0; start < scan.length; start += 1) {
      if (scan[start] !== '<' || !/^<\/?\s*[a-zA-Z][\w:-]*/.test(scan.slice(start))) continue;
      let quote = '';
      let ended = false;
      for (let cursor = start + 1; cursor < scan.length; cursor += 1) {
        const char = scan[cursor];
        if (quote) {
          if (char === quote) quote = '';
          continue;
        }
        if (char === '"' || char === "'") {
          quote = char;
          continue;
        }
        if (char === '>') {
          ended = true;
          start = cursor;
          break;
        }
        if (char === '<') break;
      }
      if (!ended) {
        if (quote) add('error', 'unclosed-attribute-quote', 'Unclosed quote in HTML attribute', start);
        else add('error', 'incomplete-tag', 'Incomplete HTML tag (missing >)', start);
        break;
      }
    }

    const stack = [];
    const tagRe = /<\/?\s*([a-zA-Z][\w:-]*)\b[^>]*>/g;
    let match;
    while ((match = tagRe.exec(scan))) {
      const raw = input.slice(match.index, match.index + match[0].length);
      const tag = match[1].toLowerCase();
      const closing = /^<\//.test(raw);
      const selfClosing = /\/\s*>$/.test(raw) || VOID_TAGS.has(tag);

      if (!closing) {
        if (tag === 'a') {
          if (stack.some((entry) => entry.tag === 'a')) add('error', 'nested-anchor', 'Nested <a> tag', match.index);
          const hrefMatch = raw.match(/\bhref\s*=\s*(["'])(.*?)\1/i);
          if (!hrefMatch || !hrefMatch[2].trim() || hrefMatch[2].trim() === '#') {
            add('warning', 'href-placeholder', '<a> has an empty or placeholder href', match.index);
          }
        }
        if (tag === 'img') {
          const srcMatch = raw.match(/\bsrc\s*=\s*(["'])(.*?)\1/i);
          const altMatch = raw.match(/\balt\s*=\s*(["'])(.*?)\1/i);
          if (!srcMatch || !srcMatch[2].trim()) add('warning', 'img-src', '<img> is missing src', match.index);
          if (!altMatch) add('warning', 'img-alt', '<img> is missing alt', match.index);
        }
        if (!selfClosing) stack.push({ tag, index: match.index });
        continue;
      }

      const matchIndex = stack.map((entry) => entry.tag).lastIndexOf(tag);
      if (matchIndex === -1) {
        add('error', 'unexpected-close', `Unexpected </${tag}>`, match.index);
        continue;
      }
      for (let i = stack.length - 1; i > matchIndex; i -= 1) {
        const dangling = stack[i];
        add('error', 'unclosed-tag', `Unclosed <${dangling.tag}>`, dangling.index);
      }
      stack.splice(matchIndex);
    }

    for (let i = stack.length - 1; i >= 0; i -= 1) {
      const dangling = stack[i];
      add('error', 'unclosed-tag', `Unclosed <${dangling.tag}>`, dangling.index);
    }

    return issues.sort((a, b) => a.index - b.index || (a.severity === 'error' ? -1 : 1));
  }

  function hasBlockingPreviewSyntaxIssue(source) {
    return validateEmailHtml(source).some((issue) => issue.code === 'incomplete-tag' || issue.code === 'unclosed-attribute-quote');
  }

  function findFoldRangeForLine(source, lineStart, lineEnd) {
    const input = String(source || '');
    const start = Math.max(0, Number(lineStart) || 0);
    const end = Math.max(start, Number(lineEnd) || start);
    const line = input.slice(start, end);
    const re = /<([a-zA-Z][\w:-]*)\b[^>]*>/g;
    let match;
    while ((match = re.exec(line))) {
      const token = match[0];
      const tag = match[1].toLowerCase();
      if (VOID_TAGS.has(tag) || /\/\s*>$/.test(token)) continue;
      const openingStart = start + match.index;
      const range = findElementRange(input, openingStart, tag);
      if (!range) continue;
      const openingEnd = input.indexOf('>', openingStart);
      const closingStart = input.lastIndexOf(`</${tag}`, range.end);
      if (openingEnd === -1 || closingStart === -1 || closingStart <= end) continue;
      return {
        tag,
        openStart: openingStart,
        openEnd: openingEnd + 1,
        closeStart: closingStart,
        closeEnd: range.end,
      };
    }
    return null;
  }


  function refreshEditorLayout(editor) {
    if (!editor) return false;
    try { editor.refresh?.(); } catch {}
    try {
      const from = editor.getCursor?.('from');
      const to = editor.getCursor?.('to');
      if (from && to) editor.scrollIntoView?.({ from, to }, 160);
    } catch {}
    return true;
  }

  function isAllowedHost(hostname) {
    return hostname === 'dashboard-02.moengage.com';
  }

  function launcherLifecycleAction(state = {}) {
    if (state.hasNative && !state.hasLauncher) return 'show';
    if (!state.hasNative && state.hasLauncher) return 'remove';
    if (!state.hasNative && state.hasWorkspace && state.routeChanged) return 'close-workspace';
    return 'keep';
  }

  function nextEditRevision(current) {
    const value = Number(current);
    return (Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0) + 1;
  }

  // Сколько длилась последняя запись в MoEngage. На больших письмах (80+ КБ)
  // одна запись через Froala занимает 2–3 с и подвешивает страницу; если
  // писать после каждой паузы в 1,4 с, человек печатает сквозь подвисания.
  let lastNativeSyncMs = 0;
  function idleSyncDelay(lastSyncMs = lastNativeSyncMs) {
    const last = Number(lastSyncMs) || 0;
    if (last <= 1000) return 1400;
    return Math.min(4000, Math.round(1400 + last * 0.8));
  }

  function shouldApplyNativeResult(state = {}) {
    return Number(state.startedRevision) === Number(state.currentRevision);
  }

  function shouldPullNativeIntoOverlay(state = {}) {
    if (state.focused || state.applying || state.composing || state.dirty || state.multiLocaleBusy) return false;
    return true;
  }

  function previewReadinessAction(state = {}) {
    if (!state.native) return { open: false, mode: 'missing-editor' };
    if (!state.rendered) return { open: true, mode: 'local-fallback' };
    return { open: true, mode: 'native-preview' };
  }

  function shouldTreatNativeMismatchAsLateRevert(state = {}) {
    if (state.sameContent) return false;
    if (Number(state.lastAppliedRevision) !== Number(state.currentRevision)) return false;
    const appliedAt = Number(state.lastAppliedAt) || 0;
    const now = Number(state.now) || 0;
    const graceMs = Math.max(0, Number(state.graceMs) || 5000);
    return appliedAt > 0 && now >= appliedAt && (now - appliedAt) <= graceMs;
  }

  let runtimeState = null;

  const core = {
    findSourceIndex,
    findOccurrenceIndex,
    findTextOccurrenceRange,
    findElementRange,
    findTextNodeRangeInElement,
    findElementContentRange,
    findEnclosingElementContentRangeAtIndex,
    findRangeFromDescriptor,
    writeNativeEditorValue,
    shouldAcceptRenderedPreview,
    getPreviewDocumentHeight,
    beautifyEmailHtml,
    htmlEquivalentForSync,
    preserveSourceWhitespace,
    tokenizeHtmlForWhitespace,
    shouldSkipNativeCommit,
    shouldBlockEmptyNativeCommit,
    findAllLiteral,
    replaceAllLiteral,
    buildLocaleReplacePlan,
    summarizeLocaleReplacePlan,
    validateEmailHtml,
    hasBlockingPreviewSyntaxIssue,
    findFoldRangeForLine,
    refreshEditorLayout,
    isAllowedHost,
    launcherLifecycleAction,
    nextEditRevision,
    idleSyncDelay,
    shouldApplyNativeResult,
    shouldPullNativeIntoOverlay,
    previewReadinessAction,
    shouldTreatNativeMismatchAsLateRevert,
    rebindNativeEditorFromMoEngage,
    flushBeforeLocaleSwitch: (options) => flushBeforeLocaleSwitch(options),
    applyLocaleLintMarks: () => applyLocaleLintMarks(),
    commitNativeHtml: (html, options = {}) => commitThroughFroala(String(html ?? ''), options),
    openWorkspace: () => openWorkspace(),
    isWorkspaceOpen: () => Boolean(document.getElementById(IDS.workspace)),
    isMultiLocaleBusy: () => Boolean(runtimeState?.multiLocaleBusy),
    // Doctor: только чтение, ничего не кликает и не пишет.
    doctorProbe: () => {
      try {
        return {
          workspaceOpen: Boolean(document.getElementById(IDS.workspace)),
          nativeEditor: Boolean(getNativeEditor()),
          nativeLength: String(getNativeEditor()?.getValue?.() || '').length,
          codeViewButton: Boolean(getCodeViewButton()),
          renderedLength: String(getRenderedPreviewHtml() || '').length,
          boundLocale: String(STATE.boundLocale || ''),
          dirty: Boolean(STATE.dirty),
          applying: Boolean(STATE.applying),
          nativeBodyEmpty: Boolean(STATE.nativeBodyEmpty),
          multiLocaleBusy: Boolean(STATE.multiLocaleBusy),
        };
      } catch (error) {
        return { error: String(error?.message || error) };
      }
    },
    // Мост ходит по локалям сам (отправитель на все локали) — на это время
    // ядро не пишет и не подтягивает HTML, как при замене по локалям.
    setMultiLocaleBusy: (value, message) => { try { setMultiLocaleBusy(value, message); } catch {} },
  };

  root.__RetKitMoEngageCore = core;
  // Установленная версия — для подсказки «вышла новая версия» (её показывает RetKit UCC Export).
  root.__RetKitMoEngageVersion = '0.13.19';

  if (typeof document === 'undefined' || !root.location || !isAllowedHost(root.location.hostname)) {
    return;
  }

  const IDS = {
    launcher: 'retkit-mo-launcher',
    workspace: 'retkit-mo-workspace',
    style: 'retkit-mo-style',
    sourceHost: 'retkit-mo-source-host',
    previewFrame: 'retkit-mo-preview-frame',
    findBar: 'retkit-mo-findbar',
    findInput: 'retkit-mo-find-input',
    replaceInput: 'retkit-mo-replace-input',
    multiLocaleModeToggle: 'retkit-mo-multilocale-mode',
    multiLocaleDetails: 'retkit-mo-multilocale-details',
    matchCount: 'retkit-mo-match-count',
    status: 'retkit-mo-status',
    split: 'retkit-mo-split',
    editorPane: 'retkit-mo-editor-pane',
    previewPane: 'retkit-mo-preview-pane',
    previewCanvas: 'retkit-mo-preview-canvas',
    validatorPopover: 'retkit-mo-validator-popover',
    validatorButton: 'retkit-mo-validator-button',
    validatorInline: 'retkit-mo-validator-inline',
    multiLocaleDrawer: 'retkit-mo-multilocale-drawer',
    multiLocaleLoading: 'retkit-mo-multilocale-loading',
    multiLocaleRows: 'retkit-mo-multilocale-rows',
    localeManagerRows: 'retkit-mo-locale-manager-rows',
    localeStrip: 'retkit-mo-locale-strip',
    localeLintButton: 'retkit-mo-locale-lint-button',
    localeLintPopover: 'retkit-mo-locale-lint-popover',
  };

  const STATE = {
    // Locale lint (src/shared/locale-lint.js): HTML of locales RetKit has seen, and the verdict.
    localeHtmlCache: {},
    localeLint: null,
    localeLintKey: '',
    localeLintTimer: null,
    localeLintRetryTimer: null,
    localeLintCampaign: '',
    localeLintAutoKey: '',
    localeLintAutoTimer: null,
    wrap: localStorage.getItem('retkit-mo-wrap') !== 'false',
    previewMode: localStorage.getItem('retkit-mo-preview-mode') || 'desktop',
    splitPercent: Number(localStorage.getItem('retkit-mo-split') || 50),
    syncPaused: false,
    syncingToNative: false,
    syncingFromNative: false,
    previewHtml: '',
    previewElement: null,
    previewTimer: null,
    previewPendingHtml: '',
    previewLastValidHtml: '',
    awaitingRenderedUpdate: false,
    renderedBeforeEdit: '',
    localPreviewUntil: 0,
    nativeChangeHandler: null,
    launcherTimer: null,
    launcherRoute: '',
    pollTimer: null,
    syncTimer: null,
    foldTimer: null,
    validatorTimer: null,
    validatorIssues: [],
    validatorMarks: [],
    multiLocaleAutoScanTimer: null,
    multiLocaleRescanPending: false,
    layoutRefreshTimer: null,
    overlayEditor: null,
    nativeEditor: null,
    dirty: false,
    applying: false,
    pendingApply: false,
    editRevision: 0,
    lastAppliedRevision: 0,
    lastAppliedAt: 0,
    composing: false,
    overlayFocused: false,
    searchMarks: [],
    foldMarks: new Map(),
    multiLocalePlan: [],
    multiLocaleDetailsLocale: '',
    // Per-locale replacement overrides for the current query: { LOCALE: value }.
    multiLocaleOverrides: {},
    multiLocaleOverridesQuery: '',
    multiLocaleBusy: false,
    multiLocaleCancelRequested: false,
    multiLocaleScanError: '',
  };
  runtimeState = STATE;

  function diagBreadcrumb(type, meta = {}) {
    try { root.__RetKitDiagnostics?.breadcrumb?.(type, meta); } catch {}
  }

  function diagIncident(type, message, meta = {}) {
    try { root.__RetKitDiagnostics?.incident?.(type, message, meta); } catch {}
  }

  function getNativeEditor() {
    const workspace = document.getElementById(IDS.workspace);
    const froala = document.querySelector('.fr-box');
    if (!froala) return null;
    for (const node of froala.querySelectorAll('.CodeMirror')) {
      if (workspace?.contains(node)) continue;
      if (node?.CodeMirror) return node.CodeMirror;
    }
    return null;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function getFroalaBox() {
    return document.querySelector('.fr-box');
  }

  function getCodeViewButton() {
    return getFroalaBox()?.querySelector('[data-cmd="html"]') || null;
  }

  function isCodeViewActive(button = getCodeViewButton()) {
    if (!button) return false;
    return button.getAttribute('aria-pressed') === 'true' || button.classList.contains('fr-active');
  }

  function dispatchEditorInput(target) {
    if (!target?.dispatchEvent) return;
    try {
      target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: null }));
    } catch {
      target.dispatchEvent(new Event('input', { bubbles: true }));
    }
    try { target.dispatchEvent(new Event('change', { bubbles: true })); } catch {}
    try { target.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Unidentified' })); } catch {}
  }

  function getFroalaVisualTarget() {
    const box = getFroalaBox();
    if (!box) return null;
    const iframe = box.querySelector('iframe.fr-iframe');
    try {
      if (iframe?.contentDocument?.body) return iframe.contentDocument.body;
    } catch {}
    return box.querySelector('.fr-element') || box.querySelector('.fr-wrapper');
  }

  // A write into MoEngage goes through Froala and has to focus MoEngage's own
  // editor for a moment. Before 0.8.8 that silently took the focus (and the
  // visible selection) away from RetKit: keys typed during the ~2 s write went
  // into MoEngage's hidden editor and were then overwritten — "the selection
  // jumped and something got deleted somewhere". Now: while a write runs, real
  // keystrokes outside RetKit are stopped and the focus goes back to RetKit;
  // afterwards RetKit's focus and selection are restored as they were.
  async function commitThroughFroala(next, options = {}) {
    const overlay = STATE.overlayEditor;
    const workspace = document.getElementById(IDS.workspace);
    const hadFocus = Boolean(STATE.overlayFocused);
    const view = hadFocus ? captureEditorViewState() : null;
    const revisionBefore = STATE.editRevision;
    const docs = new Set([document]);
    try { const doc = getFroalaVisualTarget()?.ownerDocument; if (doc) docs.add(doc); } catch {}
    const guard = (event) => {
      if (!event.isTrusted || !workspace?.isConnected) return;
      if (event.target && workspace.contains(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      STATE.keysBlockedDuringWrite = (STATE.keysBlockedDuringWrite || 0) + 1;
      setTimeout(() => overlay?.focus?.(), 0);
      status('Saving to MoEngage… type again in 1–2 s — RetKit keeps your keys out of MoEngage', 'neutral');
    };
    const kinds = ['keydown', 'keypress', 'beforeinput', 'paste', 'cut', 'drop'];
    for (const doc of docs) for (const kind of kinds) { try { doc.addEventListener(kind, guard, true); } catch {} }
    STATE.keysBlockedDuringWrite = 0;
    try {
      return await commitThroughFroalaRaw(next, options);
    } finally {
      for (const doc of docs) for (const kind of kinds) { try { doc.removeEventListener(kind, guard, true); } catch {} }
      if (STATE.keysBlockedDuringWrite) diagBreadcrumb('sync.keys-kept-out', { count: STATE.keysBlockedDuringWrite });
      if (hadFocus && overlay && STATE.overlayEditor === overlay) {
        overlay.focus?.();
        // Put the selection back only if nothing was typed meanwhile.
        if (STATE.editRevision === revisionBefore) restoreEditorViewState(view);
      }
    }
  }

  async function commitThroughFroalaRaw(next, options = {}) {
    const fast = options.fast === true;
    let native = getNativeEditor() || STATE.nativeEditor;
    const button = getCodeViewButton();
    if (!native || !button) return { ok: false, reason: 'Froala Code View button not found' };

    // We intentionally use the same path a human edit takes: update CodeMirror,
    // wake its textarea, leave Code View, fire a visual-editor input, then return.
    // Keep the author's original formatting outside the edited region so
    // MoEngage never receives a re-indented copy of the whole email.
    const nativeBefore = native.getValue?.() || '';
    if (shouldBlockEmptyNativeCommit({ localHtml: next, nativeHtml: nativeBefore, previewHtml: getRenderedPreviewHtml() })) {
      return { ok: false, reason: 'Refused: the new HTML has an empty <body> and would erase the email' };
    }
    // First write for this campaign+locale: keep the untouched version so the
    // user can return to it (see src/backup/original-snapshots.js).
    try { root.__RetKitOriginals?.captureBeforeCommit?.(nativeBefore, { locale: options.locale || STATE.boundLocale || undefined }); } catch {}
    const exactOriginal = root.__RetKitOriginals?.takeExactRestore?.(next, htmlEquivalentForSync);
    next = exactOriginal ?? preserveSourceWhitespace(nativeBefore, next);
    native.focus?.();
    writeNativeEditorValue(native, next);
    native.save?.();
    native.refresh?.();
    dispatchEditorInput(native.getInputField?.() || document.querySelector('.CodeMirror textarea'));

    try {
      if (isCodeViewActive(button)) {
        button.click();
        await sleep(fast ? 120 : 260);
      }

      const visualTarget = getFroalaVisualTarget();
      if (visualTarget) {
        visualTarget.focus?.();
        dispatchEditorInput(visualTarget);
        await sleep(fast ? 50 : 90);
        visualTarget.blur?.();
      }
      dispatchEditorInput(getFroalaBox());
      await sleep(fast ? 80 : 160);

      if (!isCodeViewActive(button)) {
        button.click();
        await sleep(fast ? 180 : 360);
      }
    } catch (error) {
      return { ok: false, reason: error?.message || String(error) };
    }

    native = getNativeEditor() || native;
    STATE.nativeEditor = native;
    native.refresh?.();
    dispatchEditorInput(native.getInputField?.() || document.querySelector('.CodeMirror textarea'));

    // A controlled React editor may briefly accept the HTML and then restore its
    // previous state. Verify after the render cycle instead of immediately.
    await sleep(fast ? 260 : 700);
    const keptOnce = htmlEquivalentForSync((getNativeEditor() || native).getValue?.(), next);
    if (fast) return { ok: Boolean(keptOnce), tentative: true, reason: keptOnce ? '' : 'MoEngage did not keep the native HTML' };
    await sleep(500);
    let nativeAfter = (getNativeEditor() || native).getValue?.() || '';
    const keptTwice = htmlEquivalentForSync(nativeAfter, next);
    let ok = Boolean(keptOnce && keptTwice);
    // On large emails MoEngage can show the old HTML for a few seconds and
    // then settle on the new one (logs: "rejected", then "already in sync"
    // a second later). Give it time before calling it a rejection.
    for (let waited = 0; !ok && waited < 3000; waited += 300) {
      await sleep(300);
      const a = (getNativeEditor() || native).getValue?.() || '';
      if (!htmlEquivalentForSync(a, next)) { nativeAfter = a; continue; }
      await sleep(300);
      nativeAfter = (getNativeEditor() || native).getValue?.() || '';
      ok = htmlEquivalentForSync(nativeAfter, next);
      if (ok) diagBreadcrumb('sync.settled-late', { waitedMs: 1200 + waited + 600 });
    }
    if (ok) return { ok, reason: '' };
    // What did MoEngage actually keep? "reverted" = back to the old HTML,
    // "changed" = it kept something else (its own rewrite or another locale).
    const outcome = htmlEquivalentForSync(nativeAfter, nativeBefore) ? 'reverted' : 'changed';
    return {
      ok,
      outcome,
      diff: describeHtmlDifference(next, nativeAfter),
      nativeLength: nativeAfter.length,
      reason: outcome === 'reverted'
        ? 'MoEngage reverted the HTML after Froala accepted it'
        : 'MoEngage kept a different HTML than RetKit wrote',
    };
  }

  // First place where two HTML strings differ, with a short context on each
  // side — enough to see what MoEngage rewrote, without logging the email.
  function describeHtmlDifference(expected, actual, radius = 60) {
    const a = String(expected ?? '');
    const b = String(actual ?? '');
    let start = 0;
    const max = Math.min(a.length, b.length);
    while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start += 1;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) { endA -= 1; endB -= 1; }
    const clip = (text) => text.length > radius * 2 ? `${text.slice(0, radius)}…${text.slice(-radius)}` : text;
    return {
      at: start,
      lengthDelta: b.length - a.length,
      context: a.slice(Math.max(0, start - radius), start),
      expected: clip(a.slice(start, endA)),
      actual: clip(b.slice(start, endB)),
    };
  }

  function getSourcePreviewFrame() {
    return document.querySelector('#sidePreview');
  }

  function getRenderedPreviewHtml() {
    return getSourcePreviewFrame()?.getAttribute('srcdoc') || '';
  }

  function status(message, tone = 'neutral') {
    const el = document.getElementById(IDS.status);
    if (!el) return;
    el.textContent = message;
    el.dataset.tone = tone;
  }

  function injectStyle() {
    if (document.getElementById(IDS.style)) return;
    const style = document.createElement('style');
    style.id = IDS.style;
    style.textContent = `
      #${IDS.launcher} {
        position: fixed; left: 18px; bottom: 80px; width: 48px; height: 48px;
        border: 0; border-radius: 14px; z-index: 2147483000; cursor: pointer;
        background: linear-gradient(145deg,#5682ff,#315be9); color:#fff; font:700 14px/1 Arial,sans-serif;
        box-shadow:0 10px 28px rgba(32,70,190,.35); transition:.16s ease;
      }
      #${IDS.launcher}:hover { transform: translateY(-2px); box-shadow:0 13px 32px rgba(32,70,190,.42); }
      #${IDS.workspace} {
        position: fixed; inset: 0; z-index: 2147483640; background:#0d1118; color:#e7edf6;
        display:flex; flex-direction:column; font-family: Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      #${IDS.workspace} * { box-sizing:border-box; }
      .rk-topbar { height:52px; flex:0 0 52px; display:flex; align-items:center; gap:8px; padding:0 12px;
        background:#111823; border-bottom:1px solid #263140; }
      .rk-brand { display:flex; align-items:center; gap:8px; margin-right:8px; font-weight:750; }
      .rk-mark { width:27px; height:27px; display:grid; place-items:center; border-radius:8px; background:#3768ff; font-size:12px; }
      .rk-btn { border:1px solid #334155; background:#172130; color:#dce6f4; border-radius:8px; padding:6px 10px;
        font:600 12px/1.2 inherit; cursor:pointer; }
      .rk-btn:hover { background:#1e2b3d; }
      .rk-btn.rk-active { background:#284fbe; border-color:#4c75e7; color:#fff; }
      .rk-spacer { flex:1; }
      #${IDS.status} { font-size:12px; color:#93a4b8; max-width:360px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
      #${IDS.status}[data-tone="ok"] { color:#72d6a0; }
      #${IDS.status}[data-tone="warn"] { color:#f4be63; }
      #${IDS.status}[data-tone="error"] { color:#ff7e86; }
      #${IDS.findBar} { display:none; min-height:42px; flex:0 0 auto; align-items:center; gap:6px; padding:6px 8px;
        background:#101721; border-bottom:1px solid #263140; }
      #${IDS.findBar}.rk-open { display:flex; }
      .rk-find-input { min-width:110px; flex:1; height:29px; border-radius:7px; border:1px solid #334155; background:#0b111a; color:#e9eef7;
        outline:none; padding:0 8px; font:12px inherit; }
      .rk-find-input:focus { border-color:#5f83ff; box-shadow:0 0 0 2px rgba(72,111,255,.14); }
      .rk-find-mini { border:1px solid #334155; background:#172130; color:#dce6f4; border-radius:7px; height:29px; padding:0 8px;
        font:600 11px/1 inherit; cursor:pointer; }
      .rk-find-mini:hover { background:#1e2b3d; }
      #${IDS.matchCount} { min-width:48px; text-align:center; color:#8fa2b8; font-size:11px; }
      #${IDS.multiLocaleDrawer} { flex:0 0 auto; width:100%; max-height:min(310px,42vh); overflow:auto; box-sizing:border-box;
        background:#111823; border-bottom:1px solid #334155; padding:9px 10px; }
      #${IDS.multiLocaleLoading} { display:block; margin:8px 0 4px; color:#9fb0c5; }
      #${IDS.multiLocaleLoading} .rk-ml-loading-card { display:block; min-height:34px; padding:7px 9px 8px;
        border:1px solid #29384a; border-radius:9px; background:#0d151f; font:600 11px/1.25 inherit; }
      .rk-ml-progress-row { display:flex; align-items:center; gap:8px; min-width:0; }
      #${IDS.multiLocaleLoading} .rk-ml-spinner { width:11px; height:11px; flex:0 0 11px; border:1.5px solid #34455b; border-top-color:#7794e8; border-radius:50%; animation:rkMlSpin .9s linear infinite; }
      .rk-ml-progress-text { min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .rk-ml-progress-hint { margin-left:auto; color:#71839a; font-weight:500; white-space:nowrap; }
      .rk-ml-progress-track { height:3px; margin-top:7px; overflow:hidden; border-radius:999px; background:#1c2837; }
      .rk-ml-progress-bar { height:100%; width:0; border-radius:inherit; background:#4f7cff; transition:width .18s ease; }
      @keyframes rkMlSpin { to { transform:rotate(360deg); } }
      .rk-ml-head { display:flex; align-items:center; gap:8px; padding-bottom:8px; border-bottom:1px solid #263140; }
      .rk-ml-head strong { flex:1; font-size:13px; }
      .rk-ml-note { color:#8fa2b8; font-size:11px; line-height:1.45; padding:8px 2px; }
      .rk-ml-actions { display:flex; flex-wrap:wrap; gap:6px; margin:8px 0; align-items:center; }
      .rk-ml-actions [data-rk-multilocale-apply]:not(:disabled) { background:#2f6bff; color:#fff; border-color:#2f6bff; font-weight:600; }
      .rk-ml-result { display:grid; gap:3px; margin:6px 0 8px; padding:8px 10px; border:1px solid #2b3647; border-radius:8px; background:#0f1520; }
      .rk-ml-result-title { font-weight:600; }
      .rk-ml-result-title[data-state="ok"], .rk-ml-result-row[data-state="ok"] { color:#52d48a; }
      .rk-ml-result-title[data-state="error"], .rk-ml-result-row[data-state="error"] { color:#ff6b6b; }
      .rk-ml-result-row { font-size:12px; }
      .rk-ml-own { display:grid; grid-template-columns:auto 1fr; gap:8px; align-items:center; margin-bottom:4px; }
      .rk-ml-own .rk-find-input { min-width:0; }
      .rk-ml-mode { display:inline-flex; align-items:center; gap:4px; cursor:pointer; }
      #retkit-mo-multilocale-details { display:grid; gap:3px; margin-top:6px; }
      .rk-ml-hit { display:grid; grid-template-columns:auto 1fr; gap:8px; align-items:baseline; font-size:11.5px; }
      .rk-ml-kind { color:#8fa3bd; white-space:nowrap; }
      .rk-ml-hit code { color:#c9d6e6; white-space:pre-wrap; word-break:break-all; font:11px ui-monospace,Menlo,monospace; }
      .rk-ml-hit mark { background:#5a4a12; color:#ffe9a6; border-radius:2px; }
      #${IDS.multiLocaleRows} { display:flex; flex-wrap:wrap; gap:6px; align-items:center; padding:6px 0; }
      .rk-ml-row { display:inline-flex; gap:5px; align-items:center; min-height:30px; padding:4px 8px; border:1px solid #2b394b; border-radius:8px; background:#131d2a; font-size:12px; }
      .rk-ml-row[data-disabled="1"] { opacity:.46; }
      .rk-ml-row[data-state="ok"] { color:#91ddb0; }
      .rk-ml-row[data-state="error"] { color:#ff9097; }
      .rk-ml-row small { color:#7f91a7; }
      .rk-ml-section { margin-top:12px; padding-top:10px; border-top:1px solid #263140; }
      .rk-ml-section-title { display:flex; align-items:center; gap:8px; font-size:12px; font-weight:700; margin-bottom:6px; }
      .rk-ml-section-title span { flex:1; }
      .rk-ml-locale-chip { display:inline-flex; align-items:center; gap:4px; margin:3px; padding:4px 6px; border:1px solid #334155; border-radius:7px; background:#172130; font-size:11px; }
      .rk-ml-remove { border:0; background:transparent; color:#ff8d95; cursor:pointer; padding:0 2px; font-size:13px; }
      .rk-search-hit { background:rgba(255,203,79,.22); }
      .rk-search-hit-current { background:rgba(79,124,255,.42); }
      #${IDS.split} { flex:1; min-height:0; display:grid; grid-template-columns:minmax(280px,var(--rk-left,50%)) 6px minmax(320px,1fr); }
      #${IDS.editorPane} { min-width:0; min-height:0; display:flex; flex-direction:column; background:#0c1118; }
      #${IDS.previewPane} { min-width:0; min-height:0; display:flex; flex-direction:column; background:#151b24; }
      .rk-pane-head { height:37px; flex:0 0 37px; display:flex; align-items:center; gap:7px; padding:0 10px; border-bottom:1px solid #263140;
        background:#111822; color:#aebdce; font-size:12px; }
      .rk-pane-head strong { color:#e4ecf6; }
      .rk-pane-head .rk-pane-spacer { flex:1; }
      .rk-icon-btn { width:30px; height:28px; padding:0; display:grid; place-items:center; border:1px solid #334155;
        background:#172130; color:#cbd7e6; border-radius:7px; cursor:pointer; }
      .rk-icon-btn:hover { background:#1e2b3d; }
      .rk-icon-btn.rk-active { background:#284fbe; border-color:#4c75e7; color:#fff; }
      .rk-icon-btn svg { width:17px; height:17px; display:block; fill:none; stroke:currentColor; stroke-width:1.8; }
      .rk-grip { background:#202a37; cursor:col-resize; position:relative; }
      .rk-grip:hover { background:#4368d8; }
      #${IDS.sourceHost} { flex:1; min-height:0; position:relative; overflow:hidden; }
      #${IDS.sourceHost} .CodeMirror { height:100% !important; width:100%; background:#0b1017; color:#dce5ef; font-size:13px; line-height:1.52; }
      #${IDS.sourceHost} .CodeMirror-gutters { background:#0f1620; border-right:1px solid #263140; }
      #${IDS.sourceHost} .CodeMirror-linenumber { color:#536275; }
      #${IDS.sourceHost} .rk-foldgutter { width:16px; }
      #${IDS.sourceHost} .rk-fold-marker { color:#6f8197; cursor:pointer; font:11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; text-align:center; }
      #${IDS.sourceHost} .rk-fold-marker:hover { color:#9db1c9; }
      #${IDS.sourceHost} .CodeMirror-foldmarker { color:#8aa2c0; text-shadow:none; font-family:ui-monospace, SFMono-Regular, Menlo, monospace; }
      #${IDS.sourceHost} .CodeMirror-cursor { border-left-color:#fff; }
      #${IDS.sourceHost} .rk-html-error-mark { text-decoration:underline wavy #ff6f78 1.5px; text-decoration-skip-ink:none; background:rgba(255,74,87,.08); }
      #${IDS.sourceHost} .CodeMirror-selected { background:#214a91 !important; }
      #${IDS.sourceHost} .cm-tag { color:#ff6f91; }
      #${IDS.sourceHost} .cm-attribute { color:#eec66d; }
      #${IDS.sourceHost} .cm-string { color:#98d36f; }
      #${IDS.sourceHost} .cm-comment { color:#708195; }
      #${IDS.previewCanvas} { flex:1; min-height:0; overflow:auto; padding:18px; display:flex; justify-content:center; align-items:flex-start; background:#1a2029; }
      .rk-preview-shell { width:100%; align-self:flex-start; transition:width .18s ease; background:#fff; box-shadow:0 8px 30px rgba(0,0,0,.28); }
      .rk-preview-shell[data-mode="desktop"] { max-width:760px; }
      .rk-preview-shell[data-mode="mobile"] { width:390px; max-width:390px; }
      #${IDS.previewFrame} { display:block; width:100%; height:600px; border:0; background:#fff; overflow:hidden; }
      .rk-hidden { display:none !important; }
      .rk-kbd { color:#728398; font-size:11px; }
      .rk-popover { position:fixed; top:58px; right:110px; width:min(420px,calc(100vw - 24px)); max-height:70vh; overflow:auto;
        z-index:2147483646; background:#111823; border:1px solid #334155; border-radius:10px; box-shadow:0 18px 50px rgba(0,0,0,.4); padding:8px; }
      .rk-popover-head { display:flex; align-items:center; gap:8px; padding:4px 4px 8px; border-bottom:1px solid #263140; margin-bottom:4px; }
      .rk-popover-head strong { flex:1; font-size:13px; }
      .rk-issue-row { width:100%; text-align:left; border:0; border-bottom:1px solid #202b39; background:transparent; color:#dce6f4;
        padding:9px 8px; cursor:pointer; font:12px/1.35 inherit; display:flex; align-items:center; gap:8px; }
      .rk-issue-row:hover { background:#182334; }
      .rk-empty { color:#8293a8; padding:14px 8px; font-size:12px; }
      .rk-version { color:#71839a; font-size:11px; font-weight:600; }
      .rk-validator-ok { color:#72d6a0; }
      .rk-validator-warn { color:#f4be63; }
      .rk-issue-severity { width:8px; height:8px; border-radius:50%; flex:0 0 8px; }
      .rk-issue-severity[data-severity="error"] { background:#ff737d; }
      .rk-issue-severity[data-severity="warning"] { background:#f4be63; }
      .rk-issue-line { color:#7f91a7; margin-left:auto; white-space:nowrap; }
      .rk-v052-locale-tab[data-rk-lint="error"] { color:#ff8a92; }
      .rk-v052-locale-tab[data-rk-lint="error"]::before, .rk-v052-locale-tab[data-rk-lint="warn"]::before { content:""; position:absolute; top:4px; right:2px; width:6px; height:6px; border-radius:50%; background:#ff4d5a; }
      .rk-v052-locale-tab[data-rk-lint="warn"]::before { background:#f4be63; }
      #retkit-mo-locale-lint-button.rk-lint-error { color:#ff8a92; }
      #retkit-mo-locale-lint-button.rk-lint-warn { color:#f4be63; }
      #retkit-mo-locale-lint-button.rk-lint-ok { color:#72d6a0; }
      .rk-lint-ignore { color:#8293a8; font-size:11px; white-space:nowrap; padding:2px 6px; border:1px solid #2b3747; border-radius:6px; }
      .rk-lint-ignore:hover { color:#dce6f4; border-color:#4f7cff; }
      .rk-lint-auto { color:#9fb0c6; font-size:11px; display:flex; align-items:center; gap:3px; cursor:pointer; }
      .rk-lint-summary { color:#9fb0c6; font-size:11px; padding:6px 8px; border-bottom:1px solid #202b39; }
    `;
    document.head.appendChild(style);
  }

  function ensureLauncher() {
    if (document.getElementById(IDS.launcher)) return;
    if (!getNativeEditor()) return;
    injectStyle();
    const button = document.createElement('button');
    button.id = IDS.launcher;
    button.type = 'button';
    button.textContent = 'RK';
    button.title = 'Open RetKit workspace';
    button.addEventListener('click', openWorkspace);
    document.body.appendChild(button);
  }

  function currentRouteKey() {
    return `${String(root.location?.pathname || '')}${String(root.location?.search || '')}`;
  }

  function syncLauncherPresence() {
    if (document.hidden && !document.getElementById(IDS.workspace)) return;
    const route = currentRouteKey();
    const routeChanged = Boolean(STATE.launcherRoute && STATE.launcherRoute !== route);
    const hasNative = Boolean(getNativeEditor());
    const launcher = document.getElementById(IDS.launcher);
    const workspace = document.getElementById(IDS.workspace);
    const action = launcherLifecycleAction({ hasNative, hasLauncher: Boolean(launcher), hasWorkspace: Boolean(workspace), routeChanged });

    if (action === 'show') ensureLauncher();
    else if (action === 'remove') launcher?.remove();
    else if (action === 'close-workspace') {
      diagBreadcrumb('workspace.route-exit', { from: STATE.launcherRoute, to: route, dirty: STATE.dirty });
      if (STATE.dirty) diagIncident('route_exit_unsaved', 'Left the email page with an unsaved RetKit edit', { revision: STATE.editRevision });
      teardownWorkspace();
      document.getElementById(IDS.launcher)?.remove();
    }
    STATE.launcherRoute = route;
  }

  function makeButton(text, onClick, options = {}) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `rk-btn${options.active ? ' rk-active' : ''}`;
    button.textContent = text;
    if (options.title) button.title = options.title;
    button.addEventListener('click', onClick);
    return button;
  }

  function clearSearchMarks() {
    for (const mark of STATE.searchMarks || []) {
      try { mark.clear?.(); } catch {}
    }
    STATE.searchMarks = [];
  }

  function updateSearchHighlights(query, currentStart = -1) {
    const editor = STATE.overlayEditor;
    const count = document.getElementById(IDS.matchCount);
    clearSearchMarks();
    if (!editor || !query) {
      if (count) count.textContent = '0/0';
      return [];
    }
    const source = editor.getValue();
    const indices = findAllLiteral(source, query);
    const cap = Math.min(indices.length, 500);
    for (let i = 0; i < cap; i += 1) {
      const index = indices[i];
      const from = editor.posFromIndex(index);
      const to = editor.posFromIndex(index + query.length);
      const current = index === currentStart;
      try {
        STATE.searchMarks.push(editor.markText(from, to, { className: current ? 'rk-search-hit-current' : 'rk-search-hit' }));
      } catch {}
    }
    if (count) {
      const currentPos = currentStart === -1 ? 0 : Math.max(0, indices.indexOf(currentStart) + 1);
      count.textContent = `${currentPos}/${indices.length}`;
    }
    return indices;
  }

  function findNext(query, direction = 1) {
    const editor = STATE.overlayEditor;
    if (!editor || !query) return;
    const source = editor.getValue();
    const anchor = direction > 0
      ? editor.indexFromPos(editor.getCursor('to'))
      : editor.indexFromPos(editor.getCursor('from'));
    let index = direction > 0
      ? source.indexOf(query, anchor)
      : source.lastIndexOf(query, Math.max(0, anchor - 1));
    if (index === -1) index = direction > 0 ? source.indexOf(query) : source.lastIndexOf(query);
    if (index === -1) {
      updateSearchHighlights(query, -1);
      status(`Not found: ${query}`, 'warn');
      return;
    }
    const from = editor.posFromIndex(index);
    const to = editor.posFromIndex(index + query.length);
    editor.setSelection(from, to);
    editor.scrollIntoView({ from, to }, 180);
    editor.focus();
    updateSearchHighlights(query, index);
    status(`Found at ${from.line + 1}:${from.ch + 1}`, 'ok');
  }

  function closeFindBar() {
    document.getElementById(IDS.findBar)?.classList.remove('rk-open');
    document.getElementById(IDS.multiLocaleDrawer)?.remove();
    clearSearchMarks();
    STATE.overlayEditor?.focus();
  }

  function openFindBar() {
    const bar = document.getElementById(IDS.findBar);
    const find = document.getElementById(IDS.findInput);
    if (!bar || !find) return;
    bar.classList.add('rk-open');
    const selected = STATE.overlayEditor?.getSelection?.() || '';
    if (selected && selected.length < 200 && !/\n/.test(selected)) find.value = selected;
    find.focus();
    find.select();
    updateSearchHighlights(find.value, -1);
    resetMultiLocalePlanForQuery();
    renderMultiLocaleDrawer(true);
  }

  function replaceCurrent() {
    const editor = STATE.overlayEditor;
    const find = document.getElementById(IDS.findInput);
    const replace = document.getElementById(IDS.replaceInput);
    const query = find?.value || '';
    if (!editor || !query) return;
    const replacement = replace?.value || '';
    if (editor.getSelection() === query) {
      editor.replaceSelection(replacement, 'around', '+retkit-replace');
    }
    findNext(query, 1);
  }

  function replaceAllMatches() {
    const editor = STATE.overlayEditor;
    const find = document.getElementById(IDS.findInput);
    const replace = document.getElementById(IDS.replaceInput);
    const query = find?.value || '';
    if (!editor || !query) return;
    const result = smartReplace(editor.getValue(), query, replace?.value || '', 'text');
    if (!result.count) {
      status(`Not found: ${query}`, 'warn');
      return;
    }
    const cursor = editor.getCursor();
    editor.operation(() => editor.setValue(result.value));
    editor.setCursor(cursor);
    updateSearchHighlights(query, -1);
    status(`Replaced ${result.count} occurrence${result.count === 1 ? '' : 's'}`, 'ok');
    resetMultiLocalePlanForQuery();
    renderMultiLocalePlanRows();
  }

  function captureEditorViewState() {
    const editor = STATE.overlayEditor;
    if (!editor) return null;
    const scroll = typeof editor.getScrollInfo === 'function' ? editor.getScrollInfo() : {};
    let selections = [];
    if (typeof editor.listSelections === 'function') {
      selections = editor.listSelections().map((selection) => ({
        anchor: { line: Number(selection?.anchor?.line || 0), ch: Number(selection?.anchor?.ch || 0) },
        head: { line: Number(selection?.head?.line || 0), ch: Number(selection?.head?.ch || 0) },
      }));
    } else if (typeof editor.getCursor === 'function') {
      const from = editor.getCursor('from');
      const to = editor.getCursor('to');
      selections = [{ anchor: { line: from.line, ch: from.ch }, head: { line: to.line, ch: to.ch } }];
    }
    return {
      left: Number(scroll.left || 0),
      top: Number(scroll.top || 0),
      selections,
    };
  }

  function restoreEditorViewState(state) {
    if (!state) return;
    const editor = STATE.overlayEditor;
    if (!editor) return;
    const applySelection = () => {
      if (state.selections?.length && typeof editor.setSelections === 'function') editor.setSelections(state.selections);
      else if (state.selections?.[0] && typeof editor.setSelection === 'function') editor.setSelection(state.selections[0].anchor, state.selections[0].head);
    };
    if (typeof editor.operation === 'function') editor.operation(applySelection);
    else applySelection();
    if (typeof editor.scrollTo === 'function') editor.scrollTo(state.left || 0, state.top || 0);
  }

  async function restoreEditorViewStateAfterNativeWork(state) {
    if (!state) return;
    await new Promise((resolve) => root.setTimeout(resolve, 0));
    restoreEditorViewState(state);
  }

  function multiLocaleBridge() {
    return root.__RetKitMoEngageBridgeApi || null;
  }

  // Shared smart matcher (src/shared/replace-across.js): & == &amp;, and an
  // optional "same image file name" mode. Falls back to exact literal matching.
  function replaceCore() {
    return root.RetKitReplaceAcross || null;
  }

  function multiLocaleMode() {
    const toggle = document.getElementById(IDS.multiLocaleModeToggle);
    return toggle?.checked ? 'filename' : 'text';
  }

  function smartReplace(source, query, replacement, mode = 'text') {
    const ra = replaceCore();
    if (ra) return ra.replaceIn(source, query, replacement, { mode });
    return replaceAllLiteral(source, query, replacement);
  }

  function smartPlan(htmlByLocale, query, locales, mode = 'text') {
    const ra = replaceCore();
    const wanted = [...new Set((locales || []).map((l) => String(l || '').trim().toUpperCase()).filter(Boolean))];
    return wanted.map((locale) => {
      const html = String(htmlByLocale[locale] ?? '');
      if (ra) {
        const scan = ra.scan(html, query, { mode, maxHits: 6 });
        return { locale, count: scan.count, changed: scan.count > 0, hits: scan.hits };
      }
      const count = findAllLiteral(html, query).length;
      return { locale, count, changed: count > 0, hits: [] };
    });
  }

  function setMultiLocaleLoading(message = '') {
    const drawer = document.getElementById(IDS.multiLocaleDrawer);
    let loading = document.getElementById(IDS.multiLocaleLoading);
    if (!message) { loading?.remove(); return; }
    if (!drawer) return;
    if (!loading) {
      loading = document.createElement('div');
      loading.id = IDS.multiLocaleLoading;
      loading.innerHTML = '<div class="rk-ml-loading-card"><div class="rk-ml-progress-row"><span class="rk-ml-spinner" aria-hidden="true"></span><span class="rk-ml-progress-text" data-rk-ml-loading-text></span><span class="rk-ml-progress-hint">Please wait · keep this tab open</span></div><div class="rk-ml-progress-track"><div class="rk-ml-progress-bar" data-rk-ml-progress-bar></div></div></div>';
      drawer.insertBefore(loading, drawer.children[1] || null);
    }
    const text = loading.querySelector('[data-rk-ml-loading-text]');
    if (text) text.textContent = String(message);
    const match = String(message).match(/(\d+)\s*\/\s*(\d+)/);
    const progress = loading.querySelector('[data-rk-ml-progress-bar]');
    if (progress) {
      const current = Number(match?.[1] || 0);
      const total = Number(match?.[2] || 0);
      progress.style.width = total > 0 ? `${Math.max(0, Math.min(100, (current / total) * 100))}%` : '12%';
    }
  }

  function setMultiLocaleBusy(value, message = '') {
    STATE.multiLocaleBusy = Boolean(value);
    setMultiLocaleLoading(STATE.multiLocaleBusy ? (message || 'Working across locales…') : '');
    if (!STATE.multiLocaleBusy && (STATE.syncAfterMultiLocale || STATE.dirty)) {
      STATE.syncAfterMultiLocale = false;
      if (STATE.dirty && !STATE.composing) scheduleNativeSync(300);
    }
    const drawer = document.getElementById(IDS.multiLocaleDrawer);
    if (!drawer) return;
    for (const control of drawer.querySelectorAll('button,input')) control.disabled = STATE.multiLocaleBusy;
  }

  function requestMultiLocaleCancel() {
    if (!STATE.multiLocaleBusy) return;
    STATE.multiLocaleCancelRequested = true;
    status('Stopping after the current locale…', 'warn');
  }

  async function restoreMultiLocaleOrigin(origin) {
    const bridge = multiLocaleBridge();
    if (!bridge || !origin) return;
    try { await Promise.resolve(bridge.switchLocale?.(origin, { preferNative: true, rebind: true })); } catch {}
  }

  function knownMultiLocaleCodesFromUi() {
    const values = [];
    const strip = document.getElementById(IDS.localeStrip);
    if (strip?.dataset?.locales) values.push(...String(strip.dataset.locales).split(','));
    for (const tab of strip?.querySelectorAll?.('.rk-v052-locale-tab') || []) values.push(String(tab.textContent || ''));
    return [...new Set(values.map((value) => String(value || '').trim().toUpperCase()).filter(Boolean))];
  }

  function renderMultiLocalePlanRows() {
    const host = document.getElementById(IDS.multiLocaleRows);
    const drawer = document.getElementById(IDS.multiLocaleDrawer);
    if (!host || !drawer) return;
    host.replaceChildren();
    const apply = drawer.querySelector('[data-rk-multilocale-apply]');
    if (!STATE.multiLocalePlan.length) {
      document.getElementById(IDS.multiLocaleDetails)?.replaceChildren();
      if (STATE.multiLocaleResult) host.appendChild(renderMultiLocaleResult(STATE.multiLocaleResult));
      const empty = document.createElement('div');
      empty.className = 'rk-ml-note';
      if (STATE.multiLocaleBusy) {
        empty.textContent = 'Scanning locales…';
      } else if (STATE.multiLocaleScanError) {
        const message = document.createElement('span');
        message.textContent = `Locale scan failed: ${STATE.multiLocaleScanError} `;
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'rk-find-mini';
        retry.textContent = 'Retry';
        retry.addEventListener('click', () => {
          STATE.multiLocaleScanError = '';
          scheduleMultiLocaleAutoScan(0);
        });
        empty.append(message, retry);
      } else {
        empty.textContent = 'Typing searches only this locale. ';
        const searchAll = document.createElement('button');
        searchAll.type = 'button';
        searchAll.className = 'rk-find-mini';
        searchAll.dataset.rkMultilocaleSearch = '1';
        searchAll.textContent = 'Search all locales';
        searchAll.title = 'Opens every locale tab once to count matches. Runs only when you press it.';
        searchAll.addEventListener('click', () => requestMultiLocaleScan());
        empty.append(searchAll);
      }
      host.appendChild(empty);
      if (apply) { apply.disabled = true; apply.textContent = 'Replace across locales'; }
      return;
    }
    const selectable = STATE.multiLocalePlan.filter((item) => item.count > 0);
    const all = document.createElement('label');
    all.className = 'rk-ml-row';
    const allInput = document.createElement('input');
    allInput.type = 'checkbox';
    allInput.dataset.rkLocaleAll = '1';
    allInput.checked = selectable.length > 0;
    const allText = document.createElement('strong');
    const totalMatches = selectable.reduce((sum, item) => sum + Number(item.count || 0), 0);
    allText.textContent = `All · ${totalMatches}`;
    all.append(allInput, allText);
    host.appendChild(all);
    for (const item of STATE.multiLocalePlan) {
      const row = document.createElement('label');
      row.className = 'rk-ml-row';
      row.dataset.locale = item.locale;
      if (!item.count) row.dataset.disabled = '1';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.rkLocaleSelect = item.locale;
      checkbox.checked = item.count > 0;
      checkbox.disabled = item.count === 0;
      const locale = document.createElement('strong');
      locale.textContent = item.count ? `${localeLabel(item.locale)} · ${item.count}${Object.prototype.hasOwnProperty.call(STATE.multiLocaleOverrides || {}, item.locale) ? ' ✎' : ''}` : localeLabel(item.locale);
      row.title = item.count ? `${item.count} match${item.count === 1 ? '' : 'es'} · click the name to see where` : 'Not found';
      locale.addEventListener('click', (event) => {
        if (!item.count) return;
        event.preventDefault();
        renderMultiLocaleDetails(item.locale);
      });
      locale.style.cursor = item.count ? 'pointer' : '';
      row.append(checkbox, locale);
      host.appendChild(row);
    }
    const detailsLocale = STATE.multiLocalePlan.find((item) => item.locale === STATE.multiLocaleDetailsLocale && item.count)?.locale
      || STATE.multiLocalePlan.find((item) => item.count)?.locale;
    if (detailsLocale) renderMultiLocaleDetails(detailsLocale);
    else document.getElementById(IDS.multiLocaleDetails)?.replaceChildren();
    const refreshApply = () => {
      const selected = [...host.querySelectorAll('[data-rk-locale-select]:checked')];
      const enabled = [...host.querySelectorAll('[data-rk-locale-select]:not(:disabled)')];
      allInput.checked = enabled.length > 0 && selected.length === enabled.length;
      allInput.indeterminate = selected.length > 0 && selected.length < enabled.length;
      if (apply) {
        const selectedLocales = new Set(selected.map((input) => input.dataset.rkLocaleSelect));
        const selectedMatches = STATE.multiLocalePlan
          .filter((item) => selectedLocales.has(item.locale))
          .reduce((sum, item) => sum + Number(item.count || 0), 0);
        const topValue = String(document.getElementById(IDS.replaceInput)?.value || '');
        const shown = `“${topValue.length > 30 ? `${topValue.slice(0, 30)}…` : topValue}”`;
        apply.disabled = STATE.multiLocaleBusy || selected.length === 0 || selectedMatches === 0 || topValue === '';
        apply.textContent = !selected.length ? 'Replace across locales'
          : topValue === '' ? 'Write the new value in “Replace with…” first'
            : `Replace ${selectedMatches} match${selectedMatches === 1 ? '' : 'es'} in ${selected.length} locale${selected.length === 1 ? '' : 's'} with ${shown}`;
      }
    };
    allInput.addEventListener('change', () => {
      for (const input of host.querySelectorAll('[data-rk-locale-select]:not(:disabled)')) input.checked = allInput.checked;
      refreshApply();
    });
    for (const input of host.querySelectorAll('[data-rk-locale-select]')) input.addEventListener('change', refreshApply);
    refreshApply();
  }

  // After a bulk replace: what happened in each locale, until the next search.
  function renderMultiLocaleResult(result) {
    const box = document.createElement('div');
    box.className = 'rk-ml-result';
    const okCount = result.rows.filter((r) => r.ok).length;
    const title = document.createElement('div');
    title.className = 'rk-ml-result-title';
    title.dataset.state = okCount === result.rows.length ? 'ok' : 'error';
    title.textContent = okCount === result.rows.length
      ? `Done ✓ “${result.query}” → “${result.replacement}” in ${okCount}/${result.rows.length} locales, each read back from MoEngage`
      : `Done in ${okCount}/${result.rows.length} locales — check the red ones`;
    box.appendChild(title);
    for (const row of result.rows) {
      const line = document.createElement('div');
      line.className = 'rk-ml-result-row';
      line.dataset.state = row.ok ? 'ok' : 'error';
      line.textContent = row.ok ? `✓ ${localeLabel(row.locale)} · ${row.count} replaced` : `✗ ${localeLabel(row.locale)} · ${row.reason}`;
      box.appendChild(line);
    }
    const tip = document.createElement('div');
    tip.className = 'rk-ml-note';
    tip.textContent = 'To double-check: “Search all locales” for the OLD text must find 0.';
    box.appendChild(tip);
    return box;
  }

  function updateMultiLocaleRowState(locale, text, state = '') {
    const drawer = document.getElementById(IDS.multiLocaleDrawer);
    const label = drawer?.querySelector(`[data-rk-locale-state="${locale}"]`);
    const row = label?.closest('.rk-ml-row');
    if (label) label.textContent = text;
    if (row) row.dataset.state = state;
  }

  // One locale's HTML, read only after MoEngage really shows that locale.
  // If it looks identical to the locale read just before, look again after a
  // pause: identical locales are fine, a late swap is not.
  async function readLocaleForWalk(bridge, locale, previousHtml) {
    if (!bridge.readLocaleHtmlSettled) return { html: String(await Promise.resolve(bridge.readLocaleHtmlFast(locale)) || ''), confirmed: true };
    let read = await Promise.resolve(bridge.readLocaleHtmlSettled(locale));
    if (!read.confirmed && previousHtml != null && read.html === previousHtml) {
      await sleep(1500);
      const again = await Promise.resolve(bridge.readLocaleHtmlSettled(locale, { unchangedAfterMs: 600 }));
      read = { ...again, confirmed: again.confirmed, identicalToPrevious: again.html === previousHtml };
    }
    return read;
  }

  async function scanMultiLocaleReplace() {
    if (STATE.multiLocaleBusy) { STATE.multiLocaleRescanPending = true; return; }
    const bridge = multiLocaleBridge();
    const find = document.getElementById(IDS.findInput);
    const replace = document.getElementById(IDS.replaceInput);
    const query = String(find?.value || '');
    if (!bridge?.readLocaleHtmlFast || !query) {
      if (!query) {
        STATE.multiLocalePlan = [];
        STATE.multiLocaleScanError = '';
        renderMultiLocalePlanRows();
      }
      return;
    }

    const replacement = String(replace?.value || '');
    const viewState = captureEditorViewState();
    const htmlByLocale = {};
    let locales = [];
    let origin = '';
    STATE.multiLocaleCancelRequested = false;
    STATE.multiLocaleScanError = '';
    STATE.multiLocalePlan = [];
    setMultiLocaleBusy(true, 'Scanning locales…');
    renderMultiLocalePlanRows();

    try {
      try {
        locales = bridge?.listLocales
          ? [...new Set((await Promise.resolve(bridge.listLocales())) || [])].map(String).filter(Boolean)
          : [];
      } catch (error) {
        diagBreadcrumb('multilocale.scan.locale-list-fallback', { reason: error?.message || String(error) });
      }
      if (!locales.length) {
        locales = knownMultiLocaleCodesFromUi();
        if (locales.length) diagBreadcrumb('multilocale.scan.locale-list-fallback', { localeCount: locales.length, source: 'known-ui-locales' });
      }
      if (!locales.length) throw new Error('No known MoEngage locales are available. Retry the scan below.');

      try { origin = String(await Promise.resolve(bridge.getActiveLocale?.() || '')); } catch {}
      // The open locale's unsaved edit goes to MoEngage before we walk away.
      const flush = await flushBeforeLocaleSwitch();
      STATE.localeSwitchUntil = 0;
      if (!flush.ok) throw new Error(flush.reason);
      setMultiLocaleLoading(`Scanning locales 0/${locales.length}…`);
      status(`Scanning ${locales.length} locales…`, 'neutral');
      diagBreadcrumb('multilocale.scan.start', { localeCount: locales.length, mode: 'native-fast' });

      for (let index = 0; index < locales.length; index += 1) {
        const locale = locales[index];
        setMultiLocaleLoading(`Scanning locales ${index + 1}/${locales.length}…`);
        const previous = index > 0 ? htmlByLocale[locales[index - 1]] : null;
        const read = await readLocaleForWalk(bridge, locale, previous);
        htmlByLocale[locale] = String(read.html || '');
      }
      rememberLocaleHtmlMap(htmlByLocale, locales);
      if (String(document.getElementById(IDS.findInput)?.value || '') !== query) {
        // The query changed mid-walk: this result is stale, wait for the button.
        return;
      }
      STATE.multiLocalePlan = smartPlan(htmlByLocale, query, locales, multiLocaleMode());
      STATE.multiLocalePlanKey = `${multiLocaleMode()}|${query}`;
      if (STATE.multiLocaleOverridesQuery !== query) {
        STATE.multiLocaleOverrides = {};
        STATE.multiLocaleOverridesQuery = query;
      }
      void replacement;
      renderMultiLocalePlanRows();
      const summary = summarizeLocaleReplacePlan(STATE.multiLocalePlan);
      status(`Found ${summary.totalMatches} matches in ${summary.matchedLocales}/${summary.localeCount} locales`, summary.totalMatches ? 'ok' : 'warn');
      diagBreadcrumb('multilocale.scan.done', { ...summary, mode: 'native-fast' });
    } catch (error) {
      STATE.multiLocaleScanError = error?.message || String(error);
      STATE.multiLocalePlan = [];
      renderMultiLocalePlanRows();
      diagIncident('multilocale_scan_failed', STATE.multiLocaleScanError, { localeCount: locales.length });
      status(`Locale scan failed: ${STATE.multiLocaleScanError}. Retry is available below.`, 'error');
    } finally {
      if (origin) await restoreMultiLocaleOrigin(origin);
      await restoreEditorViewStateAfterNativeWork(viewState);
      setMultiLocaleBusy(false);
      renderMultiLocalePlanRows();
      if (STATE.multiLocaleRescanPending) {
        STATE.multiLocaleRescanPending = false;
        scheduleMultiLocaleAutoScan(80);
      }
    }
  }

  // The across-locales result belongs to one query + mode. Any change makes it
  // stale: drop it and wait for an explicit "Search all locales".
  function resetMultiLocalePlanForQuery(force = false) {
    const query = String(document.getElementById(IDS.findInput)?.value || '');
    const key = `${multiLocaleMode()}|${query}`;
    if (!force && STATE.multiLocalePlanKey === key) return;
    STATE.multiLocalePlanKey = '';
    clearTimeout(STATE.multiLocaleAutoScanTimer);
    STATE.multiLocaleAutoScanTimer = null;
    if (STATE.multiLocaleBusy) STATE.multiLocaleRescanPending = false;
    STATE.multiLocalePlan = [];
    STATE.multiLocaleScanError = '';
  }

  function requestMultiLocaleScan() {
    STATE.multiLocaleScanError = '';
    // One replacement for all locales in the UI (per-locale values only via AI tools).
    STATE.multiLocaleOverrides = {};
    STATE.multiLocaleOverridesQuery = '';
    STATE.multiLocaleResult = null;
    scheduleMultiLocaleAutoScan(0);
  }

  // Runs only on request (button, Retry, model tool) — never while typing.
  function scheduleMultiLocaleAutoScan(delayMs = 260) {
    clearTimeout(STATE.multiLocaleAutoScanTimer);
    STATE.multiLocaleAutoScanTimer = setTimeout(() => {
      STATE.multiLocaleAutoScanTimer = null;
      const query = String(document.getElementById(IDS.findInput)?.value || '');
      if (!query) {
        STATE.multiLocalePlan = [];
        document.getElementById(IDS.multiLocaleDrawer)?.remove();
        return;
      }
      renderMultiLocaleDrawer(true);
      if (STATE.multiLocaleBusy) { STATE.multiLocaleRescanPending = true; return; }
      // Не ходим по локалям, пока текущая правка не записана в MoEngage:
      // переключение вкладок посреди записи и было причиной откатов.
      if (STATE.applying || STATE.syncTimer || STATE.dirty) {
        STATE.multiLocaleScanWaits = (STATE.multiLocaleScanWaits || 0) + 1;
        if (STATE.multiLocaleScanWaits <= 20) { scheduleMultiLocaleAutoScan(700); return; }
      }
      STATE.multiLocaleScanWaits = 0;
      void scanMultiLocaleReplace().catch((error) => {
        const message = error?.message || String(error);
        STATE.multiLocaleScanError = message;
        STATE.multiLocalePlan = [];
        setMultiLocaleBusy(false);
        renderMultiLocalePlanRows();
        diagIncident('multilocale_scan_failed', message, { source: 'auto-scan-scheduler' });
        status(`Locale scan failed: ${message}`, 'error');
      });
    }, Math.max(0, Number(delayMs) || 0));
  }

  function selectedMultiLocaleItems() {
    const drawer = document.getElementById(IDS.multiLocaleDrawer);
    const selected = new Set([...drawer?.querySelectorAll('[data-rk-locale-select]:checked') || []].map((input) => input.dataset.rkLocaleSelect));
    return STATE.multiLocalePlan.filter((item) => selected.has(item.locale) && item.count > 0);
  }

  // What exactly changes, as the person would check it: ±50 chars around
  // each of the first 3 matches, before → after.
  function replaceSnippets(html, query, replacement, mode) {
    const ra = replaceCore();
    if (!ra) return [];
    const scan = ra.scan(html, query, { mode, maxHits: 3, radius: 50 });
    return scan.hits.map((hit) => {
      const one = ra.replaceIn(hit.match, query, replacement, { mode }).value;
      return { before: `${hit.before}[${hit.match}]${hit.after}`, after: `${hit.before}[${one}]${hit.after}` };
    });
  }

  async function applyMultiLocaleReplace() {
    // Taken at the very first line: a second click while this run is starting
    // (or running) does nothing.
    if (STATE.multiLocaleBusy || STATE.multiLocaleApplying) return;
    const bridge = multiLocaleBridge();
    if (!bridge?.setLocaleHtmlStable || !bridge?.readLocaleHtmlFast) {
      status('Stable locale writer is unavailable', 'error');
      return;
    }
    const find = document.getElementById(IDS.findInput);
    const replaceField = document.getElementById(IDS.replaceInput);
    const query = String(find?.value || '');
    const replacement = String(replaceField?.value || '');
    const mode = multiLocaleMode();
    const items = selectedMultiLocaleItems();
    if (!query || !items.length) {
      status('Select at least one locale with matches', 'warn');
      return;
    }
    // An empty replacement would DELETE the found text in every locale.
    // The UI never does that: write the new value in “Replace with…”.
    const valueFor = (locale) => (Object.prototype.hasOwnProperty.call(STATE.multiLocaleOverrides || {}, locale) ? String(STATE.multiLocaleOverrides[locale]) : replacement);
    if (items.some((item) => valueFor(item.locale) === '')) {
      status('“Replace with…” is empty — write what to put instead of the found text', 'error');
      document.getElementById(IDS.replaceInput)?.focus();
      return;
    }
    STATE.multiLocaleApplying = true;
    const applyButton = document.querySelector('[data-rk-multilocale-apply]');
    if (applyButton) { applyButton.disabled = true; applyButton.textContent = `Replacing in ${items.length} locales… keep this tab open`; }
    status(`Replacing “${query}” in ${items.length} locales…`, 'neutral');
    try {
      await applyMultiLocaleReplaceRun({ bridge, query, replacement, mode, items });
    } finally {
      STATE.multiLocaleApplying = false;
      // The result belongs to this run only: the next run needs a new search,
      // so a second click can never repeat the replace by accident.
      resetMultiLocalePlanForQuery(true);
      renderMultiLocalePlanRows();
    }
  }

  async function applyMultiLocaleReplaceRun({ bridge, query, replacement, mode, items }) {
    const origin = String(await Promise.resolve(bridge.getActiveLocale?.() || ''));
    const flush = await flushBeforeLocaleSwitch();
    STATE.localeSwitchUntil = 0;
    if (!flush.ok) { status(flush.reason, 'error'); return; }
    const viewState = captureEditorViewState();
    const applied = [];
    const failed = [];
    let previousHtml = null;
    setMultiLocaleBusy(true, `Replacing locales 0/${items.length}…`);
    diagBreadcrumb('multilocale.apply.start', { locales: items.map((item) => item.locale), queryLength: query.length, mode: 'native-hidden-stable' });
    try {
      // The scan is only a discovery/selection aid. Before each write, re-read
      // the current locale HTML so unrelated edits made after the scan are kept.
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        setMultiLocaleLoading(`Replacing locales ${index + 1}/${items.length}…`);
        updateMultiLocaleRowState(item.locale, `reading ${index + 1}/${items.length}…`);
        const read = await readLocaleForWalk(bridge, item.locale, previousHtml);
        const currentHtml = String(read.html || '');
        previousHtml = currentHtml;
        const own = Object.prototype.hasOwnProperty.call(STATE.multiLocaleOverrides || {}, item.locale)
          ? String(STATE.multiLocaleOverrides[item.locale]) : null;
        const result = smartReplace(currentHtml, query, own ?? replacement, mode);
        if (!result.count) {
          updateMultiLocaleRowState(item.locale, 'not found now', 'error');
          failed.push({ locale: item.locale, reason: 'no matches when writing' });
          continue;
        }
        updateMultiLocaleRowState(item.locale, `writing ${result.count}…`);
        const write = await Promise.resolve(bridge.setLocaleHtmlStable(item.locale, result.value, { expectedBefore: currentHtml }));
        if (!write?.ok) {
          updateMultiLocaleRowState(item.locale, 'NOT written', 'error');
          failed.push({ locale: item.locale, reason: write?.reason || 'write failed' });
          continue;
        }
        applied.push({ locale: item.locale, count: result.count, expected: result.value, hits: replaceSnippets(currentHtml, query, own ?? replacement, mode) });
        updateMultiLocaleRowState(item.locale, `✓ ${result.count}`, 'ok');
      }

      // Proof pass: read every written locale back from MoEngage and check it
      // holds exactly what was written (no old matches left, nothing else lost).
      const verified = [];
      const equivalent = (a, b) => htmlEquivalentForSync(a, b);
      previousHtml = null;
      for (let index = 0; index < applied.length; index += 1) {
        const item = applied[index];
        setMultiLocaleLoading(`Checking locales ${index + 1}/${applied.length}…`);
        updateMultiLocaleRowState(item.locale, 'checking…');
        let read = null;
        try { read = await readLocaleForWalk(bridge, item.locale, previousHtml); } catch (error) { read = { html: '', error: error?.message || String(error) }; }
        previousHtml = read.html;
        const ok = !read.error && equivalent(read.html, item.expected);
        if (ok) {
          verified.push(item);
          updateMultiLocaleRowState(item.locale, `✓ ${item.count} checked`, 'ok');
        } else {
          failed.push({ locale: item.locale, reason: read.error || 'MoEngage holds different HTML after the write' });
          updateMultiLocaleRowState(item.locale, 'check FAILED', 'error');
        }
      }
      const totalMatches = verified.reduce((sum, item) => sum + item.count, 0);
      STATE.multiLocaleResult = {
        query,
        replacement,
        rows: [
          ...verified.map((v) => ({ locale: v.locale, ok: true, count: v.count })),
          ...failed.map((f) => ({ locale: f.locale, ok: false, reason: f.reason })),
        ],
      };
      // Persistent report (survives reload): what was searched, what it
      // became, and the first changes in every locale, before → after.
      diagIncident('multilocale_apply_report', `Bulk replace: ${verified.length}/${items.length} locales`, {
        find: query.slice(0, 300),
        replacement: replacement.slice(0, 300),
        mode,
        locales: applied.map((a) => ({ locale: a.locale, count: a.count, checked: verified.includes(a), changes: a.hits })),
        failed,
      });
      if (failed.length) {
        const list = failed.map((f) => `${localeLabel(f.locale)} (${f.reason})`).join('; ');
        status(`Replaced and checked ${verified.length}/${items.length} locales. NOT done: ${list}`, 'error');
        diagIncident('multilocale_apply_partial', `Bulk replace not done in ${failed.length} locale(s)`, { done: verified.map((v) => v.locale), failed });
      } else {
        status(`Replaced ${totalMatches} matches in ${verified.length}/${items.length} locales · each locale read back and checked ✓`, 'ok');
      }
      diagBreadcrumb('multilocale.apply.done', { localeCount: verified.length, failedCount: failed.length, totalMatches, mode: 'native-settled-verified' });
    } catch (error) {
          diagIncident('multilocale_apply_failed', error?.message || String(error), { appliedLocales: applied.map((item) => item.locale), mode: 'native-hidden-stable' });
      status(`Bulk replace stopped: ${error?.message || error}`, 'error');
    } finally {
      await restoreMultiLocaleOrigin(origin);
      setMultiLocaleBusy(false);
      try { multiLocaleBridge()?.refreshUi?.(); } catch {}
      await restoreEditorViewStateAfterNativeWork(viewState);
    }
  }

  async function refreshLocaleManager() {
    const bridge = multiLocaleBridge();
    const host = document.getElementById(IDS.localeManagerRows);
    if (!host || !bridge?.listLocales) return;
    host.replaceChildren();
    const loading = document.createElement('div');
    loading.className = 'rk-ml-note';
    loading.textContent = 'Reading locales from MoEngage…';
    host.appendChild(loading);
    try {
      const existing = [...new Set((await Promise.resolve(bridge.listLocales())) || [])].map(String);
      let available = [];
      try { available = [...new Set((await Promise.resolve(bridge.listAvailableLocales?.())) || [])].map(String); } catch (error) {
        diagIncident('locale_available_scan_failed', error?.message || String(error), {});
      }
      host.replaceChildren();
      const existingWrap = document.createElement('div');
      for (const locale of existing) {
        const chip = document.createElement('span');
        chip.className = 'rk-ml-locale-chip';
        chip.append(document.createTextNode(locale));
        if (!/^(?:EN|DEFAULT)$/i.test(locale)) {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'rk-ml-remove';
          remove.textContent = '×';
          remove.title = `Remove ${localeLabel(locale)}`;
          remove.addEventListener('click', async () => {
            if (STATE.multiLocaleBusy || root.confirm?.(`Remove locale ${localeLabel(locale)} from this MoEngage campaign?`) === false) return;
            setMultiLocaleBusy(true);
            try {
              const result = await Promise.resolve(bridge.removeLocale?.(locale));
              status(result?.ok ? `Removed ${locale}` : (result?.reason || `Could not remove ${locale}`), result?.ok ? 'ok' : 'error');
            } finally {
              setMultiLocaleBusy(false);
              await refreshLocaleManager();
            }
          });
          chip.appendChild(remove);
        }
        existingWrap.appendChild(chip);
      }
      host.appendChild(existingWrap);
      if (available.length) {
        const hint = document.createElement('div');
        hint.className = 'rk-ml-note';
        hint.textContent = 'Available in MoEngage but not created:';
        host.appendChild(hint);
        for (const locale of available) {
          const label = document.createElement('label');
          label.className = 'rk-ml-locale-chip';
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.dataset.rkAddLocale = locale;
          label.append(checkbox, document.createTextNode(locale));
          host.appendChild(label);
        }
        const add = makeButton('Create selected', async () => {
          const locales = [...host.querySelectorAll('[data-rk-add-locale]:checked')].map((input) => input.dataset.rkAddLocale);
          if (!locales.length || STATE.multiLocaleBusy) return;
          setMultiLocaleBusy(true);
          try {
            const result = await Promise.resolve(bridge.addLocales?.(locales));
            status(result?.ok ? `Created: ${(result.added || []).join(', ')}` : (result?.reason || 'Locale creation failed'), result?.ok ? 'ok' : 'error');
          } finally {
            setMultiLocaleBusy(false);
            await refreshLocaleManager();
          }
        });
        add.classList.add('rk-find-mini');
        host.appendChild(add);
      } else {
        const done = document.createElement('div');
        done.className = 'rk-ml-note';
        done.textContent = 'No additional locales are currently offered by MoEngage.';
        host.appendChild(done);
      }
    } catch (error) {
      host.replaceChildren();
      const failed = document.createElement('div');
      failed.className = 'rk-ml-note';
      failed.textContent = `Could not read locales: ${error?.message || error}`;
      host.appendChild(failed);
    }
  }

  function renderMultiLocaleDrawer(forceOpen = false) {
    const bar = document.getElementById(IDS.findBar);
    const query = String(document.getElementById(IDS.findInput)?.value || '');
    if (!bar || !bar.classList.contains('rk-open') || !query) {
      document.getElementById(IDS.multiLocaleDrawer)?.remove();
      return;
    }
    let drawer = document.getElementById(IDS.multiLocaleDrawer);
    if (!drawer) {
      drawer = document.createElement('div');
      drawer.id = IDS.multiLocaleDrawer;
      const head = document.createElement('div');
      head.className = 'rk-ml-head';
      const title = document.createElement('strong');
      title.textContent = 'Across locales';
      const modeLabel = document.createElement('label');
      modeLabel.className = 'rk-ml-note rk-ml-mode';
      modeLabel.title = 'Each locale may host the same picture under its own upload path. This finds every URL ending with the same file name and replaces the whole URL.';
      const modeToggle = document.createElement('input');
      modeToggle.type = 'checkbox';
      modeToggle.id = IDS.multiLocaleModeToggle;
      modeToggle.addEventListener('change', () => { resetMultiLocalePlanForQuery(true); renderMultiLocalePlanRows(); });
      modeLabel.append(modeToggle, document.createTextNode(' Same image by file name'));
      const note = document.createElement('span');
      note.className = 'rk-ml-note';
      note.textContent = '& = &amp;';
      note.title = 'A link with & also matches its &amp; form; the replacement keeps the encoding it replaces.';
      head.append(title, modeLabel, note);
      drawer.appendChild(head);
      // The action sits right under the title, never below the list.
      const actions = document.createElement('div');
      actions.className = 'rk-ml-actions';
      drawer.appendChild(actions);
      const rows = document.createElement('div');
      rows.id = IDS.multiLocaleRows;
      drawer.appendChild(rows);
      const details = document.createElement('div');
      details.id = IDS.multiLocaleDetails;
      drawer.appendChild(details);
      const hint = document.createElement('span');
      hint.className = 'rk-ml-note';
      hint.textContent = 'Uses the “Replace with…” field above.';
      const apply = makeButton('Replace across locales', applyMultiLocaleReplace);
      apply.dataset.rkMultilocaleApply = '1';
      apply.classList.add('rk-find-mini');
      apply.disabled = true;
      actions.append(apply, hint);
      bar.insertAdjacentElement('afterend', drawer);
    }
    const modeLabel = drawer.querySelector('.rk-ml-mode');
    const ra = replaceCore();
    if (modeLabel) modeLabel.style.display = ra?.looksLikeImage?.(query) ? '' : 'none';
    const modeToggle = document.getElementById(IDS.multiLocaleModeToggle);
    if (modeToggle && modeLabel?.style.display === 'none') modeToggle.checked = false;
    renderMultiLocalePlanRows();
  }

  // Where exactly the matches are in one locale: kind + highlighted context.
  function renderMultiLocaleDetails(locale) {
    const host = document.getElementById(IDS.multiLocaleDetails);
    if (!host) return;
    host.replaceChildren();
    const item = STATE.multiLocalePlan.find((entry) => entry.locale === locale);
    if (!item || !item.count) return;
    STATE.multiLocaleDetailsLocale = locale;
    const KIND = { image: 'image', link: 'link', background: 'background', attribute: 'attribute', text: 'text' };
    for (const hit of (item.hits || []).slice(0, 6)) {
      const line = document.createElement('div');
      line.className = 'rk-ml-hit';
      const kind = document.createElement('span');
      kind.className = 'rk-ml-kind';
      kind.textContent = `${localeLabel(locale)} · ${KIND[hit.kind] || 'text'}`;
      const code = document.createElement('code');
      const mark = document.createElement('mark');
      mark.textContent = hit.match;
      code.append(document.createTextNode(`…${String(hit.before || '').slice(-40)}`), mark, document.createTextNode(`${String(hit.after || '').slice(0, 40)}…`));
      line.append(kind, code);
      host.appendChild(line);
    }
    if (item.count > (item.hits || []).length) {
      const more = document.createElement('div');
      more.className = 'rk-ml-note';
      more.textContent = `+${item.count - item.hits.length} more in ${locale}`;
      host.appendChild(more);
    }
  }

  // A click anywhere outside Find / Across locales folds the locales panel
  // (it comes back when the Find field gets focus). Never during a run.
  if (!STATE.multiLocaleOutsideClickBound && typeof document !== 'undefined') {
    STATE.multiLocaleOutsideClickBound = true;
    document.addEventListener('pointerdown', (event) => {
      const drawer = document.getElementById(IDS.multiLocaleDrawer);
      if (!drawer || STATE.multiLocaleBusy || STATE.multiLocaleApplying) return;
      const bar = document.getElementById(IDS.findBar);
      if (drawer.contains(event.target) || bar?.contains(event.target)) return;
      drawer.remove();
    }, true);
  }

  function buildFindBar(editorPane) {
    const bar = document.createElement('div');
    bar.id = IDS.findBar;
    const find = document.createElement('input');
    find.id = IDS.findInput;
    find.className = 'rk-find-input';
    find.placeholder = 'Find…';
    const replace = document.createElement('input');
    replace.id = IDS.replaceInput;
    replace.className = 'rk-find-input';
    replace.placeholder = 'Replace with…';
    const count = document.createElement('span');
    count.id = IDS.matchCount;
    count.textContent = '0/0';
    const prev = makeButton('↑', () => findNext(find.value, -1));
    const next = makeButton('↓', () => findNext(find.value, 1));
    const replaceOne = makeButton('Replace', replaceCurrent);
    const replaceAll = makeButton('All', replaceAllMatches);
    const close = makeButton('×', closeFindBar);
    for (const btn of [prev, next, replaceOne, replaceAll, close]) btn.classList.add('rk-find-mini');
    // Typing searches the open locale only. Walking every locale switches
    // MoEngage tabs, so it runs only from the "Search all locales" button.
    find.addEventListener('input', () => {
      updateSearchHighlights(find.value, -1);
      resetMultiLocalePlanForQuery();
      renderMultiLocaleDrawer(true);
    });
    find.addEventListener('focus', () => { if (find.value) renderMultiLocaleDrawer(true); });
    find.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); findNext(find.value, event.shiftKey ? -1 : 1); }
      if (event.key === 'Escape') { event.preventDefault(); closeFindBar(); }
    });
    // The bulk button always says what it will write (or that it deletes).
    replace.addEventListener('input', () => { if (STATE.multiLocalePlan.length) renderMultiLocalePlanRows(); });
    replace.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); replaceCurrent(); }
      if (event.key === 'Escape') closeFindBar();
    });
    bar.append(find, replace, count, prev, next, replaceOne, replaceAll, close);
    editorPane.appendChild(bar);
  }

  function simpleIdentityHash(value) {
    let hash = 2166136261;
    for (const char of String(value || '')) {
      hash ^= char.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function getEmailIdentity() {
    const subject = document.querySelector('input[name*="subject" i], input[placeholder*="subject" i]')?.value || '';
    const locale = document.querySelector('[data-testid*="locale" i], [class*="locale" i]')?.textContent?.trim().slice(0, 80) || '';
    const raw = `${location.pathname}|${location.search}|${subject}|${locale}`;
    return simpleIdentityHash(raw);
  }

  function closeFloatingPopovers(exceptId = '') {
    for (const id of [IDS.validatorPopover, IDS.localeLintPopover]) {
      if (id !== exceptId) document.getElementById(id)?.remove();
    }
  }

  function updateValidatorStatus() {
    const html = STATE.overlayEditor?.getValue() || '';
    rememberActiveLocaleHtml(html);
    STATE.validatorIssues = validateEmailHtml(html);
    const button = document.getElementById(IDS.validatorButton);
    const errors = STATE.validatorIssues.filter((issue) => issue.severity === 'error');
    const warnings = STATE.validatorIssues.filter((issue) => issue.severity !== 'error');
    for (const mark of STATE.validatorMarks || []) { try { mark.clear?.(); } catch {} }
    STATE.validatorMarks = [];
    const editor = STATE.overlayEditor;
    if (editor) {
      const source = editor.getValue();
      for (const issue of errors.slice(0, 80)) {
        const start = Math.max(0, Number(issue.index || 0));
        let end = source.indexOf('>', start);
        const lineEnd = source.indexOf('\n', start);
        if (end < 0 || (lineEnd >= 0 && end > lineEnd)) end = lineEnd >= 0 ? lineEnd : Math.min(source.length, start + 24);
        else end += 1;
        end = Math.max(start + 1, Math.min(source.length, end));
        try { STATE.validatorMarks.push(editor.markText(editor.posFromIndex(start), editor.posFromIndex(end), { className: 'rk-html-error-mark', title: `${issue.message} · line ${issue.line}` })); } catch {}
      }
    }
    if (button) {
      if (!STATE.validatorIssues.length) {
        button.textContent = '✓ HTML';
        button.classList.add('rk-validator-ok');
        button.classList.remove('rk-validator-warn');
        button.title = 'No structural HTML issues detected';
      } else {
        button.textContent = errors.length ? `⛔ HTML ${errors.length}${warnings.length ? ` · ⚠ ${warnings.length}` : ''}` : `⚠ HTML ${warnings.length}`;
        button.classList.remove('rk-validator-ok');
        button.classList.add('rk-validator-warn');
        button.title = errors.length ? 'HTML errors detected' : 'HTML warnings detected';
      }
    }
    const open = document.getElementById(IDS.validatorPopover);
    if (open) renderValidatorPopover(true);
  }

  function scheduleValidation() {
    clearTimeout(STATE.validatorTimer);
    STATE.validatorTimer = setTimeout(updateValidatorStatus, 120);
  }

  function jumpToIssue(issue) {
    const editor = STATE.overlayEditor;
    if (!editor || !issue) return;
    const from = editor.posFromIndex(Math.max(0, issue.index || 0));
    const to = editor.posFromIndex(Math.min(editor.getValue().length, (issue.index || 0) + 1));
    editor.setSelection(from, to);
    editor.scrollIntoView({ from, to }, 220);
    editor.focus();
    status(`${issue.message} · line ${issue.line}`, issue.severity === 'error' ? 'error' : 'warn');
    document.getElementById(IDS.validatorPopover)?.remove();
  }

  function renderValidatorPopover(forceOpen = false) {
    const existing = document.getElementById(IDS.validatorPopover);
    if (existing && !forceOpen) {
      existing.remove();
      return;
    }
    existing?.remove();
    closeFloatingPopovers(IDS.validatorPopover);
    updateValidatorStatus();
    const pop = document.createElement('div');
    pop.id = IDS.validatorPopover;
    pop.className = 'rk-popover';
    const head = document.createElement('div');
    head.className = 'rk-popover-head';
    head.innerHTML = '<strong>HTML validator</strong>';
    const close = makeButton('×', () => pop.remove());
    head.appendChild(close);
    pop.appendChild(head);
    if (!STATE.validatorIssues.length) {
      const empty = document.createElement('div');
      empty.className = 'rk-empty';
      empty.textContent = 'No structural issues detected.';
      pop.appendChild(empty);
    } else {
      for (const issue of STATE.validatorIssues) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'rk-issue-row';
        const dot = document.createElement('span');
        dot.className = 'rk-issue-severity';
        dot.dataset.severity = issue.severity;
        const text = document.createElement('span');
        text.textContent = issue.message;
        const line = document.createElement('span');
        line.className = 'rk-issue-line';
        line.textContent = `line ${issue.line}`;
        row.append(dot, text, line);
        row.addEventListener('click', () => jumpToIssue(issue));
        pop.appendChild(row);
      }
    }
    document.body.appendChild(pop);
  }

  function buildToolbar(workspace) {
    const bar = document.createElement('div');
    bar.className = 'rk-topbar';
    const brand = document.createElement('div');
    brand.className = 'rk-brand';
    brand.innerHTML = '<span class="rk-mark">RK</span><span>RetKit × MoEngage</span><span class="rk-version">v0.13.19</span>';
    const wrapBtn = makeButton('Wrap', () => {
      STATE.wrap = !STATE.wrap;
      localStorage.setItem('retkit-mo-wrap', String(STATE.wrap));
      STATE.overlayEditor?.setOption('lineWrapping', STATE.wrap);
      wrapBtn.classList.toggle('rk-active', STATE.wrap);
    }, { active: STATE.wrap });
    const validatorBtn = makeButton('✓ HTML', () => renderValidatorPopover(false), { title: 'HTML validation' });
    validatorBtn.id = IDS.validatorButton;
    validatorBtn.classList.add('rk-validator-ok');
    const copyBtn = makeButton('Copy HTML', async () => {
      const value = STATE.overlayEditor?.getValue() || '';
      try { await navigator.clipboard.writeText(value); status('HTML copied', 'ok'); }
      catch { status('Clipboard permission denied', 'error'); }
    });
    const closeBtn = makeButton('Close', closeWorkspace);
    const statusEl = document.createElement('div');
    statusEl.id = IDS.status;
    statusEl.textContent = 'Auto apply enabled';
    const spacer = document.createElement('div');
    spacer.className = 'rk-spacer';
    bar.append(brand, wrapBtn, copyBtn, statusEl, spacer, closeBtn);
    workspace.appendChild(bar);
    try {
      root.__RetKitDiagnostics?.ensureUi?.(workspace, {
        version: '0.13.19',
        getHtml: () => STATE.overlayEditor?.getValue?.() || STATE.nativeEditor?.getValue?.() || '',
      });
    } catch {}
    const diagnosticsButton = document.getElementById('retkit-diagnostics-button');
    bar.insertBefore(validatorBtn, diagnosticsButton || spacer);
    const lintBtn = makeButton('🌐 Locales', () => renderLocaleLintPopover(false), { title: 'Проверка локалей: язык, перевод, пропуски, черновой мусор' });
    lintBtn.id = IDS.localeLintButton;
    bar.insertBefore(lintBtn, diagnosticsButton || spacer);
    applyLocaleLintMarks();
    try { root.__RetKitAgentRelay?.ensureUi?.(workspace); } catch {}
  }

  function makePreviewModeButton(mode, title) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'rk-icon-btn';
    button.title = title;
    button.setAttribute('aria-label', title);
    button.innerHTML = mode === 'mobile'
      ? '<svg viewBox="0 0 24 24"><rect x="7" y="2.5" width="10" height="19" rx="2.2"></rect><path d="M10 5h4M11 18.5h2"></path></svg>'
      : '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="1.5"></rect><path d="M8 20h8M12 16v4"></path></svg>';
    button.addEventListener('click', () => {
      setPreviewMode(mode);
      updatePreviewModeButtons();
    });
    return button;
  }

  function updatePreviewModeButtons() {
    for (const button of document.querySelectorAll('[data-rk-preview-mode]')) {
      button.classList.toggle('rk-active', button.dataset.rkPreviewMode === STATE.previewMode);
    }
  }

  function setPreviewMode(mode) {
    STATE.previewMode = mode;
    localStorage.setItem('retkit-mo-preview-mode', mode);
    document.querySelector('.rk-preview-shell')?.setAttribute('data-mode', mode);
    status(`${mode === 'mobile' ? 'Mobile 390px' : 'Desktop'} preview`, 'ok');
  }

  function scheduleWorkspaceLayoutRefresh() {
    if (STATE.layoutRefreshTimer) clearTimeout(STATE.layoutRefreshTimer);
    // CodeMirror caches line wrapping / coordinates. After the grid width
    // changes, refresh those measurements before the next click-to-source jump.
    refreshEditorLayout(STATE.overlayEditor);
    const frame = document.getElementById(IDS.previewFrame);
    if (frame) resizePreviewFrame(frame);
    STATE.layoutRefreshTimer = setTimeout(() => {
      refreshEditorLayout(STATE.overlayEditor);
      const currentFrame = document.getElementById(IDS.previewFrame);
      if (currentFrame) resizePreviewFrame(currentFrame);
      STATE.layoutRefreshTimer = null;
    }, 90);
  }

  function setSplitPercent(percent) {
    const split = document.getElementById(IDS.split);
    if (!split) return;
    const clamped = Math.max(24, Math.min(76, Number(percent) || 50));
    STATE.splitPercent = clamped;
    localStorage.setItem('retkit-mo-split', String(clamped));
    split.style.setProperty('--rk-left', `${clamped}%`);
    scheduleWorkspaceLayoutRefresh();
  }

  function normalizePointText(value) {
    return String(value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function textNodeRectsHit(node, x, y, doc) {
    if (!node || node.nodeType !== 3 || !String(node.nodeValue || '').trim()) return false;
    try {
      const range = doc.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (x >= rect.left - 1 && x <= rect.right + 1 && y >= rect.top - 1 && y <= rect.bottom + 1) {
          return true;
        }
      }
    } catch {}
    return false;
  }

  function textNodeAtPoint(event, doc) {
    const target = event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
    if (target && typeof doc.createTreeWalker === 'function' && root.NodeFilter) {
      try {
        const walker = doc.createTreeWalker(target, root.NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          if (textNodeRectsHit(node, event.clientX, event.clientY, doc)) return node;
        }
      } catch {}
    }

    // Fallback for browsers where Range hit-testing is unavailable.
    try {
      if (typeof doc.caretPositionFromPoint === 'function') {
        const pos = doc.caretPositionFromPoint(event.clientX, event.clientY);
        if (pos?.offsetNode?.nodeType === 3) return pos.offsetNode;
      } else if (typeof doc.caretRangeFromPoint === 'function') {
        const range = doc.caretRangeFromPoint(event.clientX, event.clientY);
        if (range?.startContainer?.nodeType === 3) return range.startContainer;
      }
    } catch {}
    return null;
  }

  function textNodeGlobalOccurrence(doc, selectedNode) {
    if (!doc || !selectedNode || typeof doc.createTreeWalker !== 'function' || !root.NodeFilter) return 0;
    const expected = normalizePointText(selectedNode.nodeValue);
    if (!expected) return 0;
    let occurrence = 0;
    try {
      const rootNode = doc.body || doc.documentElement;
      const walker = doc.createTreeWalker(rootNode, root.NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (normalizePointText(node.nodeValue) !== expected) continue;
        if (node === selectedNode) return occurrence;
        occurrence += 1;
      }
    } catch {}
    return 0;
  }

  function getPointTextFromClick(event, doc) {
    const node = textNodeAtPoint(event, doc);
    if (!node) return { text: '', node: null, ordinal: 0, globalOccurrence: 0 };

    const raw = String(node.nodeValue || '');
    if (!raw.trim()) return { text: '', node: null, ordinal: 0, globalOccurrence: 0 };
    const parent = node.parentElement;
    const textNodes = parent
      ? [...parent.childNodes].filter((item) => item.nodeType === 3 && String(item.nodeValue || '').trim())
      : [node];
    const ordinal = Math.max(0, textNodes.indexOf(node));
    const globalOccurrence = textNodeGlobalOccurrence(doc, node);
    return { text: raw.slice(0, 640), node, ordinal, globalOccurrence };
  }

  function countOccurrenceInDocument(doc, selector, element) {
    if (!doc || !selector || !element) return 0;
    try {
      const items = [...doc.querySelectorAll(selector)];
      const index = items.indexOf(element);
      return index >= 0 ? index : 0;
    } catch {
      return 0;
    }
  }

  function descriptorFromElement(element, doc, point = { text: '', node: null, ordinal: 0 }) {
    if (!element) return null;
    const link = element.closest?.('a[href]');
    const backgroundUrls = [];
    const backgroundOccurrences = [];
    let cursor = element;
    for (let depth = 0; cursor && depth < 6; depth += 1, cursor = cursor.parentElement) {
      try {
        const bg = doc.defaultView.getComputedStyle(cursor).backgroundImage;
        for (const match of bg?.matchAll(/url\(["']?(.*?)["']?\)/g) || []) {
          if (match[1] && !backgroundUrls.includes(match[1])) {
            backgroundUrls.push(match[1]);
            backgroundOccurrences.push(0);
          }
        }
      } catch {}
    }

    const tag = element.tagName || '';
    const tagOccurrence = tag ? countOccurrenceInDocument(doc, tag.toLowerCase(), element) : 0;
    const src = element.tagName === 'IMG' ? (element.getAttribute('src') || '') : '';
    const srcOccurrence = src ? countOccurrenceInDocument(doc, `img[src="${CSS.escape(src)}"]`, element) : 0;
    const href = link?.getAttribute('href') || '';
    const hrefOccurrence = href && link ? countOccurrenceInDocument(doc, `a[href="${CSS.escape(href)}"]`, link) : 0;

    const pointParent = point?.node?.parentElement || null;

    return {
      tag,
      tagOccurrence,
      pointText: point?.text || '',
      pointTextOrdinal: point?.ordinal || 0,
      pointTextGlobalOccurrence: point?.globalOccurrence ?? 0,
      pointParentTag: pointParent?.tagName || '',
      pointParentHasElementChildren: Boolean(pointParent?.children?.length),
      src,
      srcOccurrence,
      href,
      hrefOccurrence,
      id: element.id || '',
      classes: [...(element.classList || [])],
      text: [...(element.childNodes || [])]
        .filter((node) => node.nodeType === 3)
        .map((node) => node.nodeValue || '')
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 240),
      backgroundUrls,
      backgroundOccurrences,
    };
  }

  function resizePreviewFrame(frame) {
    const doc = frame?.contentDocument;
    if (!doc) return;
    const canvas = document.getElementById(IDS.previewCanvas);
    const measured = getPreviewDocumentHeight(doc);
    const minimum = Math.max(520, (canvas?.clientHeight || 0) - 36);
    const height = Math.max(measured, minimum);
    frame.style.height = `${height}px`;
  }

  function schedulePreviewResize(frame) {
    for (const delay of [0, 80, 250, 800]) {
      setTimeout(() => resizePreviewFrame(frame), delay);
    }
    const doc = frame?.contentDocument;
    if (!doc) return;
    for (const image of doc.images || []) {
      if (!image.complete) image.addEventListener('load', () => resizePreviewFrame(frame), { once: true });
    }
    if (typeof ResizeObserver === 'function' && doc.documentElement) {
      const observer = new ResizeObserver(() => resizePreviewFrame(frame));
      observer.observe(doc.documentElement);
      frame.__retkitResizeObserver?.disconnect?.();
      frame.__retkitResizeObserver = observer;
    }
  }

  function bindPreviewClickNavigation(frame) {
    const doc = frame.contentDocument;
    if (!doc || doc.__retkitPreviewClickBound) return;
    doc.__retkitPreviewClickBound = true;
    doc.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const target = event.target;
      const point = getPointTextFromClick(event, doc);
      const descriptor = descriptorFromElement(target, doc, point);
      const source = STATE.overlayEditor?.getValue() || '';
      const result = findRangeFromDescriptor(source, descriptor);
      if (!result) {
        status(`Can't map ${target.tagName || 'element'} to source`, 'warn');
        return;
      }
      if (STATE.previewElement && STATE.previewElement !== target) {
        STATE.previewElement.style.outline = '';
        STATE.previewElement.style.outlineOffset = '';
      }
      STATE.previewElement = target;
      target.style.outline = '3px solid #4f7cff';
      target.style.outlineOffset = '2px';

      const editor = STATE.overlayEditor;
      const from = editor.posFromIndex(result.start);
      const to = editor.posFromIndex(result.end);
      editor.setSelection(from, to);
      editor.scrollIntoView({ from, to }, 220);
      editor.focus();
      status(`Mapped ${target.tagName.toLowerCase()} by ${result.kind} → line ${from.line + 1}`, 'ok');
    }, true);
  }

  function softUpdatePreviewDocument(html) {
    const frame = document.getElementById(IDS.previewFrame);
    const doc = frame?.contentDocument;
    if (!frame || !doc?.documentElement || typeof root.DOMParser !== 'function') return false;
    try {
      const parsed = new root.DOMParser().parseFromString(String(html || ''), 'text/html');
      if (!parsed?.documentElement || !parsed.head || !parsed.body) return false;
      const scrollTop = doc.scrollingElement?.scrollTop || 0;
      const syncAttrs = (target, source) => {
        for (const attr of [...target.attributes]) if (!source.hasAttribute(attr.name)) target.removeAttribute(attr.name);
        for (const attr of [...source.attributes]) target.setAttribute(attr.name, attr.value);
      };
      syncAttrs(doc.documentElement, parsed.documentElement);
      syncAttrs(doc.head, parsed.head);
      syncAttrs(doc.body, parsed.body);
      doc.head.replaceChildren(...[...parsed.head.childNodes].map((node) => doc.importNode(node, true)));
      doc.body.replaceChildren(...[...parsed.body.childNodes].map((node) => doc.importNode(node, true)));
      if (doc.scrollingElement) doc.scrollingElement.scrollTop = scrollTop;
      STATE.previewHtml = String(html || '');
      STATE.previewLastValidHtml = STATE.previewHtml;
      STATE.previewElement = null;
      bindPreviewClickNavigation(frame);
      schedulePreviewResize(frame);
      return true;
    } catch (error) {
      diagBreadcrumb('preview.soft-update-failed', { message: error?.message || String(error) });
      return false;
    }
  }

  // Код стёрли целиком — превью тоже пустое. Раньше справа оставалось старое
  // письмо, пока не начнёшь печатать: казалось, что стирание не сработало.
  // MoEngage при этом хранит прежнее письмо (пустое туда не пишется).
  const EMPTY_PREVIEW_HTML = '<!doctype html><html><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font:14px/1.4 -apple-system,Segoe UI,sans-serif;color:#8a8f98;background:#fafafa;text-align:center">Editor is empty<br>MoEngage still keeps the saved email until you paste a new one</body></html>';

  function showEmptyPreview() {
    const frame = document.getElementById(IDS.previewFrame);
    if (!frame || STATE.previewHtml === EMPTY_PREVIEW_HTML) return;
    clearTimeout(STATE.previewTimer);
    STATE.previewTimer = null;
    STATE.previewPendingHtml = '';
    STATE.previewHtml = EMPTY_PREVIEW_HTML;
    frame.onload = () => schedulePreviewResize(frame);
    frame.srcdoc = EMPTY_PREVIEW_HTML;
  }

  function overlayIsEmpty() {
    return !String(STATE.overlayEditor?.getValue?.() ?? 'x').trim();
  }

  function scheduleLocalPreview(html, delay = 140) {
    STATE.previewPendingHtml = String(html || '');
    clearTimeout(STATE.previewTimer);
    STATE.previewTimer = null;
    if (!STATE.previewPendingHtml.trim()) { showEmptyPreview(); return; }
    if (hasBlockingPreviewSyntaxIssue(STATE.previewPendingHtml)) return;
    STATE.previewTimer = setTimeout(() => {
      STATE.previewTimer = null;
      const next = STATE.previewPendingHtml;
      if (!next || next === STATE.previewHtml || hasBlockingPreviewSyntaxIssue(next)) return;
      if (!softUpdatePreviewDocument(next)) applyPreviewHtml(next, true);
    }, Math.max(0, Number(delay) || 0));
  }

  function applyPreviewHtml(html, force = false) {
    const frame = document.getElementById(IDS.previewFrame);
    if (!frame || !html) return;
    if (!force) {
      scheduleLocalPreview(html);
      return;
    }
    if (html === STATE.previewHtml && frame.contentDocument?.documentElement) return;
    clearTimeout(STATE.previewTimer);
    STATE.previewTimer = null;
    STATE.previewPendingHtml = String(html || '');
    STATE.previewHtml = html;
    frame.onload = () => {
      STATE.previewLastValidHtml = html;
      bindPreviewClickNavigation(frame);
      schedulePreviewResize(frame);
    };
    frame.srcdoc = html;
  }

  function refreshPreviewFromMoEngage(force = false) {
    if (!force && STATE.multiLocaleBusy) return;
    // Пустой редактор — не подменяем пустое превью письмом из MoEngage.
    if (!force && overlayIsEmpty()) { showEmptyPreview(); return; }
    const html = getRenderedPreviewHtml();
    if (!html) return;
    // While there is unsaved local work, the local iframe is authoritative.
    // Never let a delayed MoEngage render replace the preview of newer text.
    if (!force && STATE.dirty) return;

    if (!force && STATE.awaitingRenderedUpdate) {
      const accept = shouldAcceptRenderedPreview({
        awaiting: true,
        renderedBeforeEdit: STATE.renderedBeforeEdit,
        localPreviewUntil: STATE.localPreviewUntil,
      }, html);
      if (!accept) return;
      STATE.awaitingRenderedUpdate = false;
    }

    // The poll runs twice a second; an unchanged render is a no-op, so skip it
    // before the full-document syntax check that scheduleLocalPreview runs.
    if (!force && html === STATE.previewHtml) return;
    applyPreviewHtml(html, force);
  }

  function scheduleNativeSync(delay = idleSyncDelay()) {
    clearTimeout(STATE.syncTimer);
    if (!STATE.dirty || STATE.composing) return;
    STATE.syncTimer = setTimeout(() => {
      STATE.syncTimer = null;
      pushOverlayToNative(false);
    }, Math.max(0, Number(delay) || 0));
  }

  async function pushOverlayToNative(force = false) {
    if ((!force && (STATE.syncPaused || STATE.composing)) || STATE.syncingFromNative) return false;
    // Пока RetKit ходит по локалям (поиск/замена во всех), MoEngage переключает
    // вкладки, и запись текущей правки в это время MoEngage откатывает
    // (moengage_sync_rejected в логах). Пишем сразу после.
    if (!force && STATE.multiLocaleBusy) {
      STATE.syncAfterMultiLocale = true;
      diagBreadcrumb('sync.deferred', { revision: STATE.editRevision, reason: 'multilocale-busy' });
      return false;
    }
    const overlay = STATE.overlayEditor;
    const native = STATE.nativeEditor;
    if (!overlay || !native) return false;

    if (STATE.applying) {
      STATE.pendingApply = true;
      return false;
    }

    const startedRevision = STATE.editRevision;
    const startedAt = Date.now();
    const next = overlay.getValue();
    const nativeHtmlBefore = native.getValue();
    if (shouldBlockEmptyNativeCommit({ localHtml: next, nativeHtml: nativeHtmlBefore, previewHtml: getRenderedPreviewHtml() })) {
      STATE.dirty = false;
      STATE.pendingApply = false;
      diagBreadcrumb('sync.empty-blocked', { revision: startedRevision, nativeLength: nativeHtmlBefore.length });
      // Человек сам выделил всё и стёр (обычно перед вставкой нового письма) —
      // это не сбой: защита сработала как надо, в логи это не пишем.
      const userCleared = /^(\+delete|cut|\*compose|\+input)$/.test(STATE.lastEditOrigin || '') && !String(next).trim();
      if (!userCleared) diagIncident('empty_body_blocked', 'RetKit refused to write an email with an empty <body>', { html: next, nativeHtml: nativeHtmlBefore });
      status(userCleared
        ? 'Editor is empty — paste the new email; MoEngage keeps the current one until then'
        : 'Not saved: this HTML has an empty <body> — MoEngage keeps the current email', userCleared ? 'neutral' : 'error');
      return false;
    }
    if (shouldSkipNativeCommit({ localHtml: next, nativeHtml: nativeHtmlBefore })) {
      STATE.dirty = false;
      STATE.pendingApply = false;
      diagBreadcrumb('sync.noop', { revision: startedRevision, reason: 'equivalent-native-html' });
      const pendingRtl = root.__RetKitPendingRtlVerification;
      if (pendingRtl && htmlEquivalentForSync(pendingRtl.html, next)) {
        diagBreadcrumb('rtl.fix.persisted', { ...(pendingRtl.meta || {}), revision: startedRevision, mode: 'already-native' });
        root.__RetKitPendingRtlVerification = null;
      }
      status('Already in sync', 'ok');
      return true;
    }
    const tabLocale = nativeTabLocale();
    const switchedReason = nativeSwitchedUnderUs({
      knownHtml: STATE.knownNativeHtml || '',
      nativeHtml: nativeHtmlBefore,
      sameAsKnown: Boolean(STATE.knownNativeHtml) && htmlEquivalentForSync(STATE.knownNativeHtml, nativeHtmlBefore),
      boundLocale: STATE.boundLocale,
      tabLocale,
    });
    if (switchedReason) {
      // Правку не теряем: она в инциденте (с HTML) и в буфере обмена. Но в
      // чужую локаль не пишем ни при каком раскладе.
      diagIncident('write_blocked_other_locale', `Not written: ${switchedReason}`, {
        boundLocale: STATE.boundLocale || '', tabLocale, revision: startedRevision, html: next, nativeHtml: nativeHtmlBefore,
      });
      try { root.navigator?.clipboard?.writeText?.(next)?.catch?.(() => {}); } catch {}
      STATE.dirty = false;
      STATE.pendingApply = false;
      const lost = STATE.boundLocale || 'previous locale';
      rebindNativeEditorFromMoEngage({ preserveCursor: false });
      status(`⚠ Not saved: ${switchedReason}. Your ${lost} edit was NOT written here — it is in the clipboard and in RetKit logs.`, 'error');
      return false;
    }
    diagBreadcrumb('sync.start', { revision: startedRevision, length: next.length, force: Boolean(force), locale: STATE.boundLocale || '', tab: tabLocale });

    STATE.applying = true;
    STATE.syncingToNative = true;
    const beforeRendered = getRenderedPreviewHtml();
    STATE.renderedBeforeEdit = beforeRendered;
    STATE.awaitingRenderedUpdate = true;
    STATE.localPreviewUntil = Date.now() + 1800;
    status('Applying through MoEngage…', 'neutral');

    try {
      const result = await commitThroughFroala(next);
      const stillCurrent = shouldApplyNativeResult({ startedRevision, currentRevision: STATE.editRevision });

      // The user may keep typing while Froala/React is processing an older
      // revision. Never let the result of that older commit change local state.
      if (!stillCurrent) {
        STATE.pendingApply = true;
        // Our older revision did land in MoEngage: remember it, or the next sync
        // compares MoEngage with the pre-edit HTML and, after a big paste,
        // mistakes our own write for "another locale" (live case 16.11, fast undo).
        const nativeNow = (getNativeEditor() || native)?.getValue?.() || '';
        if (result?.ok && nativeNow && htmlEquivalentForSync(nativeNow, next)) rememberNativeHtml(nativeNow);
        diagBreadcrumb('sync.stale-result', { startedRevision, currentRevision: STATE.editRevision });
        status('Newer local edit waiting to sync…', 'neutral');
        return false;
      }

      let retried = false;
      if (!result.ok && result.outcome === 'changed' && htmlBodyHasContent(next)
        && !htmlBodyHasContent((getNativeEditor() || native)?.getValue?.() || '')) {
        // MoEngage dropped to its empty skeleton. Write our HTML once more.
        diagBreadcrumb('sync.skeleton-retry', { revision: startedRevision });
        await sleep(800);
        const again = await commitThroughFroala(next, { locale: STATE.boundLocale || undefined });
        retried = true;
        if (again.ok) Object.assign(result, again);
      }
      if (!result.ok) {
        STATE.dirty = true;
        const skeleton = !htmlBodyHasContent((getNativeEditor() || native)?.getValue?.() || '');
        const reason = skeleton
          ? `⚠ MoEngage EMPTIED this locale${retried ? ' (retried)' : ''}. Do NOT press Save in MoEngage — your HTML is still here in RetKit; reload the page and paste it back.`
          : (result.reason || 'MoEngage rejected the edit');
        const pendingRtl = root.__RetKitPendingRtlVerification;
        if (pendingRtl && htmlEquivalentForSync(pendingRtl.html, next)) {
          diagBreadcrumb('rtl.fix.sync-rejected', { ...(pendingRtl.meta || {}), revision: startedRevision, reason });
        }
        diagIncident('moengage_sync_rejected', reason, {
          revision: startedRevision,
          durationMs: Date.now() - startedAt,
          html: next,
          outcome: result.outcome || '',
          nativeLength: result.nativeLength,
          diff: result.diff || null,
        });
        status(reason, 'error');
        return false;
      }

      STATE.dirty = false;
      STATE.lastAppliedRevision = startedRevision;
      STATE.lastAppliedAt = Date.now();
      rememberNativeHtml((getNativeEditor() || native)?.getValue?.() || next);
      const durationMs = STATE.lastAppliedAt - startedAt;
      lastNativeSyncMs = durationMs;
      diagBreadcrumb('sync.done', { revision: startedRevision, durationMs });
      const pendingRtl = root.__RetKitPendingRtlVerification;
      if (pendingRtl && htmlEquivalentForSync(pendingRtl.html, next)) {
        const actualNative = (getNativeEditor() || native)?.getValue?.() || '';
        const persisted = htmlEquivalentForSync(actualNative, pendingRtl.html);
        diagBreadcrumb(persisted ? 'rtl.fix.persisted' : 'rtl.fix.sync-mismatch', { ...(pendingRtl.meta || {}), revision: startedRevision, durationMs });
        if (persisted) root.__RetKitPendingRtlVerification = null;
      }
      // До ~4.5 с — норма: RetKit ждёт, пока MoEngage примет большое письмо
      // (проверка «не откатил ли»). Тревога — только когда заметно дольше.
      if (durationMs > 6000) diagIncident('slow_sync', `MoEngage sync took ${durationMs}ms`, { revision: startedRevision, durationMs, html: next });
      const savedLocale = STATE.boundLocale || currentBridgeLocale();
      status(`${savedLocale ? `${savedLocale} · ` : ''}saved to MoEngage ✓ ${new Date().toLocaleTimeString().slice(0, 5)}`, 'ok');

      for (const delay of [250, 700, 1400]) {
        setTimeout(() => refreshPreviewFromMoEngage(false), delay);
      }
      return true;
    } catch (error) {
      STATE.dirty = true;
      console.error('[RetKit] apply failed', error);
      diagIncident('sync_exception', error?.message || String(error), { revision: startedRevision, durationMs: Date.now() - startedAt });
      status(`Apply failed: ${error?.message || error}`, 'error');
      return false;
    } finally {
      STATE.syncingToNative = false;
      STATE.applying = false;
      if (STATE.pendingApply) {
        STATE.pendingApply = false;
        if (STATE.dirty && !STATE.composing) setTimeout(() => pushOverlayToNative(false), 50);
      }
    }
  }

  function pullNativeToOverlay() {
    if (!shouldPullNativeIntoOverlay({
      focused: STATE.overlayFocused,
      dirty: STATE.dirty,
      composing: STATE.composing,
      applying: STATE.applying || STATE.syncingToNative,
      multiLocaleBusy: STATE.multiLocaleBusy,
    })) return;
    const overlay = STATE.overlayEditor;
    const native = STATE.nativeEditor;
    if (!overlay || !native) return;
    const next = beautifyEmailHtml(native.getValue());
    const current = overlay.getValue();
    if (htmlEquivalentForSync(next, current)) return;
    const nextLang = String(next.match(/<html\b[^>]*\blang=["']([^"']+)/i)?.[1] || '').toLowerCase();
    const currentLang = String(current.match(/<html\b[^>]*\blang=["']([^"']+)/i)?.[1] || '').toLowerCase();
    const looksLikeLocaleSwitch = Boolean(nextLang && currentLang && nextLang !== currentLang)
      || Date.now() < (Number(STATE.localeSwitchUntil) || 0)
      || Boolean(STATE.boundLocale && currentBridgeLocale() && currentBridgeLocale() !== STATE.boundLocale);
    if (!looksLikeLocaleSwitch && shouldTreatNativeMismatchAsLateRevert({
      sameContent: false,
      lastAppliedRevision: STATE.lastAppliedRevision,
      currentRevision: STATE.editRevision,
      lastAppliedAt: STATE.lastAppliedAt,
      now: Date.now(),
    })) {
      STATE.dirty = true;
      diagIncident('late_native_revert', 'MoEngage changed the HTML shortly after RetKit applied it', { revision: STATE.editRevision, nativeHtml: next, localHtml: current, diff: describeHtmlDifference(current, next) });
      status('MoEngage reverted the latest revision · local code preserved', 'error');
      return;
    }
    STATE.syncingFromNative = true;
    const cursor = overlay.getCursor();
    rememberNativeHtml(native.getValue());
    try {
      overlay.setValue(next);
      overlay.setCursor(cursor);
      STATE.dirty = false;
      scheduleFoldRefresh();
      status('Updated from MoEngage', 'ok');
    } finally {
      setTimeout(() => { STATE.syncingFromNative = false; }, 0);
    }
  }


  // Before leaving a locale, its unsaved edit must reach MoEngage: the next
  // locale replaces the editor content, and a pending/failed write is lost.
  // Returns { ok, reason }. ok:false = do not switch, the edit is still here.
  async function flushBeforeLocaleSwitch(options = {}) {
    const timeoutMs = Number(options.timeoutMs) || 12000;
    const started = Date.now();
    // From here until the new locale is bound, a different native HTML is the
    // locale change itself, never a revert of our write.
    STATE.localeSwitchUntil = started + timeoutMs + 6000;
    clearTimeout(STATE.syncTimer);
    STATE.syncTimer = null;
    while (STATE.applying && Date.now() - started < timeoutMs) await sleep(80);
    if (STATE.applying) { STATE.localeSwitchUntil = 0; return { ok: false, reason: 'MoEngage is still saving this locale — try again in a moment' }; }
    if (!STATE.dirty) return { ok: true, reason: '' };
    diagBreadcrumb('locale.switch.flush', { revision: STATE.editRevision });
    status('Saving this locale before switching…', 'neutral');
    for (let attempt = 1; attempt <= 2 && STATE.dirty; attempt += 1) {
      let ok = false;
      try { ok = await pushOverlayToNative(true); } catch {}
      if (ok && !STATE.dirty) break;
      if (attempt < 2) await sleep(400);
    }
    if (STATE.dirty) {
      diagIncident('locale_switch_blocked_unsaved', 'Locale switch stopped: the current edit did not reach MoEngage', { revision: STATE.editRevision, html: STATE.overlayEditor?.getValue?.() || '' });
      STATE.localeSwitchUntil = 0;
      return { ok: false, reason: `${STATE.boundLocale || 'This locale'} was NOT saved in MoEngage — switch stopped so the edit is not lost` };
    }
    return { ok: true, reason: '' };
  }

  function rebindNativeEditorFromMoEngage(options = {}) {
    const overlay = STATE.overlayEditor;
    const nextNative = getNativeEditor();
    if (!overlay || !nextNative) return false;
    // A locale change: the overlay now shows exactly what MoEngage holds for
    // the new locale. A recent write to the previous locale must not be
    // compared with the new one (that looked like a "late revert").
    STATE.lastAppliedAt = 0;
    STATE.localeSwitchUntil = Date.now() + 1500;

    if (STATE.nativeEditor && STATE.nativeChangeHandler) {
      try { STATE.nativeEditor.off?.('change', STATE.nativeChangeHandler); } catch {}
    }

    STATE.nativeEditor = nextNative;
    STATE.syncingFromNative = true;
    rememberNativeHtml(nextNative.getValue());
    try {
      const next = beautifyEmailHtml(nextNative.getValue());
      if (overlay.getValue() !== next) {
        const previousCursor = overlay.getCursor?.() || { line: 0, ch: 0 };
        overlay.setValue(next);
        if (options.preserveCursor === true) {
          const lastLine = Math.max(0, overlay.lineCount() - 1);
          const line = Math.min(previousCursor.line || 0, lastLine);
          const ch = Math.min(previousCursor.ch || 0, (overlay.getLine(line) || '').length);
          overlay.setCursor({ line, ch });
        } else {
          overlay.setCursor({ line: 0, ch: 0 });
        }
      }
      STATE.dirty = false;
      STATE.awaitingRenderedUpdate = false;
      STATE.renderedBeforeEdit = '';
      STATE.localPreviewUntil = 0;
      STATE.previewHtml = '';
      STATE.boundLocale = currentBridgeLocale();
      clearSearchMarks();
      clearFoldMarks();
      scheduleFoldRefresh();
      scheduleValidation();
      refreshPreviewFromMoEngage(true);
    } finally {
      setTimeout(() => { STATE.syncingFromNative = false; }, 0);
    }

    STATE.nativeChangeHandler = () => {
      if (STATE.syncingToNative) return;
      pullNativeToOverlay();
    };
    nextNative.on?.('change', STATE.nativeChangeHandler);
    nextNative.refresh?.();
    STATE.overlayEditor?.refresh?.();
    scheduleWorkspaceLayoutRefresh();
    warnIfNativeBodyEmpty();
    if (!STATE.nativeBodyEmpty) status(`${STATE.boundLocale ? `${STATE.boundLocale} · ` : ''}loaded from MoEngage`, 'ok');
    return true;
  }

  // MoEngage's code view sometimes comes up with an empty <body> while the
  // email is still there (the preview shows it). Say so loudly; saving is
  // blocked by shouldBlockEmptyNativeCommit until the page is reloaded.
  function warnIfNativeBodyEmpty() {
    const native = (getNativeEditor() || STATE.nativeEditor)?.getValue?.() || '';
    const preview = getRenderedPreviewHtml();
    STATE.nativeBodyEmpty = Boolean(native) && !htmlBodyHasContent(native) && htmlBodyHasContent(preview);
    if (!STATE.nativeBodyEmpty) return false;
    const locale = STATE.boundLocale || currentBridgeLocale() || 'this locale';
    diagIncident('native_empty_body', `MoEngage code view shows an empty <body> for ${locale}; preview still has the email`, { locale, nativeHtml: native, previewLength: preview.length });
    status(`⚠ ${locale}: MoEngage code view came up EMPTY (preview still has the email). Nothing is saved from here — reload the page and reopen ${locale}.`, 'error');
    return true;
  }

  // Вкладка MoEngage как есть. getActiveLocale смотрит и в текст редактора
  // RetKit — для проверки «куда пишем» это порочный круг.
  function nativeTabLocale() {
    try { return String(root.__RetKitMoEngageBridgeApi?.getNativeTabLocale?.() || '').toUpperCase(); } catch { return ''; }
  }

  function rememberNativeHtml(html) {
    STATE.knownNativeHtml = String(html ?? '');
  }

  function currentBridgeLocale() {
    try { return String(root.__RetKitMoEngageBridgeApi?.getActiveLocale?.() || '').toUpperCase(); } catch { return ''; }
  }

  function makeFoldMarker(collapsed = false) {
    const marker = document.createElement('div');
    marker.className = 'rk-fold-marker';
    marker.textContent = collapsed ? '▸' : '▾';
    marker.title = collapsed ? 'Expand block' : 'Fold block';
    return marker;
  }

  function clearFoldMarks() {
    const editor = STATE.overlayEditor;
    if (!editor) return;
    for (const [line, item] of STATE.foldMarks.entries()) {
      try { item.mark?.clear?.(); } catch {}
      try { editor.setGutterMarker(line, 'rk-foldgutter', null); } catch {}
    }
    STATE.foldMarks.clear();
  }

  function foldLine(line) {
    const editor = STATE.overlayEditor;
    if (!editor) return;
    const existing = STATE.foldMarks.get(line);
    if (existing?.mark) {
      existing.mark.clear();
      STATE.foldMarks.delete(line);
      refreshFoldGutters();
      return;
    }

    const source = editor.getValue();
    const lineStart = editor.indexFromPos({ line, ch: 0 });
    const lineEnd = editor.indexFromPos({ line, ch: editor.getLine(line).length });
    const range = findFoldRangeForLine(source, lineStart, lineEnd);
    if (!range) return;

    const from = editor.posFromIndex(range.openEnd);
    const to = editor.posFromIndex(range.closeStart);
    if (from.line === to.line) return;

    const widget = document.createElement('span');
    widget.className = 'CodeMirror-foldmarker';
    widget.textContent = ` … </${range.tag}> `;
    widget.title = `Expand <${range.tag}>`;
    const mark = editor.markText(from, to, {
      collapsed: true,
      replacedWith: widget,
      clearOnEnter: false,
    });
    mark.on?.('clear', () => {
      STATE.foldMarks.delete(line);
      refreshFoldGutters();
    });
    STATE.foldMarks.set(line, { mark, tag: range.tag });
    refreshFoldGutters();
  }

  function refreshFoldGutters() {
    const editor = STATE.overlayEditor;
    if (!editor) return;
    const source = editor.getValue();
    for (let line = 0; line < editor.lineCount(); line += 1) {
      const lineStart = editor.indexFromPos({ line, ch: 0 });
      const lineEnd = editor.indexFromPos({ line, ch: editor.getLine(line).length });
      const range = findFoldRangeForLine(source, lineStart, lineEnd);
      if (!range) {
        editor.setGutterMarker(line, 'rk-foldgutter', null);
        continue;
      }
      editor.setGutterMarker(line, 'rk-foldgutter', makeFoldMarker(Boolean(STATE.foldMarks.get(line)?.mark)));
    }
  }

  function scheduleFoldRefresh() {
    clearTimeout(STATE.foldTimer);
    STATE.foldTimer = setTimeout(refreshFoldGutters, 80);
  }

  function attachEditorSync() {
    const overlay = STATE.overlayEditor;
    const native = STATE.nativeEditor;
    if (!overlay || !native) return;

    overlay.on('gutterClick', (_cm, line, gutter) => {
      if (gutter === 'rk-foldgutter') foldLine(line);
    });

    overlay.on('focus', () => { STATE.overlayFocused = true; diagBreadcrumb('editor.focus', { revision: STATE.editRevision }); });
    overlay.on('blur', () => {
      STATE.overlayFocused = false;
      diagBreadcrumb('editor.blur', { revision: STATE.editRevision, dirty: STATE.dirty });
      if (STATE.dirty && !STATE.composing) scheduleNativeSync(40);
    });

    const inputField = overlay.getInputField?.();
    inputField?.addEventListener?.('compositionstart', () => {
      STATE.composing = true;
      diagBreadcrumb('editor.compositionstart', { revision: STATE.editRevision });
      clearTimeout(STATE.syncTimer);
      STATE.syncTimer = null;
    });
    inputField?.addEventListener?.('compositionend', () => {
      STATE.composing = false;
      diagBreadcrumb('editor.compositionend', { revision: STATE.editRevision });
      if (STATE.dirty) scheduleNativeSync();
    });

    overlay.on('change', (_cm, change) => {
      if (STATE.syncingFromNative) return;
      clearTimeout(STATE.syncTimer);
      STATE.syncTimer = null;
      STATE.editRevision = nextEditRevision(STATE.editRevision);
      STATE.dirty = true;
      diagBreadcrumb('editor.change', { revision: STATE.editRevision, origin: change?.origin || '', length: overlay.getValue().length });
      STATE.lastEditOrigin = String(change?.origin || '');
      if (STATE.applying) STATE.pendingApply = true;
      scheduleFoldRefresh();
      scheduleValidation();

      // Подсветку поиска пересчитываем после паузы, а не на каждую букву:
      // на 80-КБ письме это заметная задержка при наборе.
      clearTimeout(STATE.searchHighlightTimer);
      STATE.searchHighlightTimer = setTimeout(() => {
        const findValue = document.getElementById(IDS.findInput)?.value || '';
        if (findValue) updateSearchHighlights(findValue, -1);
      }, 250);

      STATE.renderedBeforeEdit = getRenderedPreviewHtml();
      STATE.awaitingRenderedUpdate = true;
      STATE.localPreviewUntil = Date.now() + 1800;
      scheduleLocalPreview(overlay.getValue());

      if (change?.origin === 'setValue' && !STATE.dirty) return;
      if (!STATE.composing) scheduleNativeSync();
    });

    STATE.nativeChangeHandler = () => {
      pullNativeToOverlay();
    };
    native.on?.('change', STATE.nativeChangeHandler);
    scheduleFoldRefresh();
    scheduleValidation();
  }

  function createOverlayEditor(host, value) {
    if (typeof root.CodeMirror !== 'function') throw new Error('MoEngage CodeMirror constructor is not available');
    const native = STATE.nativeEditor;
    const options = {
      value: beautifyEmailHtml(value),
      lineNumbers: true,
      lineWrapping: STATE.wrap,
      mode: native?.getOption?.('mode') || 'htmlmixed',
      theme: native?.getOption?.('theme') || 'default',
      indentUnit: 2,
      tabSize: 2,
      indentWithTabs: false,
      autofocus: true,
      viewportMargin: 40,
      gutters: ['CodeMirror-linenumbers', 'rk-foldgutter'],
      extraKeys: {
        'Cmd-F': () => openFindBar(),
        'Ctrl-F': () => openFindBar(),
        'Cmd-Alt-F': () => openFindBar(),
        'Ctrl-H': () => openFindBar(),
      },
    };
    const editor = root.CodeMirror(host, options);
    editor.setSize('100%', '100%');
    return editor;
  }

  function buildWorkspaceBody(workspace) {
    const split = document.createElement('div');
    split.id = IDS.split;
    split.style.setProperty('--rk-left', `${STATE.splitPercent}%`);

    const editorPane = document.createElement('section');
    editorPane.id = IDS.editorPane;
    editorPane.innerHTML = '<div class="rk-pane-head"><strong>HTML</strong><span>Beautified working copy</span><span class="rk-kbd">⌘F Find / Replace · gutter arrows fold blocks</span></div>';
    buildFindBar(editorPane);
    const sourceHost = document.createElement('div');
    sourceHost.id = IDS.sourceHost;
    editorPane.appendChild(sourceHost);

    // RetKit AI is optional. The ordinary editor remains fully usable if the
    // AI module/bridge is absent. The AI module moves sourceHost into its own
    // vertically resizable stack without recreating CodeMirror.
    root.__RetKitAiUi?.mountAiPanel?.({
      getWorkspaceElement: () => workspace,
      getEditorPaneElement: () => editorPane,
      getSourceHostElement: () => sourceHost,
      refreshEditorLayout: () => scheduleWorkspaceLayoutRefresh(),
    });

    const grip = document.createElement('div');
    grip.className = 'rk-grip';
    let dragging = false;
    grip.addEventListener('pointerdown', (event) => {
      dragging = true;
      grip.setPointerCapture(event.pointerId);
    });
    grip.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      const rect = split.getBoundingClientRect();
      setSplitPercent(((event.clientX - rect.left) / rect.width) * 100);
    });
    grip.addEventListener('pointerup', () => { dragging = false; scheduleWorkspaceLayoutRefresh(); });
    grip.addEventListener('pointercancel', () => { dragging = false; scheduleWorkspaceLayoutRefresh(); });

    const previewPane = document.createElement('section');
    previewPane.id = IDS.previewPane;
    const previewHead = document.createElement('div');
    previewHead.className = 'rk-pane-head';
    previewHead.innerHTML = '<strong>Preview</strong><span>Rendered by MoEngage</span><span>Click an element to jump to its HTML</span><span class="rk-pane-spacer"></span>';
    const desktopIcon = makePreviewModeButton('desktop', 'Desktop preview');
    desktopIcon.dataset.rkPreviewMode = 'desktop';
    const mobileIcon = makePreviewModeButton('mobile', 'Mobile preview');
    mobileIcon.dataset.rkPreviewMode = 'mobile';
    previewHead.append(desktopIcon, mobileIcon);
    previewPane.appendChild(previewHead);
    const canvas = document.createElement('div');
    canvas.id = IDS.previewCanvas;
    const shell = document.createElement('div');
    shell.className = 'rk-preview-shell';
    shell.dataset.mode = STATE.previewMode;
    const frame = document.createElement('iframe');
    frame.id = IDS.previewFrame;
    // Same-origin so RetKit can read/patch the preview DOM; no allow-scripts so
    // email HTML never executes code with MoEngage dashboard privileges.
    frame.setAttribute('sandbox', 'allow-same-origin');
    shell.appendChild(frame);
    canvas.appendChild(shell);
    previewPane.appendChild(canvas);
    updatePreviewModeButtons();

    split.append(editorPane, grip, previewPane);
    workspace.appendChild(split);

    STATE.overlayEditor = createOverlayEditor(sourceHost, STATE.nativeEditor.getValue());
    attachEditorSync();
    if (getRenderedPreviewHtml()) {
      refreshPreviewFromMoEngage(true);
    } else {
      applyPreviewHtml(STATE.overlayEditor.getValue(), true);
      status('Native preview unavailable · showing local HTML preview', 'neutral');
    }

    STATE.pollTimer = setInterval(() => {
      if (document.hidden || !document.getElementById(IDS.workspace)) return;
      refreshPreviewFromMoEngage(false);
    }, 500);
  }

  function openWorkspace() {
    if (document.getElementById(IDS.workspace)) return;
    const native = getNativeEditor();
    const rendered = getRenderedPreviewHtml();
    const readiness = previewReadinessAction({ native: Boolean(native), rendered: Boolean(rendered) });
    if (!readiness.open) {
      diagIncident('native_editor_missing', 'MoEngage CodeMirror editor was not found', {});
      alert('RetKit: MoEngage CodeMirror editor was not found.');
      return;
    }
    if (readiness.mode === 'local-fallback') {
      // Пустая локаль MoEngage (скелет без <body>) превью и не даёт — это не
      // сбой. Пишем инцидент, только если в редакторе есть письмо.
      const nativeValue = native?.getValue?.() || '';
      if (htmlBodyHasContent(nativeValue)) diagIncident('preview_not_ready', 'MoEngage preview was not ready; RetKit opened with local HTML preview', { html: nativeValue });
      else diagBreadcrumb('preview.empty-locale', { length: nativeValue.length });
    }

    STATE.nativeEditor = native;
    STATE.boundLocale = currentBridgeLocale();
    rememberNativeHtml(native.getValue?.() || '');
    setTimeout(() => warnIfNativeBodyEmpty(), 600);
    STATE.previewHtml = '';
    STATE.previewPendingHtml = '';
    STATE.previewLastValidHtml = '';
    clearTimeout(STATE.previewTimer);
    STATE.previewTimer = null;
    STATE.syncPaused = false;
    STATE.dirty = false;
    STATE.applying = false;
    STATE.pendingApply = false;
    STATE.editRevision = 0;
    STATE.lastAppliedRevision = 0;
    STATE.lastAppliedAt = 0;
    STATE.composing = false;
    STATE.overlayFocused = false;
    STATE.awaitingRenderedUpdate = false;
    STATE.renderedBeforeEdit = '';
    STATE.localPreviewUntil = 0;

    const workspace = document.createElement('div');
    workspace.id = IDS.workspace;
    buildToolbar(workspace);
    document.body.appendChild(workspace);
    try {
      buildWorkspaceBody(workspace);
      document.body.style.overflow = 'hidden';
      status('Loaded from MoEngage', 'ok');
      scheduleAutoLocaleLint();
    } catch (error) {
      console.error('[RetKit] workspace failed', error);
      workspace.remove();
      alert(`RetKit: ${error.message || error}`);
    }
  }

  // Close = save first, then take the workspace down. Before 0.8.7 Close
  // fired the save and tore the workspace down at the same moment; the save
  // (Code View toggles, ~5 s) then raced with the teardown and MoEngage was
  // left with its empty skeleton (<head><style> + empty <body>) — logs
  // 2026-10-07/08: every "nativeLength 417" rejection followed a Close.
  async function closeWorkspace() {
    document.getElementById(IDS.localeLintPopover)?.remove();
    if (STATE.closing) return;
    STATE.closing = true;
    try {
      if (STATE.dirty || STATE.applying) {
        status('Saving to MoEngage before closing…', 'neutral');
        const flush = await flushBeforeLocaleSwitch();
        STATE.localeSwitchUntil = 0;
        if (!flush.ok) {
          status(`Not closed: ${flush.reason}`, 'error');
          diagIncident('close_blocked_unsaved', 'Close stopped: the edit did not reach MoEngage', { revision: STATE.editRevision });
          return;
        }
      }
      teardownWorkspace();
    } finally {
      STATE.closing = false;
    }
  }

  function teardownWorkspace() {
    if (STATE.pollTimer) clearInterval(STATE.pollTimer);
    if (STATE.syncTimer) clearTimeout(STATE.syncTimer);
    if (STATE.foldTimer) clearTimeout(STATE.foldTimer);
    if (STATE.validatorTimer) clearTimeout(STATE.validatorTimer);
    if (STATE.previewTimer) clearTimeout(STATE.previewTimer);
    if (STATE.layoutRefreshTimer) clearTimeout(STATE.layoutRefreshTimer);
    if (STATE.nativeEditor && STATE.nativeChangeHandler) {
      try { STATE.nativeEditor.off?.('change', STATE.nativeChangeHandler); } catch {}
    }
    STATE.pollTimer = null;
    STATE.syncTimer = null;
    STATE.foldTimer = null;
    STATE.validatorTimer = null;
    STATE.previewTimer = null;
    STATE.layoutRefreshTimer = null;
    clearSearchMarks();
    clearFoldMarks();
    closeFloatingPopovers();
    document.getElementById(IDS.multiLocaleDrawer)?.remove();
    STATE.nativeChangeHandler = null;
    STATE.overlayEditor = null;
    STATE.previewElement = null;
    document.getElementById(IDS.workspace)?.remove();
    document.body.style.overflow = '';
    STATE.nativeEditor?.refresh?.();
    STATE.nativeEditor = null;
  }

  async function aiSetHtml(nextHtml) {
    const editor = STATE.overlayEditor;
    if (!editor) return false;
    const next = String(nextHtml ?? '');
    STATE.syncingFromNative = true;
    try {
      editor.setValue(next);
      STATE.dirty = true;
      applyPreviewHtml(next, true);
      scheduleFoldRefresh();
      scheduleValidation();
    } finally {
      STATE.syncingFromNative = false;
    }
    const result = await pushOverlayToNative(true);
    return result !== false;
  }

  function aiGetSelectedSource() {
    const editor = STATE.overlayEditor;
    if (!editor) return null;
    try {
      const from = editor.getCursor('from');
      const to = editor.getCursor('to');
      const text = editor.getRange(from, to);
      if (!text) return null;
      return { text, from: editor.indexFromPos(from), to: editor.indexFromPos(to) };
    } catch { return null; }
  }

  function aiGetPreviewDom(maxChars = 120000) {
    const frame = document.getElementById(IDS.previewFrame);
    let html = '';
    try { html = frame?.contentDocument?.documentElement?.outerHTML || frame?.srcdoc || ''; } catch { html = frame?.srcdoc || ''; }
    const cap = Math.max(1000, Math.min(500000, Number(maxChars) || 120000));
    return html.length > cap ? `${html.slice(0, cap)}\n<!-- RetKit AI preview truncated -->` : html;
  }

  async function aiGetPreviewScreenshot() {
    // A userscript cannot reliably rasterize an arbitrary email DOM containing
    // cross-origin images without tainting a canvas. User drag/drop screenshots
    // are fully supported; this explicit result prevents the agent from assuming
    // it received pixels when it did not.
    return { supported: false, reason: 'Automatic preview screenshot capture is unavailable for cross-origin email assets; attach or paste a screenshot into RetKit AI.' };
  }

  // Models use the same ⌘F → Across locales flow as people: RetKit fills the
  // find bar, scans every locale and shows the chips. Writing stays a user click.
  async function aiAcrossLocales({ query = '', replacement, mode = 'text', perLocale = null } = {}) {
    const text = String(query || '');
    if (!text) throw new Error('query is empty');
    if (!document.getElementById(IDS.findBar)?.classList.contains('rk-open')) openFindBar();
    const find = document.getElementById(IDS.findInput);
    const replace = document.getElementById(IDS.replaceInput);
    if (find) find.value = text;
    if (replace && replacement !== undefined) replace.value = String(replacement ?? '');
    updateSearchHighlights(text, -1);
    renderMultiLocaleDrawer(true);
    const toggle = document.getElementById(IDS.multiLocaleModeToggle);
    if (toggle) toggle.checked = mode === 'filename' && Boolean(replaceCore()?.looksLikeImage?.(text));
    clearTimeout(STATE.multiLocaleAutoScanTimer);
    for (let i = 0; i < 100 && STATE.multiLocaleBusy; i += 1) await sleep(150);
    await scanMultiLocaleReplace();
    if (perLocale && typeof perLocale === 'object') {
      STATE.multiLocaleOverrides = {};
      for (const [locale, value] of Object.entries(perLocale)) STATE.multiLocaleOverrides[String(locale).toUpperCase()] = String(value ?? '');
      STATE.multiLocaleOverridesQuery = text;
      renderMultiLocalePlanRows();
    }
    const summary = summarizeLocaleReplacePlan(STATE.multiLocalePlan);
    return {
      overrides: { ...STATE.multiLocaleOverrides },
      query: text,
      mode: multiLocaleMode(),
      ...summary,
      locales: STATE.multiLocalePlan.map((item) => ({
        locale: item.locale,
        count: item.count,
        hits: (item.hits || []).slice(0, 3).map((hit) => ({ kind: hit.kind, context: `${String(hit.before).slice(-30)}[[${hit.match}]]${String(hit.after).slice(0, 30)}` })),
      })),
      imageModeAvailable: Boolean(replaceCore()?.looksLikeImage?.(text)),
      error: STATE.multiLocaleScanError || undefined,
    };
  }


  // ─── Locale lint: the same checker as Retention Future Studio ─────────────
  // src/shared/locale-lint.js decides; here we only feed it the HTML of every
  // locale RetKit has seen and paint the verdict on the locale tabs.
  function localeLintCore() {
    return root.RetKitLocaleLint || null;
  }

  function rememberActiveLocaleHtml(html) {
    const code = currentBridgeLocale();
    // Only when the editor really shows this locale (not mid-switch).
    if (!code || !STATE.boundLocale || String(STATE.boundLocale).toUpperCase() !== code) return;
    const waitMs = (Number(STATE.localeSwitchUntil) || 0) - Date.now();
    if (STATE.multiLocaleBusy || waitMs > 0) {
      // Not now — but do not drop the edit: re-read the editor once the switch
      // window is over (an undo right after a re-bind used to keep the old dot).
      clearTimeout(STATE.localeLintRetryTimer);
      STATE.localeLintRetryTimer = setTimeout(() => rememberActiveLocaleHtml(STATE.overlayEditor?.getValue?.() || ''), Math.max(400, waitMs + 150));
      return;
    }
    if (STATE.localeHtmlCache[code] === html) return;
    STATE.localeHtmlCache[code] = String(html || '');
    scheduleLocaleLint();
  }

  function rememberLocaleHtmlMap(htmlByLocale = {}, existing = null) {
    for (const [locale, html] of Object.entries(htmlByLocale)) STATE.localeHtmlCache[String(locale).toUpperCase()] = String(html || '');
    if (Array.isArray(existing) && existing.length) {
      const keep = new Set(existing.map((code) => String(code).toUpperCase()));
      for (const code of Object.keys(STATE.localeHtmlCache)) if (!keep.has(code)) delete STATE.localeHtmlCache[code];
    }
    scheduleLocaleLint(0);
  }

  function scheduleLocaleLint(delayMs = 500) {
    clearTimeout(STATE.localeLintTimer);
    STATE.localeLintTimer = setTimeout(runLocaleLintFromCache, delayMs);
  }

  function localeLintReference(codes) {
    return codes.find((code) => /^EN(?:$|[_-])/i.test(code)) || codes.find((code) => /^DEFAULT$/i.test(code)) || '';
  }

  // Another campaign in the same MoEngage tab (SPA): forget the previous email's locales.
  function resetLocaleLintForCampaign() {
    const campaign = String(location.pathname || '');
    if (STATE.localeLintCampaign === campaign) return;
    STATE.localeLintCampaign = campaign;
    STATE.localeHtmlCache = {};
    STATE.localeLint = null;
    STATE.localeLintKey = '';
  }

  function localeAutoCheckEnabled() {
    try { return root.localStorage?.getItem('retkit-mo-locale-autocheck') !== 'off'; } catch { return true; }
  }

  // Dots must be there without a click: once per campaign, when RetKit is idle,
  // walk every locale (the same walk as «Check all locales») and paint the tabs.
  function scheduleAutoLocaleLint(attempt = 0) {
    resetLocaleLintForCampaign();
    if (!localeAutoCheckEnabled() || STATE.localeLintAutoKey === STATE.localeLintCampaign) return;
    clearTimeout(STATE.localeLintAutoTimer);
    STATE.localeLintAutoTimer = setTimeout(async () => {
      if (!document.getElementById(IDS.workspace)) return;
      const busy = STATE.dirty || STATE.applying || STATE.pendingApply || STATE.multiLocaleBusy
        || Date.now() < (Number(STATE.localeSwitchUntil) || 0);
      if (busy) { if (attempt < 20) scheduleAutoLocaleLint(attempt + 1); return; }
      STATE.localeLintAutoKey = STATE.localeLintCampaign;
      try {
        diagBreadcrumb('locale.lint.auto', { campaign: STATE.localeLintCampaign });
        await lintAllLocales({ walk: true });
      } catch (error) {
        diagBreadcrumb('locale.lint.auto-failed', { reason: error?.message || String(error) });
      }
    }, attempt ? 2000 : 2500);
  }

  function runLocaleLintFromCache() {
    const lint = localeLintCore();
    if (!lint) return null;
    const cache = STATE.localeHtmlCache;
    const codes = Object.keys(cache);
    const refCode = localeLintReference(codes);
    if (!refCode || codes.length < 2) {
      STATE.localeLint = null;
      STATE.localeLintKey = '';
      applyLocaleLintMarks();
      return null;
    }
    const key = `${lint.fingerprint(cache)}|${localeLintIgnored().length}`;
    if (key !== STATE.localeLintKey || !STATE.localeLint) {
      try {
        STATE.localeLint = lint.lintHtml({ htmlByLocale: cache, refCode, ignore: localeLintIgnored() });
        STATE.localeLintKey = key;
      } catch (error) {
        STATE.localeLint = null;
        diagIncident('locale_lint_failed', error?.message || String(error), { localeCount: codes.length });
      }
    }
    applyLocaleLintMarks();
    if (document.getElementById(IDS.localeLintPopover)) renderLocaleLintPopover(true);
    return STATE.localeLint;
  }

  function localeLintLines(code, limit = 12) {
    const list = (STATE.localeLint?.issues || []).filter((item) => String(item.locale).toUpperCase() === code);
    const lines = list.slice(0, limit).map((item) => `${item.severity === 'error' ? '●' : '○'} ${item.code}: ${item.message}${item.sample ? ` «${item.sample}»` : ''}`);
    if (list.length > limit) lines.push(`… ещё ${list.length - limit}`);
    return lines;
  }

  function applyLocaleLintMarks() {
    const result = STATE.localeLint;
    const strip = document.getElementById(IDS.localeStrip);
    for (const tab of strip?.querySelectorAll?.('.rk-v052-locale-tab') || []) {
      const code = String(tab.dataset.rkLocale || '').toUpperCase();
      const verdict = code ? result?.locales?.[Object.keys(result.locales).find((key) => key.toUpperCase() === code)] : null;
      if (!verdict || verdict.status === 'ok') {
        delete tab.dataset.rkLint;
        if (tab.dataset.rkLintTitle) { tab.title = tab.dataset.rkLintTitle; delete tab.dataset.rkLintTitle; }
        continue;
      }
      tab.dataset.rkLint = verdict.status;
      if (!tab.dataset.rkLintTitle) tab.dataset.rkLintTitle = tab.title || '';
      tab.title = [`${code}: ошибок ${verdict.errors}, предупреждений ${verdict.warnings}`, ...localeLintLines(code, 8)].join('\n');
    }
    const button = document.getElementById(IDS.localeLintButton);
    if (button) {
      button.classList.remove('rk-lint-error', 'rk-lint-warn', 'rk-lint-ok');
      if (!result) {
        button.textContent = '🌐 Locales';
        button.title = 'Проверка локалей: язык, перевод, пропуски, черновой мусор. Нажмите — проверю все локали.';
      } else {
        const errors = result.issues.filter((item) => item.severity === 'error').length;
        const warnings = result.issues.length - errors;
        button.classList.add(errors ? 'rk-lint-error' : warnings ? 'rk-lint-warn' : 'rk-lint-ok');
        button.textContent = errors ? `🌐 Locales ${errors}` : warnings ? `🌐 Locales ${warnings}` : '🌐 Locales ✓';
        button.title = result.summary;
      }
    }
  }

  async function lintAllLocales({ walk = true } = {}) {
    const lint = localeLintCore();
    if (!lint) throw new Error('locale-lint is not loaded');
    const bridge = multiLocaleBridge();
    if (walk && bridge?.readLocaleHtmlFast) {
      for (let i = 0; i < 100 && STATE.multiLocaleBusy; i += 1) await sleep(150);
      if (STATE.multiLocaleBusy) throw new Error('RetKit is busy with another across-locales action');
      let locales = [];
      try { locales = [...new Set((await Promise.resolve(bridge.listLocales?.())) || [])].map(String).filter(Boolean); } catch {}
      if (!locales.length) locales = knownMultiLocaleCodesFromUi();
      if (!locales.length) throw new Error('No MoEngage locales are visible');
      let origin = '';
      try { origin = String(await Promise.resolve(bridge.getActiveLocale?.() || '')); } catch {}
      const viewState = captureEditorViewState();
      const flush = await flushBeforeLocaleSwitch();
      STATE.localeSwitchUntil = 0;
      if (!flush.ok) throw new Error(flush.reason);
      const htmlByLocale = {};
      setMultiLocaleBusy(true, `Checking locales 0/${locales.length}…`);
      status(`Checking ${locales.length} locales…`, 'neutral');
      try {
        let previous = null;
        for (let index = 0; index < locales.length; index += 1) {
          setMultiLocaleLoading(`Checking locales ${index + 1}/${locales.length}…`);
          const read = await readLocaleForWalk(bridge, locales[index], previous);
          previous = String(read.html || '');
          htmlByLocale[locales[index]] = previous;
        }
      } finally {
        if (origin) await restoreMultiLocaleOrigin(origin);
        await restoreEditorViewStateAfterNativeWork(viewState);
        setMultiLocaleBusy(false);
      }
      for (const [locale, html] of Object.entries(htmlByLocale)) STATE.localeHtmlCache[String(locale).toUpperCase()] = html;
      const keep = new Set(locales.map((code) => code.toUpperCase()));
      for (const code of Object.keys(STATE.localeHtmlCache)) if (!keep.has(code)) delete STATE.localeHtmlCache[code];
    }
    clearTimeout(STATE.localeLintTimer);
    const result = runLocaleLintFromCache();
    if (result) status(`Locales: ${result.summary}`, result.ok ? (result.issues.length ? 'warn' : 'ok') : 'error');
    else status('Locale check needs the EN (or DEFAULT) locale and at least one more', 'warn');
    return result;
  }

  async function aiLintLocales({ walk = true, detail = 'errors', locale = '' } = {}) {
    const lint = localeLintCore();
    const before = STATE.localeLintKey;
    const result = await lintAllLocales({ walk });
    if (!result) return { ok: false, report: 'Нужны EN (или DEFAULT) и хотя бы ещё одна локаль.' };
    const unchanged = Boolean(before) && before === STATE.localeLintKey;
    return {
      ok: result.ok,
      unchanged,
      fingerprint: STATE.localeLintKey,
      report: unchanged && detail !== 'all' && !locale ? `unchanged · ${result.summary}` : lint.format(result, { detail, locale: locale ? String(locale).toUpperCase() : undefined }),
    };
  }

  // «Не ошибка» — по письму (кампании): тот же случай скрыт во всех его локалях.
  function localeLintIgnoreKey() { return `retkit-mo-lint-ignore:${String(location.pathname || '')}`; }
  function localeLintIgnored() {
    try { const list = JSON.parse(root.localStorage?.getItem(localeLintIgnoreKey()) || '[]'); return Array.isArray(list) ? list : []; } catch { return []; }
  }
  function setLocaleLintIgnored(list) {
    try { root.localStorage?.setItem(localeLintIgnoreKey(), JSON.stringify([...new Set(list.filter(Boolean))])); } catch {}
    STATE.localeLintKey = '';
    runLocaleLintFromCache();
    if (document.getElementById(IDS.localeLintPopover)) renderLocaleLintPopover(true);
  }

  /** Куски текста ошибки, по которым её искать в коде: целиком, начало, первые слова, длинное слово. */
  function issueNeedles(item) {
    const full = String(item.text || item.sample || '').replace(/…$/, '').replace(/\s+/g, ' ').trim();
    const words = full.split(' ').filter(Boolean);
    const longest = [...words].sort((a, b) => b.length - a.length)[0] || '';
    return [...new Set([full, full.slice(0, 40), words.slice(0, 6).join(' '), words.slice(0, 3).join(' '), longest])]
      .filter((needle) => needle && needle.length >= 3);
  }

  /** Клик по ошибке: открыть локаль, выделить место в коде и показать его в превью. */
  async function revealLocaleIssue(item) {
    const target = String(item.locale).toUpperCase();
    try {
      if (target !== currentBridgeLocale()) {
        const flush = await flushBeforeLocaleSwitch();
        if (flush && flush.ok === false) { status(flush.reason, 'error'); return; }
        await Promise.resolve(multiLocaleBridge()?.switchLocale?.(target, { preferNative: true, rebind: true }));
        await sleep(350);
      }
      const editor = STATE.overlayEditor;
      const source = editor?.getValue?.() || '';
      const needles = issueNeedles(item);
      let found = null;
      for (const needle of needles) {
        const variants = [needle, needle.replace(/ /g, '&nbsp;'), needle.replace(/&/g, '&amp;')];
        for (const variant of variants) {
          const index = source.indexOf(variant);
          if (index !== -1) { found = { index, needle: variant }; break; }
        }
        if (found) break;
      }
      if (editor && found) {
        const from = editor.posFromIndex(found.index);
        const to = editor.posFromIndex(found.index + found.needle.length);
        updateSearchHighlights(found.needle, found.index);
        editor.setSelection(from, to);
        editor.scrollIntoView({ from, to }, 140);
      }
      // Превью: самый маленький элемент, где есть этот текст.
      const doc = document.getElementById(IDS.previewFrame)?.contentDocument;
      const norm = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
      let best = null;
      if (doc) {
        for (const needle of needles.map(norm)) {
          for (const el of doc.querySelectorAll('p,td,span,a,b,strong,h1,h2,h3,h4,li,div')) {
            const text = norm(el.textContent);
            if (text.includes(needle) && (!best || text.length < norm(best.textContent).length)) best = el;
          }
          if (best) break;
        }
      }
      if (best) {
        best.scrollIntoView({ block: 'center' });
        const before = best.style.outline;
        best.style.outline = '3px solid #ff4d5a';
        setTimeout(() => { best.style.outline = before; }, 2600);
      }
      status(found || best ? `${target}: ${item.code} — показано в коде и в превью` : `${target}: место не нашлось — текст «${item.sample || ''}»`, found || best ? 'ok' : 'warn');
    } catch (error) { status(`Could not open ${target}: ${error?.message || error}`, 'error'); }
  }

  function renderLocaleLintPopover(forceOpen = false) {
    const existing = document.getElementById(IDS.localeLintPopover);
    if (existing && !forceOpen) { existing.remove(); return; }
    existing?.remove();
    closeFloatingPopovers(IDS.localeLintPopover);
    const pop = document.createElement('div');
    pop.id = IDS.localeLintPopover;
    pop.className = 'rk-popover';
    const head = document.createElement('div');
    head.className = 'rk-popover-head';
    head.innerHTML = '<strong>Locales</strong>';
    const run = makeButton('Check all locales', async () => {
      run.disabled = true;
      try { await lintAllLocales({ walk: true }); }
      catch (error) { status(`Locale check failed: ${error?.message || error}`, 'error'); }
      finally { run.disabled = false; renderLocaleLintPopover(true); }
    }, { title: 'Пройти по всем локалям MoEngage и проверить каждую' });
    const auto = document.createElement('label');
    auto.className = 'rk-lint-auto';
    auto.title = 'Проверять все локали автоматически, когда RetKit открывает письмо';
    const autoBox = document.createElement('input');
    autoBox.type = 'checkbox';
    autoBox.checked = localeAutoCheckEnabled();
    autoBox.addEventListener('change', () => { try { root.localStorage?.setItem('retkit-mo-locale-autocheck', autoBox.checked ? 'on' : 'off'); } catch {} });
    auto.append(autoBox, document.createTextNode(' auto'));
    head.append(auto, run, makeButton('×', () => pop.remove()));
    pop.appendChild(head);
    const result = STATE.localeLint;
    const summary = document.createElement('div');
    summary.className = 'rk-lint-summary';
    summary.textContent = result ? result.summary : 'Ещё не проверено: нажмите «Check all locales». Эталон — EN.';
    pop.appendChild(summary);
    if (result && !result.issues.length) {
      const empty = document.createElement('div');
      empty.className = 'rk-empty';
      empty.textContent = 'Все локали в порядке: язык, перевод, переменные, без чернового мусора.';
      pop.appendChild(empty);
    }
    for (const item of (result?.issues || []).slice(0, 200)) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'rk-issue-row';
      const dot = document.createElement('span');
      dot.className = 'rk-issue-severity';
      dot.dataset.severity = item.severity === 'error' ? 'error' : 'warning';
      const text = document.createElement('span');
      text.textContent = `${item.code}: ${item.message}${item.sample ? ` «${item.sample}»` : ''}`;
      const where = document.createElement('span');
      where.className = 'rk-issue-line';
      where.textContent = String(item.locale);
      const ignore = document.createElement('span');
      ignore.className = 'rk-lint-ignore';
      ignore.textContent = '☐ игнор';
      ignore.title = 'Это не ошибка — скрыть этот случай во всех локалях этого письма';
      ignore.addEventListener('click', (event) => {
        event.stopPropagation();
        setLocaleLintIgnored([...localeLintIgnored(), item.key]);
        status('Скрыто во всех локалях этого письма. Вернуть — «Показать скрытые» внизу списка', 'ok');
      });
      row.append(dot, text, where, ignore);
      row.addEventListener('click', () => { void revealLocaleIssue(item); });
      pop.appendChild(row);
    }
    if (result?.ignored) {
      const hidden = document.createElement('div');
      hidden.className = 'rk-lint-summary';
      hidden.append(document.createTextNode(`Скрыто как «не ошибка»: ${result.ignored}. `));
      hidden.appendChild(makeButton('Показать скрытые', () => setLocaleLintIgnored([]), { title: 'Вернуть все скрытые случаи этого письма' }));
      pop.appendChild(hidden);
    }
    document.body.appendChild(pop);
  }

  root.__RetKitAiWorkspaceApi = {
    acrossLocales: aiAcrossLocales,
    lintLocales: aiLintLocales,
    getLocaleLint: () => (STATE.localeLint ? JSON.parse(JSON.stringify(STATE.localeLint)) : null),
    getCurrentHtml: () => STATE.overlayEditor?.getValue?.() || '',
    setHtml: aiSetHtml,
    getSelectedSource: aiGetSelectedSource,
    getValidatorIssues: () => (STATE.validatorIssues || []).map((issue) => ({ ...issue })),
    getPreviewDom: aiGetPreviewDom,
    getPreviewScreenshot: aiGetPreviewScreenshot,
    getPreviewMode: () => STATE.previewMode,
    getEmailIdentity,
    getSubject: () => root.__RetKitMoEngageBridgeApi?.getSubject?.() || '',
    setSubject: (value) => root.__RetKitMoEngageBridgeApi?.setSubject?.(value) || false,
    getActiveLocale: () => root.__RetKitMoEngageBridgeApi?.getActiveLocale?.() || '',
    listLocales: () => root.__RetKitMoEngageBridgeApi?.listLocales?.() || [],
    listAvailableLocales: () => root.__RetKitMoEngageBridgeApi?.listAvailableLocales?.() || [],
    addLocales: (locales) => root.__RetKitMoEngageBridgeApi?.addLocales?.(locales) || { ok: false, reason: 'MoEngage locale bridge unavailable' },
    removeLocale: (locale) => root.__RetKitMoEngageBridgeApi?.removeLocale?.(locale) || { ok: false, reason: 'MoEngage locale bridge unavailable' },
    getLocaleHtml: (locale) => root.__RetKitMoEngageBridgeApi?.getLocaleHtml?.(locale) || '',
    setLocaleHtml: (locale, html, options) => root.__RetKitMoEngageBridgeApi?.setLocaleHtml?.(locale, html, options) || { ok: false, reason: 'MoEngage locale bridge unavailable' },
    switchLocale: (locale) => root.__RetKitMoEngageBridgeApi?.switchLocale?.(locale) || false,
  };

  function installKeyboardShortcuts() {
    document.addEventListener('keydown', (event) => {
      const workspace = document.getElementById(IDS.workspace);
      if (!workspace) return;
      const key = event.key.toLowerCase();

      if (event.metaKey && event.altKey && key === 'f') {
        event.preventDefault();
        event.stopPropagation();
        openFindBar(true);
        return;
      }
      if (event.ctrlKey && key === 'h') {
        event.preventDefault();
        event.stopPropagation();
        openFindBar(true);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && key === 'f') {
        event.preventDefault();
        event.stopPropagation();
        openFindBar(false);
        return;
      }
      if (event.key === 'Escape' && event.shiftKey) {
        closeWorkspace();
      }
    }, true);
  }

  function boot() {
    injectStyle();
    installKeyboardShortcuts();
    root.addEventListener?.('resize', scheduleWorkspaceLayoutRefresh);
    STATE.launcherRoute = currentRouteKey();
    syncLauncherPresence();
    STATE.launcherTimer = root.setInterval?.(syncLauncherPresence, 800) || null;
    root.addEventListener?.('popstate', syncLauncherPresence);
    root.addEventListener?.('hashchange', syncLauncherPresence);
    root.addEventListener?.('beforeunload', () => {
      if (STATE.launcherTimer) root.clearInterval?.(STATE.launcherTimer);
    }, { once: true });
    console.log('[RetKit] MoEngage workspace v0.13.19 loaded');
    // ⚙ и × над кнопками: где на экране (углы, перетаскивание) и свернуть в язычок (src/ucc/dock.js).
    try { if (typeof RetKitDock !== 'undefined') RetKitDock.mount({ ids: ['retkit-mo-launcher', 'retkit-mo-ucc-fab'], windows: ['retkit-mo-ucc-pop'] }); } catch {}
  }

  boot();
})(typeof globalThis !== 'undefined' ? globalThis : this);

/*! RetKit replace-across — one smart find/replace core for every RetKit tool
 *  (RetKit for MoEngage, Retention Future Studio, model tools).
 *  Pure logic, no DOM. Source of truth: retkit-moeng/src/shared/replace-across.js
 *
 *  Modes:
 *   - 'text'     : literal text, but & and &amp; are the same (and the
 *                  replacement keeps the encoding of what it replaces);
 *   - 'filename' : for images/files — finds every URL that ends with the same
 *                  file name (icon1.png) even if each locale uploaded it to a
 *                  different path, and replaces the whole URL.
 */
(function (root) {
  'use strict';

  const MAX_HITS = 20;
  const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const encodeAmp = (s) => String(s).replace(/&(?!(?:amp|lt|gt|quot|apos|#39|#\d+|#x[0-9a-f]+);)/gi, '&amp;');
  const decodeAmp = (s) => String(s).replace(/&amp;/gi, '&');
  const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i;

  function fileNameOf(value) {
    const text = String(value || '').trim().split(/[?#]/)[0];
    const name = text.split('/').pop() || '';
    return /\.[a-z0-9]{2,5}$/i.test(name) ? name : '';
  }

  // Can the filename mode help? (the query is an image URL or an image file name)
  function looksLikeImage(find) {
    return IMAGE_EXT.test(fileNameOf(find));
  }

  function variants(find) {
    const needle = String(find || '');
    if (!needle) return [];
    const list = [
      { needle, encode: (r) => r },
      { needle: encodeAmp(needle), encode: encodeAmp },
      { needle: decodeAmp(needle), encode: decodeAmp },
    ];
    const seen = new Set();
    return list.filter((v) => v.needle && !seen.has(v.needle) && seen.add(v.needle))
      .sort((a, b) => b.needle.length - a.needle.length);
  }

  // Text mode is "what a person sees": the same text matches however the
  // HTML spells it — & / &amp;, ' / &#39; / &apos;, " / &quot;, a space /
  // &nbsp; / a line break with indentation (code view re-wraps long text).
  const SPACE_RE = '(?:[\\s\\u00a0]|&nbsp;|&#160;|&#xa0;)+';
  const CHAR_RE = {
    '&': '(?:&amp;|&)',
    "'": "(?:'|&#39;|&#x27;|&apos;)",
    '"': '(?:"|&quot;|&#34;|&#x22;)',
  };
  function decodeQuery(text) {
    return String(text)
      .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ')
      .replace(/&#39;|&#x27;|&apos;/gi, "'")
      .replace(/&quot;|&#34;|&#x22;/gi, '"')
      .replace(/&amp;/gi, '&');
  }
  function textPattern(find) {
    const plain = decodeQuery(find);
    if (!plain.trim()) return escapeRegExp(find);
    let out = '';
    for (const part of plain.split(/([\s\u00a0]+)/)) {
      if (!part) continue;
      if (/^[\s\u00a0]+$/.test(part)) { out += SPACE_RE; continue; }
      for (const ch of part) out += CHAR_RE[ch] || escapeRegExp(ch);
    }
    return out;
  }
  // The replacement is written in the same spelling as the text it replaces.
  function encoderFor(hit) {
    const steps = [];
    if (/&amp;/i.test(hit)) steps.push(encodeAmp);
    else if (/&(?!(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);)/i.test(hit)) steps.push(decodeAmp);
    const apos = (hit.match(/&#39;|&#x27;|&apos;/i) || [])[0];
    if (apos) steps.push((r) => r.replace(/'/g, apos));
    if (/&quot;/i.test(hit)) steps.push((r) => r.replace(/"/g, '&quot;'));
    return (r) => steps.reduce((value, step) => step(value), String(r));
  }

  // Returns { re, encodeFor(hit) } or null.
  function compile(find, mode = 'text') {
    if (mode === 'filename') {
      const name = fileNameOf(find);
      if (!name) return null;
      const re = new RegExp(`(?:https?:)?//[^\\s"'()<>]*?/${escapeRegExp(name)}(?:[?#][^\\s"'()<>]*)?(?=[\\s"'()<>]|$)`, 'gi');
      return { re, encodeFor: (hit) => (/&amp;/i.test(hit) ? encodeAmp : (r) => r) };
    }
    const needle = String(find || '');
    if (!needle) return null;
    return { re: new RegExp(textPattern(needle), 'g'), encodeFor: encoderFor };
  }

  function kindAt(text, index) {
    const before = text.slice(Math.max(0, index - 60), index).toLowerCase();
    if (/\bsrc(?:set)?\s*=\s*["']?[^"'>]*$/.test(before)) return 'image';
    if (/url\(\s*["']?[^)"']*$/.test(before)) return 'background';
    if (/\bhref\s*=\s*["']?[^"'>]*$/.test(before)) return 'link';
    if (/<[^>]*$/.test(before)) return 'attribute';
    return 'text';
  }

  // { count, hits: [{ index, match, kind, before, after }] }
  function scan(text, find, options = {}) {
    const source = String(text ?? '');
    const compiled = compile(find, options.mode);
    const out = { count: 0, hits: [] };
    if (!compiled) return out;
    const radius = Number(options.radius) || 40;
    for (const m of source.matchAll(compiled.re)) {
      out.count += 1;
      if (out.hits.length < (options.maxHits || MAX_HITS)) {
        out.hits.push({
          index: m.index,
          match: m[0],
          kind: kindAt(source, m.index),
          before: source.slice(Math.max(0, m.index - radius), m.index),
          after: source.slice(m.index + m[0].length, m.index + m[0].length + radius),
        });
      }
    }
    return out;
  }

  function countIn(text, find, options = {}) {
    const compiled = compile(find, options.mode);
    if (!compiled) return 0;
    return (String(text ?? '').match(compiled.re) || []).length;
  }

  // Single pass: a replacement that contains the needle is never re-matched.
  function replaceIn(text, find, replacement, options = {}) {
    const source = String(text ?? '');
    const compiled = compile(find, options.mode);
    if (!compiled) return { value: source, count: 0 };
    let count = 0;
    const value = source.replace(compiled.re, (hit) => {
      count += 1;
      return compiled.encodeFor(hit)(String(replacement ?? ''));
    });
    return { value, count };
  }

  // ── Studio shape: code + namespaces { id, name, builtin?, locales: { code: [blocks] } } ──
  function plan({ code = '', namespaces = [], find = '', mode = 'text' } = {}) {
    const result = { find: String(find || ''), mode, code: null, locales: [], total: 0, editableTotal: 0 };
    if (!result.find) return result;
    const codeScan = scan(code, find, { mode });
    result.code = { count: codeScan.count, hits: codeScan.hits };
    result.total += codeScan.count;
    result.editableTotal += codeScan.count;
    for (const ns of namespaces || []) {
      if (!ns || !ns.locales) continue;
      for (const [locale, blocks] of Object.entries(ns.locales)) {
        const list = Array.isArray(blocks) ? blocks : [];
        let count = 0;
        const hits = [];
        const blockIndexes = [];
        list.forEach((block, index) => {
          const s = scan(block, find, { mode, maxHits: 5 });
          if (!s.count) return;
          count += s.count;
          blockIndexes.push(index);
          for (const hit of s.hits) if (hits.length < 5) hits.push({ ...hit, block: index });
        });
        if (!count) continue;
        const locked = Boolean(ns.builtin);
        result.locales.push({ nsId: ns.id, nsName: ns.name, locale, count, blockIndexes, hits, locked });
        result.total += count;
        if (!locked) result.editableTotal += count;
      }
    }
    result.locales.sort((a, b) => (a.nsName === b.nsName ? a.locale.localeCompare(b.locale) : a.nsName.localeCompare(b.nsName)));
    return result;
  }

  // selection: { code: bool, locales: Set|Array of 'nsId|locale' }
  // replacements: optional own value per place: { code: '…', 'nsId|locale': '…' }
  function apply({ code = '', namespaces = [], find = '', replacement = '', mode = 'text', selection = {}, replacements = null } = {}) {
    const out = { code, codeCount: 0, patches: [], undo: { code, locales: [] }, total: 0 };
    const own = replacements && typeof replacements === 'object' ? replacements : {};
    const valueFor = (key) => (Object.prototype.hasOwnProperty.call(own, key) ? String(own[key]) : replacement);
    if (selection.code) {
      const r = replaceIn(code, find, valueFor('code'), { mode });
      out.code = r.value;
      out.codeCount = r.count;
      out.total += r.count;
    }
    const wanted = selection.locales instanceof Set ? selection.locales : new Set(selection.locales || []);
    for (const ns of namespaces || []) {
      if (!ns || ns.builtin || !ns.locales) continue;
      for (const [locale, blocks] of Object.entries(ns.locales)) {
        if (!wanted.has(`${ns.id}|${locale}`)) continue;
        const before = Array.isArray(blocks) ? blocks.slice() : [];
        let count = 0;
        const value = valueFor(`${ns.id}|${locale}`);
        const after = before.map((block) => {
          const r = replaceIn(block, find, value, { mode });
          count += r.count;
          return r.value;
        });
        if (!count) continue;
        out.patches.push({ nsId: ns.id, locale, blocks: after, count });
        out.undo.locales.push({ nsId: ns.id, locale, blocks: before });
        out.total += count;
      }
    }
    return out;
  }

  // ── MoEngage shape: { LOCALE: html } ──
  function planLocales(htmlByLocale = {}, find = '', options = {}) {
    return Object.entries(htmlByLocale || {}).map(([locale, html]) => {
      const s = scan(html, find, { mode: options.mode, maxHits: 5 });
      return { locale, count: s.count, hits: s.hits };
    });
  }

  root.RetKitReplaceAcross = {
    version: 2, MAX_HITS, fileNameOf, looksLikeImage, variants, scan, countIn, replaceIn, plan, apply, planLocales,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);

/*! RetKit locale-lint language models — GENERATED by scripts/vendor-locale-lint-data.mjs, do not edit.
 *  Trigram models from franc-all 7.2.0 (https://github.com/wooorm/franc),
 *  MIT License, Copyright (c) 2014 Titus Wormer <tituswormer@gmail.com>.
 *  The models are built from the Universal Declaration of Human Rights (copyright-free).
 *  Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 *  documentation files (the "Software"), to deal in the Software without restriction, including without limitation
 *  the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
 *  permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright
 *  notice and this permission notice shall be included in all copies or substantial portions of the Software.
 *  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED.
 */
(function (root) {
  'use strict';
  root.RetKitLocaleLintData = {"source":"franc-all 7.2.0","models":{"Latin":{"eng":"the| th| an|he |nd |ion|and| to|to |tio| of|on |of | in|al |ati|or |ght|igh|rig| ri|ne |ent|one|ll |is |as |ver|ed | be|e r|in |t t|all|eve|ht | or|ery|s t|ty | ev|e h|yon| ha|ryo|e a|be |his| fr|ng |d t|has| sh|ing| hi|sha| pr| co| re|hal|nal|y a|s a|n t|ce |men|ree|fre|e s|l b|nat|for|ts |nt |n a|ity|ry |her|nce|ect|d i| pe|pro|n o|cti| fo|e e|ly |es | no|ona|ny |any|er |re |f t|e o| de|s o| wi|ter|nte|e i|ons| en| ar|res|ers|y t|per|d f| a | on|ith|l a|e t|oci|soc|lit| as| se|dom|edo|eed|nti|s e|t o|oth|wit| di|equ|t a|ted|st |y o|int|e p| ma| so| na|l o|e c|ch |d a|enc|th |are|ns |ic | un| fu|tat|ial|cia| ac|hts|nit|qua| eq| al|om |e w|d o|f h|ali|ote|n e| wh|r t|sta|ge |thi|o a|tit|ual|an |te |ess| ch|le |ary|e f|by | by|y i|tec|uni|o t|o o| li|no | la|s r| su|inc|led|rot|con| pu| he|ere|imi|r a|ntr| st| ot|eli|age|dis|s d|tle|itl|hou|son|duc|edu| wo|ate|ble|ces|at | at| fa|com|ive|o s|eme|o e|aw |law|tra|und|pen|nde|unt|oun|n s|s f|f a|tho|ms | is|act|cie|cat|uca| ed|anc|wor|ral|t i| me|o f|ily|pri|ren|ose|s c|en |d n|l c|ful|rar|nta|nst| ag|l p|min|din|sec|y e| tr|rso|ich|hic|whi|cou|ern|uri|r o|tic|iti|igi|lig|rat|rth|t f|oms|rit|d r|ee |e b|era|rou|se |ay |rs | ho|abl|e u","deu":"en |er |der|ein| un|nd |und|ung|cht|ich| de|sch|ng | ge|ine|ech|gen|rec|che|ie | re|eit| au|ht |die| di| ha|ch | da|ver| zu|lic|t d|in |auf| ei| in| be|hen|nde|n d|uf |ede| ve|it |ten|n s|sei|at |jed| je| se|and|rei|s r|den|ter|ne |hat|t a|r h|zu |das|ode| od|as |es | an|fre|nge| we|n u|run| fr|ere|e u|lle|ner|nte|hei|ese| so|rde|wer|ige| al|ers|n g|hte|d d| st|n j|lei|all|n a|nen|ege|ent|bei|g d|erd|t u|ren|nsc|chu| gr|kei|ens|le |ben|aft|haf|cha|tli|ges|e s| si|men| vo|lun|em |r s|ion|te |len|gru|gun|tig|unt|uch|spr|n e|ft |ei |e f| wi| sc|r d|n n|geh|r g|dar|sta|erk| er|r e|sen|eic|gle| gl|lie|e e|tz |fen|n i|nie|f g|t w|des|chl|ite|ihe|eih|ies|ruc|st |ist|n w|h a|n z|e a| ni|ang|rf |arf|gem|ale|ati|on |he |t s|ach| na|end|n o|pru|ans|sse|ern|aat|taa|ehe|e d|hli|hre|int|tio|her|nsp|de |mei| ar|r a|ffe|e b|wie|erf|abe|hab|ndl|n v|sic|t i|han|ema|nat|ber|ied|geg|d s|nun|d f|ind| me|gke|igk|ieß| fa|igu|hul|r v|dig|rch|urc|dur| du|utz|hut|tra|aus|alt|bes|str|ell|ste|ger|r o|esc|e g|rbe|arb|ohn|r b|mit|d g|r w|ntl|sow|n h|nne|etz|raf|dlu| ih|lte|man|iem|erh|eru| is|dem|lan|rt |son|isc|eli|rel|n r|e i|rli|r i| mi|e m|ild|bil| bi|eme| en|ins|für| fü|gel|öff| öf|owi|ill|wil|e v|ric|f e","spa":" de|de |os | la| a |la | y |ón |ión|es |ere|rec|ien|o a|der|ció|cho|ech|en |a p|ent|a l|aci|el |na |ona|e d| co|as |da | to|al |ene| en|tod| pe|e l| el|ho |nte| su|per|a t|ad | ti|ers|tie| se|rso|son|e s| pr|o d|oda|te |cia|n d| es|dad|ida| in|ne |est|ion|cio|s d|con|a e| po|men| li|n e|nci|res|su |to |tra| re| lo|tad| na|los|a s| o |ia |que| pa|rá |pro| un|s y|ual|s e|lib|nac|do |ra |er |a d|ue | qu|e e|sta|nal|ar |nes|ica|a c|ser|or |ter|se |por|cci|io |del|l d|des|ado|les|one|a a|ndi| so| cu|s p|ale|s n|ame|par|ici|oci|una|ber|s t|rta|com| di|dos|e a|imi|o s|e c|ert|las|o p|ant|dic|nto| al|ara|ibe|enc|o e|s l|cas| as|e p|ten|ali|o t|soc|y l|n c|nta|so |tos|y a|ria|n t|die|a u| fu|no |l p|ial|qui|dis|s o|hos|gua|igu| ig| ca|sar|l t| ma|l e|pre| ac|tiv|s a|re |nad|vid|era| tr|ier|cua|n p|ta |cla|ade|bre|s s|esa|ntr|ecc|a i| le|lid|das|d d|ido|ari|ind|ada|nda|fun|mie|ca |tic|eli|y d|nid|e i|odo|ios|o y|esp|iva|y e|mat|bli|r a|drá|tri|cti|tal|rim|ont|erá|us |sus|end|pen|tor|ito|ond|ori|uie|lig|n a|ist|rac|lar|rse|tar|mo |omo|ibr|n l|edi|med| me|nio|a y|eda|isf|lo |aso|l m|ias|ico|lic|ple|ste|act|tec|ote|rot|ele|ura| ni|ie |adi|u p|seg|s i|un |und|a n|lqu|alq|o i|inc|sti| si|n s|ern","fra":" de|es |de |ion|nt |tio|et |ne |on | et|ent|le |oit|e d| la|e p|la |it | à |t d|roi|dro| dr| le|té |e s|ati|te |re | to|s d|men|tou|e l|ns | pe| co|son|que| au| so|e a|onn|out| un| qu| sa| pr|ute|eme| l’|t à| a |e e|con|des| pa|ue |ers|e c| li|a d|per|ont|s e|t l|les|ts |tre|s l|ant| ou|cti|rso|ou |ce |ux |à l|nne|ons|ité|en |un | en|er |une|n d|sa |lle| in|nte|e t| se|lib|res|a l|ire| d’| re|é d|nat|iqu|ur |r l|t a|s s|aux|par|nal|a p|ans|dan|qui|t p| dé|pro|s p|air| ne| fo|ert|s a|nce|au |ui |ect|du |ond|ale|lit| po|san| ch|és | na|us |com|our|ali|tra| ce|al |e o|e n|rté|ber|ibe|tes|r d|e r|its| di|êtr|pou|été|s c|à u|ell|int|fon|oci|soc|ut |ter| da|aut|ien|rai| do|iss|s n| ma|bli|ge |est|s o| du|ona|n p|pri|rs |éga| êt|ous|ens|ar |age|s t| su|cia|u d|cun|rat| es|ir |n c|e m| ét|t ê|a c| ac|ote|n t|ein| tr|a s|ndi|e q|sur|ée |ser|l n| pl|anc|lig|t s|n e|s i|t e| ég|ain|omm|act|ntr|tec|gal|ul | nu| vi|me |nda|ind|soi|st | te|pay|tat|era|il |rel|n a|dis|n s|pré|peu|rit|é e|t é|bre|sen|ill|l’a|d’a| mo|ass|lic|art| pu|abl|nta|t c|rot| on| lo|ure|l’e|ava|ten|nul|ivi|t i|ess|ys |ays| fa|ine|eur|rés|cla|tés|oir|eut|e f|utr|doi|ibr|ais|ins|éra|’en|iét|l e|s é|nté| ré|ssi| as|nse|ces|é a","ita":" di|to | in|ion|la | de|di |re |e d|ne | e |zio|rit|a d|one|o d|ni |le |lla|itt|ess| al|iri|dir|tto|ent|ell|i i|del|ndi|ere|ind|o a| co|te |tà |ti |a s|uo |e e|gni|azi| pr|idu|ivi|duo|vid|div|ogn| og| es|i e| ha|all|ale|nte|e a|men|ser| su| ne|e l|za |i d|per|a p|ha | pe| un|con|no |sse|li |e i| o | so| li| la|pro|ia |o i|e p|o s|i s|in |ato|o h|na |e s|a l|e o|nza|ali|tti|o p|ta |so |ber|ibe|lib|o e|un | a | ri|ua |il | il|nto|pri|el | po|una|are|ame| qu|a c|ro |oni|nel|e n| ad|ual|gli|sua|ond| re|a a|i c|ri |o o|sta|ita|i o| le|ad |i a|ers|enz|ssi|à e|ità|gua|i p|e c|io | pa|ter|soc|nal|ona|naz|ist|cia|rso|ver|a e|i r|tat|lle|sia| si|rio|tra|che| se|rtà|ert|anz|eri|tut|à d|he | da|al |ant|qua|on |ari|o c| st|oci|er |dis|tri|si |ed | ed|ono| tu|ei |dei|uzi|com|att|a n|opr|rop|par|nes|i l|zza|ese|res|ien|son| eg|n c|ont|nti|pos|int|ico|rà |sun|ial|lit|sen|pre|tta|dev|nit|era|eve|ll |l i| l |nda|ina|non| no|o n|ria|str|d a|art|se |ssu|ica|raz|ett|sci|gio|ati|egu| na|i u|utt|ve | ma|do |e r|ssa|sa |a f|n p|fon| ch|d u|rim| fo|a t| sc|trà|otr|pot|n i| cu|l p|ra |ezz|a o|ini|sso|dic|ltr|uni|cie| ra|i n|ruz|tru|ste| is|der|l m|a r|pie|lia|est|dal|nta| at|tal|ntr| pu|nno|ann|ten|vit|a v","nld":"en |an |de | de| he|ing|cht| en|der|van| va|ng |een|et |ech| ge| ee|n e|rec| re|n v|n d|nde|ver| be|er |ede|den| op|het|n i| te|lij|gen|zij| zi|ht |ijk|eli| in|t o| ve|op |and|ten|ke |ijn|e v|jn |ied| on|eft| ie|sch|n z|n o|aan|ft |eid|te |oor| we|ond|eef|ere|hee|id |in |rde|n w|t r|aar|rij|ord|wor|ens|of | of|hei|n g| vr| vo| aa|r h|hte| wo|n h|al |nd |vri|e o|ren|le |or |n a|jke|lle|eni|n b|ij |e e|g v| st|ige|die|e g|men|nge|t h|e b| za|e s|om |t e|ati|wel|erk|sta|ers| al| om|n t|zal|dig| me|ste|voo|ter|gin|re |ege|ge |g e|bes|nat| na|eke|che|ig |gel|nie|nst|e a|nig|est|e w|erw|r d|end|ona|d v|jhe|ijh|d e|ele| di|ie | do|del|n n|at |it | da|tie|e r|elk|ich|jk |vol|ijd|tel|min|len|str|lin|n s|per|t d|han| zo|hap|cha|wet| to|ven| ni|aat|ion|tio|taa|lke|eze|met|ard|waa|uit|sti|e n|doo|pen|eve|el |toe|ale|ien|ach|st |ns | wa|eme|nin|e d|bij| gr|n m|p v|esc|t w|ont|ite|man|ema| ma|nal|g o|rin|hed|t a|t v|beg|all|ijs|wij|rwi|e h| bi|gro|p d|rmi|erm|her|oon| pe|eit|kin|t z|iet|iem|e i|gem|igi| an|d o|r e|ete|e m|js | hu|oep|g z|edi|arb|zen|tin|ron|daa|teg|g t|raf|tra|eri|soo|nsc|t b| er|lan| la|ern|ar |lit|zon|d z|ze |dez|eho|d m|tig|loo|mee|ger|ali|gev|ije|ezi|gez|nli|l v|tij|eer| ar","nob":"er |og | og|en |til| ha| ti| re|ett| de|ing|ret|il |tt |et |lle|for|ar | en|ver|ell|om | fo|ng |har|r h|het|ler|lig| so|hve|t t| el|ter|nne|som|enh|and|de |av |nhv|ska| å | i |le |r r|den|e e| fr|ig |r s|nde|els|se |e o| er|enn| me| st|lse|al |re |fri|tte| sk|han|or | be| in|ke | av| ut|ghe|r e|esk|nge|te |es | på|ete|der|nin|ten|på |igh|ed |l å|kal|ge |unn| sa|ent|e s|eli|n s|rin|ne |g f|itt|sam|lik|gen|t s|end|jon|sjo|asj| an|r o|g s|t o|men| al| si|lin|mme|med|g o|ner|dig|n m|ren|nte|ige|inn|e f| gr|e r|r f| ve|sni|sky|g e|del|ens|und|res|det|isk|gru|ihe|rih|tig|tti|kte|ans|g t|tel| li| un|lan|nas|t i|m e|r u|ske|e m|ns |ekt|str|t e|ers|per|ale|kke| he|rel|run| ar|kap|mot| mo|all|eid|bei|rbe|arb|e t| vi|bes|g r|ven|s f|eri| må|n e|e g| na|nn |e d|kra| kr|ot |ndl|ere|erd|rit|ære|vis|ger|ffe|id |e a|ytt|kyt|g h| et|tes| sl|i s|må | la|dom|l e|n o| fa|rav|r k|t f|nes|vær|ta |sta|ste|å d|ndi|g d|bar|l f|isn|rvi|g a|vil|nnl|r m|t d|jen|dli|e b|gre|e h|ikk|el |l o|nal|ona|opp|r a|on |n a|noe| no|ute|erk|v p|ts |e i|dre|g m|ie |gan|erv|org|ser|tat|ang|at |t v|s o|tli|fen|an |e n|ik |g i|å s|lov| lo|r l|t a|lt |ove|aff|rdi|m s|l l|nse|r t|n h| pe|sli| gj| ik|d d|old|hol|ial|sia|osi|sos","swe":"ar |er |tt |ch |och| oc|ing|ätt|ill|rät|en | ti|til|för|ll | rä|nde| fö|var|et |and| en|ell| ha|om |het|lle|lig|de |nin| de|ng | in| fr|as |ler| el|gen|nva|und|att|env|r h| i |r r|ska|fri| so|har|der| at|ör |ter|all|t t| ut|den|ka |lla|som|av |sam|ghe|ga | sk| vi| av|ete|la |ens|t a| si|r s|iga|igh|tig| va|ig |a s| st|ion|ra |tti|a o| är|ten|ns |t e|na | be|han| un| an| sa|a f| la| gr| må|nge|n s|vis|lan|må |ati|nat| åt|an |nna| li| al|t f|ans|nsk|sni|gru|äll|tio|ad | me|isk|kli|s f|t i|stä|t s|ri |med|sta|h r|lik|da |dig|ta |r o|run|on | re|lag|tta|är |kap|a i|a r|änd|erv|n e|kte|n f|rvi|nom|itt|id | mo|sky|r e|ver|äns|vil|gt |igt| na|tan|uta|dra|t o|ro |isn| fa|kal|ihe|rih|erk|r u|e s|per|l v|vid|one|rel|ber|ran|ot |mot|ndl|d f|ed |ika|män|l s|bet|t b|dd |ydd|kyd|n o|s s|str|n m|tet|sin|r f| om|rna|int|r i|end|nad|l a|ap |ers|nda|t v|ent|rbe|arb| hä|ets|häl|amh|ckl|gar|nga|r m|je |rje|arj|n i|s e|lin|r t|i s|rän| pe|ilk|t l|ern|på | på|täl|d e|dom|ege|g e|tni|r a|lit|ras| så|lln|kil|ski|enn|i o|a d|erä|n a|ara| ge|äro|a m| ar|t d|ilj|els|yck| ve|g o|frå|nas|tra|ess|del|m s|liv|l l|in |v s|g a|ast|e e|val|son|rso|e t|age|nd | eg|ial|cia|oci|soc|upp|igi|eli|g s|rkl|gad|ndr|nte|öra","tur":" ve| ha|ve |ir |ler|hak| he|her|in |lar|r h|bir|ya |er |ak |kkı|akk|eti| ka| bi|eya|an |eri|iye|yet|ara|ek | ol|de |vey|ın |ır |nda|arı|esi|ını|dır| ta|tle|e h|ası|etl|e k| va|ı v|sın|ile|ne |rke|erk|ard|ine| sa|ınd|ini|k h|kın|ama|le |tin|rdı|var|a v| me|e m|na |sin|ere|k v| şa| bu|lan|kes|dir|rin|dan| ma|kı |mak|şah|da | te|mek| ge|nı | hi|nin|en |n h| se|lik|rle|ana|lma|e a|ı h|r ş|ill|si | de|aya|zdi|izd|aiz|hai|ret|hiç|ına| iş|e b| ba|kla|et | hü|rın|n k|ola|nma|e t| ya|eme|riy|n v|e i|a h|li |mil|eli|ket|ik |kar|irl|hür|im |evl|mes|e d|ahs|ma |rak|ala|let|lle|un | ed|rri|ürr|bu | mi|i v|dil| il| eş|n i|la |el |mal| mü| ko|e g|se | ki|mas|lek|mle|mem|n b|ili|e e|ser| iç|n s|din| di|es |mel|eke|tir|şit|eşi|r b|akl|yla|n m|len| ke|edi|oru|nde|re |ele|ni |tür|a k|eye|ık |ken|uğu| uy|eml|erd|ede|ame| gö|e s|i m|tim|i b|rde|rşı|arş|a s|it |t v|siy|ar |rme|est|bes|rbe|erb|te |alı| an|ndi|end|hsı|unm|rı |kor|nın| ce|maz|mse|ims|kim|iç | ay|a m|lam|ri |sız|a b|ade|n t|nam|lme|ilm|k g|il |tme|etm|r v|e v|n e|ğre|öğr| öğ|al |ıyl|olm|vle|şma|i s|ger|me | da|ind|lem|i o|may|cak|çin|içi|nun|kan|ye |e y|r t|az |ç k|ece|sı |eni| mu|ulu|und|den|lun| fa|şı |ahi|l v|r a|san|kat| so|enm| ev|iş ","ind":"an |ang|ng | da|ak | pe|ata| se| ke| me|dan| di| be|ber|kan|ran|hak|per|yan| ya|nga|nya|gan| at|ara| ha|eng|asa|ora|men|n p|n k|erh|rha|n d|ya |ap |at |as |tan|n b|ala|a d| or|a s|san|tas|eti|uk |pen|g b|set|ntu|n y|tia|iap|k m|eba|aan| un|n s|tuk|k a|p o|am |lam| ma|unt| de|ter|bas|beb|dak|end|i d|pun|mem|tau|dal|ama|keb|aka|ika|n m| ba|di |ma | sa|den|au |nda|n h|eri| ti|ela|k d|un |n a|ebe|ana|ah |ra |ida|uka| te|al |ada|ri |ole|tid|ngg|lak|leh|dap|a p|dil|g d|ena|eh |gar|na |ert|apa|um |tu |atu|a m|sam|ila|har|n t|asi|ban|erl|t d|bat|uat|ta |lan|adi|h d|neg| ne|kum|mas|nan|pat|aha| in|l d|emp|sem|rus|sua|ser|uan|era|ari|erb|kat|man|a b|g s|rta|ai |nny|n u|ung|ndi|han|uku|huk| hu|sa |ers|in | la|ka | su|ann|car|kes|aku|dip|i s|a a|erk|n i|lai|rga|aru|k h|i m|rka|a u|us |nak|emb|gga|nta|iba| pu|ind|s p|ent|mel|ina|min|ian|dar|ni |rma|lua|rik|ndu|lin|sia|rbu|g p|k s|da |aya|ese|u d|ega|nas|ar |ipe|yar|sya|ik |aga| ta|ain|ua |arg|uar|iny|pem|ut |si |dun|eor|seo|rak|ngs|ami|kel|ini|g t|dik|mer|emu|aks|rat|uru|ewa|il |enu|any|kep|pel|asu|rli|ia |dir|jam|mba|mat|pan|g m|ses|sar|das|kuk|bol|ili|u k|gsa|u p|a k|ern|ant|raa|t p|ema|mua|idi|did|t s|i k|rin|erm|esu|ger|elu|nja|enj|ga |dit","zlm":"an |ang| ke|ng | se| da|ada|ara|dan| pe|ran| be|ak |ber|hak|ata|ala|a s|ah |nya| me|da |per|n s|ya | di|kan|lah|n k|aan|gan|dal|pad|kep|a p|n d|erh|eba|nga|yan|rha| ya|nda|ora|tia|asa| ha|ama|epa| or|iap|ap |a b| at| ma|eti|ra |tau|n a|set|au | ba|pa | ad|n p|tan|p o|eng|a d|men|apa|h b|h d|dak|man|a a|ter| te|k k| sa|n b|ana|g a|end|leh|ole|a k|am |n y|aka|eh |lam|bas|beb|n m| un|pen|sa |keb|sam|n t| ti|ela|san|car|uan|ma |di |han|ega|ban|eri|at |sia|a m|ika|kes|ian|gar|seb|ta |mas|und|neg|nan|ngs|i d|erl|na |epe|emb|bar| la|atu|kla|pem|mem|emu|eca|sec|ngg|nny|any|bol|al |aha|gsa|ebe|ind|akl|n h|erk|ung|ena| bo|a t| ap|ers| de|in |tu |pun|as |agi|ann|g b|bag| ne|ain|hen| he|era|rat|sem| su|adi|lan|g s|dia|mat|ses|iad| ta|iha|g t|tin|k m|k h|i k|gi |i s|ing|uka|enu|den|lai|k d|ert|ti |rka|aja|rga|lua|ker|mel|dun|ndu|lin|rli|nak|ntu|esi|aya|un |uat|jua| in|rma|erm|ai |emp|kem|ri |dil|ua |uk |h m|l d|g m|mba|kat|ese|tik|ni |ini| an|mpu|ka |dar|mar|rja|erj|arg|u k|sua| ol|esa|dap|ar |g u|si |ent|g d| pu|awa|iri|dir|sal|gam|mbe|n i|har|a h|raa|ema|tar|i a|saa|ira|ari|pel|jar|laj|uju|tuj|rak|ura|uar|elu|t d|unt|il |wen|asi|gga|ipa|ksa|tuk|ula|sek|sas|ibu|rta|sep|rsa|nta|ati|ila|mua|yar","tgl":"ng |ang| pa|an |sa | ka| sa|at | ma| ng|apa|ala|ata|g p|pan|pag|ay | an| na|ara| at|tan|a p|pat|n a| ba|ga |awa|rap|kar|g k|aya|lan|g m|n n|g b|nga|mga| mg|a k|na |ama|n s|a a|gan|yan|gka| ta|may|tao|agk|asa|man|aka|ao |y m|ana|g a|nan|aha|kan|y k|baw|kal|a m|g n|ing|wat| y |t t|pam|a n|o y|ban| la|ali|san|wal|mag| o |g i|aga|lay|any|g s|in |nya|yon|kas|a s|isa|una|ong|aan|kat|t p| wa|ina|tay|ya |on |o m|ila|ag |nta|t n|aba|ili| ay|o a| ga|no |a i|gal|ant|han|t s|kap|kak|lah|ari|agt|agp|ran|g l|lin|as |lal|gaw|ans|to |ito| it|hay|wa |t m| is|pap|mam|nsa|ahi|nag|bat|lip|gta| di|gay|gpa|pin| si|ngk|ung|aki|y n|iti|tat|ano|yaa|y s|mal|hat|kai|sal|hin|uma|mak|di |agi|pun|ihi|a l|i a|ira|gga|nah|s n|ap | ha|usa|nin|o p|gin|ipu|ika|ngi|i n|lag|la |y p|ini|g t|uka|nap| tu|a g|tas|aru|ipa| ip|li |al |n o|a o|t k|alo| pi|sin|syo|asy|ita|aho|nar|par|o s|pak|t a|uha|sas|gsa|ags|kin|a h|iba|lit|ula|o n|nak|a t| bu|duk|kab|sam|g e|ain|ami|mas|lab|ani|kil|it | al|agb|buh|a b|g g|ba | ib|iyo|ri |yag|ad | da|edu| ed|anl|ma |ais|iga|mba|tun|ipi| ki|od |ayu| li|lih|sar|gi |g w|pah|wir|oob|loo|agg|nli|bay|map|git|mil|ok |hon|ngg|sah|iya|pas|g h|agl|tar|ngu|amb|uku|ayo|s a|p n|n m|rus|i m|l a|abu| aa","vie":"ng |̣c |́c | qu|à | th|nh | ng|̣i |̀n |và| va| nh|uyê| ph|quy| ca|ền|yề|̀nh|̀i |̣t | ch|ó | tr|ngư|i n| gi|gươ|ời|ườ|́t | co|ượ| cu|ác|ự |ợc| kh| đư|đươ| tư|có| ha|ông|c t| đê|n t|i đ|ìn|̀u |cá|gia|́i |ọi|mọ| mo|ều|iệ|đề|u c|như|pha| ba| bi|ất|̉a |ủa|củ|hôn| đô|g t|́ q|̃ng| ti|tự|t c|̣n | la|n đ|n c|n n|hiê|ch |ay |hay| vi|ân | đi| na|bả| ho|do | do| tô| hi|ội|há|ị |nà|̀ t|ới|hân| mô|́p |àn|̣ d|́ch|̣p |̀o |ào|khô|́n |ột|mộ| hô|ia |ốc|c h|hữ|i v|g n|́ng|uố|quô|h t|ôn |ên |n v|nhâ|̣ t| bâ|i c|g v|̉ng|iế|c c|ật|thư|hư |ướ|̉n | vơ| cô|c đ| đo| sư|t t|ộc|ữn|vớ| vê|ả |̣ng|g đ|̉o |ảo|uậ| đa|bị|là|sự|bấ|hà|hộ|i t|ản|hươ|̀ng|tro|̉m |o v| mi|ể |ục|i h|ức|áp|g c|̃ h|iá|n b|̉i |a m|h c|côn|ện|ớc|hạ|độ| du| cư|a c|n h|tha|ã | xa|́o |áo|ín|̀y |g b| hư|g h|ong|ron|̀ c|cho|̀ n|mì|ực|h v|c b| lu|i b|ệ |ai |ế |̣ c|xã|kha|c q|iể|tộ|ối|đố|á |hoa|o h|h đ|cả|n l|họ|tiê|y t|̉ c|ại|án|̀ đ|oà|y đ|chi|̉ n|phâ|ề |thu|iên|dụ|o c|i m|luâ|c p|ốn|c l|́ c|ũn|cũ|c g|c n|qua|n g|c m|o n|ải|hả|́ t|ho |về| tâ| hơ|o t|ở |hứ|hì|viê|̀m |̉ t|đó|thô|ứ |cứ|hí|́nh|ày|ởn|ưở| bă|tri| ta|m v|c v|ợp|hợ|h m| nư|ết|thi|ặc|ngh|uy ","azj":" və|və |ər |ir | hə| bi| hü| ol|üqu|hüq|quq|na |in |lar|hər|də | şə|bir|lər|lik|mal|r b|lma|r h| tə|əxs|şəx|ən |dir|uqu|una|an |ali|a m| ma|ikd|ini|r ş|dən|ar |ilə|qun|aq |ası| ya|mək|yət| mə| mü|kdi|əsi|ək |ilm|nin|ndə|olm|əti|ə y|sin|xs |nda|lmə|yyə|i v| qa| az|olu|iyy|ya |ind|zad|qla|ün |ni |lə |tin|n m|aza|arı|ət |n t|maq|lun|lıq|ə b|un |nun|q v|n h|dan|ın | et|tmə|ərə| öz|da |ə v| on|ə a|ına|ını|bil|a b|sı |il |əmi|ara|si | di|ə m|əri|rlə| va|ə h|etm|ığı|ama|dlı|adl|rin|bər|rın|n i|müd|nın| he|mas|ik |n a|dil|alı|irl|ələ|üda|sın|ınd|xsi|li |ə d|nə | bə|əya| in|ə i|lət| sə|nı | iş|anı|eç |heç|q h|eyn|ə e|dır| da|asi|rı |iş |ifa|lığ|i s|fiə|afi|daf| ed|məz|u v|kil| ha|ola|n v|əni|ır |uq |unm| bu| as|sia|osi|sos|ili|ıdı|lıd|nma|ıq |inə|əra|sil|xil|axi|dax|adə|man|a h|ə o|onu|a q|əz | ki|seç| se|ı h|min|lan|ədə|bu |raq|lı |ılı|al |ə q|r v|nla|hsi|əhs|təh|öz |ist| is|məs| əs|ina|ə t|ətl|a v|iə |n b|tər| ta| cə|edi|ala|kim|qu |i t|ulm|məh|n o|aya|ı o|ial| so|ill|siy| də|var|ins|mi |ğı |nik|r i|aql|k h|təm|tam|çün|üçü| üç|ğın|sas|əsa|z h|əmə|zam| za|sti|rəf|n e|r a|ild|həm|ıql|yan|may|n ə|mən|mil| mi|əqi|din|n d|tün| dö|miy|kah|ika| ni|fad|tif|l o|sər|yni| ey|ana|lən|am |ril|ayə|aşı","por":"de | de| se|ão |os |to |em | e |do |o d| di|er |ito|eit|ser|ent|ção| a |dir|ire|rei|o s|ade|dad|uma|as |no |e d| to|nte| co|o t|tod| ou|men|que|s e|man| pr| in| qu|es | te|hum|odo|e a|da | hu|ano|te |al |tem|o e|s d|ida|m d| pe| re|o a|ou |r h|e s|cia|a e| li|o p| es|res| do| da| à |ual| em| su|açã|dos|a p|tra|est|ia |con|pro|ar |e p|is | na|rá |qua|a d| pa|com|ais|o c|ame|erá| po|uer|sta|ber|ter| o |ess|ra |e e|das|o à|nto|nal|o o|a c|ido|rda|erd| as|nci|sua|ona|des|ibe|lib|e t|ado|s n|ua |s t|ue | so|ica|ma |lqu|alq|tos|m s|a l|per|ada|oci|soc|cio|a n|par|aci|s a|pre|ont|m o|ura|a s| um|ion|e o|or |e r|pel|nta|ntr|a i|io |nac|ênc|str|ali|ria|nst| tr|a q|int|o n|a o|ca |ela|uçã|lid|e l| at|sen|ese|r d|s p|egu|seg|vid|pri|sso|ém |ime|tic|dis|raç|eci|ara| ca|nid|tru|ões|ass|seu|por|a a|m p| ex|so |r i|eçã|teç|ote|rot| le| ma|ing|a t|ran|era|rio|l d|eli|ça |sti| ne|cid|ern|utr|out|r e|e c|tad|gua|igu| ig| os|s o|ruç|ins|çõe|ios| fa|e n|sse| no|re |art|r p|rar|u p|inc|lei|cas|ico|uém|gué|ngu|nin| ni|gur|la |pen|nça|na |içã|ião|cie|ist|sem|ta |ele|e f|om |tro| ao|rel|m a|s s|tar|eda|ied|uni|e m|s i|a f|ias| cu| ac|r a|á a|rem|ei |omo|rec|for|s f|esc|ant|à s| vi|o q|ver|a u|nda|und|fun"},"Cyrillic":{"rus":" пр| и |рав| на|пра|ств|го |ени|во |ове| ка|на |ть | по|ия |о н| об|ет | в |сво| св|аво|ани|ост|ого|ый |ажд|лов|т п| им|ния| че| со|ело|име| не|льн|ли |чел|каж|ест|век|ать|ова|или| ра|ек |й ч|дый|жды| до|ие |еет|мее|но | ил|ии |ся |его|обо|и п|ние|к и| бы|и с|и и|ми |бод|воб|ван| за|ой |ых |ом |лен|аци|енн|о с|о п|ьно|тва|тво|при|ног|аль|ако|ва |и н|сти|ных|то |бра|олж|дол|сто|и в|ным|ое | ег|нов|их |ель|тел|ти |нос|не |пол|раз| вс|и о| ли|и р|ыть|быт|вле|ред|ию |тор| ос|ься|тьс|оди|щес|я и|как|про|жен|ым |пре|а с|сно|е д|нно|о и|ий | ко|о в| ни| де|сту|лжн|сов|е в|ном|оль|ран|оже|иче|ей |аст|нны| от|туп|м и|одн|зов|рес| мо|осу|ля |осн|а о|вен| то|о б|шен|тве|общ|а и|е м|ьны|обр|вер|чен|я н|жно|чес|ак |лич|нии|е и|все|бще|ват|есп|мож|й и|ное|о д|бес| во|я в|ду | ст|дно|она|нац|ден|ежд|х и| бе|и д|ны |дос|для| дл| та|льс|ате|ции|я п|ую |ите|е о|ной|под|ото|стр|ста| ме|ели| ре|я к|тоя|ами|ен |ь в|ю и|азо|гос|м п|ь п|т б|жет|уча|суд|ьст|дст|щит|ащи|защ|кон|нию|ам |оду|ере|гра|печ|о о|оро|кот|и к|тра|ник|уще|циа|оци|соц|нал|еск|о р|ког|дру| др|ни |ава|нст|ем |авн|ыми|едс|дин|дов| го| вы|в к|ые |обе|му |я е|слу|уда|так|кой|ту |иту|зак|ход|вол|раб|кто|икт|ичн|нич|от |ина| к |тер|род|нар","ukr":"на | пр|пра| і |рав| на| по|ня |ння| за|ого|ти |во |го | ко|аво| ма|люд|о н| не| лю|юди|ожн|кож|льн|жна|дин|ати|ає |их |ина|пов|сво| св|анн|є п|має|або|а л| бу|не |енн|бо | аб|а м|ови|ні | ви| ос|аці|вин| та|без|обо| ві| як|ере| до|і п|ува|о п|аль|них|ом |ми |іль|ног|та |ий |при|ою |ть |ста| об|ван|инн|ті |ост| у |ся |ват|бут|ист| мо|езп|ути|нов|пер|ії |и п|бод|воб|ств| в |о в|від| бе|ако|під|тис|кон|но |ва |нні|і с|а п|сті| сп|ний|ду |ьно|она| ін|дно|ним|ій |а з|ну |мож|її | її|ля |соб|му |ої |яко| пе| ра|ід | де|і в|и і|чин|вно|ому|ном|у п|і н|а с| су|а о|нен|ися|ово|нан|одн|у в|і д|ава|ідн|рів| рі|і р|ими|віл|им |ції|о д|а в|сту|оду|буд|ова| пі| ні|я н|е п|нац|и с|нна| од| ро|нос|ьни|ють|и з|ки |і з|а б|спр|чен|же |оже|е м|овн|рим|е б|то |ніх|осо|удь|ві | ре| ст|рац|до | со|роз|лен|вни|івн|род| вс|спі|ков|зпе|ів |для| дл|ї о|хис|ахи|зах|‐як|ь‐я|дь‐|я і|так|зна|заб|сть|ту |ною|а н|тор|сно|о с|жен|ціа|оці|соц|інш|і м|кла|и в|тер| ді|іст|ові|у с|я в|аро|сі |віт|сві|осв|роб|піл|рес|за |печ|абе|ку |лив|ерж|дер|в і|авн|тав|ав |ами|ком|вле|о б|ь п| що|їх |тво|хто|іхт|ког| кр|ано|тан|іал|нал|нь |х п|жно|леж|але|про|тва|рат|о о|х в|нар|льс|цій|кор|час|ржа|ї с|ину|дст|о з|раз|мін|а р|зак"},"Arabic":{"arb":" ال|ية |في | في|الح| أو|أو | وا|وال|حق |ة ا|لحق|الت|كل |الم|لكل| لك|لى |ق ف|ته |و ا|ة و|شخص|ة ل|ات |الأ|ي أ|ون | شخ|م ا|أي | أي|ان |أن |مة |ي ا|الا|لا |ها |اء | أن| عل|خص |ن ا| لل|د ا|من |فرد|ما |الع|ت ا|حري|على|ل ف|رد |ل ش| لا|رية| إل|ة أ|ا ا|ن ي| ول|ا ل|ا ي| فر| من|ة م|الق|جتم|ن أ|ق ا|الإ| حر|له |ه ل|اية|لك |ه ا| دو|دة |اً |ين |ه و|لة |ي ح| عن|ماع|ي ت|ذا | حق|قوق|حقو|، و|ن ت|مع |ص ا|ام |د أ| كا|هذا|الو| إن|مل |امة|ع ا|إلى|ة ع|ماي|حما|ن و|لتع| وي|ير |نون|ي و|اسي|الج| هذ|نسا|وق |ترا|عية|ه أ| له|سية| يج| با|دول|انو|قان|لقا|ة ب|ة ت|تما|الد|يات|ع ب|سان|إنس|هم |علي| مت|لمج|ذلك|عمل|لأس|وز |جوز|يجو|بال|غير|ك ا|كان|ساس|أسا|دم |لاد|اعي|الر|تمي|دون|تمت|لتم| يع|ليه|ساو|اجت|ي م|لعا|لجم|تعل|ر و|تمع|مجت| مع|يه |ى أ|فيه|ى ا| كل|لات|ملا|ود |انت|الف|يها|ي إ|تي |الب|لي |قدم|ال |اد |ل ا|يز |ييز|ميي| تم|لحر|تع |متع|ا ب|عام|ا و|ق و|رام|ل ل|لاج|را |الش| وإ|يم |ليم|شتر|ا ح|واج|لزو|ول |ا ف|ولة|لحم|أسر| ذل|ه ف|اته|مسا|لمس| تع|عن |ه ع|وله|يته|ن ل|رة | وس|اة |يد | تح| مس|ي ي|لتي|عة |ولي|لدو| أس| وف|ل و|أية|ني |الس|لان|لإع|ة ف|ريا|ل إ|م ب|امل|كرا|تسا|ميع|جمي| جم|أول|بية|عيش|تحق|ادة|س ا| مم|معي|جما|عات|اعا|ارس|مار|مما|م و|راك|اشت|الط|اج |زوا|الز| وم|حدة|تحد|لمت|مم |لأم|ده |بلا| بل|ار |يار|تيا|ختي|اخت|ن م| مر","urd":"ور | او|اور|کے | کے| کی| کا|یں | حق|کی |کا | کو|ئے |ے ک|یا |سے |کو |شخص| شخ|نے | اس| ہے|میں|حق | ہو| می|خص |ے ا| جا|اس | سے| یا|ہر |ی ا| کر| ہر|ے۔ |سی |ہیں|ا ح|ص ک|وں |ے م| ان|ر ش|۔ ہ|ائے|زاد|آزا| آز|ام |ر ا|ق ہ|ادی|جائ|ں ک|ہے۔|م ک| کس|ا ج|ی ک|س ک|کسی| پر|ے گ|ہے |ار |ت ک|دی |پر |و ا| حا| جو| ہی|ان |ی ج|ری | نہ| مع|جو |ل ک|ی ت|ن ک|کرن|ئی |ل ہ|تی |ہو |ہ ا| ای|صل |اصل|حاص|رنے|ی ش|نہ |۔ ا|ں۔ |یں۔|ر ک|ر م| مل|وہ |معا|رے |ں ا|نہی|ے ہ|ے ب|ایس|ے ل| تع| گا|یت |ی ح|ا ا|ی م|اپن| اپ|کیا|می |ی س| جس|ہ ک|نی |اشر|عاش| دو|لئے| لئ|انہ|وق |قوق|حقو|مل | قا|کہ | گی|ر ب|ہ م| وہ| بن|ی ب|ملک|جس |ا۔ |ریق|ر ن|ے ج|اد |ات |گی |د ک|ے ح|دار|ر ہ|گا۔|قوم| قو|ے، |ا س|دوس|ر پ| و | شا|ی آ|ں م|ق ح| پو| با|خلا|انے|یم |لیم|و ت|ون | کہ|ی، |۔ ک|ا پ|ن ا|لک |علا|ا م|ق ک|ائی|وسر|ی ہ|وئی|یر |ا ہ|علی|و گ|وری|دگی|ندگ|و ک|یسے| من|ائد|رائ| مر|پور| طر|ومی|ے خ|سب |نون|انو|قان| سک|وام|ین | رک|تعل|لاق|غیر|دان|، ا| بی| مس|یوں|نا | بھ| بر|رتی|ادا|امل|یہ | یہ|ہ و| عا|ی پ| بچ|اف |لاف| خل|ی۔ |گی۔| دی|ھی |بھی|دہ |جا |پنی|قوا|اقو|رکھ|ے ی| عل|کوئ|، م| چا|ے س|ر ع| پی|برا|ر س|ر ح|سان|م ا|کام|شرت| را|شام|من |زند| زن|ب ک|ت م|اہ |اری|س م|ر ج| مح|ورا|ے پ|طری|ہوں|ال |ں س|ی ن|کرے| مق|ت س|تحف| تح|و۔ |ہو۔|بند| اق|د ہ| ام|امی|الا|لت |شرے|ے ع|ا ک|فری"},"Devanagari":{"hin":"के |प्र| प्| का| के| । |और | और|का | को|कार|ार |ति |या |को |ने |ों |िका|्रत| है| कि|ं क|है |धिक|व्य|अधि| अध|्ति| सम|्यक|ि क|क्त|ा अ|की |ा क| व्|ें | हो|यक्|सी |से |े क| या| की|में|न्त| मे|त्य|ै ।|ता |रत्|क्ष|ेक |येक|्ये|िक |र ह|भी |किस| जा| स्|क व|ा ज|िसी|मान| वि|र स|त्र|ी स|। प| कर|्रा|गा |ित | अप| पर|स्व|ी क| से|ा स|्य | अन|्त्|िया|ा ह| सा|ना |्त |प्त|समा|ान |र क|ाप्|तन्| भी| उस|राप|वतन|्वत|रों|वार|े स|था |हो |े अ|ा ।|न क| न |देश| रा|षा |अन्|त ह|्षा|्वा|जाए|ी प|करन|ा प|अपन|ष्ट| सं|े व|होग|िवा|ट्र|्ट्|ाष्|राष|सके| मा|ओं |ाओं|री |क स|े प| नि|ीय |रक्|ो स|ाएग|रने| इस|व क|पर |रता|र अ| सभ|तथा| तथ| ऐस|रा |पने|्री|िक्|किय|ा व|माज|ं औ|र उ|द्ध|सभी|श्य| जि|ाने|ार्|ारा|द्व| द्|एगा|सम्|ेश |िए |ाव |र प| दे|्तर|ा औ|ारो|यों|परा|पूर|चित|्ध |रूप| रू| सु| लि|त क|ो प|ं स|े ल|शिक| शि|वाह|े औ|जो |राध|जिस|ूर्|ी भ|ूप |ोगा|स्थ|रीय|तिक|्र |। इ|इस | उन|ले |े म|लिए|म क|कता|े य| जो|न म|अपर| पू|ो क|ा उ|ाह |नून|ानू|गी |दी |ारी|ं म|। क|तर्|ी र|श क|परि|स्त|ोई |कोई|र्य|ी अ|हित|भाव| भा|ताओ|ास |साम|विक|विव|म्म| सक|कर |ाना|ध क|निक|य क|उसक|कृत| क़ा|न स|जीव|्या|रका|्रक|ाज |न्य|्म |र्ण|क़ ह|हक़ | हक़|ी म|जिक|ाजि|ामा|क औ|मिल|ेने|लेन| ले|ये |ो अ|े ज|रिव|मय |समय|वश्|आवश| आव|ऐसी|ाध |र द|र्व|सार|प स|बन्| सह|िधा|विध|ी न|ून |क़ान"}}};
  if (typeof module !== 'undefined' && module.exports) module.exports = root.RetKitLocaleLintData;
})(typeof globalThis !== 'undefined' ? globalThis : this);

/*! RetKit locale-lint — one locale checker for every RetKit tool
 *  (RetKit for MoEngage, Retention Future Studio, agent tools over MCP).
 *  Pure logic, no DOM, no network, no keys. Source of truth:
 *  retkit-moeng/src/shared/locale-lint.js (Studio keeps a byte-identical copy).
 *
 *  What it catches in every locale, against the reference locale (en):
 *   error  empty          — block is blank while the reference has text
 *   error  missing_block  — locale has fewer/more blocks than the reference
 *   error  var_mismatch   — {{variables}} differ from the reference
 *   error  markup         — @@bold@@ markers broken or differ from the reference
 *   error  placeholder    — raw draft junk: lorem ipsum, TODO, TBD, XXX, ???, [text], "title here"…
 *   error  mojibake       — broken encoding: Ã©, â€™, �
 *   error  gibberish      — keyboard mash / vowel-less words / ###~~~ instead of text
 *   error  untranslated   — text is the reference text, letter for letter
 *   error  wrong_script   — letters are not of the locale's alphabet (ar, ru, th, ja…)
 *   error  wrong_lang     — whole locale is written in another language
 *   warn   wrong_lang     — a close language (es/pt, id/ms, no/sv, ru/uk, ar/ur) or one long block
 *   warn   length         — translation is several times longer/shorter than the reference
 *
 *  Language detection: the trigram method of franc (MIT © Titus Wormer) with
 *  its models trimmed to RetKit locales (locale-lint-data.js). Short strings
 *  carry no language signal, so language is judged on long blocks and on the
 *  whole locale; alphabets are judged on any block with enough letters.
 *
 *  API (root.RetKitLocaleLint):
 *   lint({ locales: {code: string[]}, refCode?, mode?: 'txt'|'html', keep?: string[] }) → result
 *   lintHtml({ htmlByLocale: {code: html}, refCode?, keep? }) → result   (MoEngage: one HTML per locale)
 *   textsFromHtml(html) → string[]
 *   format(result, { detail?: 'summary'|'errors'|'all', locale?, limit? }) → compact text for agents
 *   langOf(code) → { code, base, lang, script } | null
 *   detect(text, candidates?) → [[lang, score], …]
 *   fingerprint(locales) → string
 */
(function (root) {
  'use strict';

  const VERSION = '1.0.0';

  // locale base code → franc language (null: alphabet alone identifies it) + alphabet
  const LANGS = {
    en: ['eng', 'Latin'], de: ['deu', 'Latin'], es: ['spa', 'Latin'], fr: ['fra', 'Latin'],
    it: ['ita', 'Latin'], nl: ['nld', 'Latin'], no: ['nob', 'Latin'], nb: ['nob', 'Latin'],
    se: ['swe', 'Latin'], sv: ['swe', 'Latin'], tr: ['tur', 'Latin'], id: ['ind', 'Latin'],
    ms: ['zlm', 'Latin'], tl: ['tgl', 'Latin'], fil: ['tgl', 'Latin'], vi: ['vie', 'Latin'],
    az: ['azj', 'Latin'], pt: ['por', 'Latin'], ru: ['rus', 'Cyrillic'], uk: ['ukr', 'Cyrillic'],
    ar: ['arb', 'Arabic'], ur: ['urd', 'Arabic'], hi: ['hin', 'Devanagari'], bn: [null, 'Bengali'],
    th: [null, 'Thai'], ja: [null, 'Japanese'], ko: [null, 'Hangul'], zh: [null, 'Han'], cn: [null, 'Han'],
    ge: [null, 'Georgian'], ka: [null, 'Georgian'],
    hl: [null, 'Latin'], // Hinglish: Hindi in Latin letters — alphabet only, no trigram model
  };
  // MoEngage shows languages by name in some campaigns
  const NAMES = {
    english: 'en', german: 'de', deutsch: 'de', spanish: 'es', espanol: 'es', french: 'fr', italian: 'it',
    dutch: 'nl', norwegian: 'no', swedish: 'se', turkish: 'tr', indonesian: 'id', malay: 'ms',
    tagalog: 'tl', filipino: 'tl', vietnamese: 'vi', azerbaijani: 'az', portuguese: 'pt', russian: 'ru',
    ukrainian: 'uk', arabic: 'ar', urdu: 'ur', hindi: 'hi', bengali: 'bn', bangla: 'bn', thai: 'th',
    japanese: 'ja', korean: 'ko', chinese: 'zh', georgian: 'ka',
  };
  // Languages that share most trigrams: a mix-up between them is only a warning.
  const CLOSE = [['spa', 'por'], ['ind', 'zlm'], ['nob', 'swe'], ['rus', 'ukr'], ['arb', 'urd'], ['tur', 'azj']];
  const SCRIPT_RE = {
    Latin: /\p{Script=Latin}/gu, Cyrillic: /\p{Script=Cyrillic}/gu, Arabic: /\p{Script=Arabic}/gu,
    Devanagari: /\p{Script=Devanagari}/gu, Bengali: /\p{Script=Bengali}/gu, Thai: /\p{Script=Thai}/gu,
    Hangul: /\p{Script=Hangul}/gu, Han: /\p{Script=Han}/gu, Georgian: /\p{Script=Georgian}/gu,
    Kana: /[\p{Script=Hiragana}\p{Script=Katakana}]/gu,
  };
  const SCRIPT_LABEL = {
    Latin: 'латиницы', Cyrillic: 'кириллицы', Arabic: 'арабских букв', Devanagari: 'деванагари',
    Bengali: 'бенгальских букв', Thai: 'тайских букв', Hangul: 'хангыля', Han: 'иероглифов',
    Japanese: 'японских знаков', Georgian: 'грузинских букв',
  };
  const LANG_LABEL = {
    eng: 'английский', deu: 'немецкий', spa: 'испанский', fra: 'французский', ita: 'итальянский',
    nld: 'нидерландский', nob: 'норвежский', swe: 'шведский', tur: 'турецкий', ind: 'индонезийский',
    zlm: 'малайский', tgl: 'тагальский', vie: 'вьетнамский', azj: 'азербайджанский', por: 'португальский',
    rus: 'русский', ukr: 'украинский', arb: 'арабский', urd: 'урду', hin: 'хинди',
  };
  // Names that stay the same in every language (brands, stores, networks).
  const DEFAULT_KEEP = [
    'IQ Option', 'IQ Broker', 'IQOption', 'IQ', 'MoEngage',
    'App Store', 'Google Play', 'AppGallery', 'Apple', 'Android', 'iOS', 'iPhone', 'Windows', 'macOS',
    'Instagram', 'Telegram', 'Facebook', 'YouTube', 'TikTok', 'WhatsApp', 'LinkedIn', 'Twitter', 'Discord', 'Viber',
    'Visa', 'Mastercard', 'PayPal', 'Skrill', 'Neteller', 'Bitcoin', 'Ethereum', 'USDT',
  ];

  // Thresholds (calibrated on the Studio email base: 0 errors on shipped locales).
  const T = {
    scriptBlockMin: 8,       // letters in a block before its alphabet is judged (non-Latin locales: brands stay Latin)
    latinBlockMin: 3,        // same for Latin locales
    scriptBlockShare: 0.25,  // non-Latin locale: below this share of own letters → error
    latinForeignShare: 0.5,  // Latin locale: above this share of foreign letters → error
    langLocaleMin: 60,       // letters in a whole locale before its language is judged
    langBlockMin: 60,        // letters in one block before its language is judged
    langMargin: 0.02,        // expected language must lose by more than this
    untranslatedMin: 10,     // letters (and ≥ 2 words) before "same as reference" counts
    lengthMin: 25,           // reference chars before length ratio counts
  };

  // ---------- text helpers ----------

  const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', laquo: '«', raquo: '»', ndash: '–', mdash: '—', hellip: '…', copy: '©', reg: '®', trade: '™', euro: '€', zwnj: '', zwj: '', shy: '' };
  function decodeEntities(s) {
    return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        try { return Number.isFinite(n) ? String.fromCodePoint(n) : m; } catch { return m; }
      }
      const v = ENTITIES[e.toLowerCase()];
      return v === undefined ? m : v;
    });
  }

  const VAR_RE = /\$\{\{[\s\S]*?\}\}\$|\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|%%[\w.-]+%%/g;
  // Locale suffix inside a MoEngage content block name: ContentBlock['iq_risk_warning_noreg_EN'] / …_ES_ES'].
  const BLOCK_LOCALE_RE = /[_-]([A-Za-z]{2})(?:[_-][A-Za-z]{2})?(?=['"]\s*\])/;
  // Variables compare without whitespace and without that suffix: _EN in en and _FR in fr are the same block.
  function varsOf(text) {
    return (String(text || '').match(VAR_RE) || []).map((v) => v.replace(/\s+/g, '').replace(BLOCK_LOCALE_RE, ''));
  }
  // Studio placeholder ${{ ns.block_NN }}$ left in text = the locale text never arrived.
  const UNRESOLVED_RE = /\$\{\{\s*[\w.-]+\s*\}\}\$/;
  /** Content blocks of the reference language used in another locale (…_EN inside FR). */
  function foreignBlocks(text, refBase, ownBase) {
    if (!refBase || !ownBase || refBase === ownBase) return [];
    return (String(text || '').match(VAR_RE) || []).filter((v) => {
      const m = v.match(BLOCK_LOCALE_RE);
      return m && m[1].toLowerCase() === refBase;
    });
  }

  function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  // Text a reader actually reads: no variables, links, tokens, markers, brand names.
  function plain(text, keepRe) {
    let s = decodeEntities(String(text || ''));
    s = s.replace(VAR_RE, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/https?:\/\/\S+|www\.\S+/gi, ' ')
      .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, ' ')
      .replace(/\b[a-z_]+(?:\.[a-z_]+)+\b/gi, ' ') // embedded.brand_name
      // Промокоды и коды (SECURE5, BONUS100, A1B2C3) одинаковы во всех языках.
      .replace(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{4,}\b/g, ' ')
      .replace(/@@/g, ' ');
    if (keepRe) s = s.replace(keepRe, ' ');
    return s.replace(/\s+/g, ' ').trim();
  }

  function letters(s) { return (String(s).match(/\p{L}/gu) || []).length; }
  function count(s, script) {
    if (script === 'Japanese') return count(s, 'Kana') + count(s, 'Han');
    const re = SCRIPT_RE[script];
    if (!re) return 0;
    re.lastIndex = 0;
    return (String(s).match(re) || []).length;
  }
  function words(s) { return String(s).split(/\s+/).filter((w) => /\p{L}/u.test(w)).length; }
  function norm(s) { return decodeEntities(String(s || '')).replace(/\s+/g, ' ').trim().toLowerCase(); }
  function sample(s, n = 40) {
    const t = decodeEntities(String(s || '')).replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n)}…` : t;
  }

  const JUNK = [
    [/lorem\s+ipsum|dolor\s+sit\s+amet|consectetur\s+adipiscing/i, 'lorem ipsum'],
    [/(^|[^\p{L}])(TODO|TBD|FIXME|XXX+|PLACEHOLDER)(?=$|[^\p{L}])/u, 'служебная пометка'],
    [/\?{3,}/, '???'],
    [/\[\s*(?:text|title|link|insert|placeholder|translate|translation|copy|cta|button|name|текст|перевод)[^\]]*\]/i, 'шаблон в скобках'],
    [/\b(?:your\s+)?(?:text|title|subtitle|heading|headline|button|copy|description)\s+(?:goes\s+)?here\b/i, '«… here»'],
    [/\b(?:sample|dummy|test)\s+(?:text|copy|title)\b/i, 'тестовый текст'],
    [/\b(?:title|subtitle|heading|headline|button|note|link|lead|body|caption|cta|label|step\s+\w+)\s+text\b/i, 'шаблонный текст'],
    [/(?:^|[^\p{L}])(?:текст|заголовок|подзаголовок|кнопка)\s+(?:здесь|тут)(?=$|[^\p{L}])/iu, '«текст здесь»'],
    [/\{\{(?![\s\S]*\}\})|(?<!\{\{[\s\S]*)\}\}/, 'незакрытая переменная'],
  ];
  function junkIn(text) {
    const raw = decodeEntities(String(text || ''));
    for (const [re, label] of JUNK) if (re.test(raw)) return label;
    return '';
  }
  // Набор букв вместо текста: «dfgdfg», «zxcvb», «фывапро» — слово без гласных
  // из 6+ букв или кусок раскладки. Только латиница и кириллица (там это видно надёжно).
  // Пять клавиш подряд: четыре встречаются в живых словах («запрос» → «апро», «property» → «erty»).
  const KEYBOARD_RE = /(?:qwert|werty|asdfg|sdfgh|dfghj|fghjk|ghjkl|zxcvb|xcvbn|cvbnm|йцуке|цукен|фывап|ывапр|вапро|ячсми|чсмит)/i;
  const VOWELS_RE = /[aeiouyаеёиоуыэюяіїєaeiouy]/i;
  function gibberishIn(text, info) {
    if (!info || !['Latin', 'Cyrillic'].includes(info.script)) return '';
    const words = String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[\p{L}]+/gu) || [];
    const own = info.script === 'Latin' ? /^\p{Script=Latin}+$/u : /^\p{Script=Cyrillic}+$/u;
    for (const w of words) {
      if (!own.test(w)) continue; // чужой алфавит — это уже wrong_script
      if (w.length >= 5 && KEYBOARD_RE.test(w)) return `набор букв «${w}»`;
      if (w.length >= 6 && !VOWELS_RE.test(w) && !/^[A-Z]+$/.test(w)) return `набор букв «${w}»`;
      if (/(\p{L})\1{3,}/u.test(w)) return `повтор букв «${w}»`;
    }
    return '';
  }
  // Мусорные символы: ###, $$$, ~~~, <<<>>> посреди текста.
  function symbolJunk(text) {
    const t = String(text).replace(VAR_RE, ' ');
    const junk = (t.match(/[#$%^&*~|\\<>_=+{}[\]]/g) || []).length;
    return junk >= 4 && junk / Math.max(1, t.replace(/\s+/g, '').length) > 0.15 ? 'мусорные символы' : '';
  }

  const MOJIBAKE_RE = /�|Ã[\u0080-¿]|â€[\u0080-¿™œ“”˜]|Ð[\u0080-¿]|Ñ[\u0080-\u008F]|Ø[ -¿]|Ù[\u0080-\u008A]/;

  // ---------- language detection (franc's algorithm, trimmed models) ----------

  let MODELS = null; // script → lang → { trigram: rank }
  function models() {
    if (MODELS) return MODELS;
    const data = root.RetKitLocaleLintData?.models || {};
    MODELS = {};
    for (const [script, langs] of Object.entries(data)) {
      MODELS[script] = {};
      for (const [lang, model] of Object.entries(langs)) {
        const list = String(model).split('|');
        const ranks = {};
        for (let i = list.length - 1; i >= 0; i -= 1) ranks[list[i]] = i;
        MODELS[script][lang] = ranks;
      }
    }
    return MODELS;
  }
  function trigramTuples(value) {
    const clean = String(value).replace(/[!-@]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    const padded = ` ${clean} `;
    const dict = {};
    for (let i = 0; i + 3 <= padded.length; i += 1) {
      const g = padded.slice(i, i + 3);
      dict[g] = (dict[g] || 0) + 1;
    }
    return Object.entries(dict).sort((a, b) => a[1] - b[1]);
  }
  function scriptOfLang(lang) {
    for (const [script, langs] of Object.entries(models())) if (langs[lang]) return script;
    return '';
  }
  /** [[lang, score 0..1]] best first; candidates limit the race to these languages. */
  function detect(text, candidates) {
    const value = String(text || '').slice(0, 2048);
    if (!value) return [];
    const all = models();
    let best = ''; let bestCount = 0;
    for (const script of Object.keys(all)) {
      const c = count(value, script);
      if (c > bestCount) { best = script; bestCount = c; }
    }
    if (!best) return [];
    const tuples = trigramTuples(value);
    const pool = Object.entries(all[best]).filter(([lang]) => !candidates || candidates.includes(lang));
    if (!pool.length) return [];
    const out = pool.map(([lang, ranks]) => {
      let distance = 0;
      for (const [g, n] of tuples) {
        let d = 300;
        if (g in ranks) { d = n - ranks[g] - 1; if (d < 0) d = -d; }
        distance += d;
      }
      return [lang, distance];
    }).sort((a, b) => a[1] - b[1]);
    const min = out[0][1];
    const max = value.length * 300 - min;
    return out.map(([lang, d]) => [lang, max > 0 ? 1 - (d - min) / max : 1]);
  }

  // ---------- locale identity ----------

  function langOf(code) {
    const raw = String(code || '').trim();
    if (!raw) return null;
    const lower = raw.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const base = NAMES[lower] || lower.split(/[_\-\s(]/)[0];
    const hit = LANGS[base];
    if (!hit) return { code: raw, base, lang: null, script: null };
    return { code: raw, base, lang: hit[0], script: hit[1] };
  }
  function isClose(a, b) { return CLOSE.some(([x, y]) => (x === a && y === b) || (x === b && y === a)); }

  // ---------- checks ----------

  /**
   * key — один и тот же случай во всех локалях: код проверки + сам текст
   * (без пробелов и регистра). «Игнорировать» по key скрывает его везде.
   * Без текста (вся локаль) — код + локаль + сообщение.
   */
  function issue(locale, block, code, severity, message, text) {
    const out = { locale, block, code, severity, message };
    const hasText = text !== undefined && text !== null && String(text).trim();
    if (hasText) { out.sample = sample(text); out.text = String(text); }
    out.key = hasText ? `${code}|${norm(text).slice(0, 300)}` : `${code}|${locale}|${message}`;
    return out;
  }

  function scriptProblem(text, info) {
    if (!info?.script) return '';
    // One all-caps Latin word (PROMOCODE, BONUS50) is a code, not a sentence.
    if (info.script !== 'Latin' && /^[A-Z0-9][A-Z0-9_-]*$/.test(String(text).trim())) return '';
    const n = letters(text);
    // Latin locale: even a short word in Greek/Cyrillic/Arabic letters is wrong.
    if (n < (info.script === 'Latin' ? T.latinBlockMin : T.scriptBlockMin)) return '';
    if (info.script === 'Latin') {
      const foreign = n - count(text, 'Latin');
      if (foreign >= 3 && foreign / n <= T.latinForeignShare) return `чужие буквы (${foreign}) в латинском тексте`;
      return foreign / n > T.latinForeignShare ? `латиницы ${Math.round(100 * (n - foreign) / n)}%` : '';
    }
    const own = count(text, info.script);
    return own / n < T.scriptBlockShare ? `${SCRIPT_LABEL[info.script]} ${Math.round(100 * own / n)}%` : '';
  }

  function langProblem(text, info, minLetters) {
    if (!info?.lang) {
      // alphabet-only languages: Japanese must have kana, Chinese must not be mostly kana
      const n = letters(text);
      if (n < minLetters) return null;
      if (info?.script === 'Japanese' && count(text, 'Kana') === 0 && count(text, 'Han') / n > 0.6) return { found: 'китайский', close: true };
      if (info?.script === 'Han' && count(text, 'Kana') / n > 0.15) return { found: 'японский', close: true };
      return null;
    }
    if (letters(text) < minLetters) return null;
    const script = scriptOfLang(info.lang);
    if (count(text, script) / Math.max(1, letters(text)) < 0.5) return null; // alphabet check owns this case
    const candidates = Object.keys(models()[script] || {});
    const ranked = detect(text, candidates);
    if (!ranked.length || ranked[0][0] === info.lang) return null;
    const mine = ranked.find(([lang]) => lang === info.lang);
    if (mine && ranked[0][1] - mine[1] <= T.langMargin) return null;
    return { found: LANG_LABEL[ranked[0][0]] || ranked[0][0], lang: ranked[0][0], close: isClose(ranked[0][0], info.lang) };
  }

  function pickRef(codes, refCode) {
    if (refCode && codes.includes(refCode)) return refCode;
    return codes.find((c) => /^en$/i.test(c)) || codes.find((c) => /^en(?:$|[_-])/i.test(c)) || codes.find((c) => langOf(c)?.lang === 'eng')
      || codes.find((c) => /^default$/i.test(c)) || codes[0];
  }

  /**
   * @param {{locales: Record<string,string[]|object>, refCode?: string, mode?: 'txt'|'html', keep?: string[]}} opts
   */
  function lint({ locales = {}, refCode, mode = 'txt', keep, ignore } = {}) {
    const ignored = new Set(Array.isArray(ignore) ? ignore : []);
    let ignoredCount = 0;
    const codes = Object.keys(locales || {}).filter((c) => locales[c] && typeof locales[c] === 'object');
    if (!codes.length) return { ok: true, version: VERSION, refCode: null, locales: {}, issues: [], summary: 'нет локалей' };
    const ref = pickRef(codes, refCode);
    const keepList = [...DEFAULT_KEEP, ...(Array.isArray(keep) ? keep : [])].filter(Boolean).sort((a, b) => b.length - a.length);
    const keepRe = new RegExp(`(?:^|(?<=[^\\p{L}]))(?:${keepList.map(escapeRe).join('|')})(?=$|[^\\p{L}])`, 'giu');
    const refEntries = entriesOf(locales[ref]);
    const refBlocks = refEntries.map(([, t]) => t);
    const refMap = new Map(refEntries);
    const keyed = !Array.isArray(locales[ref]);
    let refInfo = langOf(ref);
    if (!refInfo?.lang && !refInfo?.script) {
      // DEFAULT / unknown reference: take the language its text is written in
      const guess = detect(refBlocks.map((b) => plain(b, keepRe)).join(' \n '));
      if (guess.length) refInfo = { code: ref, base: ref, lang: guess[0][0], script: scriptOfLang(guess[0][0]) };
    }
    const refNormSet = new Set(refBlocks.map(norm));
    const issues = [];
    const perLocale = {};
    const refBad = new Set(); // reference blocks not in the reference language

    for (const code of [ref, ...codes.filter((c) => c !== ref)]) {
      const entries = entriesOf(locales[code]);
      const blocks = entries.map(([, t]) => t);
      const isRef = code === ref;
      const info = isRef ? refInfo : langOf(code);
      const sameLang = !isRef && info?.lang && refInfo?.lang && info.lang === refInfo.lang;
      const found = [];
      const add = (...a) => found.push(issue(code, ...a));
      const flagged = new Set();
      const broken = new Set(); // empty / junk / encoding / untranslated: already reported, kept out of the whole-locale check

      // structure
      if (!isRef && mode === 'txt' && keyed) {
        const have = new Set(entries.map(([id]) => id));
        for (const [id, refText] of refEntries) {
          if (!have.has(id) && letters(plain(refText, keepRe)) > 0) add(id, 'missing_block', 'error', `нет ключа, в ${ref}: «${sample(refText, 30)}»`);
        }
      }
      if (!isRef && mode === 'txt' && !keyed && blocks.length !== refBlocks.length) {
        add(null, 'missing_block', 'error', `${blocks.length} блоков, в ${ref} — ${refBlocks.length}`);
      }
      if (!isRef && mode === 'html' && refBlocks.length >= 4 && blocks.length < refBlocks.length * 0.6) {
        add(null, 'missing_block', 'error', `${blocks.length} текстовых фрагментов, в ${ref} — ${refBlocks.length}`);
      }
      if (!isRef && mode === 'html') {
        const a = varsOf(refBlocks.join('\n')).sort().join(' ');
        const b = varsOf(blocks.join('\n')).sort().join(' ');
        if (a !== b) {
          const missing = diff(varsOf(refBlocks.join('\n')), varsOf(blocks.join('\n')));
          const extra = diff(varsOf(blocks.join('\n')), varsOf(refBlocks.join('\n')));
          add(null, 'var_mismatch', 'error', [missing.length ? `нет ${missing.slice(0, 3).join(' ')}` : '', extra.length ? `лишние ${extra.slice(0, 3).join(' ')}` : ''].filter(Boolean).join('; '));
        }
      }

      entries.forEach(([i, text]) => {
        const refText = mode === 'txt' ? refMap.get(i) : undefined;
        const visible = plain(text, keepRe);
        // empty
        if (!isRef && mode === 'txt' && refText !== undefined && letters(plain(refText, keepRe)) > 0 && !text.trim()) {
          add(i, 'empty', 'error', `пусто, в ${ref}: «${sample(refText, 30)}»`); flagged.add(i); broken.add(i); return;
        }
        // junk & encoding — every locale, the reference included
        if (UNRESOLVED_RE.test(text)) {
          add(i, 'placeholder', 'error', 'плейсхолдер ${{ }}$ не подставлен — текст локали не подтянулся', text); flagged.add(i); broken.add(i);
        }
        const junk = flagged.has(i) ? '' : junkIn(text);
        if (junk) { add(i, 'placeholder', 'error', junk, text); flagged.add(i); broken.add(i); }
        if (!isRef) {
          const foreign = foreignBlocks(text, refInfo?.base, info?.base);
          if (foreign.length) add(i, 'var_mismatch', 'warn', `в локали ${code} блок для ${ref}: ${foreign[0].replace(/\s+/g, '').slice(0, 60)}`);
        }
        if (MOJIBAKE_RE.test(text)) { add(i, 'mojibake', 'error', 'сломанная кодировка', text); flagged.add(i); broken.add(i); }
        if (!flagged.has(i)) {
          const mess = gibberishIn(visible, info) || symbolJunk(text);
          if (mess) { add(i, 'gibberish', 'error', mess, text); flagged.add(i); broken.add(i); }
        }
        if (isRef) {
          // The reference must itself be in its language: an English locale with
          // Russian text is reported once here, not as "untranslated" everywhere.
          if (!flagged.has(i)) {
            const bad = scriptProblem(visible, info);
            const lp = bad ? null : langProblem(visible, info, T.langBlockMin);
            if (bad || lp) {
              add(i, bad ? 'wrong_script' : 'wrong_lang', bad ? 'error' : 'warn', bad ? `эталон: ${bad}` : `эталон похож на ${lp.found}`, text);
              refBad.add(mode === 'txt' ? i : norm(text));
            }
          }
          return;
        }
        // variables & bold markers
        if (mode === 'txt' && refText !== undefined) {
          const missing = diff(varsOf(refText), varsOf(text));
          const extra = diff(varsOf(text), varsOf(refText));
          if (missing.length || extra.length) {
            add(i, 'var_mismatch', 'error', [missing.length ? `нет ${missing.join(' ')}` : '', extra.length ? `лишние ${extra.join(' ')}` : ''].filter(Boolean).join('; '), text);
            flagged.add(i);
          }
          const marks = (text.match(/@@/g) || []).length;
          const refMarks = (refText.match(/@@/g) || []).length;
          if (marks % 2 || marks !== refMarks) { add(i, 'markup', 'error', `@@ жирный: ${marks / 2 | 0} вместо ${refMarks / 2 | 0}`, text); flagged.add(i); }
        }
        // same text as a reference block that is itself broken: reported once, in the reference
        if (!flagged.has(i) && (mode === 'txt' ? refBad.has(i) && norm(text) === norm(refText) : refBad.has(norm(text)))) {
          flagged.add(i); broken.add(i); return;
        }
        // untranslated
        if (!sameLang && !flagged.has(i)) {
          const same = mode === 'txt' ? (refText !== undefined && norm(text) === norm(refText)) : refNormSet.has(norm(text));
          if (same && letters(visible) >= T.untranslatedMin && words(visible) >= 2) {
            add(i, 'untranslated', 'error', `как в ${ref}`, text); flagged.add(i); broken.add(i); return;
          }
        }
        // alphabet
        if (!flagged.has(i)) {
          const bad = scriptProblem(visible, info);
          if (bad) { add(i, 'wrong_script', 'error', bad, text); flagged.add(i); return; }
        }
        // one long block in another language
        if (!flagged.has(i)) {
          const lp = langProblem(visible, info, T.langBlockMin);
          if (lp) { add(i, 'wrong_lang', 'warn', `похоже на ${lp.found}`, text); flagged.add(i); }
        }
        // length
        if (mode === 'txt' && refText !== undefined && !flagged.has(i)) {
          const r = plain(refText, keepRe); const t = visible;
          if (r.length >= T.lengthMin && t.length) {
            const ratio = t.length / r.length;
            const cjk = ['Han', 'Japanese', 'Hangul', 'Thai'].includes(info?.script);
            if (ratio > 3 || ratio < (cjk ? 0.15 : 0.33)) add(i, 'length', 'warn', `длина ×${ratio.toFixed(1)} к ${ref}`, text);
          }
        }
      });

      // whole-locale language and alphabet
      if (!isRef) {
        const whole = entries.filter(([i]) => !broken.has(i)).map(([, t]) => t).map((b) => plain(b, keepRe)).join(' \n ');
        const n = letters(whole);
        if (info?.script && n >= T.langLocaleMin) {
          const own = info.script === 'Latin' ? count(whole, 'Latin') : count(whole, info.script);
          if (own / n < 0.5) add(null, 'wrong_script', 'error', `во всей локали ${SCRIPT_LABEL[info.script]} ${Math.round(100 * own / n)}%`);
          else {
            const lp = langProblem(whole, info, T.langLocaleMin);
            if (lp) {
              // one locale-level verdict instead of the same warning on every long block
              for (let k = found.length - 1; k >= 0; k -= 1) if (found[k].code === 'wrong_lang') found.splice(k, 1);
              add(null, 'wrong_lang', lp.close ? 'warn' : 'error', `локаль похожа на ${lp.found}`);
            }
          }
        }
        if (!info?.script) perLocale[code] = { note: 'язык локали не известен — проверены только структура, мусор и непереведённое' };
      }

      if (ignored.size) {
        const kept = found.filter((x) => !ignored.has(x.key));
        ignoredCount += found.length - kept.length;
        found.length = 0;
        found.push(...kept);
      }
      const errors = found.filter((x) => x.severity === 'error').length;
      const warnings = found.length - errors;
      perLocale[code] = {
        ...(perLocale[code] || {}),
        status: errors ? 'error' : warnings ? 'warn' : 'ok',
        errors, warnings, blocks: blocks.length,
        ...(isRef ? { reference: true } : {}),
        lang: info?.lang || info?.script || null,
      };
      issues.push(...found);
    }

    const result = { ok: !issues.some((x) => x.severity === 'error'), version: VERSION, mode, refCode: ref, refBlocks: refBlocks.length, locales: perLocale, issues, ...(ignoredCount ? { ignored: ignoredCount } : {}) };
    result.summary = summaryLine(result);
    return result;
  }

  // [[id, text]]: arrays keep their order (id = index), keyed JSON is flattened to dotted keys
  function entriesOf(value) {
    if (Array.isArray(value)) return value.map((t, i) => [i, typeof t === 'string' ? t : String(t ?? '')]);
    const out = [];
    const walk = (v, key) => {
      if (typeof v === 'string') out.push([key, v]);
      else if (Array.isArray(v)) v.forEach((x, i) => walk(x, key ? `${key}.${i}` : String(i)));
      else if (v && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k], key ? `${key}.${k}` : k);
    };
    walk(value, '');
    return out;
  }

  function diff(a, b) {
    const left = new Map();
    for (const x of b) left.set(x, (left.get(x) || 0) + 1);
    const out = [];
    for (const x of a) { const c = left.get(x) || 0; if (c) left.set(x, c - 1); else out.push(x); }
    return out;
  }

  // ---------- MoEngage: one HTML per locale ----------

  const INLINE = 'a|b|strong|i|em|u|span|font|sup|sub|small|big|s|strike|mark|abbr|code|label';
  function textsFromHtml(html) {
    let s = String(html || '');
    s = s.replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<head[\s>][\s\S]*?<\/head>/gi, ' ')
      .replace(/<(style|script|noscript|title)[\s>][\s\S]*?<\/\1>/gi, ' ')
      // Hidden service blocks (ESP unsubscribe link, Gmail fix) are not read by anyone —
      // same text in every locale on purpose. The preheader is hidden too, but it is read.
      .replace(/<div\b(?![^>]*class="[^"]*preheader)[^>]*style="[^"]*display:\s*none[^"]*"[^>]*>[\s\S]*?<\/div>/gi, ' ')
      .replace(/<a\b[^>]*\bdata-msys-unsubscribe\b[^>]*>[\s\S]*?<\/a>/gi, ' ');
    // alt texts are read too (images off, screen readers)
    s = s.replace(/<img\b[^>]*?\balt\s*=\s*("([^"]*)"|'([^']*)')[^>]*>/gi, (m, _q, a, b) => `\u0000${a ?? b ?? ''}\u0000`);
    s = s.replace(/<br\s*\/?>/gi, ' ');
    // Links sit next to each other («Terms</a><a>Unsubscribe») — keep them apart.
    s = s.replace(/<\/?a(?:\s[^>]*)?>/gi, ' ');
    s = s.replace(new RegExp(`<\\/?(?:${INLINE})(?:\\s[^>]*)?>`, 'gi'), '');
    s = s.replace(/<[^>]*>/g, '\u0000');
    return s.split('\u0000')
      .map((t) => decodeEntities(t).replace(/[\s​-‍﻿͏]+/g, ' ').trim())
      .filter((t) => /\p{L}/u.test(t) || /\{\{|\{%/.test(t));
  }

  function lintHtml({ htmlByLocale = {}, refCode, keep, ignore } = {}) {
    const locales = {};
    for (const [code, html] of Object.entries(htmlByLocale || {})) locales[code] = textsFromHtml(html);
    return lint({ locales, refCode, mode: 'html', keep, ignore });
  }

  // ---------- output ----------

  function summaryLine(result) {
    const parts = [];
    for (const [code, s] of Object.entries(result.locales || {})) {
      if (s.reference) { parts.push(`${code}${s.errors ? ` 🔴${s.errors}` : ''}${s.warnings ? ` 🟡${s.warnings}` : ''} (эталон)`); continue; }
      parts.push(s.status === 'ok' ? `${code} ✓` : `${code}${s.errors ? ` 🔴${s.errors}` : ''}${s.warnings ? ` 🟡${s.warnings}` : ''}`);
    }
    return parts.join(' · ') + (result.ignored ? ` · скрыто ${result.ignored}` : '');
  }

  /** Compact text for agents: one summary line, then one line per issue. */
  function format(result, { detail = 'errors', locale, limit = 40 } = {}) {
    if (!result) return '';
    const head = `locale-lint ${result.version} · эталон ${result.refCode} · ${result.ok ? 'ошибок нет' : 'есть ошибки'}\n${result.summary}`;
    if (detail === 'summary') return head;
    let list = result.issues || [];
    if (locale) list = list.filter((x) => x.locale === locale);
    if (detail !== 'all') list = list.filter((x) => x.severity === 'error');
    const lines = list.slice(0, limit).map((x) => `${x.severity === 'error' ? '🔴' : '🟡'} ${x.locale} ${x.block === null || x.block === undefined ? 'локаль' : `#${x.block}`} ${x.code} ${x.message}${x.sample ? ` «${x.sample}»` : ''}`);
    if (list.length > limit) lines.push(`… ещё ${list.length - limit}`);
    const warnHint = detail !== 'all' && (result.issues || []).some((x) => x.severity === 'warn') ? '\n(🟡 предупреждения: detail=all)' : '';
    return lines.length ? `${head}\n${lines.join('\n')}${warnHint}` : head + warnHint;
  }

  function fingerprint(locales) {
    let h = 0x811c9dc5;
    const s = JSON.stringify(Object.keys(locales || {}).sort().map((k) => [k, locales[k]]));
    for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return `${VERSION}:${h.toString(36)}`;
  }

  const api = { VERSION, lint, lintHtml, textsFromHtml, format, langOf, detect, fingerprint, plain, thresholds: T };
  root.RetKitLocaleLint = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

// GENERATED from retantion-future/email-base/tools/rtl.js by scripts/sync-rtl-core.mjs.
// Do not edit here — change the studio file and re-run the script.
(function (root) {
  'use strict';
  const module = { exports: {} };
/* eslint-disable no-useless-escape */
/**
 * Minimal RTL post-processor for ar/he/fa/ur (and similar) emails.
 *
 * Design principle: change as little as possible. The email column
 * keeps its centered structural layout intact; only:
 *   - text reading direction is set on the INNERMOST text-bearing
 *     <td>/<th> cells (where the actual localized text lives), except
 *     mixed text/media blocks whose inline source order must stay intact,
 *   - text alignment is flipped from left → right (or added as right
 *     when no text-align was set) on the elements that carry text
 *     (p / h1..h6 / li / leaf div, plus the innermost text td),
 *   - direct-text <td>/<th> cells get the same treatment,
 *   - button shell tables are pulled to align="right" so CTA buttons
 *     end up on the right side of their column.
 *
 * In the default `text` mode EVERYTHING ELSE is left alone:
 *   - no dir="rtl" on wrappers, layout tables, structural <td>,
 *     spacers, <a>, <button>, <span>, <font>, <b>, etc.
 *   - no text-align inserted on elements that already declare
 *     text-align: center / right / justify (designer intent wins).
 *   - layout <td> with only nested children stays untouched.
 *
 * Detection mechanics:
 *   - "innermost text td" = a <td>/<th> whose direct top-level
 *     content has visible text outside any nested block child.
 *     Detected by a small tokenizer with block-depth counting.
 *   - "button shell table" = the IMMEDIATELY enclosing <table> of a
 *     <td class="butt…">. Detected by a stack-walk over the token
 *     stream. We never mark outer wrapper tables.
 *
 * Opt-in `mirror` mode additionally mirrors physical inline sides and
 * known two-column rows. It exists for templates whose art direction really
 * calls for a complete mirror; it is deliberately not the default because
 * inline-css has already copied framework rules onto body/table/td/img by the
 * time this transformer runs.
 *
 * Used by:
 *   - email-base/tools/build-mail.js          (build-time, on disk HTML)
 *   - server.js → applyLocaleDirectionToHtml  (preview/AI flow in the studio)
 */

const RTL_SCRIPT_CODES = new Set([
  'adlm', 'arab', 'hebr', 'mand', 'nkoo', 'rohg', 'samr', 'syrc', 'thaa', 'yezi',
]);
const RTL_DEFAULT_LANGUAGES = new Set([
  'ar', 'arc', 'dv', 'fa', 'he', 'khw', 'ks', 'ps', 'sd', 'ug', 'ur', 'yi',
]);

/**
 * Parse the BCP-47 pieces needed for text direction without trusting input.
 * Underscore locale names are common in the email base, while Intl.Locale
 * accepts only hyphens. A small deterministic fallback keeps Node/browser
 * behaviour aligned when Intl.Locale or full ICU likely-subtags are absent.
 */
function parseLocaleForDirection(localeRaw) {
  const normalized = String(localeRaw || '')
    .trim()
    .replace(/_/g, '-')
    .split(/[.@]/, 1)[0];
  const parts = normalized.split('-').filter(Boolean);
  const language = /^[a-z]{2,3}$/i.test(parts[0] || '') ? parts[0].toLowerCase() : '';
  let script = '';
  let region = '';
  for (const part of parts.slice(1)) {
    if (/^[a-z0-9]$/i.test(part)) break; // extensions/private-use are not script tags
    if (!script && /^[a-z]{4}$/i.test(part)) script = part.toLowerCase();
    else if (!region && /^(?:[a-z]{2}|\d{3})$/i.test(part)) region = part.toUpperCase();
  }
  return { normalized, language, script, region };
}

function fallbackLikelyScript({ language, region }) {
  if (language === 'ha') return 'latn';
  if (language === 'ku') return /^(?:IQ|IR)$/.test(region) ? 'arab' : 'latn';
  if (language === 'ks') return 'arab';
  if (language === 'az') return region === 'IR' ? 'arab' : 'latn';
  if (language === 'pa') return region === 'PK' ? 'arab' : 'guru';
  if (language === 'uz') return region === 'AF' ? 'arab' : 'latn';
  return RTL_DEFAULT_LANGUAGES.has(language) ? 'arab' : 'latn';
}

function resolveLocaleScript(localeRaw) {
  const parsed = parseLocaleForDirection(localeRaw);
  if (!parsed.language) return '';
  // An explicit script is authoritative: ar-Latn/ks-Deva are LTR and
  // en-Arab/ha-Arab are RTL regardless of the language default.
  if (parsed.script) return parsed.script;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Locale === 'function') {
      const likely = new Intl.Locale(parsed.normalized).maximize();
      if (likely.script) return String(likely.script).toLowerCase();
    }
  } catch {
    // Invalid/private locale: use the deterministic table below.
  }
  return fallbackLikelyScript(parsed);
}

function isRtlLocale(localeRaw) {
  return RTL_SCRIPT_CODES.has(resolveLocaleScript(localeRaw));
}

const VISIBLE_TEXT_RE = /[A-Za-zА-Яа-яЁё֐-׿؀-ۿݐ-ݿ]/;

function hasVisibleText(s) {
  if (!s) return false;
  const text = String(s)
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ');
  return VISIBLE_TEXT_RE.test(text) || /&[a-zA-Z]+;|&#\d+;/.test(String(s));
}

function readAttr(attrs, name) {
  const src = String(attrs || '');
  const quoted = new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, 'i').exec(src);
  if (quoted) return quoted[2];
  const bare = new RegExp(`\\b${name}\\s*=\\s*([^\\s"'>]+)`, 'i').exec(src);
  return bare ? bare[1] : '';
}

function hasClassToken(attrs, re) {
  return readAttr(attrs, 'class')
    .split(/\s+/)
    .filter(Boolean)
    .some(token => re.test(token));
}

function withDirRtl(attrs) {
  if (/\bdir\s*=/i.test(attrs)) return attrs;
  return ` dir="rtl"${attrs}`;
}

function normalizeRtlMode(opts) {
  const raw = typeof opts === 'string'
    ? opts
    : (opts && (opts.mode || opts.layout || opts.layoutMode));
  const value = String(raw || '').trim();
  if (/^(?:document|arabic|arabize|full-document)$/i.test(value)) return 'document';
  return /^(?:mirror|full)$/i.test(value) ? 'mirror' : 'text';
}

/* ─── Style flippers: text-align only, !important preserved ─────── */

function flipTextAlignInCss(css) {
  if (!css) return css;
  return css.replace(
    /\btext-align\s*:\s*(left|start|end)\b([^;}\n]*)/gi,
    (match, _value, rest) => {
      if (/\!\s*important/i.test(rest)) return match;
      return `text-align: right${rest}`;
    }
  );
}

function flipTextAlignInStyleAttr(attrs) {
  if (!/\bstyle\s*=/i.test(attrs)) return attrs;
  return attrs.replace(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i,
    (_m, q, body) => `style=${q}${flipTextAlignInCss(body)}${q}`);
}

function flipAllInlineStyles(html) {
  return html.replace(/<([a-z][\w:-]*)([^>]*)>/gi, (m, tag, attrs) => {
    if (/^(?:style|script)$/i.test(tag)) return m;
    if (!/\bstyle\s*=/i.test(attrs)) return m;
    return `<${tag}${flipTextAlignInStyleAttr(attrs)}>`;
  });
}

/* ─── Physical-side swap: padding/margin/float left ↔ right ─────── */
/**
 * In HTML email templates the column structure is built with physical
 * padding-left / padding-right values (utility classes like `.pl50`,
 * `.offset-by-one { padding-left: 50px }`, or inline `padding-left: 50px`).
 * For RTL we want the offset to land on the *opposite* physical side —
 * otherwise a column that visually starts 50px from the LEFT in EN will
 * still start 50px from the LEFT in AR/UR, which puts the content on the
 * wrong side of the column.
 *
 * Rules:
 *   - Swap individual padding-left ↔ padding-right declarations.
 *   - Swap individual margin-left ↔ margin-right declarations.
 *   - Swap float: left ↔ float: right.
 *   - Skip declarations marked `!important` — designer intent wins.
 *   - Skip when both sides have the same value (no-op).
 *   - This pass operates on raw CSS strings (inline styles + <style>
 *     blocks).
 *
 * NOTE: the shorthand `padding: a b c d` is left alone — too risky to
 * try to re-shuffle the 4-value order with regex. Templates that need
 * RTL-aware padding should use the per-side declarations.
 */
function swapPhysicalSidesInCss(css) {
  if (!css) return css;
  // float
  let out = css.replace(/\bfloat\s*:\s*(left|right)\b([^;}\n]*)/gi, (match, value, rest) => {
    if (/\!\s*important/i.test(rest)) return match;
    return `float: ${value === 'left' ? 'right' : 'left'}${rest}`;
  });
  // padding-left / padding-right / margin-left / margin-right
  // Strategy: collect all declarations into a temporary map per side,
  // then re-emit. But we don't want to reorder the rest of the rule.
  // Easier: do a token-pair swap using placeholders.
  //
  // We rewrite using a placeholder so the two sides don't fight.
  const TOKEN_L = '\x00LFT\x00';
  const TOKEN_R = '\x00RGT\x00';

  // padding-left → TOKEN_L (skip !important)
  out = out.replace(/\bpadding-left\s*:\s*([^;}\n]+?)(?=\s*(?:;|}|$|\n))/gi,
    (match, value) => /\!\s*important/i.test(value) ? match : `padding-${TOKEN_L}: ${value.trim()}`);
  out = out.replace(/\bpadding-right\s*:\s*([^;}\n]+?)(?=\s*(?:;|}|$|\n))/gi,
    (match, value) => /\!\s*important/i.test(value) ? match : `padding-${TOKEN_R}: ${value.trim()}`);
  out = out.replace(/\bmargin-left\s*:\s*([^;}\n]+?)(?=\s*(?:;|}|$|\n))/gi,
    (match, value) => /\!\s*important/i.test(value) ? match : `margin-${TOKEN_L}: ${value.trim()}`);
  out = out.replace(/\bmargin-right\s*:\s*([^;}\n]+?)(?=\s*(?:;|}|$|\n))/gi,
    (match, value) => /\!\s*important/i.test(value) ? match : `margin-${TOKEN_R}: ${value.trim()}`);

  // Token swap: L → right, R → left.
  out = out.replace(new RegExp(TOKEN_L, 'g'), 'right');
  out = out.replace(new RegExp(TOKEN_R, 'g'), 'left');

  // ── background-position keyword swap ──────────────────────────────
  // Two forms in HTML email templates:
  //   1) `background-position: left top` / `right center` / etc.
  //   2) `background: url(...) left top no-repeat` (shorthand).
  //
  // Only swap the `left` / `right` KEYWORDS (not percentages like 25%) —
  // a percentage-based position has its own meaning the designer chose.
  // Process in a single pass with placeholder tokens to avoid the
  // L→R→L back-and-forth ping-pong.
  const POS_L = '\x00POSL\x00';
  const POS_R = '\x00POSR\x00';

  // background-position: <pos>; (longhand)
  out = out.replace(/\bbackground-position\s*:\s*([^;}\n]+)/gi, (match, value) => {
    if (/\!\s*important/i.test(value)) return match;
    const swapped = value
      .replace(/\bleft\b/g, POS_L)
      .replace(/\bright\b/g, POS_R);
    return `background-position: ${swapped}`;
  });

  // background: <stuff> <left|right> <top|bottom|center>? ... (shorthand)
  // We're conservative — only flip standalone `left`/`right` tokens, not
  // anything inside url(...). Match only outside parens by splitting on url(…).
  out = out.replace(/\bbackground\s*:\s*([^;}\n]+)/gi, (match, value) => {
    if (/\!\s*important/i.test(value)) return match;
    // Don't touch the value INSIDE url(...) — that may contain literal
    // 'left'/'right' inside an image URL.
    const swapped = value.replace(/(url\([^)]*\))|(\bleft\b)|(\bright\b)/g,
      (m, urlPart, leftTok, rightTok) => {
        if (urlPart) return urlPart;
        if (leftTok) return POS_L;
        if (rightTok) return POS_R;
        return m;
      });
    return `background: ${swapped}`;
  });

  out = out.replace(new RegExp(POS_L, 'g'), 'right');
  out = out.replace(new RegExp(POS_R, 'g'), 'left');

  return out;
}

function swapPhysicalSidesInStyleAttr(attrs) {
  if (!/\bstyle\s*=/i.test(attrs)) return attrs;
  return attrs.replace(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i,
    (_m, q, body) => `style=${q}${swapPhysicalSidesInCss(body)}${q}`);
}

function swapPhysicalSidesOnAllTags(html) {
  return html.replace(/<([a-z][\w:-]*)([^>]*)>/gi, (m, tag, attrs) => {
    if (/^(?:style|script)$/i.test(tag)) return m;
    if (!/\bstyle\s*=/i.test(attrs)) return m;
    return `<${tag}${swapPhysicalSidesInStyleAttr(attrs)}>`;
  });
}

/* ─── Attribute flippers: align="left|start|end" → align="right"
 * NOTE: no dir="rtl" added here. The user's directive is that dir
 * lives only on the innermost text cell.                          */

function flipAlignAttr(attrs) {
  return attrs.replace(/\balign\s*=\s*(["']?)(left|start|end)\1/gi, 'align="right"');
}

function flipAlignOnAllTags(html) {
  return html.replace(/<([a-z][\w:-]*)([^>]*)>/gi, (m, tag, attrs) => {
    if (/^(?:style|script)$/i.test(tag)) return m;
    if (!/\balign\s*=/i.test(attrs)) return m;
    return `<${tag}${flipAlignAttr(attrs)}>`;
  });
}

/* ─── Button shell detection (innermost enclosing <table>) ─────── */

function isButtonClassToken(attrs) {
  return hasClassToken(attrs, /^(?:button|tiny-button|small-button|medium-button(?:-[\w-]+)?|large-button)$/i)
    || hasClassToken(attrs, /(?:^|-)button(?:-|$)/i);
}

function findButtonShellTableStarts(html) {
  const marked = new Set();
  const stack = [];
  const tagRe = /<(\/?)(table|td|th)\b([^>]*)>/gi;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    if (!closing) {
      if (tag === 'table') {
        stack.push({ start: m.index });
      } else if (tag === 'td' || tag === 'th') {
        const cls = readAttr(m[3], 'class');
        const isButtCell = cls
          .split(/\s+/)
          .some(token => /^butt(?:[-_].*)?$/i.test(token));
        if (isButtCell && stack.length) {
          marked.add(stack[stack.length - 1].start);
        }
      }
    } else if (tag === 'table') {
      stack.pop();
    }
  }
  return marked;
}

function forceAlignRightAttr(attrs) {
  if (!/\balign\s*=/i.test(attrs)) return `${attrs} align="right"`;
  return attrs
    .replace(/\balign\s*=\s*(["'])([\s\S]*?)\1/i, 'align="right"')
    .replace(/\balign\s*=\s*([^\s"'>]+)/i, 'align="right"');
}

/**
 * A button shell is "centered by design" when:
 *   - it carries align="center" itself, or
 *   - its inline style centers it (margin: … auto / margin-left+right auto), or
 *   - it sits inside a <center> element or a td/th with align="center"
 *     (or inline text-align: center) and has no own align attribute.
 * Centered buttons must STAY centered in RTL — mirroring only moves
 * left-anchored buttons to the right. (User directive: ur/ar rebuild
 * must not shove centered CTAs to the side.)
 */
function isSelfCentered(attrs) {
  const align = readAttr(attrs, 'align').toLowerCase();
  if (align === 'center' || align === 'middle') return true;
  const styleM = String(attrs || '').match(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i);
  if (styleM) {
    const css = styleM[2];
    if (/\bmargin\s*:\s*[^;]*\bauto\b/i.test(css)) return true;
    if (/\bmargin-left\s*:\s*auto\b/i.test(css) && /\bmargin-right\s*:\s*auto\b/i.test(css)) return true;
  }
  return false;
}

function findCenteredContextStarts(html) {
  // Token walk: mark every <table> open offset whose ancestor chain
  // contains <center> or td/th centered via align/text-align.
  const centered = new Set();
  const stack = []; // true when the frame centers its children
  const tagRe = /<(\/?)(table|td|th|center|div)\b([^>]*)>/gi;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const attrs = m[3] || '';
    if (closing) { stack.pop(); continue; }
    // self-closing guard (rare for these tags)
    if (/\/\s*$/.test(attrs)) continue;
    let centersChildren = false;
    if (tag === 'center') centersChildren = true;
    else if (tag === 'td' || tag === 'th' || tag === 'div') {
      const align = readAttr(attrs, 'align').toLowerCase();
      if (align === 'center' || align === 'middle') centersChildren = true;
      else {
        const styleM = attrs.match(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i);
        if (styleM && /\btext-align\s*:\s*center\b/i.test(styleM[2])) centersChildren = true;
      }
    }
    if (tag === 'table' && (centersChildren || stack.some(Boolean))) {
      // note: a table whose *ancestor* centers content
      if (stack.some(Boolean)) centered.add(m.index);
    }
    stack.push(centersChildren);
  }
  return centered;
}

function alignButtonShellsRight(html) {
  const marked = findButtonShellTableStarts(html);
  const centeredCtx = findCenteredContextStarts(html);
  return html.replace(/<table\b([^>]*)>/gi, (m, attrs, offset) => {
    const isShell = isButtonClassToken(attrs) || marked.has(offset);
    if (!isShell) return m;
    // Centered by design → leave exactly as-is.
    if (isSelfCentered(attrs)) return m;
    if (!/\balign\s*=/i.test(attrs) && centeredCtx.has(offset)) return m;
    return `<table${forceAlignRightAttr(attrs)}>`;
  });
}

/* ─── text-align utilities ─────────────────────────────────────── */

function readTextAlignFromStyle(attrs) {
  if (!/\bstyle\s*=/i.test(attrs)) return null;
  const m = attrs.match(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i);
  if (!m) return null;
  const decl = m[2].match(/\btext-align\s*:\s*([a-zA-Z-]+)/i);
  return decl ? decl[1].toLowerCase() : null;
}

/**
 * Add `text-align: right` to attrs ONLY when:
 *   - no text-align declaration exists, OR
 *   - text-align was `left` / `start` (already flipped by earlier passes,
 *     so by this point it is `right` — no-op for us either way).
 * Skip when text-align is center / justify / right / inherit / initial.
 */
function ensureTextAlignRightIfMissing(attrs) {
  const current = readTextAlignFromStyle(attrs);
  if (current !== null && !/^(?:left|start|end)$/i.test(current)) return attrs;
  if (current !== null) attrs = flipTextAlignInStyleAttr(attrs);
  const align = readAttr(attrs, 'align').toLowerCase();
  if (align === 'center' || align === 'middle' || align === 'right' || align === 'justify') {
    return attrs;
  }
  if (align === 'left' || align === 'start' || align === 'end') {
    attrs = forceAlignRightAttr(attrs);
  }
  if (current !== null) {
    return attrs;
  }
  // No text-align declared. Add it.
  if (/\bstyle\s*=/i.test(attrs)) {
    return attrs.replace(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i,
      (_m, q, body) => `style=${q}${body.replace(/\s*;?\s*$/, ';')} text-align: right;${q}`);
  }
  return `${attrs} style="text-align: right;"`;
}

/* ─── Direct-text cells: direction without touching layout cells ─── */

const CELL_BLOCK_TAG_RE = /^(?:table|tbody|thead|tfoot|tr|td|th|center|div|p|h[1-6]|ul|ol|li|blockquote)$/i;
const INLINE_ORDER_MEDIA_RE = /<(?:img|svg|picture|video|object|embed|input)\b/i;

function hasMeaningfulDirectText(text) {
  const stripped = String(text || '')
    .replace(/&nbsp;|&#160;|&#xa0;|&#8203;|&#x200b;/gi, '')
    .replace(/\s+/g, '');
  return stripped.length > 0 && hasVisibleText(stripped);
}

function hasDirectVisibleText(inner) {
  const tokenRe = /<!--[\s\S]*?-->|<[^>]+>|[^<]+/g;
  let blockDepth = 0;
  let token;
  while ((token = tokenRe.exec(String(inner || ''))) !== null) {
    const part = token[0];
    if (part.startsWith('<!--')) continue;
    if (part.startsWith('<')) {
      const tag = /^<\s*(\/?)\s*([a-z][\w:-]*)\b[^>]*>/i.exec(part);
      if (!tag || !CELL_BLOCK_TAG_RE.test(tag[2])) continue;
      if (tag[1]) blockDepth = Math.max(0, blockDepth - 1);
      else if (!/\/\s*>$/.test(part)) blockDepth += 1;
      continue;
    }
    if (blockDepth === 0 && hasMeaningfulDirectText(part)) return true;
  }
  return false;
}

function findDirectTextCellStarts(html) {
  const pairs = [];
  const stack = [];
  const tagRe = /<(\/?)\s*(td|th)\b([^>]*)>/gi;
  let match;
  while ((match = tagRe.exec(html)) !== null) {
    const closing = Boolean(match[1]);
    if (!closing) {
      stack.push({ start: match.index, openEnd: tagRe.lastIndex });
      continue;
    }
    const frame = stack.pop();
    if (frame) pairs.push({ ...frame, closeStart: match.index });
  }
  return new Map(
    pairs
      .map((pair) => ({ ...pair, inner: html.slice(pair.openEnd, pair.closeStart) }))
      .filter((pair) => hasDirectVisibleText(pair.inner))
      .map((pair) => [pair.start, INLINE_ORDER_MEDIA_RE.test(pair.inner)])
  );
}

function addRtlToDirectTextCells(html, opts = {}) {
  const marked = findDirectTextCellStarts(html);
  return html.replace(/<(td|th)\b([^>]*)>/gi, (match, tag, attrs, offset) => {
    if (!marked.has(offset)) return match;
    const preserveInlineOrder = opts.preserveInlineOrder !== false && marked.get(offset);
    const next = ensureTextAlignRightIfMissing(preserveInlineOrder ? attrs : withDirRtl(attrs));
    return `<${tag}${next}>`;
  });
}

/* ─── Text-block elements: p / h* / li / leaf div get text-align right ─── */

/**
 * Add dir="rtl" + text-align: right (if missing) on text-block elements.
 * In safe text mode, mixed text/media blocks receive alignment only: adding
 * `dir` there can reorder an inline image relative to the copy.
 * These are block-level — they don't affect inline-block sibling flow,
 * so it's safe to put dir on them without flipping multi-card grids.
 *
 * Why dir matters here: when a paragraph mixes RTL prose with LTR
 * placeholders like `{{Level_Name}}`, the browser's auto-bidi can
 * place punctuation in unexpected spots. Explicit dir="rtl" keeps
 * the paragraph anchored as an RTL block.
 */
function findTextBlockStartsWithInlineMedia(html) {
  const marked = new Set();
  const stack = [];
  const tagRe = /<(\/?)\s*(p|h[1-6]|li)\b([^>]*)>/gi;
  let match;
  while ((match = tagRe.exec(html)) !== null) {
    if (!match[1]) {
      stack.push({ tag: match[2].toLowerCase(), start: match.index, openEnd: tagRe.lastIndex });
      continue;
    }
    const tag = match[2].toLowerCase();
    let frame = null;
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      if (stack[index].tag === tag) {
        frame = stack[index];
        stack.length = index;
        break;
      }
    }
    if (frame && INLINE_ORDER_MEDIA_RE.test(html.slice(frame.openEnd, match.index))) {
      marked.add(frame.start);
    }
  }
  return marked;
}

function addRtlAndAlignToPHLi(html, opts = {}) {
  const mediaBlocks = findTextBlockStartsWithInlineMedia(html);
  return html.replace(/<(p|h[1-6]|li)\b([^>]*)>/gi,
    (_m, tag, attrs, offset) => {
      const preserveInlineOrder = opts.preserveInlineOrder !== false && mediaBlocks.has(offset);
      return `<${tag}${ensureTextAlignRightIfMissing(preserveInlineOrder ? attrs : withDirRtl(attrs))}>`;
    });
}

function isSpacerDivContent(inner) {
  const stripped = String(inner || '')
    .replace(/<br\s*\/?>/gi, '')
    .replace(/&nbsp;|&#160;|&#xa0;/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, '');
  return stripped.length === 0;
}

/**
 * Leaf div = a <div> whose direct content has NO block children
 * (p, h*, li, div, table). When such a leaf carries visible text
 * (i.e. not a pure spacer) we mark it RTL: `dir="rtl"` so any
 * placeholder / mixed-direction text bidi-resolves correctly inside
 * the card or text block, and `text-align: right` if no alignment
 * was declared.
 *
 * Mixed text/media leaves are alignment-only in safe text mode so the media
 * keeps its authored source order. Cards in modern email templates often nest a leaf <div> with text
 * directly inside a table cell (instead of a <p>) — without dir
 * here, that inner block keeps LTR bidi order.
 */
function addRtlToLeafDivs(html, opts = {}) {
  return html.replace(/<div\b([^>]*)>([\s\S]*?)<\/div>/gi, (m, attrs, inner) => {
    if (/<(?:p|h[1-6]|li|div|table)\b/i.test(inner)) return m;
    if (!hasVisibleText(inner)) return m;
    if (isSpacerDivContent(inner)) return m;
    const preserveInlineOrder = opts.preserveInlineOrder !== false && INLINE_ORDER_MEDIA_RE.test(inner);
    let next = preserveInlineOrder ? attrs : withDirRtl(attrs);
    next = ensureTextAlignRightIfMissing(next);
    return `<div${next}>${inner}</div>`;
  });
}

/* ─── Button cells (<td class="butt…">): keep dir="rtl" so Arabic
 *     text inside the link reads correctly. This is also an
 *     "innermost" cell semantically — its only child is the link. */

/**
 * Mark deep text-bearing <td> cells for dir="rtl".
 *
 * Rationale: putting dir on a wrapping <td> (like center bg-col or
 * container) makes the whole email lean right. Putting it ONLY on
 * inner text wrappers (typically nesting 3+ td deep — body > center >
 * container > row > td.wrapper > td.columns > td.text) reads RTL
 * without touching the outer layout. We also skip cells that contain
 * inline-block sibling divs (multi-card grids), because dir on those
 * still flips child order.
 *
 *   - depthRequired: how many <td> ancestors the cell must have. 2 by
 *     default — i.e. the cell itself is the 3rd nested td or deeper.
 */
function addRtlToDeepTextTd(html, opts = {}) {
  const depthRequired = typeof opts.depthRequired === 'number' ? opts.depthRequired : 2;
  const marked = new Set();

  // Walk tokens to track td-depth and remember each cell's open offset.
  const tagRe = /<(\/?)(td|th|table|tr|tbody|thead|tfoot|center)\b([^>]*)>/gi;
  const tdStack = []; // [{ start, attrs, depth }]
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    if (tag === 'td' || tag === 'th') {
      if (!closing) {
        tdStack.push({ start: m.index, attrs: m[3] || '', depthOnEntry: tdStack.length });
      } else {
        tdStack.pop();
      }
    }
  }

  // Re-walk to actually inspect each td's content range.
  // Cheaper: collect all td open/close pairs first via balanced scan.
  const pairs = [];
  const stack2 = [];
  tagRe.lastIndex = 0;
  while ((m = tagRe.exec(html)) !== null) {
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    if (tag !== 'td' && tag !== 'th') continue;
    if (!closing) {
      stack2.push({ start: m.index, openEnd: tagRe.lastIndex, attrs: m[3] || '', depth: stack2.length });
    } else {
      const frame = stack2.pop();
      if (!frame) continue;
      pairs.push({ start: frame.start, openEnd: frame.openEnd, closeStart: m.index, attrs: frame.attrs, depth: frame.depth });
    }
  }

  for (const p of pairs) {
    if (p.depth < depthRequired) continue;
    const inner = html.slice(p.openEnd, p.closeStart);
    // Skip if inner contains inline-block sibling divs — those are card
    // grids and dir on the parent flips their visual order.
    if (/<div\b[^>]*\bstyle\s*=\s*["'][^"']*\bdisplay\s*:\s*inline-block\b/i.test(inner)) continue;
    // Skip if no meaningful text inside.
    if (!hasVisibleText(inner)) continue;
    // Skip cells whose only direct children are nested <table>s (layout).
    const stripped = inner
      .replace(/<(?:table|center)\b[\s\S]*?<\/(?:table|center)>/gi, '')
      .replace(/&nbsp;|&#160;|&#xa0;/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, '');
    if (!stripped) continue;
    marked.add(p.start);
  }

  return html.replace(/<(td|th)\b([^>]*)>/gi, (m, tag, attrs, offset) => {
    if (!marked.has(offset)) return m;
    let next = withDirRtl(attrs);
    next = ensureTextAlignRightIfMissing(next);
    return `<${tag}${next}>`;
  });
}

function addDirToButtCells(html) {
  return html.replace(/<(td|th)\b([^>]*)>/gi, (m, tag, attrs) => {
    if (!hasClassToken(attrs, /^butt(?:[-_].*)?$/i)) return m;
    return `<${tag}${withDirRtl(attrs)}>`;
  });
}

/* ─── Two-column content rows: mirror td order for RTL ─────────── */
/**
 * The numbered-list / icon-row pattern in the IQ base is a <tr> with exactly
 * two direct cells: a narrow one (class `m-w` — number/icon) and a flexible
 * one (class `w-a` — text). In RTL the narrow cell must move to the RIGHT,
 * i.e. the two tds swap places. We swap the cell markup itself (works in
 * every email client, no dir tricks) and mark the row with
 * data-rtl-swapped="1" so a re-run of the transformer is a no-op.
 */
function mirrorTwoColumnRows(html) {
  const isNarrow = (a) => hasClassToken(a, /^m-w$/i);
  const isAuto = (a) => hasClassToken(a, /^w-a$/i);
  const qualifies = (a, b) => (isNarrow(a) && isAuto(b)) || (isAuto(a) && isNarrow(b));

  const tagRe = /<(\/?)(table|tr|td|th)\b([^>]*)>/gi;
  const stack = [];
  const swaps = [];
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    if (!closing) {
      const frame = { tag, start: m.index, openEnd: tagRe.lastIndex, attrs: m[3] || '', tds: [] };
      if ((tag === 'td' || tag === 'th') && stack.length && stack[stack.length - 1].tag === 'tr') {
        stack[stack.length - 1].tds.push(frame);
      }
      stack.push(frame);
    } else {
      let frame = null;
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) { frame = stack[i]; stack.length = i; break; }
      }
      if (!frame) continue;
      frame.closeStart = m.index;
      frame.end = tagRe.lastIndex;
      if (tag === 'tr') {
        const tds = frame.tds.filter((td) => td.end != null);
        if (
          tds.length === 2 &&
          !/\bdata-rtl-swapped\b/i.test(frame.attrs) &&
          qualifies(tds[0].attrs, tds[1].attrs)
        ) {
          swaps.push({ tr: frame, a: tds[0], b: tds[1] });
        }
      }
    }
  }
  if (!swaps.length) return html;

  // Drop any swap that contains another swap inside its row (defensive —
  // the m-w/w-a pattern does not nest, but offsets must stay valid).
  const inner = swaps.filter((s) =>
    !swaps.some((o) => o !== s && o.tr.start > s.tr.start && o.tr.end < s.tr.end));

  // Apply bottom-up so earlier offsets stay valid.
  inner.sort((x, y) => y.tr.start - x.tr.start);
  let out = html;
  for (const { tr, a, b } of inner) {
    const between = out.slice(a.end, b.start);
    const swapped = out.slice(b.start, b.end) + between + out.slice(a.start, a.end);
    out = out.slice(0, a.start) + swapped + out.slice(b.end);
    out = out.slice(0, tr.start) + `<tr data-rtl-swapped="1"${tr.attrs}>` + out.slice(tr.openEnd);
  }
  return out;
}

/* ─── Explicit legacy cleanup: stale dir="rtl" from old builds ── */
/**
 * Old versions of this transformer used to add `dir="rtl"` to layout
 * wrappers (outer <td>, <center>, layout <table>, spacer <div>, etc.).
 * If a previously-built HTML is fed through applyRtl again (which is
 * exactly what the studio preview does on every file open), the new
 * pipeline won't re-add dir on those wrappers, but the OLD dir is
 * still there in the source and makes the email fold right.
 *
 * This cleanup is intentionally NOT automatic: fresh authored markup may
 * contain a deliberate `dir="rtl"`. It runs only with
 * `{ cleanupLegacy: true }`; the subsequent pipeline then re-adds direction
 * to the safe subset. `dir="ltr"` and `dir="auto"` are always preserved.
 */
function stripStaleDirRtl(html) {
  return html.replace(/\s+dir\s*=\s*(["']?)rtl\1/gi, '');
}

/* ─── Whole-document idempotency ──────────────────────────────── */

const RTL_FRAGMENT_MARKER_RE = /<!--\s*retkit-rtl:v(?:1|2(?::(?:text|mirror|document))?)\s*-->/i;
const RTL_V2_MARKER_RE = /<!--\s*retkit-rtl:v2:(text|mirror|document)\s*-->/i;

function getAppliedRtlMode(html) {
  const marker = RTL_V2_MARKER_RE.exec(String(html || ''));
  return marker ? marker[1].toLowerCase() : '';
}

function createRtlModeConflict(appliedMode, requestedMode) {
  const error = new Error(
    `[rtl] HTML is already transformed in "${appliedMode}" mode and cannot be switched to ` +
    `"${requestedMode}" after mutation. Rebuild from clean source (Original) and apply the requested mode.`
  );
  error.code = 'RETKIT_RTL_MODE_CONFLICT';
  error.appliedMode = appliedMode;
  error.requestedMode = requestedMode;
  return error;
}

function hasRtlAppliedMarker(html) {
  return /<html\b[^>]*\bdata-retkit-rtl\s*=\s*(["']?)1\1/i.test(html)
    || RTL_FRAGMENT_MARKER_RE.test(html);
}

function looksLikeLegacyRtlOutput(html) {
  // Builds emitted before the explicit marker can still re-enter the RTL
  // pipeline through a preview endpoint. Re-running the physical-side pass on
  // such HTML toggles left/right back to LTR. These signatures are only added
  // by this transformer and are therefore safe evidence that the pass already
  // ran once.
  // data-rtl-swapped is emitted only by RetKit. A plain dir="rtl" is not
  // enough evidence: it may be deliberate source markup and must still get
  // the remaining text/CTA treatment.
  return /\bdata-rtl-swapped\s*=/i.test(html);
}

function markRtlApplied(html, mode) {
  if (hasRtlAppliedMarker(html)) return html;
  const marker = `<!--retkit-rtl:v2:${normalizeRtlMode({ mode })}-->`;
  if (/<html\b/i.test(html)) {
    // Keep the doctype first (standards mode) and avoid adding non-XHTML
    // attributes to legacy Strict email documents.
    return html.replace(/<html\b[^>]*>/i, (open) => `${open}${marker}`);
  }
  return `${marker}${html}`;
}

/* ─── Smart icon-text mirroring inside <a>/<button> ──────────── */

function smartMirrorButtonIcons(html) {
  return html.replace(
    /<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi,
    (m, tag, attrs, inner) => {
      if (!/<(?:img|svg|i\b|span\s+class=["'][^"']*\bicon)/i.test(inner)) return m;
      if (!hasVisibleText(inner)) return m;
      if (/\bdirection\s*:/i.test(attrs)) return m;
      let nextAttrs;
      if (/\bstyle\s*=/i.test(attrs)) {
        nextAttrs = attrs.replace(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i,
          (_full, q, body) => `style=${q}${body.replace(/\s*;?\s*$/, ';')} direction: rtl;${q}`);
      } else {
        nextAttrs = `${attrs} style="direction: rtl;"`;
      }
      return `<${tag}${nextAttrs}>${inner}</${tag}>`;
    }
  );
}

/* ─── Public entry point ────────────────────────────────────── */

/* ─── Document mode: the whole email becomes an Arabic email ─────────
 *
 * The way the retention team arabizes a finished English email by hand
 * (reference pair: tests/fixtures/rtl/photo-welcome2.*):
 *   – <html dir="rtl" lang="ar">, <body dir="rtl" style="direction: rtl; …">;
 *   – dir="rtl" on every block (table, td, th, div, p, h1–h6, li, ul, ol), so
 *     columns, cards, icons and store badges flow right-to-left by themselves;
 *   – every physical side is mirrored, inline AND in <style>: text-align
 *     left → right, padding/margin/border left ↔ right, float, the 4-value
 *     margin/padding shorthand, align="left" → "right";
 *   – nothing else moves: centered blocks stay centered, colours, sizes and
 *     text are untouched, and no cell order is swapped (dir already does it).
 * Unlike "mirror", !important declarations are mirrored too: in this mode the
 * whole email is the RTL version, so an LTR-only !important is not intent.
 */
const DOC_BLOCK_TAGS = /^(?:table|td|th|div|p|h[1-6]|li|ul|ol)$/i;

function swapFourValueShorthand(css) {
  return css.replace(/\b(margin|padding)\s*:\s*([^;}\n]+)/gi, (match, prop, value) => {
    const important = /\s*!\s*important\s*$/i.test(value) ? ' !important' : '';
    const parts = value.replace(/\s*!\s*important\s*$/i, '').trim().split(/\s+/);
    if (parts.length !== 4 || parts[1] === parts[3]) return match;
    return `${prop}: ${parts[0]} ${parts[3]} ${parts[2]} ${parts[1]}${important}`;
  });
}

function mirrorCssForDocument(css) {
  if (!css) return css;
  const L = '\x00DL\x00';
  const R = '\x00DR\x00';
  let out = css.replace(/\b(text-align\s*:\s*)(left|start)\b/gi, (_m, head) => `${head}right`);
  out = out.replace(/\bfloat\s*:\s*(left|right)\b/gi, (_m, v) => `float: ${v.toLowerCase() === 'left' ? R : L}`);
  out = out.replace(/\b(padding|margin|border)-(left|right)(?=\s*:|-(?:width|style|color)\s*:)/gi,
    (_m, prop, side) => `${prop}-${side.toLowerCase() === 'left' ? R : L}`);
  out = out.replace(/\b(left|right)(\s*:\s*[^;}\n]+)/gi, (m, side, rest, offset, all) => {
    // Absolute offsets (left: 10px) — only as a standalone property.
    const before = all.slice(Math.max(0, offset - 1), offset);
    if (before && /[\w-]/.test(before)) return m;
    return `${side.toLowerCase() === 'left' ? R : L}${rest}`;
  });
  out = out.replace(new RegExp(L, 'g'), 'left').replace(new RegExp(R, 'g'), 'right');
  out = swapFourValueShorthand(out);
  // background-position keywords, reusing the mirror pass logic.
  out = out.replace(/\bbackground(-position)?\s*:\s*([^;}\n]+)/gi, (match, longhand, value) => {
    if (!/\b(?:left|right)\b/.test(value.replace(/url\([^)]*\)/g, ''))) return match;
    const swapped = value.replace(/(url\([^)]*\))|\bleft\b|\bright\b/g,
      (m, urlPart) => (urlPart ? urlPart : (m === 'left' ? R : L)));
    return `background${longhand || ''}: ${swapped}`;
  });
  return out.replace(new RegExp(L, 'g'), 'left').replace(new RegExp(R, 'g'), 'right');
}

function setAttr(attrs, name, value, { overwrite = false } = {}) {
  const re = new RegExp(`\\s${name}\\s*=\\s*(["'])[\\s\\S]*?\\1|\\s${name}\\s*=\\s*[^\\s"'>]+`, 'i');
  if (re.test(attrs)) return overwrite ? attrs.replace(re, ` ${name}="${value}"`) : attrs;
  return ` ${name}="${value}"${attrs}`;
}

/* ─── Illustration cards: text goes RTL, the picture stays put ──────
 * A card whose background is a large illustration anchored to one side
 * ("right bottom", "right center", background-size 200–460px) keeps its
 * text column on the opposite side by design. Mirroring such a card moves
 * the text onto the picture. So inside it RetKit changes only the text:
 * the card gets dir="ltr" (stops the inherited RTL from re-flowing the
 * column), every paragraph/heading inside gets dir="rtl" + text-align:right,
 * and neither the background position nor any side is swapped.
 * Small side icons with padding reserved for them (icon 56px + padding-left
 * 70px) are a different pattern — those mirror as a whole, icon and text.
 */
const ILLUSTRATION_MIN_PX = 120;
const VOID_TAGS = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;
const DOC_TEXT_TAGS = /^(?:p|h[1-6]|li)$/i;

function readStyle(attrs) {
  const m = String(attrs || '').match(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i);
  return m ? m[2] : '';
}

function backgroundSidePx(style, cssByClass, classes) {
  // background shorthand / background-position with a left|right keyword, plus size.
  const sources = [style, ...classes.map((c) => cssByClass.get(c) || '')];
  let side = '';
  let size = 0;
  let pad = { left: 0, right: 0 };
  for (const css of sources) {
    const bg = css.match(/\bbackground(?:-position)?\s*:\s*([^;}]+)/i);
    if (bg && /url\(/i.test(css)) {
      const kw = bg[1].replace(/url\([^)]*\)/gi, '').match(/\b(left|right)\b/i);
      if (kw && !side) side = kw[1].toLowerCase();
    }
    const sz = css.match(/\bbackground-size\s*:\s*(\d+)px/i);
    if (sz && !size) size = Number(sz[1]);
    for (const k of ['left', 'right']) {
      const pm = css.match(new RegExp(`\\bpadding-${k}\\s*:\\s*(\\d+)px`, 'i'));
      if (pm) pad[k] = Math.max(pad[k], Number(pm[1]));
    }
  }
  return { side, size, pad };
}

function isIllustrationCard(attrs, cssByClass) {
  const style = readStyle(attrs);
  const classes = (readAttr(attrs, 'class') || '').split(/\s+/).filter(Boolean);
  if (!/url\(/i.test(style) && !classes.some((c) => /url\(/i.test(cssByClass.get(c) || ''))) return false;
  const { side, size, pad } = backgroundSidePx(style, cssByClass, classes);
  if (!side) return false;
  // Icon with room reserved next to it → mirrors as one piece.
  if (pad[side] > 0 && (!size || pad[side] >= size)) return false;
  return !size || size >= ILLUSTRATION_MIN_PX;
}

function cssRulesByClass(html) {
  const map = new Map();
  const css = (String(html).match(/<style\b[^>]*>([\s\S]*?)<\/style>/gi) || []).join('\n');
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const sel of m[1].split(',')) {
      const last = sel.trim().match(/\.([\w-]+)$/);
      if (last) map.set(last[1], `${map.get(last[1]) || ''};${m[2]}`);
    }
  }
  return map;
}

function ensureTextRight(attrs) {
  if (/\bstyle\s*=/i.test(attrs)) {
    return attrs.replace(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i, (_f, q, body) => {
      if (/\btext-align\s*:/i.test(body)) {
        return `style=${q}${body.replace(/\b(text-align\s*:\s*)(left|start)\b/gi, (_m, h) => `${h}right`)}${q}`;
      }
      return `style=${q}${body.replace(/\s*;?\s*$/, ';')} text-align: right;${q}`;
    });
  }
  return `${attrs} style="text-align: right;"`;
}

/* ─── Frame: wrappers that hold the whole email get NO dir ─────────────
 * Samsung Mail (and some Android clients) lay out an RTL page from the
 * right edge. With dir="rtl" on <html>/<body> or on the outer frame
 * (table.body → td.center → table.container 580px), the 580px frame sticks
 * out to the left and that part is cut off without scrolling — the Arabic
 * email shows only half (reported 26.11, Samsung).
 * So in document mode the frame keeps the default direction:
 *   – <html>/<body>: lang only, no dir, no direction;
 *   – an element is "frame" if it holds ALL visible text of the email
 *     (the spine from body down to the section container), or it has a
 *     fixed width ≥ 480px (width="580", width/min-width: 580px).
 * Sections inside the frame get dir="rtl" as before, so the content still
 * flows right-to-left.
 */
const FRAME_MIN_PX = 480;
const TAG_RE_SOURCE = '<(\\/?)([a-z][\\w:-]*)([^>]*)>';

function commentRanges(html) {
  const ranges = [];
  const re = /<!--[\s\S]*?-->/g;
  let m;
  while ((m = re.exec(html))) ranges.push([m.index, m.index + m[0].length]);
  return ranges;
}
function inRanges(ranges, index) {
  for (const [a, b] of ranges) { if (index < a) return false; if (index < b) return true; }
  return false;
}
function isWideFixed(attrs) {
  const w = String(attrs || '').match(/\bwidth\s*=\s*["']?(\d+)(?!\s*%)/i);
  if (w && Number(w[1]) >= FRAME_MIN_PX) return true;
  const style = readStyle(attrs);
  for (const m of style.matchAll(/(?:^|[;\s])(?:min-)?width\s*:\s*(\d+)px/gi)) if (Number(m[1]) >= FRAME_MIN_PX) return true;
  return false;
}
function hasVisibleText(chunk) {
  return /\S/.test(String(chunk || '').replace(/&(?:nbsp|zwnj|zwj|#8203|#160|#xa0);/gi, ' ').replace(/[\s\u00a0\u200b-\u200d\u034f]+/g, ''));
}
/** Ordinals (count of opening tags, in document order) of frame elements. */
function frameOrdinals(html) {
  const comments = commentRanges(html);
  const re = new RegExp(TAG_RE_SOURCE, 'gi');
  const stack = []; // { tag, ord, hidden, skip }
  const textIn = new Map(); // ord → text nodes inside
  const wide = new Set();
  const blocks = new Map(); // ord → tag
  let total = 0;
  let ord = -1;
  let last = 0;
  let m;
  const countText = (chunk) => {
    // Outside <body> (doctype, <!…> declarations) is not email text.
    if (!stack.some((s) => s.tag === 'body')) return;
    if (!hasVisibleText(String(chunk).replace(/<![^>]*>/g, ''))) return;
    if (stack.some((s) => s.skip || s.hidden)) return;
    total += 1;
    for (const s of stack) textIn.set(s.ord, (textIn.get(s.ord) || 0) + 1);
  };
  while ((m = re.exec(html))) {
    if (!inRanges(comments, last)) countText(html.slice(last, m.index).replace(/<!--[\s\S]*?-->/g, '').replace(/<!--[\s\S]*$/, '').replace(/^[\s\S]*?-->/, ''));
    last = re.lastIndex;
    const [, closing, tag, attrs] = m;
    const lower = tag.toLowerCase();
    if (!closing) ord += 1;
    if (inRanges(comments, m.index)) { if (!closing && DOC_BLOCK_TAGS.test(lower) && isWideFixed(attrs)) wide.add(ord); continue; }
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].tag !== lower) continue;
        stack.splice(i);
        break;
      }
      continue;
    }
    if (VOID_TAGS.test(lower) || /\/\s*$/.test(attrs)) continue;
    const hidden = /\bdisplay\s*:\s*none\b/i.test(readStyle(attrs)) || /\bmso-hide\s*:\s*all\b/i.test(readStyle(attrs));
    const skip = /^(?:head|style|script|title)$/.test(lower);
    stack.push({ tag: lower, ord, hidden, skip });
    if (DOC_BLOCK_TAGS.test(lower)) { blocks.set(ord, lower); if (isWideFixed(attrs)) wide.add(ord); }
  }
  const frame = new Set(wide);
  if (total > 0) for (const [o] of blocks) if (textIn.get(o) === total) frame.add(o);
  return frame;
}
/** Already-arabized email from older builds: take dir off <html>/<body>/frame (Samsung cut-off). */
function stripFrameDir(html) {
  const frame = frameOrdinals(html);
  let ord = -1;
  let changed = false;
  const out = String(html).replace(new RegExp(TAG_RE_SOURCE, 'gi'), (m, closing, tag, attrs) => {
    if (closing) return m;
    ord += 1;
    const lower = tag.toLowerCase();
    if (!(lower === 'html' || lower === 'body' || frame.has(ord))) return m;
    let next = attrs.replace(/\sdir\s*=\s*(["']?)rtl\1/i, '');
    if (lower === 'body') next = next.replace(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i, (_f, q, body) => `style=${q}${body.replace(/\s*direction\s*:\s*rtl\s*;?/gi, ' ').replace(/^\s+/, '')}${q}`);
    if (next === attrs) return m;
    changed = true;
    return `<${tag}${next}>`;
  });
  return { html: out, changed };
}

function applyDocumentRtl(html, opts = {}) {
  const lang = String(opts.lang || 'ar').replace(/[^a-zA-Z_-]/g, '').replace('_', '-') || 'ar';
  const cssByClass = cssRulesByClass(html);
  const keepIllustrations = opts.keepIllustrations !== false;

  // Illustration classes found in the markup: their <style> rules keep the
  // background where it is (mobile media queries included).
  const frozenClasses = new Set();
  if (keepIllustrations) {
    for (const m of html.matchAll(/<([a-z][\w:-]*)\b([^>]*)>/gi)) {
      if (/^(?:style|script|html|body)$/i.test(m[1])) continue;
      if (!isIllustrationCard(m[2], cssByClass)) continue;
      for (const c of (readAttr(m[2], 'class') || '').split(/\s+/).filter(Boolean)) {
        if (/url\(/i.test(cssByClass.get(c) || '')) frozenClasses.add(c);
      }
    }
  }

  let out = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, open, css, close) => {
    const mirrored = css.replace(/([^{}]+)\{([^{}]*)\}/g, (rule, selector, body) => {
      const frozen = selector.split(',').some((sel) => {
        const last = sel.trim().match(/\.([\w-]+)$/);
        return last && frozenClasses.has(last[1]);
      });
      return frozen ? rule : `${selector}{${mirrorCssForDocument(body)}}`;
    });
    return `${open}${mirrored}${close}`;
  });

  const stack = []; // open element tags; entries { tag, frozen }
  let frozenDepth = 0;
  const illustrations = [];
  const frame = frameOrdinals(out);
  let ord = -1;
  out = out.replace(/<(\/?)([a-z][\w:-]*)([^>]*)>/gi, (m, closing, tag, attrs) => {
    const lower = tag.toLowerCase();
    if (!closing) ord += 1;
    if (/^(?:style|script)$/i.test(lower)) return m;
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].tag !== lower) continue;
        for (const popped of stack.splice(i)) if (popped.frozen) frozenDepth -= 1;
        break;
      }
      return m;
    }
    const selfClosing = VOID_TAGS.test(lower) || /\/\s*$/.test(attrs);
    let next = attrs;
    const startsFrozen = keepIllustrations && frozenDepth === 0 && !/^(?:html|body)$/.test(lower) && isIllustrationCard(attrs, cssByClass);

    if (frozenDepth > 0 || startsFrozen) {
      if (startsFrozen) {
        next = setAttr(next, 'dir', 'ltr', { overwrite: true });
        illustrations.push((readAttr(attrs, 'class') || lower).split(/\s+/)[0]);
      } else if (DOC_TEXT_TAGS.test(lower)) {
        next = ensureTextRight(setAttr(next, 'dir', 'rtl', { overwrite: true }));
      }
    } else {
      if (/\bstyle\s*=/i.test(next)) {
        next = next.replace(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i, (_f, q, body) => `style=${q}${mirrorCssForDocument(body)}${q}`);
      }
      if (/\balign\s*=/i.test(next)) next = flipAlignAttr(next);
      if (lower === 'html') {
        // lang only: dir on <html>/<body>/frame cuts the email on Samsung (see frameOrdinals).
        next = setAttr(next, 'lang', lang, { overwrite: true });
      } else if (lower === 'body') {
        // no dir, no direction — see above
      } else if (DOC_BLOCK_TAGS.test(lower) && !frame.has(ord)) {
        next = setAttr(next, 'dir', 'rtl');
      }
    }
    if (!selfClosing) {
      stack.push({ tag: lower, frozen: startsFrozen });
      if (startsFrozen) frozenDepth += 1;
    }
    return next === attrs ? m : `<${tag}${next}>`;
  });
  if (typeof opts.onReport === 'function') opts.onReport({ illustrations });
  // The marker goes after the opening <html> (doctype stays first).
  return markRtlApplied(out, 'document');
}

// An email that is already arabized as a whole: the RetKit document marker,
// or dir="rtl" on <html>/<body> (a hand-made AR version, or ours after
// MoEngage dropped the HTML comment). Such an email is left as it is.
const RTL_DEFAULT_LANGUAGES_DOC = new Set(['ar', 'arc', 'dv', 'fa', 'he', 'ps', 'sd', 'ug', 'ur', 'yi']);
function isArabizedDocument(html) {
  const source = String(html || '');
  if (getAppliedRtlMode(source) === 'document') return true;
  if (/<(?:html|body)\b[^>]*\bdir\s*=\s*(["']?)rtl\1/i.test(source)) return true;
  // Since 26.11 the document mode leaves <html>/<body> without dir (Samsung). If MoEngage
  // dropped the marker comment: lang="ar|ur|fa|he…" on <html> + many dir="rtl" blocks.
  const htmlLang = (source.match(/<html\b[^>]*\blang\s*=\s*["']?([a-z]{2,3})/i) || [])[1];
  if (htmlLang && RTL_DEFAULT_LANGUAGES_DOC.has(htmlLang.toLowerCase())) {
    return (source.match(/<(?:table|td|div|p|h[1-6])\b[^>]*\bdir\s*=\s*["']?rtl/gi) || []).length >= 3;
  }
  return false;
}

function applyRtl(html, opts = {}) {
  if (!html || typeof html !== 'string') return html;
  const mode = normalizeRtlMode(opts);
  // Already arabized → never arabize again (any mode) and never error out.
  if (isArabizedDocument(html)) {
    // Old builds put dir on <html>/<body>/frame — the email is cut on Samsung.
    // Take it off (only there); the rest of the arabization stays as is.
    const repaired = opts.repairFrame === false ? { html, changed: false } : stripFrameDir(html);
    if (typeof opts.onReport === 'function') opts.onReport({ alreadyRtl: true, frameFixed: repaired.changed, illustrations: [] });
    return repaired.html;
  }
  const appliedMode = getAppliedRtlMode(html);
  if (appliedMode) {
    if (appliedMode === mode) return html;
    // A fragment RTL-ed in another mode is still RTL: a full arabization on
    // top would mirror sides twice. Keep it, say so.
    if (mode === 'document') {
      if (typeof opts.onReport === 'function') opts.onReport({ alreadyRtl: true, appliedMode, illustrations: [] });
      return html;
    }
    throw createRtlModeConflict(appliedMode, mode);
  }
  // v1/data-retkit-rtl had no mode metadata. A second pass cannot safely
  // infer whether physical sides were already swapped, so require Original.
  if (hasRtlAppliedMarker(html)) {
    if (mode === 'document') {
      if (typeof opts.onReport === 'function') opts.onReport({ alreadyRtl: true, appliedMode: 'legacy', illustrations: [] });
      return html;
    }
    throw createRtlModeConflict('legacy/unknown', mode);
  }
  if (looksLikeLegacyRtlOutput(html)) {
    if (mode === 'document') {
      if (typeof opts.onReport === 'function') opts.onReport({ alreadyRtl: true, appliedMode: 'mirror', illustrations: [] });
      return html;
    }
    if (mode !== 'mirror') throw createRtlModeConflict('mirror', mode);
    return markRtlApplied(html, 'mirror');
  }
  if (mode === 'document') return applyDocumentRtl(html, opts);
  let out = html;

  // Legacy cleanup is explicit. Unmarked dir="rtl" in a fresh source can be
  // author intent, so silently stripping it is not safe.
  if (opts && typeof opts === 'object' && opts.cleanupLegacy === true) {
    out = stripStaleDirRtl(out);
  }

  // By the time RTL runs, inline-css has copied framework selectors onto
  // body/table/td/img. Global inline passes therefore still move the whole
  // email even when <head> is preserved. They are opt-in only.
  if (mode === 'mirror') {
    out = flipAllInlineStyles(out);
    out = swapPhysicalSidesOnAllTags(out);
    out = flipAlignOnAllTags(out);
  }

  // 4) Button shells: force align="right" (no dir).
  out = alignButtonShellsRight(out);

  // 4.5) Numbered/icon two-column rows (td.m-w + td.w-a): swap cell
  //      order so the number/icon column sits on the RIGHT in RTL.
  if (mode === 'mirror') out = mirrorTwoColumnRows(out);

  // 5) p / h* / li: add dir="rtl" + text-align: right (if missing).
  //    In text mode, mixed text/media blocks get alignment without dir so an
  //    inline image keeps its authored position.
  out = addRtlAndAlignToPHLi(out, { preserveInlineOrder: mode !== 'mirror' });

  // 6) leaf <div> with real text: add dir="rtl" + text-align: right.
  //    "Leaf" = no block children (p/h*/li/div/table) inside; mixed
  //    text/media leaves keep source order in text mode.
  out = addRtlToLeafDivs(out, { preserveInlineOrder: mode !== 'mirror' });

  // 6.5) Plain text directly inside a td/th (possibly wrapped only by inline
  //      tags) needs direction too. Structural cells containing nested block
  //      layout remain byte-for-byte untouched.
  out = addRtlToDirectTextCells(out, { preserveInlineOrder: mode !== 'mirror' });

  // The broad depth-based td pass is intentionally not invoked. The precise
  // direct-text pass above covers unwrapped copy while keeping layout cells,
  // card grids and nested table structure free from direction changes.

  // 7) Button cells get dir="rtl" so localized link text reads RTL.
  out = addDirToButtCells(out);

  //   Also note: the previous addRtlToInnermostTextTd pass caused
  //   multi-card grids (inline-block sibling divs) to render in
  //   reversed order. With dir living only on the block text
  //   elements above, card source order is preserved.

  // 8) Icon-in-button visual order flip (opt-out via opts.smart === false).
  if (mode === 'mirror' && opts.smart !== false) {
    out = smartMirrorButtonIcons(out);
  }

  return markRtlApplied(out, mode);
}

module.exports = { isRtlLocale, applyRtl };

  root.RetKitRtlCore = module.exports;
})(typeof globalThis !== 'undefined' ? globalThis : this);

(function (root) {
  'use strict';

  // "Original" snapshots: the first version of an email RetKit saw for a
  // campaign + locale, captured right before RetKit's first write. Lets the
  // user return to it with one click. Stored in IndexedDB (never in MoEngage's
  // own localStorage) and pruned automatically: unused snapshots expire, and
  // the store has a size cap. HTML never leaves the browser.

  const DB_NAME = 'retkit-originals';
  const STORE = 'snapshots';
  const DEFAULT_LIMITS = Object.freeze({
    ttlMs: 14 * 24 * 60 * 60 * 1000, // forgotten after 14 days without use
    maxEntries: 300,
    maxBytes: 40 * 1024 * 1024,
  });

  // MoEngage campaign URLs carry a 24-hex id; prefer it so wizard steps and
  // query noise do not split one campaign into several keys.
  function campaignKeyFromUrl(href) {
    const text = String(href || '');
    const id = text.match(/\b[0-9a-f]{24}\b/i);
    if (id) return `campaign:${id[0].toLowerCase()}`;
    try {
      const url = new URL(text);
      return `path:${url.pathname}${url.search}${url.hash}`;
    } catch {
      return `path:${text}`;
    }
  }

  function snapshotKey(campaign, locale) {
    return `${campaign}|${String(locale || 'default').toUpperCase()}`;
  }

  function byteLength(value) {
    const text = String(value || '');
    try { return new TextEncoder().encode(text).length; } catch { return text.length; }
  }

  // Pure: which keys to delete. Expired first, then least recently used until
  // both caps hold. `protectKey` (the one in use right now) is never evicted.
  function planPrune(entries, now, limits = DEFAULT_LIMITS, protectKey = '') {
    const list = [...(entries || [])].sort((a, b) => (a.lastSeenAt || 0) - (b.lastSeenAt || 0));
    const remove = new Set();
    for (const entry of list) {
      if (entry.key !== protectKey && now - (entry.lastSeenAt || entry.capturedAt || 0) > limits.ttlMs) remove.add(entry.key);
    }
    const kept = list.filter((entry) => !remove.has(entry.key));
    let bytes = kept.reduce((sum, entry) => sum + (entry.bytes || 0), 0);
    let count = kept.length;
    for (const entry of kept) {
      if (count <= limits.maxEntries && bytes <= limits.maxBytes) break;
      if (entry.key === protectKey) continue;
      remove.add(entry.key);
      bytes -= entry.bytes || 0;
      count -= 1;
    }
    return [...remove];
  }

  function memoryBackend() {
    const map = new Map();
    return {
      async get(key) { return map.has(key) ? { ...map.get(key) } : null; },
      async put(entry) { map.set(entry.key, { ...entry }); },
      async delete(key) { map.delete(key); },
      async all() { return [...map.values()].map((entry) => ({ ...entry })); },
    };
  }

  function indexedDbBackend(idb = root.indexedDB) {
    if (!idb) return null;
    let opening = null;
    const open = () => {
      opening = opening || new Promise((resolve, reject) => {
        const request = idb.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'key' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return opening;
    };
    const run = async (mode, fn) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(request?.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    };
    return {
      get: (key) => run('readonly', (store) => store.get(key)).then((value) => value || null),
      put: (entry) => run('readwrite', (store) => store.put(entry)),
      delete: (key) => run('readwrite', (store) => store.delete(key)),
      all: () => run('readonly', (store) => store.getAll()).then((value) => value || []),
    };
  }

  // A real email has something in <body>. MoEngage sometimes shows an empty
  // skeleton (<head><style> + empty <body>); that must never become "the
  // original" — restoring it erased pt_PT.
  function hasBodyContent(html) {
    const source = String(html ?? '');
    const match = source.match(/<body\b[^>]*>([\s\S]*?)(?:<\/body>|$)/i);
    const body = match ? match[1] : (/<html\b/i.test(source) ? '' : source);
    const stripped = body.replace(/<!--[\s\S]*?-->/g, '').replace(/<(?:script|style)\b[\s\S]*?<\/(?:script|style)>/gi, '');
    if (/<(?:img|table|a|p|div|td|span|center|h[1-6])\b/i.test(stripped)) return true;
    return /\S/.test(stripped.replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' '));
  }

  function createStore(options = {}) {
    const backend = options.backend || indexedDbBackend(options.indexedDB) || memoryBackend();
    const limits = { ...DEFAULT_LIMITS, ...(options.limits || {}) };
    const now = options.now || (() => Date.now());
    const version = String(options.version || '');
    const pendingCaptures = new Map();

    // Keep only the first version: an existing snapshot is never overwritten.
    async function captureIfMissing({ campaign, locale, html }) {
      const value = String(html ?? '');
      if (!campaign || !value.trim() || !hasBodyContent(value)) return { captured: false, reason: 'empty' };
      const key = snapshotKey(campaign, locale);
      if (pendingCaptures.has(key)) return pendingCaptures.get(key);
      const job = (async () => {
        const existing = await backend.get(key);
        // An empty snapshot from earlier versions is replaced by a real one.
        if (existing && hasBodyContent(existing.html)) {
          existing.lastSeenAt = now();
          await backend.put(existing);
          return { captured: false, reason: 'exists', entry: existing };
        }
        const entry = {
          key, campaign, locale: String(locale || 'default').toUpperCase(), html: value,
          bytes: byteLength(value), capturedAt: now(), lastSeenAt: now(), version,
        };
        await backend.put(entry);
        await prune(key);
        return { captured: true, entry };
      })().finally(() => pendingCaptures.delete(key));
      pendingCaptures.set(key, job);
      return job;
    }

    async function get(campaign, locale) {
      const entry = await backend.get(snapshotKey(campaign, locale));
      if (entry) {
        entry.lastSeenAt = now();
        await backend.put(entry);
      }
      return entry;
    }

    async function discard(campaign, locale) {
      await backend.delete(snapshotKey(campaign, locale));
    }

    async function prune(protectKey = '') {
      const entries = await backend.all();
      const remove = planPrune(entries, now(), limits, protectKey);
      for (const key of remove) await backend.delete(key);
      return remove;
    }

    async function stats() {
      const entries = await backend.all();
      return { count: entries.length, bytes: entries.reduce((sum, entry) => sum + (entry.bytes || 0), 0) };
    }

    return { captureIfMissing, get, discard, prune, stats, limits };
  }

  const api = {
    DEFAULT_LIMITS, campaignKeyFromUrl, snapshotKey, planPrune, createStore, memoryBackend, hasBodyContent,
    store: null,
    // Set by the MoEngage bridge: returns { campaign, locale } for the open email.
    contextProvider: null,
    // Called by the core right before RetKit writes HTML into MoEngage.
    captureBeforeCommit(html, options = {}) {
      try {
        const store = api.store;
        if (!store) return null;
        const context = api.contextProvider ? api.contextProvider() : null;
        const campaign = context?.campaign || '';
        const locale = options.locale || context?.locale || '';
        if (!campaign) return null;
        return store.captureIfMissing({ campaign, locale, html })
          .then((result) => { try { api.onChange?.(); } catch {} return result; })
          .catch(() => null);
      } catch {
        return null;
      }
    },
    onChange: null,
    // Restore hands the exact original bytes to the next commit, so MoEngage
    // gets the author's original formatting back rather than a re-indent.
    pendingExactRestore: null,
    takeExactRestore(next, equivalent) {
      const pending = api.pendingExactRestore;
      if (!pending) return null;
      if (Date.now() - (pending.at || 0) > 60000) { api.pendingExactRestore = null; return null; }
      try {
        if (typeof equivalent === 'function' && equivalent(next, pending.html)) {
          api.pendingExactRestore = null;
          return pending.html;
        }
      } catch {}
      return null;
    },
  };

  root.__RetKitOriginals = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

(function (root) {
  'use strict';

  // RetKit AI Workbench browser/bridge protocol.
  const PROTOCOL_VERSION = 1;
  const BRIDGE_WS_URL = 'ws://127.0.0.1:43118/ws';
  const BRIDGE_HTTP_URL = 'http://127.0.0.1:43118';
  const CLIENT_TYPES = new Set([
    'hello', 'provider.connect', 'provider.disconnect', 'provider.select',
    'chat.send', 'chat.cancel', 'tool.result', 'proposal.apply', 'proposal.cancel',
  ]);

  function makeClientMessage(type, payload = {}) {
    if (!CLIENT_TYPES.has(type)) throw new Error(`Unknown RetKit AI client message: ${type}`);
    return { type, protocol: PROTOCOL_VERSION, ...payload };
  }

  function isBridgeEvent(value) {
    return Boolean(value && typeof value === 'object' && typeof value.type === 'string');
  }

  root.__RetKitAiProtocol = {
    PROTOCOL_VERSION,
    BRIDGE_WS_URL,
    BRIDGE_HTTP_URL,
    makeClientMessage,
    isBridgeEvent,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);

(function (root) {
  'use strict';

  function nextConnectionState(current, event, detail = null) {
    const status = typeof current === 'string' ? current : current?.status || 'offline';
    if (event === 'connect') return { status: 'connecting' };
    if (event === 'open') return { status: 'connected' };
    if (event === 'close') return { status: 'offline' };
    if (event === 'error') return { status: 'error', ...(detail ? { detail: String(detail) } : {}) };
    return { status };
  }

  function reconnectDelay(attempt) {
    return Math.min(8000, 1000 * (2 ** Math.max(0, Number(attempt) || 0)));
  }

  function shouldRecordBridgeFailure(hadSuccessfulConnection, status) {
    return Boolean(hadSuccessfulConnection) && String(status || '') === 'error';
  }

  root.__RetKitAiBridgeCore = { nextConnectionState, reconnectDelay, shouldRecordBridgeFailure };

  const protocol = root.__RetKitAiProtocol;
  if (!protocol) return;

  function createBridgeClient(options = {}) {
    const listeners = new Set();
    const stateListeners = new Set();
    let socket = null;
    let reconnectTimer = null;
    let reconnectAttempt = 0;
    let desired = false;
    let state = { status: 'offline' };
    let sessionSecret = '';
    let bridgeSessionId = '';
    let hadSuccessfulConnection = false;

    const wsUrl = options.wsUrl || protocol.BRIDGE_WS_URL;
    const httpUrl = options.httpUrl || protocol.BRIDGE_HTTP_URL;
    const workspaceId = options.workspaceId || `rk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

    function notifyState(next) {
      state = next;
      if (shouldRecordBridgeFailure(hadSuccessfulConnection, next?.status)) {
        try { root.__RetKitDiagnostics?.incident?.('ai_bridge_error', next.detail || 'AI bridge connection error', { status: next.status }); } catch {}
      }
      for (const listener of stateListeners) {
        try { listener({ ...state }); } catch (error) { console.error('[RetKit AI] state listener failed', error); }
      }
    }

    function emit(event) {
      if (!protocol.isBridgeEvent(event)) return;
      if (event.type === 'bridge.error') {
        try { root.__RetKitDiagnostics?.incident?.('ai_bridge_event_error', event.message || event.code || 'Bridge error', { code: event.code || '', requestType: event.requestType || '' }); } catch {}
      }
      if (event.type === 'bridge.ready') {
        sessionSecret = String(event.sessionSecret || '');
        bridgeSessionId = String(event.sessionId || '');
      }
      for (const listener of listeners) {
        try { listener(event); } catch (error) { console.error('[RetKit AI] event listener failed', error); }
      }
    }

    function clearReconnect() {
      if (reconnectTimer) root.clearTimeout?.(reconnectTimer);
      reconnectTimer = null;
    }

    // Мост (npm run bridge) запускают не всегда. Каждая попытка к закрытому
    // порту — красная строка «WebSocket connection failed» в консоли, и раньше
    // они шли без конца раз в 8 с. Если мост ни разу не отвечал — три попытки,
    // дальше ждём: клик по Claude/Codex (connect()) или возврат на вкладку
    // не чаще раза в минуту.
    const IDLE_ATTEMPTS = 3;
    let parked = false;
    let lastWake = 0;
    const wake = () => {
      if (!parked || !desired || Date.now() - lastWake < 60000) return;
      lastWake = Date.now();
      parked = false;
      reconnectAttempt = 0;
      connect();
    };
    try {
      root.addEventListener?.('focus', wake);
      root.document?.addEventListener?.('visibilitychange', () => { if (!root.document.hidden) wake(); });
    } catch {}

    function scheduleReconnect() {
      if (!desired || reconnectTimer) return;
      if (!hadSuccessfulConnection && reconnectAttempt >= IDLE_ATTEMPTS) {
        parked = true;
        lastWake = Date.now();
        notifyState({ status: 'offline', detail: 'bridge not running' });
        return;
      }
      const delay = reconnectDelay(reconnectAttempt++);
      reconnectTimer = root.setTimeout?.(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    }

    function connect() {
      desired = true;
      parked = false;
      clearReconnect();
      if (socket && (socket.readyState === 0 || socket.readyState === 1)) return;
      if (typeof root.WebSocket !== 'function') {
        notifyState(nextConnectionState(state, 'error', 'WebSocket unavailable'));
        scheduleReconnect();
        return;
      }
      notifyState(nextConnectionState(state, 'connect'));
      try {
        socket = new root.WebSocket(wsUrl);
      } catch (error) {
        notifyState(nextConnectionState(state, 'error', error?.message || error));
        scheduleReconnect();
        return;
      }
      socket.addEventListener('open', () => {
        reconnectAttempt = 0;
        hadSuccessfulConnection = true;
        notifyState(nextConnectionState(state, 'open'));
        const hello = protocol.makeClientMessage('hello', {
          workspaceId,
          page: String(root.location?.href || ''),
          clientVersion: '0.13.19',
        });
        socket.send(JSON.stringify(hello));
      });
      socket.addEventListener('message', (message) => {
        try { emit(JSON.parse(String(message.data || ''))); } catch (error) { emit({ type: 'bridge.error', code: 'BAD_JSON', message: String(error?.message || error) }); }
      });
      socket.addEventListener('error', () => {
        notifyState(nextConnectionState(state, 'error', 'Bridge connection error'));
      });
      socket.addEventListener('close', () => {
        socket = null;
        sessionSecret = '';
        bridgeSessionId = '';
        notifyState(nextConnectionState(state, 'close'));
        scheduleReconnect();
      });
    }

    function disconnect() {
      desired = false;
      clearReconnect();
      try { socket?.close?.(); } catch {}
      socket = null;
      sessionSecret = '';
      bridgeSessionId = '';
      notifyState({ status: 'offline' });
    }

    function send(type, payload = {}) {
      if (!socket || socket.readyState !== 1 || state.status !== 'connected') {
        return Promise.reject(new Error('Bridge offline'));
      }
      const message = protocol.makeClientMessage(type, payload);
      socket.send(JSON.stringify(message));
      return Promise.resolve(message);
    }

    async function uploadAttachment(file) {
      if (state.status !== 'connected' || !sessionSecret) throw new Error('Bridge offline');
      if (typeof root.fetch !== 'function') throw new Error('Fetch unavailable');
      const response = await root.fetch(`${httpUrl}/attachments`, {
        method: 'POST',
        headers: {
          'Content-Type': file?.type || 'application/octet-stream',
          'X-RetKit-Session': sessionSecret,
          'X-RetKit-Name': encodeURIComponent(file?.name || 'attachment'),
        },
        body: file,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.message || `Attachment upload failed (${response.status})`);
      return data;
    }

    function subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }

    function subscribeState(listener) {
      stateListeners.add(listener);
      try { listener({ ...state }); } catch {}
      return () => stateListeners.delete(listener);
    }

    function getState() {
      return { ...state, sessionSecret: Boolean(sessionSecret), sessionId: bridgeSessionId, workspaceId };
    }

    return { connect, disconnect, send, uploadAttachment, subscribe, subscribeState, getState };
  }

  root.__RetKitAiBridge = { createBridgeClient };
})(typeof globalThis !== 'undefined' ? globalThis : this);

(function (root) {
  'use strict';

  // RetKit ↔ the person's own agent (Claude / Codex), through Retention Studio.
  //
  // The agent connects to the studio by a personal link (MCP). The email lives
  // here, in the MoEngage tab, which the cloud cannot reach. So the "Агент"
  // button opens a small studio window (relay.html): it has the studio's own
  // browser identity (one link for studio + MoEngage), long-polls the studio for
  // commands and passes them here by postMessage. Only the studio origin is
  // trusted. Saving the campaign in MoEngage always stays a human click.

  const DEFAULT_STUDIO = 'https://retention-tool-kit-127e48dd48c6.herokuapp.com';
  const WINDOW_NAME = 'retkit-agent-relay';

  function stableHash(value) {
    const input = String(value ?? '');
    let hash = 2166136261;
    for (let i = 0; i < input.length; i += 1) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `${(hash >>> 0).toString(36)}:${input.length}`;
  }

  function bodyHasContent(html) {
    const match = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(String(html || ''));
    const body = match ? match[1] : String(html || '');
    if (/<(img|table|a)\b/i.test(body)) return true;
    return body.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, '').replace(/&nbsp;|\s/g, '').length > 0;
  }

  function studioUrl() {
    try { return (root.localStorage?.getItem('retkit-studio-url') || DEFAULT_STUDIO).replace(/\/+$/, ''); } catch { return DEFAULT_STUDIO; }
  }

  const ws = () => root.__RetKitAiWorkspaceApi || null;
  const core = () => root.__RetKitMoEngageCore || null;
  const bridge = () => root.__RetKitMoEngageBridgeApi || null;
  const workspaceOpen = () => Boolean(root.document?.getElementById('retkit-mo-workspace'));
  const normLocale = (value) => String(value || '').trim().toUpperCase();

  function requireWorkspace() {
    if (!workspaceOpen() || !ws()) throw new Error('RetKit закрыт. Попросите человека открыть письмо в MoEngage и нажать RetKit.');
    if (core()?.isMultiLocaleBusy?.()) throw new Error('RetKit сейчас обходит локали (поиск или замена) — подождите и повторите.');
  }

  // Локали для статуса: полный поиск вкладок бывает долгим (большая страница, фоновая вкладка),
  // поэтому ждём его не больше 2,5 с, иначе отдаём последний известный список.
  let lastLocales = [];
  async function quickLocales() {
    const api = ws();
    try {
      const found = await Promise.race([Promise.resolve(api?.listLocales?.() || []), new Promise((r) => setTimeout(() => r(null), 2500))]);
      if (Array.isArray(found) && found.length) lastLocales = found;
    } catch {}
    return lastLocales;
  }
  /** Короткий статус для каждого опроса студии — без поиска вкладок. */
  function pulse() {
    const api = ws();
    return { workspaceOpen: workspaceOpen(), page: root.location?.pathname || '', locale: normLocale(api?.getActiveLocale?.()), locales: lastLocales.map(normLocale) };
  }
  async function snapshot() {
    const api = ws();
    const locales = await quickLocales();
    const html = workspaceOpen() ? String(api?.getCurrentHtml?.() || '') : '';
    return {
      workspaceOpen: workspaceOpen(),
      page: root.location?.pathname || '',
      locale: normLocale(api?.getActiveLocale?.()),
      locales: Array.isArray(locales) ? locales.map(normLocale) : [],
      subject: String(api?.getSubject?.() || ''),
      htmlLength: html.length,
      hash: html ? stableHash(html) : '',
      note: 'Сохранение кампании в MoEngage делает человек.',
      ucc: root.__RetKitUccImport?.status?.().line || 'UCC: мост не установлен',
      uccLast: root.__RetKitUccImport?.last?.() || undefined,
      ...lintHint(),
    };
  }

  // Итог проверки локалей (если RetKit уже проверил письмо) — агент видит
  // проблему сразу, без отдельного вызова; подробности — lint_locales.
  function lintHint() {
    try {
      const result = ws()?.getLocaleLint?.();
      if (!result) return {};
      return { localeLint: result.ok && !result.issues?.length ? result.summary : `${result.summary} — подробно: moengage_lint_locales` };
    } catch { return {}; }
  }

  async function readEmail({ locale } = {}) {
    requireWorkspace();
    const api = ws();
    const current = normLocale(api.getActiveLocale?.());
    const wanted = normLocale(locale) || current;
    if (!wanted || wanted === current) {
      const html = String(api.getCurrentHtml() || '');
      return { locale: current, html, hash: stableHash(html), ...lintHint() };
    }
    const flushed = await core()?.flushBeforeLocaleSwitch?.();
    if (flushed && flushed.ok === false) throw new Error(`Не удалось досохранить ${current} перед переключением: ${flushed.reason || 'неизвестно'}`);
    let html = '';
    try {
      const read = await bridge().readLocaleHtmlSettled(wanted);
      html = String(read?.html || '');
      if (read && read.confirmed === false) throw new Error(`MoEngage не подтвердил содержимое ${wanted} — попробуйте ещё раз.`);
    } finally {
      if (current) await bridge().switchLocale(current);
    }
    return { locale: wanted, html, hash: stableHash(html), note: `Человек снова на ${current}.`, ...lintHint() };
  }

  // ─── Разрешение человека на запись ───────────────────────────────────────
  // Любое действие агента, которое что-то меняет (HTML, тема, перенос из UCC, инбокс-тест
  // за превью Mailgun), сначала показывается человеку окном «Разрешить / Отклонить».
  // Без клика ничего не выполняется; нет ответа 5 минут — отказ.
  const APPROVE_ID = 'retkit-agent-approve';
  function approve({ title, lines = [], timeoutMs = 5 * 60 * 1000 } = {}) {
    const doc = root.document;
    if (!doc?.body) return Promise.resolve(false);
    doc.getElementById(APPROVE_ID)?.remove();
    return new Promise((resolve) => {
      const box = doc.createElement('div');
      box.id = APPROVE_ID;
      box.setAttribute('role', 'dialog');
      box.style.cssText = 'position:fixed;left:24px;bottom:90px;z-index:2147483646;width:min(420px,92vw);background:#0f1724;color:#e6edf6;border:1px solid #3b5ea8;border-radius:14px;box-shadow:0 18px 50px rgba(0,0,0,.45);padding:16px 18px;font:14px/1.45 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif';
      const h = doc.createElement('div'); h.style.cssText = 'font-weight:700;margin-bottom:6px'; h.textContent = '🤖 Агент просит разрешение';
      const t = doc.createElement('div'); t.style.cssText = 'font-weight:600;margin-bottom:6px;color:#fff'; t.textContent = String(title || 'Действие');
      const ul = doc.createElement('div'); ul.style.cssText = 'color:#a9b8cc;font-size:13px;margin-bottom:12px;white-space:pre-wrap;max-height:220px;overflow:auto';
      ul.textContent = lines.filter(Boolean).map((x) => `• ${x}`).join('\n');
      const row = doc.createElement('div'); row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';
      const no = doc.createElement('button'); no.type = 'button'; no.textContent = 'Отклонить';
      no.style.cssText = 'padding:8px 14px;border-radius:9px;border:1px solid #39465a;background:#1a2433;color:#e6edf6;cursor:pointer';
      const yes = doc.createElement('button'); yes.type = 'button'; yes.textContent = 'Разрешить';
      yes.style.cssText = 'padding:8px 14px;border-radius:9px;border:0;background:#3b6cf6;color:#fff;font-weight:600;cursor:pointer';
      row.append(no, yes); box.append(h, t, ul, row); doc.body.appendChild(box);
      let done = false;
      const finish = (ok) => { if (done) return; done = true; clearTimeout(timer); box.remove(); try { root.__RetKitDiagnostics?.breadcrumb?.('agent.approve', { title: String(title || ''), ok }); } catch {} resolve(ok); };
      const timer = setTimeout(() => finish(false), timeoutMs);
      yes.addEventListener('click', () => finish(true));
      no.addEventListener('click', () => finish(false));
    });
  }
  async function requireApproval(spec) {
    if (!(await approve(spec))) throw new Error('Человек не разрешил (или не ответил 5 минут). Ничего не изменено.');
  }

  // Скриншот Mailgun → маленький JPEG, чтобы агенту хватило размера ответа.
  function shrinkShot(dataUrl, width = 520) {
    return new Promise((resolve) => {
      try {
        const img = new root.Image();
        img.onload = () => {
          try {
            const k = Math.min(1, width / (img.naturalWidth || width));
            const c = root.document.createElement('canvas');
            c.width = Math.round((img.naturalWidth || width) * k); c.height = Math.round((img.naturalHeight || width) * k);
            c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
            resolve(c.toDataURL('image/jpeg', 0.72));
          } catch { resolve(''); }
        };
        img.onerror = () => resolve('');
        img.src = dataUrl;
      } catch { resolve(''); }
    });
  }

  async function inboxTest({ max_clients: maxClients = 5 } = {}) {
    requireWorkspace();
    const MG = root.RetKitMailgun;
    if (!MG?.run) throw new Error('Инбокс-тест недоступен: нужен RetKit UCC Export 0.27+ в этом браузере и вход в свой Mailgun.');
    const api = ws();
    const html = String(api.getCurrentHtml?.() || '');
    if (!bodyHasContent(html)) throw new Error('В открытой локали пустое письмо — тестировать нечего.');
    const locale = normLocale(api.getActiveLocale?.());
    const subject = String(api.getSubject?.() || bridge()?.getSubject?.() || '') || `RetKit ${locale}`;
    const catalog = MG.cached?.() || await MG.status?.();
    const clients = (MG.pickDefaults?.(catalog?.clients || []) || []).slice(0, Math.max(1, Math.min(10, Number(maxClients) || 5)));
    if (!clients.length) throw new Error('Mailgun не отдал список клиентов — откройте «Inbox test» один раз руками и войдите в Mailgun.');
    const left = catalog?.quota?.remaining;
    await requireApproval({ title: `Инбокс-тест локали ${locale} в Mailgun`, lines: [`${clients.length} превью из тарифа${left != null ? ` (осталось ${left})` : ''}`, `Тема: ${subject}`] });
    const r = await MG.run({ name: `RetKit agent ${locale}`, subject, html, clients });
    const shots = [];
    for (const s of r.shots || []) shots.push({ name: s.name, os: s.os, image: await shrinkShot(s.data) });
    return { locale, testUrl: r.testUrl, quota: r.quota || null, missing: r.missing || 0, shots };
  }

  async function setSubject({ subject, locale } = {}) {
    requireWorkspace();
    const next = String(subject ?? '').trim();
    if (!next) throw new Error('Пустая тема — не записываю.');
    if (locale && normLocale(locale) !== normLocale(ws().getActiveLocale?.())) {
      const ok = await bridge()?.switchLocale?.(normLocale(locale));
      if (!ok) throw new Error(`Не открылась локаль ${normLocale(locale)}.`);
    }
    const cur = normLocale(ws().getActiveLocale?.());
    const before = String(bridge()?.getSubject?.() || '');
    if (before.trim() === next) return { ok: true, changed: false, locale: cur, subject: before };
    await requireApproval({ title: `Заменить тему локали ${cur}`, lines: [`было: ${before || '(пусто)'}`, `станет: ${next}`] });
    if (!bridge()?.setSubject?.(next)) throw new Error('Не нашлось поле Subject в MoEngage.');
    await new Promise((r) => setTimeout(r, 300));
    const got = String(bridge()?.getSubject?.() || '');
    return { ok: got.trim() === next, changed: true, locale: cur, subject: got, note: 'Кампанию в MoEngage человек сохраняет сам.' };
  }

  async function writeEmail({ html, based_on_hash: basedOn } = {}) {
    requireWorkspace();
    const api = ws();
    const next = String(html ?? '');
    const current = String(api.getCurrentHtml() || '');
    if (!basedOn) throw new Error('Нужен based_on_hash из moengage_read_email.');
    if (stableHash(current) !== String(basedOn)) throw new Error('Письмо изменилось после чтения (человек правит?). Перечитайте moengage_read_email и повторите.');
    if (!bodyHasContent(next)) throw new Error('В новом HTML пустой <body> — не записываю, чтобы не стереть письмо.');
    if (next === current) return { ok: true, changed: false };
    await requireApproval({ title: `Записать новый HTML в локаль ${normLocale(api.getActiveLocale?.())}`, lines: [`было ${current.length} символов, станет ${next.length}`, 'Кампанию в MoEngage вы потом сохраняете сами'] });
    if (stableHash(String(api.getCurrentHtml() || '')) !== String(basedOn)) throw new Error('Пока ждали разрешения, письмо изменилось. Перечитайте и повторите.');
    const ok = await api.setHtml(next);
    try { root.__RetKitDiagnostics?.breadcrumb?.('agent.write', { locale: api.getActiveLocale?.(), length: next.length }); } catch {}
    return { ok: ok !== false, changed: true, locale: normLocale(api.getActiveLocale?.()), hash: stableHash(String(api.getCurrentHtml() || '')),
      note: 'Записано в редактор RetKit/MoEngage. Кампанию в MoEngage человек сохраняет сам.' };
  }

  async function run(tool, args) {
    if (tool === 'status') return snapshot();
    if (tool === 'read_email') return readEmail(args);
    if (tool === 'write_email') return writeEmail(args);
    if (tool === 'switch_locale') {
      requireWorkspace();
      const flushed = await core()?.flushBeforeLocaleSwitch?.();
      if (flushed && flushed.ok === false) throw new Error(`Не удалось досохранить перед переключением: ${flushed.reason || ''}`);
      const ok = await bridge().switchLocale(normLocale(args?.locale));
      return { ok: Boolean(ok), locale: normLocale(ws().getActiveLocale?.()) };
    }
    if (tool === 'find_across_locales') {
      requireWorkspace();
      const plan = await ws().acrossLocales({ query: String(args?.query || ''), replacement: args?.replacement });
      return { ...plan, note: args?.replacement !== undefined ? 'Замена подготовлена и показана человеку — нажимает он.' : undefined };
    }
    if (tool === 'ucc_status') return root.__RetKitUccImport?.status?.() || { linkInstalled: false, line: 'UCC: мост не установлен' };
    if (tool === 'ucc_import') {
      requireWorkspace();
      const imp = root.__RetKitUccImport;
      if (!imp) throw new Error('Перенос из UCC недоступен в этой версии RetKit');
      if (args?.apply !== true) return imp.agent({ apply: false, id: args?.id });
      const preview = await imp.agent({ apply: false, id: args?.id });
      if (preview?.choose) return preview;
      const p = preview?.plan || {};
      await requireApproval({ title: `Перенести письмо UCC «${p.name || ''}» (${p.env || ''}) в это письмо MoEngage`, lines: [
        `перепишет HTML и тему локалей: ${(p.write || []).join(', ') || '—'}`,
        (p.missing || []).length ? `недостающие создаст через «+ Locale»: ${p.missing.join(', ')}` : '',
        (p.skipped || []).length ? `в MoEngage нет, пропустит: ${p.skipped.join(', ')}` : '',
        'старое можно вернуть кнопкой «↶ Original»; кампанию сохраняете вы',
      ] });
      return imp.agent({ apply: true, id: args?.id });
    }
    if (tool === 'set_subject') return setSubject(args || {});
    if (tool === 'inbox_test') return inboxTest(args || {});
    if (tool === 'validator') { requireWorkspace(); return { issues: ws().getValidatorIssues?.() || [] }; }
    if (tool === 'lint_locales') {
      requireWorkspace();
      if (typeof ws().lintLocales !== 'function') throw new Error('Проверка локалей недоступна в этой версии RetKit');
      return ws().lintLocales({ walk: args?.walk !== false, detail: args?.detail || 'errors', locale: args?.locale || '' });
    }
    throw new Error(`Неизвестная команда: ${tool}`);
  }

  // ─── Связь с окном студии ─────────────────────────────────────────────────
  let relayWindow = null;
  let relayOrigin = '';
  let acked = false;
  let heartbeat = null;

  // Одно состояние «AI» на всё расширение. Панель внизу только рисует его,
  // поэтому после закрытия/открытия RetKit индикатор тот же, что и был.
  const agentState = {
    relay: 'off',          // off | opening | on
    agentSeenAt: 0,        // когда агент последний раз заходил по личной ссылке (из студии)
    client: '',            // Claude / Codex — как он представился
    // Текст «для агента» (ссылка + что делать). Запоминаем в браузере: со
    // второго раза он копируется сразу, без окна связи.
    prompt: (() => { try { return root.localStorage?.getItem('retkit-agent-prompt') || ''; } catch { return ''; } })(),
    copiedAt: 0,
    busy: false,
    lastActivityAt: 0,
    feed: [],              // что агент делал в этой вкладке
  };
  const listeners = new Set();
  function emitState() {
    for (const fn of listeners) { try { fn(getState()); } catch {} }
  }
  function getState() {
    return { ...agentState, feed: agentState.feed.slice() };
  }
  function subscribe(fn) {
    listeners.add(fn);
    try { fn(getState()); } catch {}
    return () => listeners.delete(fn);
  }
  function setButton(state) {
    const next = state === 'on' ? 'on' : 'off';
    if (agentState.relay === next) return;
    agentState.relay = next;
    emitState();
  }

  const TOOL_WORDS = {
    status: 'проверил, что открыто',
    read_email: 'прочитал письмо',
    write_email: 'записал правку',
    switch_locale: 'переключил локаль',
    find_across_locales: 'искал по локалям',
    validator: 'проверил ошибки HTML',
    lint_locales: 'проверил локали',
  };
  function feedText(tool, args, reply) {
    const locale = normLocale(reply?.result?.locale || args?.locale || '');
    if (tool === 'find_across_locales' && args?.replacement !== undefined) return 'подготовил замену по локалям — подтверждаете вы';
    const base = TOOL_WORDS[tool] || tool;
    return locale && tool !== 'status' ? `${base} · ${locale}` : base;
  }
  function pushFeed(entry) {
    agentState.feed.unshift({ at: Date.now(), ...entry });
    agentState.feed.length = Math.min(agentState.feed.length, 40);
  }

  async function copyPrompt() {
    const text = agentState.prompt;
    if (!text) return false;
    agentState.copiedAt = Date.now();
    try { await root.navigator.clipboard.writeText(text); return true; } catch {}
    try {
      const area = root.document.createElement('textarea');
      area.value = text;
      area.style.cssText = 'position:fixed;opacity:0';
      root.document.body.appendChild(area);
      area.select();
      const ok = root.document.execCommand('copy');
      area.remove();
      return ok;
    } catch { return false; }
  }

  function post(message) {
    if (!relayWindow || relayWindow.closed) return false;
    try { relayWindow.postMessage({ source: 'retkit', ...message }, relayOrigin || studioUrl()); return true; } catch { return false; }
  }

  async function sendStatus() {
    if (!relayWindow || relayWindow.closed) { acked = false; setButton('off'); return; }
    post({ type: 'status', status: await snapshot().catch(() => null) });
    if (!acked) post({ type: 'hello' });
  }

  let connectClickAt = 0;
  function connect() {
    connectClickAt = Date.now();
    const url = `${studioUrl()}/relay.html`;
    relayOrigin = new URL(url).origin;
    // Named window: a second press, or RetKit after a page reload, finds the
    // same window instead of opening another one.
    relayWindow = root.open(url, WINDOW_NAME, 'popup,width=440,height=420');
    if (!relayWindow) { root.alert?.('Браузер заблокировал окно связи — разрешите всплывающие окна для MoEngage.'); return; }
    acked = false;
    if (agentState.relay !== 'on') { agentState.relay = 'opening'; emitState(); }
    post({ type: 'hello' });
    clearInterval(heartbeat);
    heartbeat = setInterval(sendStatus, 4000);
    setTimeout(sendStatus, 800);
  }

  root.addEventListener?.('message', async (event) => {
    if (!relayOrigin || event.origin !== relayOrigin) return;
    const msg = event.data;
    if (!msg || msg.source !== 'retkit-relay') return;
    if (event.source && event.source !== relayWindow) relayWindow = event.source;
    if (msg.type === 'hello-ack') { acked = true; setButton('on'); return; }
    if (msg.type === 'link') {
      // Окно студии знает личную ссылку и когда агент по ней заходил.
      agentState.prompt = String(msg.prompt || '') || agentState.prompt;
      try { if (agentState.prompt) root.localStorage?.setItem('retkit-agent-prompt', agentState.prompt); } catch {}
      // Сразу после «Подключить AI» копируем текст сами — второй клик не нужен.
      // Браузер разрешает это лишь пару секунд после клика; не вышло — кнопка останется.
      if (connectClickAt && Date.now() - connectClickAt < 4500 && agentState.prompt) {
        connectClickAt = 0;
        copyPrompt().then((ok) => { if (ok) { agentState.copiedAt = Date.now(); emitState(); } });
      }
      agentState.agentSeenAt = Number(msg.lastSeenAt || 0) || agentState.agentSeenAt;
      agentState.client = String(msg.lastClient || agentState.client || '');
      if (!acked) { acked = true; agentState.relay = 'on'; }
      emitState();
      return;
    }
    if (msg.type !== 'command') return;
    const tool = String(msg.tool || '');
    agentState.busy = true;
    agentState.lastActivityAt = Date.now();
    agentState.agentSeenAt = Date.now();
    emitState();
    let reply;
    try {
      reply = { ok: true, result: await run(tool, msg.args || {}) };
    } catch (error) {
      reply = { ok: false, error: String(error?.message || error) };
    }
    agentState.busy = false;
    agentState.lastActivityAt = Date.now();
    if (tool !== 'status') pushFeed({ tool, ok: reply.ok, text: feedText(tool, msg.args || {}, reply), error: reply.ok ? '' : reply.error });
    emitState();
    post({ type: 'result', id: msg.id, ...reply });
  });

  // Кнопки «Агент» в верхней панели больше нет: подключение и статус — в
  // панели AI внизу (одно место, один индикатор).
  function ensureUi() {
    root.document?.getElementById('retkit-agent-button')?.remove();
    if (relayWindow && relayWindow.closed && agentState.relay !== 'off') setButton('off');
  }

  root.__RetKitAgentRelay = { snapshot, pulse, approve, ensureUi, run, stableHash, bodyHasContent, studioUrl, connect, copyPrompt, getState, subscribe, feedText };
})(typeof window !== 'undefined' ? window : globalThis);

(function (root) {
  'use strict';

  // Перенос письма из UCC в открытое письмо MoEngage.
  //
  // Связь с UCC — скрипт «RetKit UCC Export» (стоит и на UCC, и здесь):
  // window.__RetKitUccLink. Задание приходит готовым: футер заменён на content
  // blocks, отписка в низу футера, локали UCC сопоставлены с MoEngage, Default = EN.
  //
  // Правила записи (после пилота 23.11):
  //   • локали мост НЕ создаёт: меню «+ Locale» MoEngage добавляло не те языки.
  //     Письмо с нужными локалями создаёт Claude через коннектор MoEngage (или человек);
  //   • перед записью проверяется, что открыта именно нужная вкладка локали —
  //     иначе локаль пропускается (никогда не пишем в чужую вкладку);
  //   • отправителя мост не меняет — он задаётся при создании письма.
  //
  // UI: круглая кнопка в правом нижнем углу (и кнопка в панели RetKit) → меню
  // переноса. Перенос можно запустить и из UCC: там выбирают вкладку MoEngage.

  const POP_ID = 'retkit-mo-ucc-pop';
  const FAB_ID = 'retkit-mo-ucc-fab';
  const STYLE_ID = 'retkit-mo-ucc-style';
  const link = () => root.__RetKitUccLink || null;
  const api = () => root.__RetKitMoEngageBridgeApi || null;
  const core = () => root.__RetKitMoEngageCore || null;
  const wait = (ms) => new Promise((r) => (typeof setTimeout === 'function' ? setTimeout(r, ms) : root.setTimeout?.(r, ms)));
  const log = (...a) => { try { root.console?.info?.('[RetKit UCC]', ...a); } catch {} };
  const diag = (type, meta) => { try { root.__RetKitDiagnostics?.breadcrumb?.(type, meta); } catch {} };

  function localeKey(value) {
    const raw = String(value || '').trim();
    if (/^default$/i.test(raw)) return 'EN';
    const m = raw.match(/^([a-z]{2,3})(?:[-_]([a-z]{2,4}))?$/i);
    return m ? (m[2] ? `${m[1].toUpperCase()}_${m[2].toUpperCase()}` : m[1].toUpperCase()) : raw.toUpperCase();
  }
  const envOf = (host) => (/\.int\./.test(host || '') ? 'INT' : 'PROD');

  function status() {
    const l = link();
    if (!l) return { linkInstalled: false, online: false, ready: false, tabs: [], line: 'UCC: мост не установлен (RetKit UCC Export 0.7+)' };
    const tabs = (typeof l.tabs === 'function' ? l.tabs() : []).map((t) => ({ ...t, env: envOf(t.host), label: `${t.name || `письмо ${t.id}`}${t.microservice ? ` · ${t.microservice}` : ''} · ${envOf(t.host)}` }));
    const line = !tabs.length ? 'UCC: открытых писем нет' : (tabs.length === 1 ? `UCC: ${tabs[0].label}, локалей ${tabs[0].locales || '?'}` : `UCC: открыто писем ${tabs.length}`);
    return { linkInstalled: true, online: tabs.length > 0, ready: tabs.length > 0, tabs, id: tabs[0]?.id || null, name: tabs[0]?.name || '', host: tabs[0]?.host || '', line };
  }

  async function plan(transfer) {
    const a = api();
    if (!a) throw new Error('RetKit for MoEngage ещё не готов на этой вкладке');
    let existing = [];
    try { existing = await a.listLocales(); } catch (error) { throw new Error(`Не прочитал локали письма MoEngage: ${error?.message || error}`); }
    if (!existing.length && typeof a.hasNativeEditor === 'function' && a.hasNativeEditor() && typeof a.setSingleHtml === 'function') {
      // Письмо без локалей (один HTML, напр. Flow): пишем туда EN из UCC (Default → en_US → первая).
      const en = transfer.locales.find((l) => localeKey(l.mo) === 'EN') || transfer.locales.find((l) => /^EN(_|$)/.test(localeKey(l.mo))) || transfer.locales[0];
      if (en) {
        return {
          name: transfer.name, id: transfer.id, microservice: transfer.microservice, env: envOf(transfer.host), single: true,
          existing: ['EN'], write: [en.mo], missing: transfer.locales.map((l) => l.mo).filter((mo) => mo !== en.mo),
          skipped: transfer.skipped || [], empty: transfer.empty || [],
          placeholders: Object.keys(transfer.placeholders || {}), footerLeftovers: transfer.footerLeftovers || [],
        };
      }
    }
    if (!existing.length) {
      // Подсказка по месту: письмо без локалей (есть только «+ Locale») или ещё не шаг Content.
      const doc = root.document;
      const hasAddLocale = [...doc.querySelectorAll('a,button,span,div')].some((e) => e.children.length < 3 && /^\+?\s*Locale$/i.test((e.textContent || '').trim()));
      const hasSubject = [...doc.querySelectorAll('label,span,div')].some((e) => e.children.length < 2 && /^Subject\s*\*?$/i.test((e.textContent || '').trim()));
      const err = new Error(hasAddLocale || hasSubject
        ? 'В этом письме MoEngage ещё нет локалей — добавьте их через «+ Locale» (Default, es_ES…). Окно подхватит их само.'
        : 'Это ещё не шаг с письмом — перейдите на шаг 2 «Content». Окно подхватит письмо само.');
      err.code = 'NO_TABS';
      throw err;
    }
    const have = new Set(existing.map(localeKey));
    const write = transfer.locales.filter((l) => have.has(localeKey(l.mo))).map((l) => l.mo);
    const missing = transfer.locales.map((l) => l.mo).filter((mo) => !have.has(localeKey(mo)));
    return {
      name: transfer.name, id: transfer.id, microservice: transfer.microservice, env: envOf(transfer.host),
      existing: existing.map(localeKey), write, missing, skipped: transfer.skipped || [], empty: transfer.empty || [],
      placeholders: Object.keys(transfer.placeholders || {}), footerLeftovers: transfer.footerLeftovers || [],
    };
  }

  /** Открыть вкладку локали и убедиться, что открыта именно она (по реальной вкладке, не по ответу switch). */
  async function openLocale(a, mo, htmlLength = 0) {
    const want = localeKey(mo);
    // Тяжёлое письмо (арабское, 60+ КБ) MoEngage переключает дольше — ждём пропорционально размеру.
    const extra = Math.min(9000, Math.round((Number(htmlLength) || 0) / 10000) * 1000);
    const current = () => { try { return localeKey(a.getNativeTabLocale?.() || a.getActiveLocale?.() || ''); } catch { return ''; } };
    if (current() === want) return;
    // MoEngage иногда не успевает перерисовать вкладку (длинный список локалей, тяжёлый HTML) —
    // до 3 попыток с ожиданием подольше. В чужую вкладку всё равно не пишем.
    let ok = false; let now = '';
    const seen = () => { try { return (a.seenLocaleTabs?.() || []).map(localeKey); } catch { return []; } };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (cancelled) throw new Error('остановлено');
      // Повторная попытка: MoEngage мог перерисовать вкладки — пересобираем их список заново
      // (сброс без пересборки оставлял RetKit «без вкладок»).
      // Первая попытка — тоже пересборка, если нужной вкладки RetKit сейчас не видит (MoEngage перерисовал ряд вкладок).
      if (attempt > 0 || (a.seenLocaleTabs && !seen().includes(want))) {
        try { a.invalidateLocales?.(); await a.listLocales?.(); } catch {}
        if (a.seenLocaleTabs && !seen().includes(want)) break; // вкладки нет вовсе — не ждём ещё минуту
      }
      // Перед кликом — дождаться, пока прошлое переключение осело (вкладка не меняется 600 мс).
      for (let stable = 0, prev = current(), guard = 0; stable < 3 && guard < 40; guard += 1) { await wait(200); const cur = current(); stable = cur === prev ? stable + 1 : 0; prev = cur; }
      if (current() === want) return;
      try { ok = await a.switchLocale(mo, { timeoutMs: 6000 + extra }); } catch { ok = false; }
      for (let i = 0; i < 30 + extra / 200 && current() !== want; i += 1) await wait(200);
      now = current();
      if (now === want || (!now && ok)) return;
      await wait(600);
    }
    const tabs = seen();
    throw new Error(`MoEngage не открыл вкладку ${mo}${now ? ` (открыта ${now})` : ''}${a.seenLocaleTabs ? ` · RetKit видит вкладки: ${tabs.join(', ') || 'ни одной'}` : ''} — не пишу. Откройте ${mo} руками и нажмите «Повторить неудавшиеся»`);
  }

  let running = false;
  let lastProgress = 0; // когда перенос последний раз сдвинулся (для сброса зависшего)
  let cancelled = false; // «Остановить» / закрыли окно: текущая локаль доделывается, дальше — стоп
  let last = null;
  async function apply(transfer, { onLine = () => {}, onLocale: onLocaleRaw = () => {}, onPlan = () => {} } = {}) {
    const onLocale = (...args) => { lastProgress = Date.now(); try { onLocaleRaw(...args); } catch {} };
    // Прошлый перенос завис (нет движения 2 мин) — сбрасываем его, а не блокируем новый.
    if (running && Date.now() - lastProgress > 120 * 1000) { cancelled = true; running = false; log('ucc.import: зависший перенос сброшен'); }
    if (running) throw new Error('Перенос уже идёт в этой вкладке — дождитесь его или обновите страницу MoEngage (Cmd+Shift+R)');
    const a = api();
    if (!a) throw new Error('RetKit for MoEngage ещё не готов на этой вкладке');
    running = true;
    cancelled = false;
    lastProgress = Date.now();
    const lines = [];
    const say = (text, kind = 'info') => { lines.push(text); log(text); try { onLine(text, kind); } catch {} };
    const results = [];
    const c = core();
    last = { ts: Date.now(), name: transfer.name, state: 'running', lines };
    diag('ucc.import.start', { name: transfer.name, locales: transfer.locales.length });
    try {
      const flushed = await Promise.resolve(c?.flushBeforeLocaleSwitch?.() || { ok: true });
      if (flushed && flushed.ok === false) throw new Error(`Не удалось досохранить текущую локаль: ${flushed.reason || ''}`);
      // Перенос всегда идёт через открытый RetKit: так одинаково с открытым и закрытым окном RetKit.
      if (c?.openWorkspace && !c.isWorkspaceOpen?.()) {
        say('Открываю RetKit…');
        try { c.openWorkspace(); } catch {}
        for (let i = 0; i < 40 && !c.isWorkspaceOpen?.(); i += 1) await wait(150);
        await wait(600);
      }
      let p = await plan(transfer);
      // Недостающие локали создаём сами через «+ Locale» MoEngage (локали, которых нет в MoEngage, пропускаем).
      const need = p.single ? p.missing.concat(p.write).filter((mo) => localeKey(mo) !== 'EN') : p.missing;
      if (need.length && typeof a.addLocales === 'function') {
        say(`Создаю локали в MoEngage: ${need.join(', ')}…`);
        let added = null;
        try {
          let guard;
          added = await Promise.race([
            a.addLocales(need, { skipUnavailable: true, autoConfirm: true }),
            new Promise((resolve) => { guard = (root.setTimeout || setTimeout)(() => resolve({ ok: false, reason: 'MoEngage не добавил локали за 3 мин' }), 180 * 1000); }),
          ]).finally(() => (root.clearTimeout || clearTimeout)(guard));
        } catch (error) { added = { ok: false, reason: error?.message || String(error) }; }
        if (added?.added?.length) say(`Созданы: ${added.added.join(', ')}`, 'ok');
        if (added?.pending) say(`MoEngage не добавил: ${added.missing.join(', ')} — нажмите «+ Locale» → Add сами, потом «Перелить ещё раз»`, 'warn');
        else if (added?.missing?.length) say(`Нет в списке MoEngage, пропускаю: ${added.missing.join(', ')}`, 'warn');
        if (!added?.ok && !added?.added?.length && !added?.pending) say(`Локали не созданы: ${added?.reason || 'MoEngage не ответил'}`, 'warn');
        await wait(1500);
        try { a.invalidateLocales?.(); } catch {}
        p = await plan(transfer); // plan → listLocales пересобирает список вкладок
        try { onPlan(p); } catch {}
      }
      if (!p.write.length) throw new Error(`В этом письме нет ни одной нужной локали (${p.missing.join(', ')}). Создайте письмо с локалями через Claude или выберите другое письмо.`);
      if (p.single) say(`В письме MoEngage нет локалей — пишу один HTML из ${p.write[0]}; остальные локали UCC пропущены`, 'warn');
      else for (const mo of p.missing) { onLocale(mo, 'fail', 'нет в этом письме MoEngage'); results.push({ locale: mo, ok: false, reason: 'нет в письме' }); }
      const origin = a.getActiveLocale?.() || '';
      const todo = transfer.locales.filter((l) => p.write.includes(l.mo));
      c?.setMultiLocaleBusy?.(true, `UCC 0/${todo.length}…`);
      try {
        for (let i = 0; i < todo.length; i += 1) {
          const l = todo[i];
          if (cancelled) { for (const r of todo.slice(i)) { results.push({ locale: r.mo, ok: false, reason: 'остановлено' }); onLocale(r.mo, 'fail', 'остановлено'); } say('Перенос остановлен', 'warn'); break; }
          const t0 = Date.now();
          c?.setMultiLocaleBusy?.(true, `UCC ${i + 1}/${todo.length}…`);
          onLocale(l.mo, 'run');
          try {
            const limit = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what}: нет ответа MoEngage ${Math.round(ms / 1000)} с`)), ms); })]).finally(() => clearTimeout(t)); };
            if (!p.single) {
              try { await limit(openLocale(a, l.mo, l.html.length), 90 * 1000, 'переключение'); } catch (e) { throw new Error(`${e.message} [переключение ${Math.round((Date.now() - t0) / 1000)} с]`); }
            }
            lastProgress = Date.now();
            const t1 = Date.now();
            const w = await limit(p.single ? a.setSingleHtml(l.html) : a.setLocaleHtmlStable(l.mo, l.html), 90 * 1000, 'запись');
            if (!w?.ok) throw new Error(`${w?.reason || 'MoEngage не удержал HTML'} [запись ${Math.round((Date.now() - t1) / 1000)} с]`);
            lastProgress = Date.now();
            if (!a.setSubject(l.subject)) throw new Error('не найдено поле Subject');
            await wait(300);
            const got = String(a.getSubject?.() ?? l.subject);
            if (got.trim() !== String(l.subject).trim()) throw new Error(`Subject не удержался («${got}»)`);
            results.push({ locale: l.mo, ok: true });
            onLocale(l.mo, 'ok', `HTML ${l.html.length} симв. · «${l.subject}»`);
          } catch (error) {
            const reason = error?.message || String(error);
            results.push({ locale: l.mo, ok: false, reason });
            say(`${l.mo}: ${reason}`, 'error');
            onLocale(l.mo, 'fail', reason);
          }
        }
        // Второй заход по неудавшимся: обычно MoEngage просто не успел переключиться.
        const retry = cancelled ? [] : todo.filter((l) => results.some((r) => r.locale === l.mo && !r.ok && r.reason !== 'нет в письме'));
        if (retry.length) say(`Повторяю неудавшиеся: ${retry.map((l) => l.mo).join(', ')}`, 'warn');
        for (const l of retry) {
          if (cancelled) break;
          c?.setMultiLocaleBusy?.(true, `UCC повтор ${l.mo}…`);
          onLocale(l.mo, 'run');
          try {
            await wait(800);
            if (!p.single) await openLocale(a, l.mo, l.html.length);
            const w = await (p.single ? a.setSingleHtml(l.html) : a.setLocaleHtmlStable(l.mo, l.html));
            if (!w?.ok) throw new Error(w?.reason || 'MoEngage не удержал HTML');
            if (!a.setSubject(l.subject)) throw new Error('не найдено поле Subject');
            await wait(300);
            const got = String(a.getSubject?.() ?? l.subject);
            if (got.trim() !== String(l.subject).trim()) throw new Error(`Subject не удержался («${got}»)`);
            for (let k = results.length - 1; k >= 0; k -= 1) if (results[k].locale === l.mo) results.splice(k, 1);
            results.push({ locale: l.mo, ok: true });
            onLocale(l.mo, 'ok', `HTML ${l.html.length} симв. · «${l.subject}» (со 2-й попытки)`);
          } catch (error) {
            const reason = error?.message || String(error);
            const r = results.find((x) => x.locale === l.mo); if (r) r.reason = reason;
            onLocale(l.mo, 'fail', reason);
          }
        }
      } finally {
        c?.setMultiLocaleBusy?.(false);
      }
      if (origin && !p.single) { try { await a.switchLocale(origin); } catch {} }
      try { a.refreshUi?.(); } catch {}
      const ok = results.filter((r) => r.ok).length;
      const failed = results.length - ok;
      if (p.missing.length && !p.single) say(`Нет в этом письме: ${p.missing.join(', ')} — создайте письмо с этими локалями`, 'warn');
      say(failed ? `Перенесено ${ok} из ${results.length}` : `Перенесено ${ok} из ${results.length}. Проверьте и сохраните кампанию.`, failed ? 'warn' : 'ok');
      last = { ts: Date.now(), name: transfer.name, state: failed ? 'partial' : 'done', ok, failed, results, lines };
      diag('ucc.import.done', { name: transfer.name, ok, failed });
      return { ok: !failed, written: ok, failed, results, skipped: transfer.skipped || [], lines, note: 'Кампанию в MoEngage сохраняет человек.' };
    } catch (error) {
      const reason = error?.message || String(error);
      say(reason, 'error');
      last = { ts: Date.now(), name: transfer.name, state: 'error', error: reason, lines };
      diag('ucc.import.error', { name: transfer.name, reason });
      throw error;
    } finally {
      running = false;
    }
  }

  // ─── UI ───────────────────────────────────────────────────────────────────
  function injectStyle() {
    if (root.document.getElementById(STYLE_ID)) return;
    const s = root.document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = `
      #${FAB_ID}{position:fixed;left:18px;bottom:18px;z-index:2147483646;height:42px;padding:0 16px 0 12px;border-radius:21px;border:1px solid #2a3647;
        background:#0f1722;color:#e6edf7;font:600 13px/1 Inter,ui-sans-serif,-apple-system,sans-serif;display:flex;align-items:center;gap:8px;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.35)}
      #${FAB_ID}.ready{background:#15803d;border-color:#16a34a;color:#fff}
      #${POP_ID}{position:fixed;left:18px;bottom:70px;z-index:2147483646;width:380px;max-height:70vh;overflow:auto;background:#0f1722;color:#e6edf7;
        border:1px solid #2a3647;border-radius:12px;box-shadow:0 18px 40px rgba(0,0,0,.5);font:12px/1.45 Inter,ui-sans-serif,-apple-system,sans-serif}
      #${POP_ID} .u-h{display:flex;align-items:center;justify-content:space-between;padding:12px 14px 8px;font-weight:600;font-size:13px}
      #${POP_ID} .u-x{background:none;border:0;color:#8a98ad;font-size:16px;cursor:pointer;line-height:1}
      #${POP_ID} .u-sec{padding:4px 14px 10px}
      #${POP_ID} .u-cap{color:#7d8ba1;font-size:11px;text-transform:uppercase;letter-spacing:.04em;margin:6px 0}
      #${POP_ID} .u-mail{display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:#152030;border:1px solid #243246;
        color:#e6edf7;border-radius:9px;padding:8px 10px;margin-bottom:6px;cursor:pointer;font:inherit}
      #${POP_ID} .u-mail.on{border-color:#3b82f6;background:#172a45}
      #${POP_ID} .u-mail b{font-weight:600}
      #${POP_ID} .u-tag{font-size:10px;padding:1px 6px;border-radius:999px;background:#243246;color:#a9b6c8}
      #${POP_ID} .u-tag.int{background:#3b2f12;color:#f5c26b}
      #${POP_ID} .u-chips{display:flex;flex-wrap:wrap;gap:5px}
      #${POP_ID} .u-chip{font:600 11px/1 ui-monospace,Menlo,monospace;padding:5px 7px;border-radius:6px;background:#1d2a3c;color:#c6d2e2;border:1px solid #2a3a50}
      #${POP_ID} .u-chip.miss{border-style:dashed;color:#fbbf24}
      #${POP_ID} .u-chip.skip{opacity:.45;text-decoration:line-through}
      #${POP_ID} .u-chip.run{background:#1e3a8a;color:#fff}
      #${POP_ID} .u-chip.ok{background:#14532d;border-color:#166534;color:#bbf7d0}
      #${POP_ID} .u-chip.fail{background:#5b1a1a;border-color:#7f1d1d;color:#fecaca}
      #${POP_ID} .u-note{color:#8a98ad;margin-top:6px}
      #${POP_ID} .u-warn{color:#fbbf24;margin-top:6px}
      #${POP_ID} .u-err{background:#3a1416;border:1px solid #7f1d1d;color:#fecaca;border-radius:8px;padding:6px 9px;margin:5px 0;white-space:pre-wrap}
      #${POP_ID} .u-ok{color:#86efac;margin-top:8px}
      #${POP_ID} .u-foot{display:flex;gap:8px;align-items:center;padding:10px 14px 14px;border-top:1px solid #1f2b3b}
      #${POP_ID} .u-go{flex:1;background:#2563eb;border:0;color:#fff;border-radius:8px;padding:9px 12px;font:600 12px/1 inherit;cursor:pointer}
      #${POP_ID} .u-go:disabled{background:#334155;cursor:default}
      #${POP_ID} .u-spin{color:#8a98ad}
      #${POP_ID} .u-in{width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid #2a3647;background:#0a111c;color:#e6edf7;font:12px/1.3 ui-monospace,Menlo,monospace;outline:none}
      #${POP_ID} .u-in:focus{border-color:#3b82f6}
      #${POP_ID} .u-mail.u-mini{width:auto;display:inline-flex;margin:0;padding:4px 8px}
      #${POP_ID} .u-save{background:#3b2f12;border:1px solid #92400e;color:#fde68a;border-radius:8px;padding:7px 9px;margin-top:8px;font-weight:600}
      .rk-ucc-dot{display:inline-block;width:8px;height:8px;border-radius:50%;flex:0 0 8px}
    `;
    root.document.head.appendChild(s);
  }
  function h(tag, cls, text) {
    const n = root.document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function closePop() { root.document.getElementById(POP_ID)?.remove(); }

  // Источник: ссылка на письмо/пресет UCC (вставили сами или выбрали открытую вкладку UCC).
  // Запоминается на эту кампанию MoEngage — открыли снова, источник тот же, «Перенести» — и всё.
  const campaignId = () => (String(root.location?.href || '').match(/[0-9a-f]{24}/i) || [''])[0];
  const SRC_KEY = () => `retkit-mo-ucc-src:${campaignId() || 'none'}`;
  const loadSrc = () => { try { return root.localStorage?.getItem(SRC_KEY()) || ''; } catch { return ''; } };
  const saveSrc = (url) => { try { root.localStorage?.setItem(SRC_KEY(), url); } catch {} };
  const tabUrl = (t) => t.url || `https://${t.host}/${t.kind === 'preset' ? 'presets' : 'email-templates'}/${t.id}/edit`;
  let srcUrl = '';

  /** Свежее письмо из UCC — всегда заново, без кеша (иначе перезаливается старое). */
  async function pullFresh(url) {
    const l = link();
    if (!l) throw new Error('Нет моста UCC — установите RetKit UCC Export 0.17+');
    if (l.pullUrl) return l.pullUrl(url);
    const ref = l.parseUrl?.(url) || null;
    if (!ref) throw new Error('Нужна ссылка на письмо UCC');
    return l.pull({ id: ref.id, host: ref.host });
  }

  async function open(pushed = null) {
    const existing = root.document.getElementById(POP_ID);
    if (existing && !pushed) { if (!running) closePop(); return; }
    existing?.remove();
    injectStyle();
    const pop = h('div'); pop.id = POP_ID;
    root.document.body.appendChild(pop);
    // Перенос идёт через RetKit — открываем его сразу, если письмо на шаге Content, а RetKit закрыт.
    try {
      const c = core();
      if (c?.openWorkspace && !c.isWorkspaceOpen?.() && root.document.querySelector('.CodeMirror')) c.openWorkspace();
    } catch {}
    await render(pop, pushed);
  }

  async function render(pop, pushed = null) {
    pop.textContent = '';
    const head = h('div', 'u-h'); head.append(h('span', null, 'Перенос из UCC'));
    const x = h('button', 'u-x', '×');
    x.title = 'Закрыть (если идёт перенос — остановить после текущей локали)';
    x.addEventListener('click', () => { if (running) { cancelled = true; log('ucc.import: остановлено — закрыли окно'); } closePop(); });
    head.append(x);
    pop.append(head);
    const s = status();
    const sec = h('div', 'u-sec'); pop.append(sec);
    if (!s.linkInstalled) { sec.append(h('div', 'u-err', s.line)); return; }
    const body = h('div', 'u-sec'); pop.append(body);
    const foot = h('div', 'u-foot'); pop.append(foot);
    const go = h('button', 'u-go', 'Вставьте ссылку UCC'); go.disabled = true; foot.append(go);

    if (pushed?.transfer) {
      sec.append(h('div', 'u-cap', 'Откуда (выбрано в UCC)'));
      const b = h('div', 'u-mail on');
      b.append(h('b', null, pushed.transfer.name), h('span', `u-tag${envOf(pushed.transfer.host) === 'INT' ? ' int' : ''}`, envOf(pushed.transfer.host)), h('span', 'u-tag', pushed.transfer.microservice || '—'));
      sec.append(b);
      await showPlan(pushed.transfer);
      return;
    }

    sec.append(h('div', 'u-cap', 'Откуда: ссылка на письмо или пресет UCC'));
    const input = h('input', 'u-in');
    input.placeholder = 'https://ucc.int.iqoption.com/email-templates/4097/edit';
    input.value = srcUrl || loadSrc() || (s.tabs.length === 1 ? tabUrl(s.tabs[0]) : '');
    sec.append(input);
    if (s.tabs.length) {
      sec.append(h('div', 'u-note', 'Открыто в UCC:'));
      const row = h('div', 'u-chips');
      for (const t of s.tabs) {
        const b = h('button', 'u-mail u-mini');
        b.append(h('span', `u-tag${t.env === 'INT' ? ' int' : ''}`, t.env));
        if (t.kind === 'preset') b.append(h('span', 'u-tag', 'пресет'));
        b.append(h('b', null, t.name || `#${t.id}`), h('span', 'u-tag', `#${t.id}`));
        b.addEventListener('click', () => { if (running) return; input.value = tabUrl(t); check(); });
        row.append(b);
      }
      sec.append(row);
    }
    let timer = 0;
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(check, 400); });
    let token = 0;
    async function check() {
      const url = input.value.trim();
      const my = ++token;
      body.textContent = '';
      if (!url) { go.disabled = true; go.textContent = 'Вставьте ссылку UCC'; return; }
      if (!link().parseUrl?.(url) && !/^\d+$/.test(url)) { body.append(h('div', 'u-warn', 'Нужна ссылка вида …/email-templates/4097/edit или …/presets/121/edit')); go.disabled = true; go.textContent = 'Вставьте ссылку UCC'; return; }
      go.disabled = true;
      // Видно, что идёт и сколько: чтение из UCC → поиск локалей MoEngage (секунды в кнопке).
      const t0 = Date.now(); let stage = 'Читаю из UCC'; let tPull = 0;
      const tick = () => { if (my === token && go.disabled) go.textContent = `${stage}… ${Math.round((Date.now() - t0) / 1000)} с`; };
      tick(); const ticker = (root.setInterval || setInterval)(tick, 1000);
      try {
        const transfer = await pullFresh(url);
        if (my !== token) return;
        tPull = Date.now() - t0; stage = 'Смотрю локали MoEngage'; tick();
        srcUrl = url; saveSrc(url);
        await showPlan(transfer, url);
        diag('ucc.import.timing', { pullMs: tPull, planMs: Date.now() - t0 - tPull });
      } catch (error) {
        diag('ucc.import.timing', { pullMs: tPull || Date.now() - t0, failed: true });
        if (my !== token) return;
        body.append(h('div', 'u-err', error?.message || String(error)));
        go.disabled = false; go.textContent = 'Повторить'; go.onclick = check;
      } finally { (root.clearInterval || (() => {}))(ticker); }
    }
    if (input.value) check();

    async function showPlan(transfer, url = '') {
      body.textContent = '';
      let pl;
      try { pl = await plan(transfer); } catch (error) {
        body.append(h('div', 'u-err', error?.message || String(error))); go.disabled = false; go.textContent = 'Повторить'; go.onclick = () => (url ? check() : render(pop, pushed)); reportPush(pushed, { state: 'error', error: error?.message || String(error) });
        // Нет вкладок локалей: ждём, пока человек перейдёт на Content / добавит локали, — и показываем план сам.
        if (error?.code === 'NO_TABS') {
          const started = Date.now();
          const poll = async () => {
            if (!pop.isConnected || Date.now() - started > 10 * 60 * 1000) return;
            let n = 0; try { n = (await api()?.listLocales?.())?.length || 0; } catch {}
            let ed = false; try { ed = Boolean(api()?.hasNativeEditor?.()); } catch {}
            if (n || ed) showPlan(transfer, url); else setTimeout(poll, 2000);
          };
          setTimeout(poll, 2000);
        }
        return;
      }
      const src = h('div', 'u-mail on');
      src.append(h('b', null, transfer.name), h('span', `u-tag${envOf(transfer.host) === 'INT' ? ' int' : ''}`, envOf(transfer.host)), h('span', 'u-tag', transfer.microservice || '—'), h('span', 'u-tag', `${transfer.locales.length} лок.`));
      if (url) body.append(src);
      body.append(h('div', 'u-cap', 'Куда: локали этого письма MoEngage'));
      const chips = h('div', 'u-chips'); body.append(chips);
      const chipBy = new Map();
      for (const l of transfer.locales) {
        const miss = pl.missing.includes(l.mo);
        const c = h('span', `u-chip${miss ? ' miss' : ''}`, l.mo);
        c.title = miss ? 'Такой локали нет в этом письме MoEngage — не переносится' : 'HTML и Subject будут заменены';
        chipBy.set(l.mo, c); chips.append(c);
      }
      const notes = [];
      if (pl.single) notes.push(`в письме MoEngage нет локалей — RetKit сам создаст их через «+ Locale»; если MoEngage не даст — уйдёт один HTML из ${pl.write[0]}`);
      else if (pl.missing.length) notes.push('пунктир — нет в этом письме MoEngage: RetKit создаст их сам через «+ Locale»');
      if (pl.skipped.length) notes.push(`ещё ${pl.skipped.length} лок. UCC нет в MoEngage (${pl.skipped.join(', ')})`);
      if (notes.length) body.append(h('div', 'u-note', notes.join(' · ')));
      if (pl.empty.length) body.append(h('div', 'u-warn', `Пустые в UCC: ${pl.empty.join(', ')}`));
      if (pl.footerLeftovers.length) body.append(h('div', 'u-err', `Футер не заменён: ${pl.footerLeftovers.join(', ')}`));
      const out = h('div'); body.append(out);
      const run = async (only = null) => {
        go.disabled = true; go.textContent = 'Беру свежее из UCC…';
        out.textContent = '';
        let fresh = transfer;
        // Прямо перед записью — ещё раз из UCC: поправили там, пока окно было открыто, — уйдёт новое.
        if (url) { try { fresh = await pullFresh(url); } catch (error) { out.append(h('div', 'u-err', `Не прочитал UCC: ${error?.message || error}`)); go.disabled = false; go.textContent = 'Повторить'; go.onclick = () => run(only); return; } }
        if (only) fresh = { ...fresh, locales: fresh.locales.filter((l) => only.includes(l.mo)) };
        go.textContent = '■ Остановить перенос';
        go.disabled = false;
        go.onclick = () => { cancelled = true; go.textContent = 'Останавливаю после текущей локали…'; go.disabled = true; };
        reportPush(pushed, { state: 'running', done: 0, total: pl.write.length });
        let done = 0;
        try {
          const res = await apply(fresh, {
            onLine: (text, kind) => { if (/^(Открываю RetKit|Создаю локали|Созданы|Нет в списке MoEngage|MoEngage не добавил|Локали не созданы|В письме MoEngage нет локалей)/.test(text)) out.append(h('div', kind === 'warn' || kind === 'error' ? 'u-warn' : 'u-note', text)); },
            onPlan: (np) => { for (const [mo, c] of chipBy) if (!np.missing.includes(mo) && c.classList.contains('miss')) c.classList.remove('miss'); },
            onLocale: (mo, st, title) => {
              const c = chipBy.get(mo); if (c) { c.className = `u-chip ${st}`; if (title) c.title = title; }
              if (st === 'ok' || st === 'fail') { done += 1; reportPush(pushed, { state: 'running', done, total: fresh.locales.length, last: `${mo}: ${st === 'ok' ? '✓' : `✕ ${title || ''}`}` }); }
            },
          });
          const failed = res.results.filter((r) => !r.ok && r.reason !== 'нет в письме');
          if (failed.length) {
            out.append(h('div', 'u-warn', `Перенесено ${res.written} из ${res.results.length}. Не вышло:`));
            for (const f of failed) out.append(h('div', 'u-err', `${f.locale}: ${f.reason}`));
          } else {
            out.append(h('div', 'u-ok', `✓ Перенесено ${res.written} лок.`));
          }
          if (res.written) out.append(h('div', 'u-save', '⚠ Теперь сохраните кампанию в MoEngage (Save as draft / Next). Без сохранения MoEngage при следующем открытии покажет старое письмо.'));
          reportPush(pushed, { state: 'done', ok: res.written, failed: res.failed, lines: res.lines });
          go.disabled = false;
          if (failed.length) { go.textContent = `↻ Повторить неудавшиеся (${failed.length})`; go.onclick = () => run(failed.map((f) => f.locale)); }
          else { go.textContent = url ? '↻ Перелить ещё раз' : 'Закрыть'; go.onclick = url ? () => run() : closePop; }
        } catch (error) {
          out.append(h('div', 'u-err', error?.message || String(error)));
          reportPush(pushed, { state: 'error', error: error?.message || String(error) });
          go.textContent = 'Повторить'; go.disabled = false; go.onclick = () => run(only);
        }
      };
      if (!pl.write.length) {
        go.textContent = 'Нет подходящих локалей'; go.disabled = true;
        reportPush(pushed, { state: 'error', error: 'В письме MoEngage нет нужных локалей' });
        return;
      }
      go.disabled = false;
      go.textContent = `Перенести ${pl.write.length} лок.`;
      go.onclick = () => run();
      if (pushed?.auto) run(); // запуск выбран в UCC — человек уже нажал
    }
  }

  function reportPush(pushed, patch) {
    if (!pushed?.requestId) return;
    try { link()?.reportStatus?.(pushed.requestId, patch); } catch {}
  }

  // Кнопка в углу + кнопка в панели RetKit.
  let barButton = null;
  function paint() {
    const s = status();
    const ready = s.linkInstalled && s.tabs.length > 0;
    const text = !s.linkInstalled ? 'UCC: нет моста' : (!ready ? 'Из UCC · по ссылке' : (s.tabs.length > 1 ? `Из UCC · ${s.tabs.length} письма` : `Из UCC · ${s.tabs[0].name || s.tabs[0].id}`));
    const title = s.linkInstalled ? `${s.tabs.map((t) => t.label).join('\n')}${s.tabs.length ? '\n' : ''}Нажмите — вставьте ссылку на письмо/пресет UCC и перенесите в это письмо MoEngage` : s.line;
    const fill = (b) => {
      b.textContent = '';
      const dot = h('span', 'rk-ucc-dot'); dot.style.background = ready ? '#4ade80' : '#64748b';
      b.append(dot, root.document.createTextNode(text.length > 30 ? `${text.slice(0, 29)}…` : text));
      b.title = title;
    };
    if (root.document?.body && api()) {
      injectStyle();
      let fab = root.document.getElementById(FAB_ID);
      if (!fab) { fab = h('button'); fab.id = FAB_ID; fab.type = 'button'; fab.addEventListener('click', () => open()); root.document.body.appendChild(fab); }
      fab.className = ready ? 'ready' : '';
      fill(fab);
    }
    if (barButton?.isConnected) {
      fill(barButton);
      barButton.style.background = ready ? '#15803d' : '';
      barButton.style.color = ready ? '#fff' : '';
    }
    root.document?.getElementById('retkit-mo-ucc-banner')?.remove(); // полоса из 0.11.3 больше не нужна
  }
  function bindButton(button) { barButton = button; paint(); }

  let started = false;
  function start() {
    const l = link();
    if (started || !l) return;
    started = true;
    l.onPresence?.(() => paint());
    l.onPush?.((req) => { if (req?.transfer) open(req); });
  }
  const tickUi = () => { start(); paint(); };
  // unref: в Node (тесты) таймер не держит процесс; в браузере возвращается число — не влияет.
  const uiTimer = typeof setInterval === 'function' ? setInterval(tickUi, 2000) : root.setInterval?.(tickUi, 2000);
  uiTimer?.unref?.();
  try { root.addEventListener?.('retkit:ucc-link-ready', start); } catch {}

  // ─── Конвейер: команды из почтового ящика RetKit bridge (127.0.0.1:43118) ──
  // claude → mo { type:'import', campaign, uccId, save }:
  //   открыть кампанию (если открыта другая) → шаг Content → взять код из ящика
  //   (ucc → mo 'transfer' с этим uccId) → залить локали → «Save as draft» (save:true)
  //   → mo → claude { type:'result', ... } с итогом по локалям.
  // claude → mo { type:'status' } → mo → claude { type:'status', campaign, step, locales }.
  const MAILBOX = 'http://127.0.0.1:43118/mailbox';
  const PENDING_KEY = 'retkit.mo.mailbox.pending';
  // Своя метка вкладки: переживает перезагрузку (sessionStorage), команды import адресуются ей.
  const MO_TAB = (() => { try { let t = root.sessionStorage.getItem('retkit.mo.tab'); if (!t) { t = Math.random().toString(36).slice(2, 8); root.sessionStorage.setItem('retkit.mo.tab', t); } return t; } catch { return Math.random().toString(36).slice(2, 8); } })();
  const campaignInUrl = () => (String(root.location?.href || '').match(/[0-9a-f]{24}/i) || [''])[0];
  async function mbPost(to, body) {
    const res = await root.fetch(`${MAILBOX}/post`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: 'mo', to, ...body }) });
    if (!res.ok) throw new Error(`mailbox HTTP ${res.status}`);
    return res.json();
  }
  const textOf = (el) => String(el?.textContent || '').replace(/\s+/g, ' ').trim();
  function clickByText(re, scope = root.document) {
    const all = [...scope.querySelectorAll('button,[role="button"],a,li,div,span')].filter((el) => re.test(textOf(el)) && el.offsetParent !== null);
    // самый «внутренний» подходящий элемент, затем ближайший кликабельный предок
    const leaf = all.find((el) => ![...el.children].some((c) => re.test(textOf(c))));
    const target = leaf?.closest('button,[role="button"],a,[class*="step" i],li') || leaf;
    if (!target) return false;
    target.click();
    return true;
  }
  async function waitFor(fn, ms, step = 500) {
    const end = Date.now() + ms;
    for (;;) { try { const v = await fn(); if (v) return v; } catch {} if (Date.now() > end) return null; await wait(step); }
  }
  async function openContentStep() {
    const a = await waitFor(() => api(), 30000);
    if (!a) throw new Error('RetKit for MoEngage не загрузился на странице');
    const hasLocales = async () => { try { return (await a.listLocales()).length > 0; } catch { return false; } };
    if (await hasLocales()) return a;
    // Степпер: «2 Content»; если не кликается — «Next» с первого шага.
    if (!clickByText(/^(2\s*)?Content$/i)) clickByText(/^Next$/i);
    if (await waitFor(hasLocales, 30000)) return a;
    clickByText(/^Next$/i);
    if (await waitFor(hasLocales, 30000)) return a;
    throw new Error('Не открылся шаг Content (вкладки локалей не появились)');
  }
  async function saveDraft() {
    if (!clickByText(/^Save as draft$/i)) return { saved: false, reason: 'кнопка «Save as draft» не найдена' };
    await wait(3000);
    return { saved: true };
  }
  async function runImport(cmd) {
    const report = (body) => mbPost('claude', { cmd: cmd.id, tab: MO_TAB, campaign: cmd.campaign, uccId: cmd.uccId, ...body }).catch(() => {});
    try {
      const a = await openContentStep();
      const latest = async () => {
        const r = await root.fetch(`${MAILBOX}/latest?to=mo&type=transfer&uccId=${encodeURIComponent(cmd.uccId)}`).then((x) => x.json());
        return r?.message?.transfer || null;
      };
      const transfer = await waitFor(latest, 90000, 1500);
      if (!transfer) throw new Error(`Код письма UCC ${cmd.uccId} не пришёл в ящик (нужна вкладка UCC со скриптом)`);
      const res = await apply(transfer, { onLocale: (mo, st) => { if (st === 'run') log(`конвейер: ${mo}…`); } });
      const save = cmd.save ? await saveDraft() : { saved: false, reason: 'save не запрошен' };
      let locales = [];
      try { locales = (await a.listLocales()).map(localeKey); } catch {}
      await report({ type: 'result', ok: res.ok, written: res.written, failed: res.failed, results: res.results, skipped: res.skipped, locales, ...save });
    } catch (error) {
      await report({ type: 'error', error: error?.message || String(error), last });
    }
  }
  function moMailbox() {
    let after = 0;
    let started = false;
    async function handle(cmd) {
      if (cmd.type === 'status') {
        let locales = [];
        try { locales = (await api()?.listLocales?.() || []).map(localeKey); } catch {}
        await mbPost('claude', { type: 'status', cmd: cmd.id, tab: MO_TAB, campaign: campaignInUrl(), url: String(root.location?.href || ''), retkit: Boolean(api()), locales, last }).catch(() => {});
        return;
      }
      if (cmd.type !== 'import' || !cmd.campaign) return;
      if (cmd.tab && cmd.tab !== MO_TAB) return; // команда другой вкладке MoEngage
      if (campaignInUrl() !== cmd.campaign) {
        try { root.sessionStorage.setItem(PENDING_KEY, JSON.stringify(cmd)); } catch {}
        root.location.assign(`/v4/email/create/event-trigger/${cmd.campaign}`);
        return;
      }
      await runImport(cmd);
    }
    const AFTER_KEY = 'retkit.mo.mailbox.after';
    const saveAfter = (v) => { try { root.sessionStorage.setItem(AFTER_KEY, String(v)); } catch {} };
    async function loop() {
      try { after = Number(root.sessionStorage.getItem(AFTER_KEY) || 0); started = after > 0; } catch {}
      let fails = 0;
      for (;;) {
        try {
          const data = await root.fetch(`${MAILBOX}/poll?to=mo&after=${after}&wait=${started ? 25000 : 0}`).then((r) => r.json());
          fails = 0;
          if (!started || (data.lastId || 0) < after) { after = data.lastId || 0; saveAfter(after); started = true; continue; }
          for (const m of data.messages || []) { after = Math.max(after, m.id); saveAfter(after); if (m.from === 'claude') await handle(m); }
        } catch {
          // Локальный мост RetKit (127.0.0.1:43118) не запущен — после 3 неудач больше не стучимся
          // до перезагрузки страницы: связь с агентом теперь идёт через студию, а ошибки забивали консоль.
          fails += 1;
          if (fails >= 3) return;
          await wait(5000 * fails);
        }
      }
    }
    try {
      const pending = JSON.parse(root.sessionStorage.getItem(PENDING_KEY) || 'null');
      if (pending) { root.sessionStorage.removeItem(PENDING_KEY); setTimeout(() => runImport(pending), 3000); }
    } catch {}
    loop();
  }
  if (typeof root.sessionStorage !== 'undefined' && typeof root.fetch === 'function' && /moengage\.com$/.test(String(root.location?.host || ''))) moMailbox();

  root.__RetKitUccImport = {
    status, plan, apply, open, bindButton, localeKey,
    last: () => last,
    /** Для агента: без apply — план; с apply — перенос. При нескольких письмах нужен id. */
    async agent({ apply: doApply = false, id } = {}) {
      const s = status();
      if (!s.linkInstalled) throw new Error(s.line);
      if (!s.ready) throw new Error(`${s.line}. Попросите открыть письмо в UCC.`);
      if (!id && s.tabs.length > 1) return { choose: s.tabs.map((t) => ({ id: t.id, host: t.host, label: t.label })), note: 'Открыто несколько писем UCC — повторите с id.' };
      const t = s.tabs.find((x) => String(x.id) === String(id || s.id)) || s.tabs[0];
      const transfer = await link().pull({ id: t.id, host: t.host });
      if (!doApply) return { plan: await plan(transfer), note: 'Это план. Перенос — тот же вызов с apply: true (после согласия человека).' };
      return apply(transfer);
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);

(function (root) {
  'use strict';

  function stableHash(value) {
    const input = String(value ?? '');
    let hash = 2166136261;
    for (let i = 0; i < input.length; i += 1) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `${(hash >>> 0).toString(36)}:${input.length}`;
  }

  async function resolve(value) {
    return await Promise.resolve(typeof value === 'function' ? value() : value);
  }

  async function buildInitialContext(api = {}) {
    const [currentHtml, subject, activeLocale, locales, selectedSource, issues, previewMode] = await Promise.all([
      resolve(api.getCurrentHtml || ''),
      resolve(api.getSubject || ''),
      resolve(api.getActiveLocale || ''),
      resolve(api.listLocales || []),
      resolve(api.getSelectedSource || null),
      resolve(api.getValidatorIssues || []),
      resolve(api.getPreviewMode || 'desktop'),
    ]);
    const normalizedIssues = Array.isArray(issues) ? issues : [];
    return {
      activeLocale: String(activeLocale || ''),
      subject: String(subject || ''),
      currentHtml: String(currentHtml || ''),
      currentHtmlHash: stableHash(currentHtml),
      locales: Array.isArray(locales) ? locales.map(String) : [],
      selectedSource: selectedSource || null,
      validator: {
        count: normalizedIssues.length,
        issues: normalizedIssues.slice(0, 50).map((issue) => ({
          severity: issue?.severity || 'warning', code: issue?.code || '', line: Number(issue?.line || 0), message: String(issue?.message || ''),
        })),
      },
      previewMode: String(previewMode || 'desktop'),
    };
  }

  function proposalError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function createProposalStore(api = {}) {
    const proposals = new Map();
    let lastApplied = null;

    function newId() {
      return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
    }

    function proposeHtml({ baseHash, html, summary = '' } = {}) {
      const proposal = { id: newId(), kind: 'html', baseHash: String(baseHash || ''), html: String(html || ''), summary: String(summary || ''), status: 'pending', createdAt: Date.now() };
      proposals.set(proposal.id, proposal);
      return { ...proposal };
    }

    function proposeSubject({ baseSubject, subject, summary = '' } = {}) {
      const proposal = { id: newId(), kind: 'subject', baseSubject: String(baseSubject ?? ''), subject: String(subject ?? ''), summary: String(summary || ''), status: 'pending', createdAt: Date.now() };
      proposals.set(proposal.id, proposal);
      return { ...proposal };
    }

    function get(id) { const proposal = proposals.get(String(id)); return proposal ? { ...proposal } : null; }
    function cancel(id) { const p = proposals.get(String(id)); if (!p) return false; p.status = 'cancelled'; return true; }

    async function apply(id) {
      const proposal = proposals.get(String(id));
      if (!proposal) throw proposalError('UNKNOWN_PROPOSAL', 'Proposal not found');
      if (proposal.status !== 'pending') throw proposalError('PROPOSAL_NOT_PENDING', 'Proposal is no longer pending');
      const beforeHtml = String(await resolve(api.getCurrentHtml || ''));
      const beforeSubject = String(await resolve(api.getSubject || ''));
      const locale = String(await resolve(api.getActiveLocale || ''));
      if (proposal.kind === 'html' && proposal.baseHash !== stableHash(beforeHtml)) {
        throw proposalError('STALE_PROPOSAL', 'HTML changed after the AI proposal was created');
      }
      if (proposal.kind === 'subject' && proposal.baseSubject !== beforeSubject) {
        throw proposalError('STALE_PROPOSAL', 'Subject changed after the AI proposal was created');
      }
      await Promise.resolve(api.saveAiSnapshot?.({ html: beforeHtml, subject: beforeSubject, locale, proposalId: proposal.id }));
      if (proposal.kind === 'html') await Promise.resolve(api.setHtml?.(proposal.html));
      else await Promise.resolve(api.setSubject?.(proposal.subject));
      proposal.status = 'applied';
      lastApplied = { proposalId: proposal.id, beforeHtml, beforeSubject, locale, appliedAt: Date.now(), kind: proposal.kind };
      return { ...proposal };
    }

    async function undo() {
      if (!lastApplied) throw proposalError('NOTHING_TO_UNDO', 'There is no AI change to undo');
      const currentLocale = String(await resolve(api.getActiveLocale || ''));
      if (lastApplied.locale && currentLocale && lastApplied.locale !== currentLocale) {
        throw proposalError('LOCALE_CHANGED', `Switch back to ${lastApplied.locale} before undoing this AI change`);
      }
      if (typeof api.setHtml === 'function') await Promise.resolve(api.setHtml(lastApplied.beforeHtml));
      if (typeof api.setSubject === 'function') await Promise.resolve(api.setSubject(lastApplied.beforeSubject));
      const undone = { ...lastApplied };
      lastApplied = null;
      return undone;
    }

    return { proposeHtml, proposeSubject, get, cancel, apply, undo, list: () => [...proposals.values()].map((p) => ({ ...p })), getLastApplied: () => lastApplied ? { ...lastApplied } : null };
  }

  root.__RetKitAiContextCore = { stableHash, buildInitialContext, createProposalStore };
  if (typeof document === 'undefined') return;

  let workspaceApi = null;
  let bridgeClient = null;
  let unsubscribe = null;
  let store = null;
  let mode = 'agent';

  function getApi() {
    workspaceApi = workspaceApi || root.__RetKitAiWorkspaceApi;
    return workspaceApi;
  }

  function ensureStore() {
    const api = getApi();
    if (!store && api) store = createProposalStore(api);
    return store;
  }

  async function getInitialContext() {
    const api = getApi();
    if (!api) return null;
    return buildInitialContext(api);
  }

  async function executeTool(tool, args = {}) {
    const api = getApi();
    if (!api) throw proposalError('WORKSPACE_UNAVAILABLE', 'RetKit workspace is not open');
    const proposalStore = ensureStore();
    switch (tool) {
      case 'get_current_html': return { html: String(await resolve(api.getCurrentHtml || '')), hash: stableHash(await resolve(api.getCurrentHtml || '')) };
      case 'get_subject': return { subject: String(await resolve(api.getSubject || '')) };
      case 'get_active_locale': return { locale: String(await resolve(api.getActiveLocale || '')) };
      case 'list_locales': return { locales: await resolve(api.listLocales || []) };
      case 'list_available_locales': return { locales: await Promise.resolve(api.listAvailableLocales?.() || []) };
      case 'add_locale': {
        if (mode !== 'agent') throw proposalError('MODE_DENIED', 'Adding a locale is a structural change. Switch RetKit AI to Agent mode first.');
        const locale = String(args.locale || '').trim().toUpperCase();
        if (!locale) throw proposalError('BAD_LOCALE', 'Locale is required');
        const available = await Promise.resolve(api.listAvailableLocales?.() || []);
        if (!available.map((item) => String(item).toUpperCase()).includes(locale)) {
          throw proposalError('LOCALE_NOT_AVAILABLE', `MoEngage does not currently offer ${locale} in + Locale`);
        }
        if (typeof root.confirm === 'function' && !root.confirm(`RetKit AI wants to add MoEngage locale ${locale}. Continue?`)) {
          throw proposalError('USER_CANCELLED', `Adding ${locale} was cancelled`);
        }
        return await Promise.resolve(api.addLocales?.([locale]) || { ok: false, reason: 'Locale bridge unavailable' });
      }
      case 'remove_locale': {
        if (mode !== 'agent') throw proposalError('MODE_DENIED', 'Removing a locale is a structural change. Switch RetKit AI to Agent mode first.');
        const locale = String(args.locale || '').trim().toUpperCase();
        if (!locale || locale === 'EN' || locale === 'DEFAULT') throw proposalError('BAD_LOCALE', 'Default/EN locale cannot be removed');
        const existing = await Promise.resolve(api.listLocales?.() || []);
        if (!existing.map((item) => String(item).toUpperCase()).includes(locale)) return { ok: true, removed: false, reason: 'Locale is not present' };
        if (typeof root.confirm === 'function' && !root.confirm(`RetKit AI wants to remove MoEngage locale ${locale}. Continue?`)) {
          throw proposalError('USER_CANCELLED', `Removing ${locale} was cancelled`);
        }
        return await Promise.resolve(api.removeLocale?.(locale) || { ok: false, reason: 'Locale bridge unavailable' });
      }
      case 'get_locale_html': return { locale: String(args.locale || ''), html: String(await Promise.resolve(api.getLocaleHtml?.(args.locale) || '')) };
      case 'get_selected_source': return await resolve(api.getSelectedSource || null);
      case 'get_validator_issues': return { issues: await resolve(api.getValidatorIssues || []) };
      case 'get_preview_dom': return { html: String(await Promise.resolve(api.getPreviewDom?.(args.maxChars) || '')) };
      case 'get_preview_screenshot': return await Promise.resolve(api.getPreviewScreenshot?.() || { supported: false, reason: 'Preview capture unavailable' });
      case 'get_email_context_summary': return await getInitialContext();
      case 'switch_locale': return { ok: Boolean(await Promise.resolve(api.switchLocale?.(args.locale))) };
      case 'propose_html_patch': {
        if (mode === 'ask') throw proposalError('MODE_DENIED', 'Ask mode does not allow change proposals');
        const proposal = proposalStore.proposeHtml(args);
        root.__RetKitAiDiff?.showProposal?.(proposal, {
          before: String(await resolve(api.getCurrentHtml || '')),
          after: proposal.html,
          apply: () => approveProposal(proposal.id),
          cancel: () => cancelProposal(proposal.id),
        });
        return { proposalId: proposal.id, status: proposal.status };
      }
      case 'propose_subject_change': {
        if (mode === 'ask') throw proposalError('MODE_DENIED', 'Ask mode does not allow change proposals');
        const proposal = proposalStore.proposeSubject(args);
        root.__RetKitAiDiff?.showProposal?.(proposal, {
          before: String(await resolve(api.getSubject || '')),
          after: proposal.subject,
          apply: () => approveProposal(proposal.id),
          cancel: () => cancelProposal(proposal.id),
        });
        return { proposalId: proposal.id, status: proposal.status };
      }
      case 'lint_locales':
        if (typeof api.lintLocales !== 'function') throw proposalError('UNSUPPORTED', 'Locale check is unavailable');
        return await api.lintLocales({ walk: args.walk !== false, detail: args.detail || 'errors', locale: args.locale || '' });
      case 'find_across_locales':
        if (typeof api.acrossLocales !== 'function') throw proposalError('UNSUPPORTED', 'Across-locales search is unavailable');
        return await api.acrossLocales({ query: args.query, mode: args.mode });
      case 'propose_replace_across_locales': {
        if (mode === 'ask') throw proposalError('MODE_DENIED', 'Ask mode does not allow change proposals');
        if (typeof api.acrossLocales !== 'function') throw proposalError('UNSUPPORTED', 'Across-locales replace is unavailable');
        const plan = await api.acrossLocales({ query: args.search, replacement: String(args.replace ?? ''), mode: args.mode, perLocale: args.perLocale && typeof args.perLocale === 'object' ? args.perLocale : null });
        return { ...plan, status: 'awaiting_user', note: 'RetKit filled ⌘F with this search/replacement and scanned every locale. The user reviews the chips and clicks “Replace … in … locales”; the model cannot write to MoEngage by itself.' };
      }
      case 'apply_approved_patch':
        throw proposalError('USER_APPROVAL_REQUIRED', 'AI cannot approve its own proposal');
      case 'undo_last_ai_change':
        throw proposalError('USER_APPROVAL_REQUIRED', 'Undo is a user action');
      default: throw proposalError('UNKNOWN_TOOL', `Unknown RetKit AI tool: ${tool}`);
    }
  }

  async function onBridgeEvent(event) {
    if (event?.type !== 'tool.call') return;
    const callId = String(event.callId || '');
    try {
      const result = await executeTool(event.tool, event.args || {});
      await bridgeClient?.send?.('tool.result', { callId, ok: true, result });
    } catch (error) {
      await bridgeClient?.send?.('tool.result', { callId, ok: false, error: { code: error?.code || 'TOOL_ERROR', message: error?.message || String(error) } }).catch(() => {});
    }
  }

  function attach(options = {}) {
    workspaceApi = options.workspaceApi || root.__RetKitAiWorkspaceApi || workspaceApi;
    const nextClient = options.bridgeClient || bridgeClient;
    if (nextClient !== bridgeClient) {
      unsubscribe?.();
      bridgeClient = nextClient;
      unsubscribe = bridgeClient?.subscribe?.(onBridgeEvent) || null;
    }
    ensureStore();
    return Boolean(workspaceApi);
  }

  async function approveProposal(id) {
    const result = await ensureStore().apply(id);
    root.__RetKitAiDiff?.markApplied?.(id, () => undoLastAiChange());
    return result;
  }
  function cancelProposal(id) { const ok = ensureStore().cancel(id); root.__RetKitAiDiff?.dismiss?.(id); return ok; }
  async function undoLastAiChange() { const result = await ensureStore().undo(); root.__RetKitAiDiff?.dismissAll?.(); return result; }
  function setMode(value) {
    mode = 'agent';
    try { root.localStorage?.setItem('retkit-ai-mode', mode); } catch {}
    return mode;
  }

  root.__RetKitAiContext = { attach, getInitialContext, executeTool, approveProposal, cancelProposal, undoLastAiChange, setMode, getMode: () => mode, stableHash };
})(typeof globalThis !== 'undefined' ? globalThis : this);

(function (root) {
  'use strict';

  const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
  const TEXT_TYPES = new Set(['text/plain', 'text/html', 'text/css', 'text/javascript', 'application/javascript', 'application/json', 'text/markdown']);
  const TEXT_EXTENSIONS = new Set(['txt', 'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'json', 'md', 'markdown']);
  const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
  const MAX_TEXT_BYTES = 512 * 1024;
  const MAX_COUNT = 4;

  function extensionOf(name) {
    const match = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    return match ? match[1] : '';
  }

  function attachmentKind(file) {
    const type = String(file?.type || file?.mime || '').split(';')[0].trim().toLowerCase();
    if (IMAGE_TYPES.has(type)) return 'image';
    if (TEXT_TYPES.has(type) || TEXT_EXTENSIONS.has(extensionOf(file?.name))) return 'text';
    return '';
  }

  function validateAttachmentMeta(file) {
    const kind = attachmentKind(file);
    const size = Number(file?.size || 0);
    if (!kind) return { ok: false, reason: 'Drop an image or HTML/TXT/JSON/CSS/JS/MD file' };
    if (size <= 0) return { ok: false, reason: 'File is empty' };
    const max = kind === 'image' ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES;
    if (size > max) return { ok: false, reason: kind === 'image' ? 'Image is larger than 12 MiB' : 'Text file is larger than 512 KiB' };
    return { ok: true, reason: '', kind };
  }

  function limitAttachments(items) {
    return Array.from(items || []).slice(0, MAX_COUNT);
  }

  root.__RetKitAiAttachmentCore = {
    validateAttachmentMeta,
    limitAttachments,
    attachmentKind,
    MAX_BYTES: MAX_IMAGE_BYTES,
    MAX_IMAGE_BYTES,
    MAX_TEXT_BYTES,
    MAX_COUNT,
  };
  if (typeof document === 'undefined') return;

  const STYLE_ID = 'retkit-ai-attachment-style';
  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .rk-ai-attachment-bar { display:flex; align-items:center; gap:6px; margin-bottom:6px; min-height:28px; }
      .rk-ai-attachment-bar[hidden] { display:none !important; }
      .rk-ai-attachment-chips { flex:1; min-width:0; display:flex; gap:5px; overflow-x:auto; }
      .rk-ai-chip { display:flex; align-items:center; gap:5px; max-width:190px; height:28px; padding:3px 6px; border:1px solid #334155; border-radius:7px; background:#111a26; color:#aebdce; font-size:10px; }
      .rk-ai-chip img { width:20px; height:20px; object-fit:cover; border-radius:4px; }
      .rk-ai-file-icon { min-width:24px; font-size:8px; font-weight:800; color:#8fa2b8; text-align:center; }
      .rk-ai-chip span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
      .rk-ai-chip button { border:0; background:transparent; color:#8fa2b8; cursor:pointer; padding:0; }
      .rk-ai-chat { position:relative; }
      .rk-ai-drop-active { outline:2px dashed #5682ff; outline-offset:-4px; }
      .rk-ai-drop-active::after { content:"Drop files into chat"; position:absolute; inset:8px; z-index:20; display:grid; place-items:center; pointer-events:none; border-radius:10px; background:rgba(13,20,30,.88); color:#dfe8f7; font:700 13px/1.2 Inter,ui-sans-serif,sans-serif; }
      .rk-ai-attachment-error { color:#ff8d94; font-size:10px; margin-left:auto; }
    `;
    document.head.appendChild(style);
  }

  function createAttachmentTray({ bridgeClient, dropTarget } = {}) {
    injectStyle();
    const bar = document.createElement('div');
    bar.className = 'rk-ai-attachment-bar';
    bar.hidden = true;
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.tabIndex = -1;
    input.setAttribute('aria-hidden', 'true');
    input.style.setProperty('display', 'none', 'important');
    const chips = document.createElement('div');
    chips.className = 'rk-ai-attachment-chips';
    const error = document.createElement('div');
    error.className = 'rk-ai-attachment-error';
    bar.append(input, chips, error);

    const pending = [];

    function updateVisibility() {
      bar.hidden = pending.length === 0 && !error.textContent;
    }

    function setError(message) {
      error.textContent = String(message || '');
      updateVisibility();
      if (message) root.setTimeout?.(() => {
        if (error.textContent === message) {
          error.textContent = '';
          updateVisibility();
        }
      }, 4500);
    }

    function render() {
      chips.replaceChildren();
      for (const item of pending) {
        const chip = document.createElement('div');
        chip.className = 'rk-ai-chip';
        if (item.kind === 'image') {
          const img = document.createElement('img');
          try { img.src = item.previewUrl || (item.previewUrl = URL.createObjectURL(item.file)); } catch {}
          chip.appendChild(img);
        } else {
          const icon = document.createElement('span');
          icon.className = 'rk-ai-file-icon';
          icon.textContent = (extensionOf(item.name) || 'FILE').slice(0, 4).toUpperCase();
          chip.appendChild(icon);
        }
        const name = document.createElement('span');
        name.textContent = item.name;
        name.title = item.name;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '×';
        remove.title = `Remove ${item.name}`;
        remove.addEventListener('click', () => {
          const index = pending.indexOf(item);
          if (index >= 0) pending.splice(index, 1);
          if (item.previewUrl) try { URL.revokeObjectURL(item.previewUrl); } catch {}
          render();
        });
        chip.append(name, remove);
        chips.appendChild(chip);
      }
      updateVisibility();
    }

    async function addFiles(fileList) {
      const files = limitAttachments(Array.from(fileList || []));
      for (const file of files) {
        if (pending.length >= MAX_COUNT) { setError('Maximum 4 files per message'); break; }
        const valid = validateAttachmentMeta(file);
        if (!valid.ok) { setError(valid.reason); continue; }
        const localId = `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        const item = {
          localId,
          file,
          kind: valid.kind,
          name: file.name || (valid.kind === 'image' ? 'image' : 'file'),
          mime: file.type || '',
          size: file.size,
          status: 'uploading',
          attachmentId: null,
        };
        pending.push(item);
        render();
        try {
          const uploaded = await bridgeClient.uploadAttachment(file);
          item.status = 'ready';
          item.attachmentId = uploaded.attachmentId;
        } catch (uploadError) {
          item.status = 'error';
          setError(uploadError?.message || String(uploadError));
        }
        render();
      }
      return pending;
    }

    input.addEventListener('change', async () => { await addFiles(input.files); input.value = ''; });

    const target = dropTarget || document;
    let dragDepth = 0;
    target.addEventListener?.('dragenter', (event) => {
      if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
      event.preventDefault();
      dragDepth += 1;
      dropTarget?.classList?.add('rk-ai-drop-active');
    });
    target.addEventListener?.('dragover', (event) => {
      if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      dropTarget?.classList?.add('rk-ai-drop-active');
    });
    target.addEventListener?.('dragleave', (event) => {
      if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) dropTarget?.classList?.remove('rk-ai-drop-active');
    });
    target.addEventListener?.('drop', async (event) => {
      const files = event.dataTransfer?.files;
      if (!files?.length) return;
      event.preventDefault();
      dragDepth = 0;
      dropTarget?.classList?.remove('rk-ai-drop-active');
      await addFiles(files);
    });
    target.addEventListener?.('paste', async (event) => {
      const files = Array.from(event.clipboardData?.files || []);
      if (!files.length) return;
      event.preventDefault();
      await addFiles(files);
    });

    function clearPending() {
      for (const item of pending) if (item.previewUrl) try { URL.revokeObjectURL(item.previewUrl); } catch {}
      pending.length = 0;
      render();
    }

    return { element: bar, addFiles, getPending: () => pending.slice(), clearPending, setError };
  }

  root.__RetKitAiAttachments = { createAttachmentTray };
})(typeof globalThis !== 'undefined' ? globalThis : this);

(function (root) {
  'use strict';

  function makeLineDiff(before, after, maxLines = 120) {
    const a = String(before ?? '').split('\n');
    const b = String(after ?? '').split('\n');
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
    let suffix = 0;
    while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
    const rows = [];
    const contextStart = Math.max(0, prefix - 2);
    for (let i = contextStart; i < prefix; i += 1) rows.push({ type: 'same', text: a[i] });
    for (const line of a.slice(prefix, Math.max(prefix, a.length - suffix))) rows.push({ type: 'remove', text: line });
    for (const line of b.slice(prefix, Math.max(prefix, b.length - suffix))) rows.push({ type: 'add', text: line });
    const suffixStart = Math.max(prefix, b.length - suffix);
    for (let i = suffixStart; i < Math.min(b.length, suffixStart + 2); i += 1) rows.push({ type: 'same', text: b[i] });
    if (rows.length > maxLines) return [...rows.slice(0, maxLines), { type: 'same', text: `… ${rows.length - maxLines} more changed/context lines` }];
    return rows;
  }

  root.__RetKitAiDiffCore = { makeLineDiff };
  if (typeof document === 'undefined') return;

  const cards = new Map();
  function ensureStyle() {
    if (document.getElementById('retkit-ai-diff-style')) return;
    const style = document.createElement('style');
    style.id = 'retkit-ai-diff-style';
    style.textContent = `
      .rk-ai-proposal { flex:0 0 auto; max-height:42%; overflow:auto; border-bottom:1px solid #334155; background:#0c131d; padding:8px; }
      .rk-ai-proposal-head { display:flex; align-items:center; gap:6px; margin-bottom:6px; }
      .rk-ai-proposal-head strong { font-size:11px; color:#dce6f4; }
      .rk-ai-proposal-summary { flex:1; color:#8fa2b8; font-size:10px; }
      .rk-ai-diff { max-height:180px; overflow:auto; margin:6px 0; border:1px solid #263140; border-radius:7px; background:#080d13; font:10px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace; }
      .rk-ai-diff-row { white-space:pre-wrap; padding:1px 6px; }
      .rk-ai-diff-row[data-type="add"] { background:rgba(57,151,94,.18); color:#9ae5b8; }
      .rk-ai-diff-row[data-type="remove"] { background:rgba(188,67,76,.18); color:#ffabb0; }
      .rk-ai-diff-row[data-type="same"] { color:#697b90; }
      .rk-ai-proposal-actions { display:flex; gap:6px; }
      .rk-ai-proposal-actions button { height:27px; border:1px solid #334155; border-radius:7px; padding:0 9px; background:#172130; color:#dce6f4; cursor:pointer; font:700 10px inherit; }
      .rk-ai-proposal-actions .rk-ai-apply { background:#315be9; border-color:#4c75e7; color:#fff; }
      .rk-ai-proposal-actions .rk-ai-undo { background:#5e3e16; border-color:#8a642b; color:#ffe2aa; }
    `;
    document.head.appendChild(style);
  }

  function dismiss(id) { const card = cards.get(String(id)); card?.remove(); cards.delete(String(id)); }
  function dismissAll() { for (const id of [...cards.keys()]) dismiss(id); }

  function showProposal(proposal, options = {}) {
    ensureStyle();
    dismiss(proposal.id);
    const panel = document.getElementById('retkit-ai-panel');
    const body = document.getElementById('retkit-ai-body');
    if (!panel || !body) return false;
    const card = document.createElement('section');
    card.className = 'rk-ai-proposal';
    card.dataset.proposalId = proposal.id;
    const head = document.createElement('div');
    head.className = 'rk-ai-proposal-head';
    head.innerHTML = `<strong>${proposal.kind === 'subject' ? 'Subject proposal' : 'HTML proposal'}</strong><span class="rk-ai-proposal-summary"></span>`;
    head.querySelector('.rk-ai-proposal-summary').textContent = proposal.summary || 'AI suggested a change';
    const diff = document.createElement('div');
    diff.className = 'rk-ai-diff';
    for (const row of makeLineDiff(options.before, options.after)) {
      const line = document.createElement('div');
      line.className = 'rk-ai-diff-row';
      line.dataset.type = row.type;
      line.textContent = `${row.type === 'add' ? '+' : row.type === 'remove' ? '-' : ' '} ${row.text}`;
      diff.appendChild(line);
    }
    const actions = document.createElement('div');
    actions.className = 'rk-ai-proposal-actions';
    const apply = document.createElement('button'); apply.type = 'button'; apply.className = 'rk-ai-apply'; apply.textContent = 'Apply';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Cancel';
    apply.addEventListener('click', async () => {
      apply.disabled = true;
      try { await options.apply?.(); } catch (error) { apply.disabled = false; apply.textContent = error?.code === 'STALE_PROPOSAL' ? 'Stale – ask AI again' : 'Apply failed'; }
    });
    cancel.addEventListener('click', () => { options.cancel?.(); dismiss(proposal.id); });
    actions.append(apply, cancel);
    card.append(head, diff, actions);
    panel.insertBefore(card, body);
    cards.set(proposal.id, card);
    return true;
  }

  function markApplied(id, onUndo) {
    const card = cards.get(String(id));
    if (!card) return;
    const actions = card.querySelector('.rk-ai-proposal-actions');
    if (!actions) return;
    actions.replaceChildren();
    const label = document.createElement('span'); label.textContent = 'Applied'; label.style.color = '#72d6a0'; label.style.fontSize = '10px';
    const undo = document.createElement('button'); undo.type = 'button'; undo.className = 'rk-ai-undo'; undo.textContent = 'Undo AI change';
    undo.addEventListener('click', async () => { undo.disabled = true; try { await onUndo?.(); } catch { undo.disabled = false; } });
    actions.append(label, undo);
  }

  root.__RetKitAiDiff = { showProposal, markApplied, dismiss, dismissAll };
})(typeof globalThis !== 'undefined' ? globalThis : this);

(function (root) {
  'use strict';

  // "Connect Claude / Codex" card shown inside RetKit AI while the local bridge
  // is not running (or the model CLI is missing / not logged in). The browser
  // cannot install programs by itself, so the card does the most it can:
  // detects Mac / Windows, gives the one installer for that system (copy one
  // line on Mac, download a .cmd on Windows) and waits for the bridge to come up.

  const INSTALL_BASE = 'https://raw.githubusercontent.com/Brokenbass90/retkit-moeng/main/install';
  const CARD_ID = 'retkit-ai-connect-card';

  function detectOs(nav = root.navigator) {
    const raw = String(nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || '').toLowerCase();
    if (raw.includes('win')) return 'windows';
    if (raw.includes('mac') || raw.includes('darwin')) return 'mac';
    if (raw.includes('linux')) return 'linux';
    return 'mac';
  }

  function installCommand(os, { codex = false } = {}) {
    if (os === 'windows') {
      const prefix = codex ? '$env:RETKIT_CODEX="1"; ' : '';
      return `${prefix}irm ${INSTALL_BASE}/install-windows.ps1 | iex`;
    }
    return `curl -fsSL ${INSTALL_BASE}/install-mac.sh | bash${codex ? ' -s -- --codex' : ''}`;
  }

  function windowsCmdFile({ codex = false } = {}) {
    return [
      '@echo off',
      'rem RetKit AI setup: installs Claude Code, the RetKit bridge and autostart.',
      `powershell -NoProfile -ExecutionPolicy Bypass -Command "${codex ? '$env:RETKIT_CODEX=\'1\'; ' : ''}irm ${INSTALL_BASE}/install-windows.ps1 | iex"`,
      'echo.',
      'pause',
      '',
    ].join('\r\n');
  }

  // What the card should say for the current bridge/provider state.
  function connectView({ bridge = {}, provider = {}, providerId = 'claude' } = {}) {
    const name = providerId === 'codex' ? 'Codex' : 'Claude';
    if (String(bridge.status || '') !== 'connected') return { step: 'install', title: `Подключить ${name}` };
    if (!provider.detected) return { step: 'install', title: `${name} не найден на этом компьютере` };
    if (provider.authenticated === 'no') return { step: 'login', title: `Войдите в ${name}` };
    return null;
  }

  function render(host, state = {}) {
    if (typeof document === 'undefined' || !host) return;
    const view = connectView(state);
    let card = document.getElementById(CARD_ID);
    if (!view) { card?.remove(); return; }
    const os = detectOs();
    const key = `${view.step}|${view.title}|${os}`;
    if (card && card.dataset.key === key) return;
    card?.remove();
    card = document.createElement('div');
    card.id = CARD_ID;
    card.dataset.key = key;
    card.className = 'rk-ai-connect';

    const title = document.createElement('strong');
    title.textContent = view.title;
    card.appendChild(title);

    if (view.step === 'login') {
      const text = document.createElement('p');
      text.textContent = state.providerId === 'codex'
        ? 'Откройте Терминал, введите codex login и войдите в браузере. RetKit подхватит вход сам.'
        : 'Откройте Терминал, введите claude и войдите в браузере (потом /exit). RetKit подхватит вход сам.';
      card.appendChild(text);
      host.prepend(card);
      return;
    }

    // Work machines: no installers, no autostart from inside the page.
    const intro = document.createElement('p');
    intro.textContent = 'RetKit AI работает через вашу модель на этом компьютере. Запустите связку RetKit в Терминале из папки RetKit и оставьте окно открытым:';
    const code = document.createElement('code');
    code.className = 'rk-ai-connect-note';
    code.textContent = 'npm run bridge';
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'rk-ai-connect-secondary';
    copy.textContent = 'Скопировать';
    copy.addEventListener('click', async () => { try { await root.navigator.clipboard.writeText('npm run bridge'); copy.textContent = 'Скопировано'; } catch {} });
    const row = document.createElement('div');
    row.className = 'rk-ai-connect-row';
    row.append(code, copy);
    const wait = document.createElement('p');
    wait.className = 'rk-ai-connect-wait';
    wait.textContent = 'Нужен установленный и залогиненный Claude Code (или Codex). На рабочем компьютере — только с согласия IT. RetKit подключится сам, как только связка запущена.';
    card.append(intro, row, wait);
    host.prepend(card);
  }

  root.__RetKitAiConnect = { detectOs, installCommand, windowsCmdFile, connectView, render, INSTALL_BASE };
})(typeof globalThis !== 'undefined' ? globalThis : this);

(function (root) {
  'use strict';

  function keyAction(event) {
    if (event?.key !== 'Enter') return 'none';
    return event.shiftKey ? 'newline' : 'send';
  }

  function normalizeMessage(input) {
    return {
      id: String(input?.id || `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`),
      role: ['user', 'assistant', 'system'].includes(input?.role) ? input.role : 'system',
      text: String(input?.text || ''),
      attachments: Array.isArray(input?.attachments) ? input.attachments : [],
      status: String(input?.status || 'done'),
    };
  }

  root.__RetKitAiChatCore = { keyAction, normalizeMessage };
  if (typeof document === 'undefined') return;

  const STYLE_ID = 'retkit-ai-chat-style';

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .rk-ai-chat { height:100%; display:flex; flex-direction:column; min-height:0; }
      .rk-ai-messages { flex:1; min-height:0; overflow:auto; padding:10px; display:flex; flex-direction:column; gap:8px; }
      .rk-ai-msg { max-width:92%; padding:8px 10px; border-radius:10px; white-space:pre-wrap; word-break:break-word; font:12px/1.45 Inter,ui-sans-serif,sans-serif; }
      .rk-ai-msg[data-role="user"] { align-self:flex-end; background:#21468f; color:#eef4ff; }
      .rk-ai-msg[data-role="assistant"] { align-self:flex-start; background:#172130; color:#dce6f4; border:1px solid #29384c; }
      .rk-ai-msg[data-role="system"] { align-self:center; background:transparent; color:#8395aa; font-size:11px; }
      .rk-ai-msg[data-status="error"] { border-color:#7b3037; color:#ffabb0; }
      .rk-ai-composer { flex:0 0 auto; border-top:1px solid #263140; padding:8px; background:#0e1621; }
      .rk-ai-composer-row { display:flex; align-items:flex-end; gap:6px; }
      .rk-ai-input { flex:1; min-height:38px; max-height:120px; resize:vertical; border:1px solid #334155; border-radius:9px; padding:8px 9px; background:#0a111a; color:#e7edf6; outline:none; font:12px/1.4 inherit; }
      .rk-ai-input:focus { border-color:#5f83ff; box-shadow:0 0 0 2px rgba(72,111,255,.14); }
      .rk-ai-send,.rk-ai-stop { min-width:58px; height:36px; border:1px solid #466ed9; border-radius:8px; background:#315be9; color:#fff; cursor:pointer; font:700 11px inherit; }
      .rk-ai-stop { background:#7c3038; border-color:#a64650; display:none; }
      .rk-ai-chat[data-busy="1"] .rk-ai-send { display:none; }
      .rk-ai-chat[data-busy="1"] .rk-ai-stop { display:block; }
      .rk-ai-chat-hint { margin-top:5px; color:#64768c; font-size:10px; }
    `;
    document.head.appendChild(style);
  }

  function createChatView(options = {}) {
    injectStyle();
    const bridgeClient = options.bridgeClient;
    const rootEl = document.createElement('div');
    rootEl.className = 'rk-ai-chat';
    rootEl.dataset.busy = '0';
    const messagesEl = document.createElement('div');
    messagesEl.className = 'rk-ai-messages';
    const composer = document.createElement('div');
    composer.className = 'rk-ai-composer';
    const row = document.createElement('div');
    row.className = 'rk-ai-composer-row';
    const textarea = document.createElement('textarea');
    textarea.className = 'rk-ai-input';
    textarea.placeholder = 'Ask Codex or Claude about this email…';
    const sendBtn = document.createElement('button');
    sendBtn.type = 'button';
    sendBtn.className = 'rk-ai-send';
    sendBtn.textContent = 'Send';
    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'rk-ai-stop';
    stopBtn.textContent = 'Stop';
    row.append(textarea, sendBtn, stopBtn);
    const hint = document.createElement('div');
    hint.className = 'rk-ai-chat-hint';
    hint.textContent = 'Enter sends · Shift+Enter adds a new line';
    const attachmentTray = root.__RetKitAiAttachments?.createAttachmentTray?.({ bridgeClient, dropTarget: rootEl });
    if (attachmentTray?.element) composer.append(attachmentTray.element);
    composer.append(row, hint);
    rootEl.append(messagesEl, composer);

    const messages = [];
    let busy = false;
    let currentAssistant = null;
    let activeProvider = options.provider || 'codex';
    let activeMode = 'agent';

    function renderMessage(message) {
      let el = messagesEl.querySelector(`[data-message-id="${CSS.escape(message.id)}"]`);
      if (!el) {
        el = document.createElement('div');
        el.className = 'rk-ai-msg';
        el.dataset.messageId = message.id;
        el.dataset.role = message.role;
        messagesEl.appendChild(el);
      }
      el.dataset.status = message.status;
      el.textContent = message.text || (message.status === 'streaming' ? '…' : '');
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }

    function addMessage(input) {
      const message = normalizeMessage(input);
      messages.push(message);
      renderMessage(message);
      return message;
    }

    function setBusy(value) {
      busy = Boolean(value);
      rootEl.dataset.busy = busy ? '1' : '0';
      textarea.disabled = busy;
    }

    async function send() {
      const text = textarea.value.trim();
      if (!text || busy) return false;
      const bridgeState = bridgeClient?.getState?.();
      if (bridgeState?.status !== 'connected') {
        addMessage({ role: 'system', text: 'Bridge offline. Start RetKit AI Bridge and retry.', status: 'error' });
        return false;
      }
      const context = await options.getContext?.().catch?.(() => null) || await Promise.resolve(options.getContext?.()) || null;
      const attachments = attachmentTray?.getPending?.() || options.getAttachments?.() || [];
      addMessage({ role: 'user', text, attachments, status: 'done' });
      currentAssistant = addMessage({ role: 'assistant', text: '', status: 'streaming' });
      textarea.value = '';
      setBusy(true);
      try {
        await bridgeClient.send('chat.send', {
          provider: activeProvider,
          mode: activeMode,
          text,
          context,
          attachmentIds: attachments.map((item) => item.attachmentId).filter(Boolean),
        });
        attachmentTray?.clearPending?.();
        options.onSent?.();
        return true;
      } catch (error) {
        currentAssistant.text = error?.message || String(error);
        currentAssistant.status = 'error';
        renderMessage(currentAssistant);
        setBusy(false);
        return false;
      }
    }

    function handleEvent(event) {
      if (!event) return;
      if (event.type === 'chat.delta') {
        if (!currentAssistant) currentAssistant = addMessage({ role: 'assistant', text: '', status: 'streaming' });
        currentAssistant.text += String(event.text || '');
        currentAssistant.status = 'streaming';
        renderMessage(currentAssistant);
      } else if (event.type === 'chat.done') {
        if (currentAssistant) {
          currentAssistant.status = 'done';
          renderMessage(currentAssistant);
        }
        currentAssistant = null;
        setBusy(false);
      } else if (event.type === 'chat.error' || (event.type === 'bridge.error' && busy)) {
        if (!currentAssistant) currentAssistant = addMessage({ role: 'assistant', text: '', status: 'error' });
        currentAssistant.text += String(event.message || event.code || 'AI error');
        currentAssistant.status = 'error';
        renderMessage(currentAssistant);
        currentAssistant = null;
        setBusy(false);
      }
    }

    const unsubscribe = bridgeClient?.subscribe?.(handleEvent) || (() => {});
    textarea.addEventListener('keydown', (event) => {
      const action = keyAction(event);
      if (action === 'send') {
        event.preventDefault();
        send();
      }
    });
    sendBtn.addEventListener('click', send);
    stopBtn.addEventListener('click', async () => {
      try { await bridgeClient?.send?.('chat.cancel', { provider: activeProvider }); } catch {}
      setBusy(false);
    });

    return {
      element: rootEl,
      messages,
      send,
      handleEvent,
      setProvider(provider) { activeProvider = provider === 'claude' ? 'claude' : 'codex'; },
      getProvider() { return activeProvider; },
      setMode() { activeMode = 'agent'; },
      getMode() { return activeMode; },
      destroy() { unsubscribe(); },
      focus() { textarea.focus(); },
      get busy() { return busy; },
    };
  }

  root.__RetKitAiChat = { createChatView };
})(typeof globalThis !== 'undefined' ? globalThis : this);

(function (root) {
  'use strict';

  const IDS = {
    style: 'retkit-ai-style',
    stack: 'retkit-ai-left-stack',
    panel: 'retkit-ai-panel',
    grip: 'retkit-ai-vertical-grip',
    toggle: 'retkit-ai-toggle',
    header: 'retkit-ai-header',
    body: 'retkit-ai-body',
    status: 'retkit-ai-status',
    usage: 'retkit-ai-usage',
  };
  const STORAGE = {
    open: 'retkit-ai-panel-open',
    height: 'retkit-ai-panel-height',
  };
  const DEFAULT_HEIGHT = 320;
  const MIN_CHAT = 180;
  const MIN_CODE = 180;

  function clampAiHeight(value, totalHeight) {
    const total = Math.max(MIN_CHAT + MIN_CODE, Number(totalHeight) || (MIN_CHAT + MIN_CODE));
    const max = Math.max(MIN_CHAT, total - MIN_CODE);
    return Math.max(MIN_CHAT, Math.min(max, Number(value) || DEFAULT_HEIGHT));
  }

  function nextAiPanelState(state, action) {
    const current = { open: Boolean(state?.open), height: Number(state?.height) || DEFAULT_HEIGHT };
    if (action?.type === 'toggle') return { ...current, open: !current.open };
    if (action?.type === 'open') return { ...current, open: true };
    if (action?.type === 'close') return { ...current, open: false };
    if (action?.type === 'height') return { ...current, height: Number(action.height) || current.height };
    return current;
  }

  function providerStatusView(provider = {}, runtime = {}) {
    const state = String(runtime?.state || '');
    if (state === 'error') return { label: 'Error', tone: 'error', ...(runtime.detail ? { detail: String(runtime.detail) } : {}) };
    if (state === 'connecting') return { label: 'Connecting', tone: 'warning' };
    if (state === 'busy') return { label: 'Busy', tone: 'ok' };
    if (state === 'connected') return { label: 'Connected', tone: 'ok' };
    if (!provider?.detected) return { label: 'Not detected', tone: 'error' };
    if (provider?.authenticated === 'no') return { label: 'Authentication required', tone: 'error' };
    return { label: 'Detected', tone: 'warning' };
  }

  function providerButtonView(provider = {}, runtime = {}, bridge = {}) {
    if (String(bridge?.status || '') !== 'connected') {
      return { label: 'Bridge offline', tone: 'error', detail: bridge?.detail ? String(bridge.detail) : 'Start the local RetKit AI bridge' };
    }
    return providerStatusView(provider, runtime);
  }

  function normalizeAiMode(value) {
    const mode = String(value || '').toLowerCase();
    return ['ask', 'suggest', 'agent'].includes(mode) ? mode : 'agent';
  }

  function compactNumber(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) return null;
    if (number >= 1000000) return `${(number / 1000000).toFixed(number >= 10000000 ? 0 : 1).replace(/\.0$/, '')}m`;
    if (number >= 1000) return `${(number / 1000).toFixed(number >= 10000 ? 0 : 1).replace(/\.0$/, '')}k`;
    return String(Math.round(number));
  }

  function usageStatusText(usage) {
    if (!usage || typeof usage !== 'object') return '';
    const input = usage.input_tokens ?? usage.inputTokens ?? usage.input ?? usage.prompt_tokens ?? usage.promptTokens;
    const output = usage.output_tokens ?? usage.outputTokens ?? usage.output ?? usage.completion_tokens ?? usage.completionTokens;
    const total = usage.total_tokens ?? usage.totalTokens ?? ((Number.isFinite(Number(input)) || Number.isFinite(Number(output))) ? (Number(input) || 0) + (Number(output) || 0) : null);
    const shown = compactNumber(total);
    return shown == null ? '' : `Usage ${shown} tokens`;
  }

  function agoText(at, now = Date.now()) {
    const s = Math.max(0, Math.round((now - Number(at || 0)) / 1000));
    if (s < 60) return 'только что';
    const m = Math.round(s / 60);
    if (m < 60) return `${m} мин назад`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} ч назад`;
    return `${Math.round(h / 24)} дн назад`;
  }

  /**
   * Что показать про AI. Источник один — состояние связи с агентом.
   * tone: idle (серый) · wait (жёлтый) · ok (зелёный) · busy (синий).
   */
  function agentView(state = {}, now = Date.now()) {
    // MCP-клиенты называют себя технически («claude-code 2.1.316», «codex-mcp-client»).
    const rawClient = String(state.client || '').trim();
    const client = /claude/i.test(rawClient) ? 'Claude' : (/codex/i.test(rawClient) ? 'Codex' : (rawClient || 'Агент'));
    const recent = Number(state.agentSeenAt || 0) && now - Number(state.agentSeenAt) < 24 * 60 * 60 * 1000;
    if (state.busy || (state.relay === 'on' && now - Number(state.lastActivityAt || 0) < 4000 && state.lastActivityAt)) {
      return { tone: 'busy', title: `${client} работает…`, short: `${client} работает…`, action: 'none' };
    }
    if (state.relay === 'opening') return { tone: 'wait', title: 'Открываю окно связи…', short: 'Подключаю…', action: 'none' };
    if (state.relay !== 'on') {
      return { tone: 'idle', title: 'AI не подключён', short: 'AI не подключён', action: 'connect',
        hint: 'Нажмите «Подключить AI». Откроется маленькое окно — не закрывайте его, просто отодвиньте: через него агент видит это письмо. Текст для агента скопируется сам.' };
    }
    if (!recent) {
      return { tone: 'wait', title: 'Окно связи открыто · агент ещё не заходил', short: 'Ждём агента', action: 'copy',
        hint: 'Окно связи открыто. Вставьте текст из буфера в чат своему Claude или Codex (Cmd+V) — он подключится сам или скажет, куда нажать. Уже подключали раньше — просто напишите агенту «проверь».' };
    }
    return { tone: 'ok', title: `${client} подключён · был ${agoText(state.agentSeenAt, now)}`, short: `${client} · ${agoText(state.agentSeenAt, now)}`, action: 'copy',
      hint: 'Пишите агенту в Claude или Codex: «открой моё письмо в MoEngage». Здесь видно, что он делает. Сохраняете кампанию вы.' };
  }

  root.__RetKitAiUiCore = { clampAiHeight, nextAiPanelState, providerStatusView, providerButtonView, normalizeAiMode, usageStatusText, agentView, agoText };

  if (typeof document === 'undefined') return;

  let workspaceApi = null;
  let bridgeClient = null;
  let state = {
    open: root.localStorage?.getItem(STORAGE.open) === '1',
    height: Number(root.localStorage?.getItem(STORAGE.height)) || DEFAULT_HEIGHT,
  };
  let bridgeState = { status: 'offline' };
  const providerInfo = {
    codex: { id: 'codex', detected: false, authenticated: 'unknown', version: null, detail: null },
    claude: { id: 'claude', detected: false, authenticated: 'unknown', version: null, detail: null },
  };
  const providerRuntime = { codex: { state: '' }, claude: { state: '' } };
  const providerUsage = { codex: null, claude: null };
  let activeProvider = root.localStorage?.getItem('retkit-ai-provider') === 'claude' ? 'claude' : 'codex';
  // Встроенный чат через локальный мост — только для тех, кто его включил.
  // По умолчанию AI живёт в Claude/Codex, а здесь — статус и лента действий.
  const localMode = () => { try { return root.localStorage?.getItem('retkit-ai-local-mode') === '1'; } catch { return false; } };
  let agentUnsub = null;
  let agentTick = null;
  // Панель монтируется, пока окно RetKit ещё не вставлено в страницу, —
  // поэтому ищем элементы в самой панели, а не через document.getElementById.
  let agentPanelEl = null;
  const activeMode = 'agent';
  let chat = null;

  function injectStyle() {
    if (document.getElementById(IDS.style)) return;
    const style = document.createElement('style');
    style.id = IDS.style;
    style.textContent = `
      #retkit-mo-editor-pane { position:relative; }
      .rk-ai-connect { margin:10px; padding:12px 14px; border:1px solid #2f4b7a; border-radius:12px; background:#101c2d; color:#dce6f4; font:13px/1.45 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif; display:grid; gap:8px; }
      .rk-ai-connect strong { font-size:14px; }
      .rk-ai-connect p { margin:0; color:#a9b8cc; }
      .rk-ai-connect-row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
      .rk-ai-connect-primary { border:1px solid #4c75e7; background:#315be9; color:#fff; border-radius:8px; padding:8px 12px; cursor:pointer; font-weight:700; }
      .rk-ai-connect-secondary { border:1px solid #334155; background:#172130; color:#dce6f4; border-radius:8px; padding:7px 10px; cursor:pointer; }
      .rk-ai-connect-opt { color:#a9b8cc; cursor:pointer; }
      .rk-ai-connect-note { color:#91ddb0; word-break:break-all; }
      .rk-ai-connect-wait { font-size:11.5px; color:#7f8ea3 !important; }
      #${IDS.stack} { flex:1; min-height:0; display:grid; grid-template-rows:minmax(0,1fr) 0 38px; overflow:hidden; }
      #${IDS.stack}[data-ai-open="1"] { grid-template-rows:minmax(0,1fr) 6px var(--rk-ai-height,320px); }
      #${IDS.panel} { min-height:0; overflow:hidden; display:flex; flex-direction:column; background:#0d141e; border-top:1px solid #263140; }
      #${IDS.panel}[data-open="0"] #${IDS.body} { display:none; }
      #${IDS.panel}[data-open="0"] .rk-ai-provider-switch, #${IDS.panel}[data-open="0"] #${IDS.usage} { display:none; }
      #${IDS.header} { height:36px; flex:0 0 36px; display:flex; align-items:center; gap:8px; padding:0 9px; border-bottom:1px solid #263140; background:#101925; }
      #${IDS.header} strong { font-size:12px; color:#e8eef8; }
      .rk-ai-provider-switch { display:flex; align-items:center; gap:4px; }
      .rk-ai-choice { height:25px; border:1px solid #3b4b61; border-radius:7px; background:#172130; color:#b9c7d8; font:700 10px inherit; padding:0 8px; cursor:pointer; display:inline-flex; align-items:center; gap:6px; }
      .rk-ai-choice:hover { background:#223149; color:#fff; }
      .rk-ai-choice.rk-active { background:#315fd6; border-color:#6388ef; color:#fff; box-shadow:0 0 0 1px rgba(99,136,239,.15) inset; }
      .rk-ai-provider-dot { width:7px; height:7px; border-radius:999px; background:#708198; box-shadow:0 0 0 1px rgba(255,255,255,.08); }
      .rk-ai-choice[data-tone="ok"] .rk-ai-provider-dot { background:#55cf91; }
      .rk-ai-choice[data-tone="warning"] .rk-ai-provider-dot { background:#e5b858; }
      .rk-ai-choice[data-tone="error"] .rk-ai-provider-dot { background:#ed6f78; }
      #${IDS.usage} { margin-left:auto; font-size:10px; color:#71839a; white-space:nowrap; }
      #${IDS.status} { font-size:10px; color:#8fa2b8; white-space:nowrap; max-width:190px; overflow:hidden; text-overflow:ellipsis; }
      #${IDS.status}[data-tone="ok"] { color:#66d49b; }
      #${IDS.status}[data-tone="warning"] { color:#f0bd62; }
      #${IDS.status}[data-tone="error"] { color:#ff858c; }
      #${IDS.body} { flex:1; min-height:0; overflow:hidden; padding:0; color:#9fb0c4; font-size:12px; display:flex; flex-direction:column; }
      #${IDS.body} > .rk-ai-chat { flex:1 1 auto; min-height:0; }
      #${IDS.grip} { background:#202a37; cursor:row-resize; position:relative; }
      #${IDS.grip}:hover { background:#4368d8; }
      #${IDS.grip}[aria-hidden="true"] { visibility:hidden; pointer-events:none; }
      #${IDS.toggle} { width:28px; height:26px; border:0; border-radius:7px; background:transparent; color:#8fa2b8; font:700 15px/1 inherit; cursor:pointer; margin-left:2px; }
      #${IDS.toggle}:hover { background:#1e2b3d; color:#fff; }
      .rk-agent-dot { width:8px; height:8px; border-radius:50%; background:#5b6b80; flex:0 0 8px; }
      [data-tone="wait"] > .rk-agent-dot, .rk-agent-dot[data-tone="wait"] { background:#e5b858; }
      [data-tone="ok"] > .rk-agent-dot, .rk-agent-dot[data-tone="ok"] { background:#55cf91; }
      [data-tone="busy"] > .rk-agent-dot, .rk-agent-dot[data-tone="busy"] { background:#5b8cff; animation:rk-agent-pulse 1s ease-in-out infinite; }
      @keyframes rk-agent-pulse { 50% { opacity:.35; } }
      #retkit-agent-status { display:inline-flex; align-items:center; gap:6px; font-size:11px; color:#9fb0c4; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0; }
      .rk-agent { flex:1; min-height:0; display:flex; flex-direction:column; gap:10px; padding:12px 14px; overflow:auto; font:12.5px/1.45 Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
      .rk-agent-state { display:flex; align-items:center; gap:9px; color:#e8eef8; font-weight:650; font-size:13px; }
      .rk-agent-hint { color:#8fa2b8; margin:0; }
      .rk-agent-actions { display:flex; gap:8px; flex-wrap:wrap; }
      #${IDS.panel}, #${IDS.panel} * { font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,"Helvetica Neue",Arial,sans-serif !important; }
      .rk-agent-actions button { border-radius:8px; padding:7px 12px; cursor:pointer; font-size:12px; font-weight:600; }
      .rk-agent-primary { border:1px solid #4c75e7; background:#315be9; color:#fff; }
      .rk-agent-secondary { border:1px solid #334155; background:#172130; color:#dce6f4; }
      .rk-agent-feed { display:grid; gap:3px; }
      .rk-agent-feed-title { color:#71839a; font-size:10.5px; text-transform:uppercase; letter-spacing:.05em; margin-top:2px; }
      .rk-agent-feed-row { display:grid; grid-template-columns:44px 1fr; gap:8px; color:#c9d4e3; }
      .rk-agent-feed-row time { color:#6d7f96; font-variant-numeric:tabular-nums; }
      .rk-agent-feed-row[data-ok="0"] span { color:#ff8b8b; }
      .rk-agent-empty { color:#6d7f96; }
      .rk-agent-input { margin-top:auto; border:1px dashed #334155; border-radius:8px; padding:8px 10px; color:#6d7f96; cursor:not-allowed; user-select:none; }
      .rk-agent-local { align-self:flex-start; background:none; border:0; padding:0; color:#5d6f86; font-size:11px; cursor:pointer; text-decoration:underline dotted; }
    `;
    document.head.appendChild(style);
  }

  function persist() {
    try {
      root.localStorage?.setItem(STORAGE.open, state.open ? '1' : '0');
      root.localStorage?.setItem(STORAGE.height, String(Math.round(state.height)));
    } catch {}
  }

  function refreshLayout() {
    try { workspaceApi?.refreshEditorLayout?.(); } catch {}
  }

  function renderState() {
    const stack = document.getElementById(IDS.stack);
    const panel = document.getElementById(IDS.panel);
    const grip = document.getElementById(IDS.grip);
    const toggle = document.getElementById(IDS.toggle);
    if (!stack) return;
    const rect = stack.getBoundingClientRect?.();
    const total = rect?.height || 720;
    state.height = clampAiHeight(state.height, total);
    stack.style.setProperty('--rk-ai-height', `${Math.round(state.height)}px`);
    stack.dataset.aiOpen = state.open ? '1' : '0';
    if (panel) panel.dataset.open = state.open ? '1' : '0';
    grip?.setAttribute('aria-hidden', state.open ? 'false' : 'true');
    const title = document.getElementById('retkit-ai-title');
    if (title) title.textContent = localMode() ? (state.open ? 'RetKit AI' : '✦ Ask AI…') : 'AI';
    if (toggle) {
      toggle.dataset.open = state.open ? '1' : '0';
      toggle.textContent = state.open ? '⌄' : '⌃';
      toggle.title = state.open ? 'Collapse RetKit AI' : 'Open RetKit AI';
    }
    persist();
    refreshLayout();
  }

  function toggleAiPanel(force) {
    state = nextAiPanelState(state, typeof force === 'boolean' ? { type: force ? 'open' : 'close' } : { type: 'toggle' });
    renderState();
    if (state.open && localMode()) ensureBridgeConnection();
    return getAiPanelState();
  }

  function setAiPanelHeight(px) {
    const stack = document.getElementById(IDS.stack);
    const total = stack?.getBoundingClientRect?.().height || 720;
    state = nextAiPanelState(state, { type: 'height', height: clampAiHeight(px, total) });
    renderState();
    return state.height;
  }

  function getAiPanelState() {
    return { open: state.open, height: state.height, provider: activeProvider, mode: activeMode };
  }

  function selectedProviderButton() {
    return document.querySelector(`[data-provider-choice="${activeProvider}"]`);
  }

  function renderProviders() {
    for (const id of ['claude', 'codex']) {
      const button = document.querySelector(`[data-provider-choice="${id}"]`);
      if (!button) continue;
      const view = providerButtonView(providerInfo[id], providerRuntime[id], bridgeState);
      button.classList.toggle('rk-active', id === activeProvider);
      button.dataset.tone = view.tone;
      const detail = view.detail || providerRuntime[id]?.detail || providerInfo[id]?.detail || providerInfo[id]?.version || '';
      button.title = `${id === 'claude' ? 'Claude' : 'Codex'} · ${view.label}${detail ? ` · ${detail}` : ''}`;
      button.setAttribute('aria-label', button.title);
    }

    const selected = activeProvider;
    const selectedView = providerButtonView(providerInfo[selected], providerRuntime[selected], bridgeState);
    const status = document.getElementById(IDS.status);
    if (status) {
      status.textContent = selectedView.label;
      status.dataset.tone = selectedView.tone;
      status.title = selectedProviderButton()?.title || selectedView.label;
    }
    try {
      root.__RetKitAiConnect?.render?.(document.getElementById(IDS.body), {
        bridge: bridgeState,
        provider: providerInfo[selected] || {},
        providerId: selected,
      });
    } catch {}
    const usageEl = document.getElementById(IDS.usage);
    if (usageEl) {
      usageEl.textContent = usageStatusText(providerUsage[selected]);
      usageEl.title = usageEl.textContent ? 'Provider-reported usage for the last completed turn' : '';
    }
  }

  function handleBridgeUiEvent(event) {
    if (!event) return;
    if (event.type === 'provider.status' && event.provider?.id && providerInfo[event.provider.id]) {
      providerInfo[event.provider.id] = { ...providerInfo[event.provider.id], ...event.provider };
    } else if (event.type === 'provider.state' && providerRuntime[event.provider]) {
      providerRuntime[event.provider] = { state: String(event.state || ''), ...(event.detail ? { detail: String(event.detail) } : {}) };
    } else if (event.type === 'provider.connected' && providerRuntime[event.provider]) {
      providerRuntime[event.provider] = { state: 'connected' };
      if (event.status) providerInfo[event.provider] = { ...providerInfo[event.provider], ...event.status };
    } else if (event.type === 'provider.disconnected' && providerRuntime[event.provider]) {
      providerRuntime[event.provider] = { state: '' };
    } else if (event.type === 'chat.done' && event.provider && Object.hasOwn(providerUsage, event.provider)) {
      providerUsage[event.provider] = event.usage || null;
    }
    renderProviders();
  }

  function ensureBridgeClient() {
    if (bridgeClient || !root.__RetKitAiBridge?.createBridgeClient) return bridgeClient;
    bridgeClient = root.__RetKitAiBridge.createBridgeClient();
    bridgeClient.subscribeState((connection) => {
      bridgeState = { ...connection };
      renderProviders();
    });
    bridgeClient.subscribe((event) => {
      handleBridgeUiEvent(event);
      root.__RetKitAiUi?.onBridgeEvent?.(event);
    });
    root.__RetKitAiContext?.attach?.({ bridgeClient, workspaceApi: root.__RetKitAiWorkspaceApi });
    return bridgeClient;
  }

  function ensureBridgeConnection() {
    const client = ensureBridgeClient();
    if (!client) return null;
    const connection = client.getState?.() || bridgeState;
    if (!['connected', 'connecting'].includes(String(connection?.status || ''))) client.connect();
    return client;
  }

  function selectAndConnectProvider(provider) {
    activeProvider = provider === 'claude' ? 'claude' : 'codex';
    try { root.localStorage?.setItem('retkit-ai-provider', activeProvider); } catch {}
    chat?.setProvider?.(activeProvider);
    renderProviders();
    ensureBridgeConnection();
    if (bridgeState.status !== 'connected') return;
    bridgeClient?.send?.('provider.select', { provider: activeProvider }).catch(() => {});
    if (['connected', 'busy', 'connecting'].includes(providerRuntime[activeProvider]?.state)) return;
    if (!providerInfo[activeProvider]?.detected) return;
    providerRuntime[activeProvider] = { state: 'connecting' };
    renderProviders();
    bridgeClient?.send?.('provider.connect', { provider: activeProvider }).catch((error) => {
      providerRuntime[activeProvider] = { state: 'error', detail: error?.message || String(error) };
      renderProviders();
    });
  }

  function mountAiPanel(api) {
    workspaceApi = api || workspaceApi;
    injectStyle();
    const editorPane = workspaceApi?.getEditorPaneElement?.() || document.getElementById('retkit-mo-editor-pane');
    const sourceHost = workspaceApi?.getSourceHostElement?.() || document.getElementById('retkit-mo-source-host');
    if (!editorPane || !sourceHost) return false;
    if (document.getElementById(IDS.stack)) {
      renderState();
      return true;
    }

    if (!localMode()) return mountAgentPanel(editorPane, sourceHost);

    const stack = document.createElement('div');
    stack.id = IDS.stack;
    const panel = document.createElement('section');
    panel.id = IDS.panel;
    panel.innerHTML = `<div id="${IDS.header}"><strong id="retkit-ai-title">RetKit AI</strong><div class="rk-ai-provider-switch" aria-label="AI provider"><button type="button" class="rk-ai-choice" data-provider-choice="claude"><span class="rk-ai-provider-dot" aria-hidden="true"></span><span>Claude</span></button><button type="button" class="rk-ai-choice" data-provider-choice="codex"><span class="rk-ai-provider-dot" aria-hidden="true"></span><span>Codex</span></button></div><span id="${IDS.usage}"></span><span id="${IDS.status}">Bridge offline</span><button type="button" id="${IDS.toggle}" title="Open or collapse AI">⌄</button></div><div id="${IDS.body}"></div>`;
    const grip = document.createElement('div');
    grip.id = IDS.grip;
    grip.title = 'Drag to resize AI chat and code';

    sourceHost.parentElement?.insertBefore(stack, sourceHost);
    stack.append(sourceHost, grip, panel);

    root.__RetKitAiContext?.setMode?.('agent');
    chat = root.__RetKitAiChat?.createChatView?.({
      bridgeClient: ensureBridgeClient(),
      provider: activeProvider,
      mode: 'agent',
      getContext: () => root.__RetKitAiContext?.getInitialContext?.() || null,
    });
    const body = panel.querySelector(`#${IDS.body}`);
    if (body && chat?.element) body.appendChild(chat.element);

    panel.querySelectorAll('[data-provider-choice]').forEach((button) => {
      button.addEventListener('click', () => selectAndConnectProvider(button.dataset.providerChoice));
    });
    panel.querySelector(`#${IDS.toggle}`)?.addEventListener('click', (event) => { event.stopPropagation(); toggleAiPanel(); });
    panel.querySelector(`#${IDS.header}`)?.addEventListener('dblclick', () => toggleAiPanel());

    let dragging = false;
    grip.addEventListener('pointerdown', (event) => {
      if (!state.open) return;
      dragging = true;
      grip.setPointerCapture?.(event.pointerId);
      event.preventDefault?.();
    });
    grip.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      const rect = stack.getBoundingClientRect();
      setAiPanelHeight(rect.bottom - event.clientY);
    });
    const stop = () => {
      if (!dragging) return;
      dragging = false;
      refreshLayout();
    };
    grip.addEventListener('pointerup', stop);
    grip.addEventListener('pointercancel', stop);

    renderState();
    if (state.open) ensureBridgeConnection();
    renderProviders();
    return true;
  }

  function renderAgent(agentState) {
    const relay = root.__RetKitAgentRelay;
    const view = agentView(agentState || relay?.getState?.() || {});
    const scope = agentPanelEl || document;
    const status = scope.querySelector('#retkit-agent-status');
    if (status) {
      status.dataset.tone = view.tone;
      status.replaceChildren(Object.assign(document.createElement('span'), { className: 'rk-agent-dot' }), document.createTextNode(view.short));
      status.title = view.title;
    }
    const box = scope.querySelector('#retkit-agent-box');
    if (!box) return;
    const stateEl = box.querySelector('[data-state]');
    stateEl.dataset.tone = view.tone;
    stateEl.replaceChildren(Object.assign(document.createElement('span'), { className: 'rk-agent-dot' }), document.createTextNode(view.title));
    const justCopied = Number(agentState?.copiedAt || 0) && Date.now() - Number(agentState.copiedAt) < 20000;
    box.querySelector('[data-hint]').textContent = justCopied
      ? '✓ Текст для агента в буфере обмена — вставьте его в чат Claude или Codex.'
      : (view.hint || '');
    const actions = box.querySelector('[data-actions]');
    const key = `${view.action}|${Boolean(agentState?.prompt)}`;
    if (actions.dataset.key !== key) {
      actions.dataset.key = key;
      actions.replaceChildren();
      const add = (label, cls, fn) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = cls; b.textContent = label;
        b.addEventListener('click', () => fn(b));
        actions.appendChild(b);
      };
      const copy = async (b) => {
        const ok = await relay?.copyPrompt?.();
        b.textContent = ok ? '✓ Скопировано — вставьте агенту' : 'Не скопировалось — нажмите в окне связи';
        setTimeout(() => { b.textContent = 'Скопировать для агента'; }, 2200);
      };
      if (view.action === 'connect') add('Подключить AI', 'rk-agent-primary', () => relay?.connect?.());
      // Текст уже известен (был раньше) — копируем сразу, окно не нужно.
      if (view.action === 'connect' && agentState?.prompt) add('Скопировать для агента', 'rk-agent-secondary', copy);
      if (view.action === 'copy' && agentState?.prompt) add('Скопировать для агента', view.tone === 'ok' ? 'rk-agent-secondary' : 'rk-agent-primary', copy);
      if (view.action !== 'connect') add('Окно связи', 'rk-agent-secondary', () => relay?.connect?.());
    }
    const feed = box.querySelector('[data-feed]');
    const items = agentState?.feed || [];
    feed.replaceChildren();
    if (!items.length) {
      feed.appendChild(Object.assign(document.createElement('div'), { className: 'rk-agent-empty', textContent: 'Агент пока ничего не делал в этой вкладке.' }));
    } else {
      for (const item of items.slice(0, 20)) {
        const row = document.createElement('div');
        row.className = 'rk-agent-feed-row';
        row.dataset.ok = item.ok ? '1' : '0';
        const t = document.createElement('time');
        t.textContent = new Date(item.at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
        const s = document.createElement('span');
        s.textContent = item.ok ? item.text : `${item.text} — ${item.error}`;
        row.append(t, s);
        feed.appendChild(row);
      }
    }
  }

  function mountAgentPanel(editorPane, sourceHost) {
    const stack = document.createElement('div');
    stack.id = IDS.stack;
    const panel = document.createElement('section');
    panel.id = IDS.panel;
    panel.innerHTML = `<div id="${IDS.header}"><strong id="retkit-ai-title">AI</strong><span id="retkit-agent-status"></span><span style="margin-left:auto"></span><button type="button" id="${IDS.toggle}" title="Open or collapse AI">⌄</button></div>
      <div id="${IDS.body}"><div class="rk-agent" id="retkit-agent-box">
        <div class="rk-agent-state" data-state></div>
        <p class="rk-agent-hint" data-hint></p>
        <div class="rk-agent-actions" data-actions></div>
        <div class="rk-agent-feed-title">Что делал агент</div>
        <div class="rk-agent-feed" data-feed></div>
        <div class="rk-agent-input" title="Чат с агентом — в приложении Claude или Codex">Писать агенту — в Claude или Codex, не здесь</div>
        <button type="button" class="rk-agent-local" data-local>Локальный режим (чат через мост на этом компьютере)</button>
      </div></div>`;
    agentPanelEl = panel;
    const grip = document.createElement('div');
    grip.id = IDS.grip;
    sourceHost.parentElement?.insertBefore(stack, sourceHost);
    stack.append(sourceHost, grip, panel);
    panel.querySelector(`#${IDS.toggle}`)?.addEventListener('click', (event) => { event.stopPropagation(); toggleAiPanel(); });
    panel.querySelector(`#${IDS.header}`)?.addEventListener('dblclick', () => toggleAiPanel());
    panel.querySelector('[data-local]')?.addEventListener('click', () => {
      if (!root.confirm?.('Включить встроенный чат через локальный мост? Нужны установленные Claude Code/Codex и запущенный мост. Вернуть: тот же пункт.')) return;
      try { root.localStorage?.setItem('retkit-ai-local-mode', '1'); } catch {}
      root.alert?.('Закройте и снова откройте RetKit.');
    });
    let dragging = false;
    grip.addEventListener('pointerdown', (event) => { if (!state.open) return; dragging = true; grip.setPointerCapture?.(event.pointerId); event.preventDefault?.(); });
    grip.addEventListener('pointermove', (event) => { if (!dragging) return; const rect = stack.getBoundingClientRect(); setAiPanelHeight(rect.bottom - event.clientY); });
    const stop = () => { if (!dragging) return; dragging = false; refreshLayout(); };
    grip.addEventListener('pointerup', stop);
    grip.addEventListener('pointercancel', stop);

    try { agentUnsub?.(); } catch {}
    agentUnsub = root.__RetKitAgentRelay?.subscribe?.(renderAgent) || null;
    clearInterval(agentTick);
    // «был N мин назад» и «работает…» стареют сами — перерисовка раз в 15 с.
    agentTick = setInterval(() => {
      if (!agentPanelEl?.isConnected && !document.getElementById('retkit-agent-box')) { clearInterval(agentTick); return; }
      renderAgent(root.__RetKitAgentRelay?.getState?.());
    }, 15000);
    renderState();
    renderAgent(root.__RetKitAgentRelay?.getState?.());
    return true;
  }

  root.__RetKitAiUi = {
    mountAiPanel,
    toggleAiPanel,
    setAiPanelHeight,
    getAiPanelState,
    getBridgeClient: () => bridgeClient,
    onBridgeEvent: null,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);

(function (root) {
  'use strict';

  const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
  const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
  // Языки, которые RetKit знает. Локаль — это язык и, с недавних пор у
  // MoEngage, регион: вкладки «Default, en_US, es_ES, ar_KW…». Раньше всё
  // сводилось к двум буквам, и en_US сливалась с Default в одну «EN».
  const KNOWN_LOCALES = new Set(['DEFAULT', 'EN', 'AR', 'ES', 'FR', 'ID', 'PT', 'TH', 'VI', 'DE', 'HI', 'TL', 'UR', 'BN', 'SV', 'JA']);

  /** Точный ключ локали: DEFAULT, EN, AR_KW, PT_PT. */
  function normaliseLocale(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    if (/^default$/i.test(raw)) return 'DEFAULT';
    const match = raw.match(/^([a-z]{2,3})(?:[-_]([a-z]{2,4}))?$/i);
    if (match) return match[2] ? `${match[1].toUpperCase()}_${match[2].toUpperCase()}` : match[1].toUpperCase();
    return raw.toUpperCase();
  }

  /** Язык локали: AR_KW → AR, DEFAULT → EN. */
  function localeLanguage(value) {
    const locale = normaliseLocale(value);
    if (!locale) return '';
    if (locale === 'DEFAULT') return 'EN';
    return locale.split('_')[0];
  }

  function isKnownLocale(value) {
    const locale = normaliseLocale(value);
    return Boolean(locale) && (locale === 'DEFAULT' || KNOWN_LOCALES.has(locale.split('_')[0]));
  }

  /** Как вкладка подписана в MoEngage: ar_KW, Default, AR. */
  function nativeLocaleLabels(value) {
    const locale = normaliseLocale(value);
    if (!locale) return [];
    if (locale === 'DEFAULT' || locale === 'EN') return ['Default', 'EN', 'en'];
    const [lang, region] = locale.split('_');
    if (!region) return [lang, lang.toLowerCase()];
    return [`${lang.toLowerCase()}_${region}`, locale, `${lang.toLowerCase()}-${region}`, `${lang.toLowerCase()}_${region.toLowerCase()}`];
  }

  function localeFromHtml(html) {
    const match = String(html || '').match(/<html\b[^>]*\blang\s*=\s*(["'])(.*?)\1/i);
    return match ? normaliseLocale(match[2]) : '';
  }

  function isArabicLocale(locale) {
    return localeLanguage(locale) === 'AR';
  }

  function displayLocale(value) {
    const locale = normaliseLocale(value);
    return locale === 'DEFAULT' ? 'EN' : locale;
  }

  function localeAliases(value) {
    const locale = normaliseLocale(value);
    if (locale === 'EN') return ['EN', 'DEFAULT'];
    if (locale === 'DEFAULT') return ['DEFAULT', 'EN'];
    return locale ? [locale] : [];
  }

  function filterKnownLocales(values) {
    const seen = new Set();
    const result = [];
    for (const value of values || []) {
      const locale = normaliseLocale(value);
      if (!isKnownLocale(locale)) continue;
      const shown = displayLocale(locale);
      if (!shown || seen.has(shown)) continue;
      seen.add(shown);
      result.push(shown);
    }
    return result;
  }

  function sortLocalesForUi(values) {
    const locales = filterKnownLocales(values);
    // Default (EN) первой, за ней английские с регионом, дальше по алфавиту.
    const rest = locales.filter((locale) => locale !== 'EN')
      .sort((a, b) => (localeLanguage(a) === 'EN' ? 0 : 1) - (localeLanguage(b) === 'EN' ? 0 : 1) || a.localeCompare(b, 'en'));
    return locales.includes('EN') ? ['EN', ...rest] : rest;
  }

  /** Подпись в RetKit как во вкладке MoEngage: Default, en_US, ar_KW, AR. */
  function localeUiLabel(value) {
    const locale = displayLocale(value);
    if (!locale) return '';
    if (locale === 'EN') return 'Default';
    const [lang, region] = locale.split('_');
    return region ? `${lang.toLowerCase()}_${region}` : lang;
  }

  function resolveActiveLocale(renderedHtml, editorHtml, nativeLocale) {
    const htmlLocale = localeFromHtml(renderedHtml) || localeFromHtml(editorHtml);
    const native = nativeLocale ? displayLocale(nativeLocale) : '';
    if (!htmlLocale) return native;
    if (!native) return displayLocale(htmlLocale);
    // Тот же язык — берём точную вкладку (lang="ar" во вкладке ar_KW).
    if (localeLanguage(htmlLocale) === localeLanguage(native)) return native;
    // Шаблон часто оставляет lang="en" во всех локалях: так вкладка ar_KW
    // показывалась в RetKit как EN. Английский lang вкладку не перебивает.
    if (localeLanguage(htmlLocale) === 'EN') return native;
    // Выбрана конкретная (не английская) вкладка — она и есть правда. lang в
    // HTML бывает чужим: письмо скопировали из французской локали в испанскую.
    // Раньше RetKit тогда считал себя во французской, и клик по fr_FR не
    // делал ничего («уже открыта») — человек оставался на испанской.
    if (localeLanguage(native) !== 'EN') return native;
    // Вкладка Default/EN могла отстать после перерисовки — верим HTML.
    return displayLocale(htmlLocale);
  }

  /** Двухбуквенный язык → точная вкладка, если вкладка этого языка одна. */
  function matchLocaleToTabs(locale, tabLocales) {
    const key = displayLocale(locale);
    if (!key || key.includes('_')) return key;
    const tabs = (tabLocales || []).map(displayLocale);
    if (tabs.includes(key)) return key;
    const same = tabs.filter((tab) => tab !== 'EN' && localeLanguage(tab) === key);
    return same.length === 1 ? same[0] : key;
  }

  function stripHtmlText(value) {
    return String(value || '')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;|&#160;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseTagName(token) {
    const match = String(token || '').match(/^<\/?\s*([a-zA-Z][\w:-]*)/);
    return match ? match[1].toLowerCase() : '';
  }

  function scanElementRanges(source) {
    const input = String(source || '');
    const stack = [];
    const ranges = [];
    const tokenRe = /<!--[\s\S]*?-->|<\/?\s*[a-zA-Z][\w:-]*\b[^>]*>/g;
    let match;

    while ((match = tokenRe.exec(input))) {
      const token = match[0];
      if (token.startsWith('<!--')) continue;
      const tag = parseTagName(token);
      if (!tag) continue;
      const closing = /^<\//.test(token);
      const selfClosing = /\/\s*>$/.test(token) || VOID_TAGS.has(tag);

      if (!closing) {
        const node = {
          tag,
          openStart: match.index,
          openEnd: match.index + token.length,
          closeStart: match.index + token.length,
          closeEnd: match.index + token.length,
          parent: stack.length ? stack[stack.length - 1] : null,
        };
        ranges.push(node);
        if (!selfClosing) stack.push(node);
        continue;
      }

      let index = stack.length - 1;
      while (index >= 0 && stack[index].tag !== tag) index -= 1;
      if (index < 0) continue;
      const node = stack[index];
      node.closeStart = match.index;
      node.closeEnd = match.index + token.length;
      stack.length = index;
    }

    return ranges;
  }

  function isTextLikeSubjectFieldMeta(meta = {}) {
    const tagName = String(meta.tagName || '').toUpperCase();
    const placeholder = String(meta.placeholder || '');
    const contentEditable = String(meta.contentEditable ?? '').toLowerCase();
    if (tagName === 'TEXTAREA') return true;
    if (tagName === 'DIV' && contentEditable === 'true' && /subject/i.test(placeholder)) return true;
    if (tagName !== 'INPUT') return false;
    const type = String(meta.type || 'text').toLowerCase();
    return ['', 'text', 'search', 'email', 'url', 'tel'].includes(type);
  }

  function isTextLikeSubjectFieldElement(element) {
    if (!element) return false;
    return isTextLikeSubjectFieldMeta({
      tagName: element.tagName,
      type: element.getAttribute?.('type') || element.type || '',
      placeholder: element.getAttribute?.('placeholder') || '',
      contentEditable: element.getAttribute?.('contenteditable') || element.contentEditable || '',
    });
  }

  function isMdsDropdownMeta(meta = {}) {
    return /(?:^|\s)mds-dropdown(?:\s|$)/.test(String(meta.className || ''));
  }

  function isMdsPopupOptionMeta(meta = {}, wantedLabel = '') {
    const className = String(meta.className || '');
    const text = String(meta.text || '').replace(/\s+/g, ' ').trim();
    const wanted = String(wantedLabel || '').replace(/\s+/g, ' ').trim();
    return /(?:^|\s)mds-dropdown__popup__list__item(?:\s|$)/.test(className) && text === wanted;
  }

  function rtlToggleDecision(beforeHtml, afterHtml, currentHtml) {
    const equivalent = (left, right) => {
      try {
        const compare = root.__RetKitMoEngageCore?.htmlEquivalentForSync;
        if (typeof compare === 'function') return Boolean(compare(left, right));
      } catch {}
      return String(left ?? '') === String(right ?? '');
    };
    return equivalent(afterHtml, currentHtml) && !equivalent(beforeHtml, afterHtml)
      ? 'revert'
      : 'apply';
  }

  function ensureRtlOpeningTag(openingTag) {
    const original = String(openingTag || '');
    if (!/^<\s*[a-zA-Z]/.test(original)) return { value: original, changed: false };
    let value = original;

    if (/\bdir\s*=\s*(["'])[^"']*\1/i.test(value)) {
      value = value.replace(/\bdir\s*=\s*(["'])[^"']*\1/i, 'dir="rtl"');
    } else {
      value = value.replace(/^(<\s*[a-zA-Z][\w:-]*)/, '$1 dir="rtl"');
    }

    value = value.replace(/\balign\s*=\s*(["'])\s*left\s*\1/gi, 'align="right"');

    const styleMatch = value.match(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i);
    if (styleMatch) {
      const nextStyle = styleMatch[2].replace(/text-align\s*:\s*left\b/gi, 'text-align: right');
      if (nextStyle !== styleMatch[2]) {
        const replacement = `style=${styleMatch[1]}${nextStyle}${styleMatch[1]}`;
        value = value.slice(0, styleMatch.index) + replacement + value.slice(styleMatch.index + styleMatch[0].length);
      }
    }

    return { value, changed: value !== original };
  }

  function nearestAncestor(node, tagName) {
    let cursor = node?.parent || null;
    const wanted = String(tagName || '').toLowerCase();
    while (cursor) {
      if (cursor.tag === wanted) return cursor;
      cursor = cursor.parent;
    }
    return null;
  }

  function transformRtlHtml(source, options = {}) {
    const input = String(source || '');
    const allParagraphs = options?.allParagraphs === true;
    const ranges = scanElementRanges(input);
    const paragraphTargets = [];
    const cellTargets = new Set();

    for (const node of ranges) {
      if (node.tag !== 'p' || node.closeStart <= node.openEnd) continue;
      const text = stripHtmlText(input.slice(node.openEnd, node.closeStart));
      if (!text) continue;
      if (!allParagraphs && !ARABIC_RE.test(text)) continue;
      paragraphTargets.push(node);
      const cell = nearestAncestor(node, 'td');
      if (cell) cellTargets.add(cell);
    }

    const replacementsByStart = new Map();
    let paragraphCount = 0;
    let cellCount = 0;
    let alignCount = 0;

    const queueOpeningTag = (node, counter) => {
      const opening = input.slice(node.openStart, node.openEnd);
      const result = ensureRtlOpeningTag(opening);
      if (!result.changed) return;
      if (replacementsByStart.has(node.openStart)) return;
      replacementsByStart.set(node.openStart, { start: node.openStart, end: node.openEnd, value: result.value });
      counter();
    };

    for (const node of paragraphTargets) queueOpeningTag(node, () => { paragraphCount += 1; });
    for (const node of cellTargets) queueOpeningTag(node, () => { cellCount += 1; });

    // Email templates often position CTA/button tables with legacy align="left".
    // Flip only explicit left alignment, without rewriting unrelated containers.
    for (const node of ranges) {
      const opening = input.slice(node.openStart, node.openEnd);
      if (!/\balign\s*=\s*(["'])\s*left\s*\1/i.test(opening)) continue;
      if (replacementsByStart.has(node.openStart)) continue;
      queueOpeningTag(node, () => { alignCount += 1; });
    }

    const replacements = [...replacementsByStart.values()].sort((a, b) => b.start - a.start);
    let html = input;
    for (const replacement of replacements) {
      html = html.slice(0, replacement.start) + replacement.value + html.slice(replacement.end);
    }

    return {
      html,
      paragraphCount,
      cellCount,
      alignCount,
      totalCount: paragraphCount + cellCount + alignCount,
    };
  }

  function normaliseTestPreferences(value) {
    const input = value || {};
    const locales = [];
    const seen = new Set();
    for (const item of Array.isArray(input.locales) ? input.locales : []) {
      const locale = displayLocale(item);
      if (!locale || !isKnownLocale(item) || seen.has(locale)) continue;
      seen.add(locale);
      locales.push(locale);
    }
    const sendViaOptions = new Set([
      'Custom Segment',
      'Email ID (Registered users)',
      'Email ID (Non-registered users)',
      'Unique ID',
      'Mobile Number',
    ]);
    const sendVia = sendViaOptions.has(String(input.sendVia || '').trim())
      ? String(input.sendVia).trim()
      : 'Email ID (Non-registered users)';
    return {
      email: String(input.email || '').trim(),
      locales,
      personalise: input.personalise !== false,
      sendVia,
    };
  }

  function shouldAllowRtlFix(activeLocale, html) {
    if (isArabicLocale(activeLocale)) return true;
    if (isArabicLocale(localeFromHtml(html))) return true;
    return ARABIC_RE.test(stripHtmlText(html));
  }

  function labeledControlGeometryScore(labelRect, controlRect) {
    if (!labelRect || !controlRect) return Infinity;
    const vertical = Math.max(0, controlRect.top - labelRect.bottom);
    const reverse = Math.max(0, labelRect.top - controlRect.bottom);
    const leftDelta = Math.abs(controlRect.left - labelRect.left);
    const labelCenter = (labelRect.left + labelRect.right) / 2;
    const controlCenter = (controlRect.left + controlRect.right) / 2;
    const centerDelta = Math.abs(controlCenter - labelCenter);
    return vertical * 4 + reverse * 14 + leftDelta * 1.2 + centerDelta * 0.05;
  }

  function createNativeActivationEvent(type) {
    const init = { bubbles: true, cancelable: true, view: root };
    try {
      const Ctor = type.startsWith('pointer') ? root.PointerEvent : root.MouseEvent;
      if (Ctor) return new Ctor(type, init);
    } catch {}
    try {
      if (root.MouseEvent) return new root.MouseEvent(type, init);
    } catch {}
    try {
      if (root.Event) return new root.Event(type, { bubbles: true, cancelable: true });
    } catch {}
    return { type };
  }

  function activateNativeControl(element, eventFactory = createNativeActivationEvent) {
    if (!element) return false;
    try { element.focus?.({ preventScroll: true }); } catch { try { element.focus?.(); } catch {} }
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      try { element.dispatchEvent?.(eventFactory(type)); } catch {}
    }
    try { element.click?.(); } catch {
      try { element.dispatchEvent?.(eventFactory('click')); } catch {}
    }
    return true;
  }

  function reactPropsOf(element) {
    if (!element) return null;
    const directKey = Object.keys(element).find((key) => key.startsWith('__reactProps$'));
    if (directKey && element[directKey]) return element[directKey];
    const fiberKey = Object.keys(element).find((key) => key.startsWith('__reactFiber$'));
    return fiberKey ? (element[fiberKey]?.memoizedProps || null) : null;
  }

  function invokeReactHandler(element, handlerName, target = element) {
    const handler = reactPropsOf(element)?.[handlerName];
    if (typeof handler !== 'function') return false;

    const eventType = handlerName === 'onMouseDown' ? 'mousedown' : 'click';
    const eventTarget = target || element;
    const rect = eventTarget?.getBoundingClientRect?.();
    const clientX = rect ? rect.left + rect.width / 2 : 100;
    const clientY = rect ? rect.top + rect.height / 2 : 100;
    const buttons = handlerName === 'onMouseDown' ? 1 : 0;

    // Live MoEngage MDS reads mouse metadata from nativeEvent, not only from
    // React's synthetic wrapper. A synthetic event with an empty nativeEvent
    // reports success but does not open the dropdown.
    let nativeEvent = null;
    try {
      const Ctor = root.MouseEvent || MouseEvent;
      nativeEvent = new Ctor(eventType, {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons,
        clientX,
        clientY,
        view: root,
      });
    } catch {
      try { nativeEvent = createNativeActivationEvent(eventType); } catch {}
    }

    const synthetic = {
      type: eventType,
      button: 0,
      buttons,
      clientX,
      clientY,
      target: eventTarget,
      currentTarget: element,
      nativeEvent,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; try { nativeEvent?.preventDefault?.(); } catch {} },
      stopPropagation() { this.propagationStopped = true; try { nativeEvent?.stopPropagation?.(); } catch {} },
      isDefaultPrevented() { return this.defaultPrevented; },
      isPropagationStopped() { return this.propagationStopped; },
      persist() {},
    };
    try {
      handler(synthetic);
      return true;
    } catch (error) {
      diagBreadcrumb('react-handler.invoke-failed', { handlerName, message: error?.message || String(error) });
      return false;
    }
  }

  function activateReactClickable(element) {
    if (!element) return false;
    const clickable = element.closest?.('[role="button"],button') || element;
    if (invokeReactHandler(clickable, 'onClick', clickable)) return true;
    if (invokeReactHandler(element, 'onClick', element)) return true;
    return activateNativeControl(clickable);
  }

  function mdsDropdownHost(control) {
    const trigger = dropdownClickable(control) || control;
    return trigger?.closest?.('.mds-dropdown') || control?.closest?.('.mds-dropdown') || null;
  }

  function activateMdsDropdown(control) {
    const trigger = dropdownClickable(control) || control;
    const host = mdsDropdownHost(control);
    if (!trigger && !host) return false;
    const target = host || trigger;
    try { target.focus?.({ preventScroll: true }); } catch { try { target.focus?.(); } catch {} }

    // Live MoEngage MDS dropdowns keep the actual toggle callback on the
    // parent .mds-dropdown React onMouseDown prop. A DOM dispatchEvent() can
    // succeed without opening the portal, so calling it first created a false
    // positive and RetKit then searched an empty/non-existent popup. Prefer the
    // verified React handler and keep DOM activation only as a fallback for
    // other MDS builds.
    if (host && invokeReactHandler(host, 'onMouseDown', trigger || host)) return true;
    if (host && invokeReactHandler(host, 'onClick', trigger || host)) return true;

    try {
      target.dispatchEvent?.(createNativeActivationEvent('mousedown'));
      return true;
    } catch {}
    return activateNativeControl(trigger || target);
  }

  function testLocaleLabelToDisplay(label) {
    const raw = String(label || '').replace(/\s+/g, ' ').trim();
    if (/^default$/i.test(raw)) return 'EN';
    return displayLocale(raw);
  }

  // У удаляемой локали MoEngage рисует иконку-лигатуру Material Icons, и текст
  // активной вкладки становится «fr_FR close». Слово иконки к коду не относится:
  // без этой чистки активная ES/FR-вкладка не узнавалась, и замена по локалям
  // падала с «MoEngage did not render ES_ES after the locale click».
  const LOCALE_TAB_ICON_WORD_RE = /\s+(?:close|clear|cancel|delete|delete_outline|remove|remove_circle|edit|more_vert|more_horiz|arrow_drop_down|arrow_drop_up|expand_more|expand_less|check|done|error|warning|info)$/i;
  // Значки на вкладке локали: MoEngage рисует «×» у активной вкладки («es_ES ×»), иногда иконку-слово без пробела («es_ESclose»).
  const LOCALE_TAB_GLYPH_RE = /[\s\u00a0]*[×✕✖⨯✗✘]+$/;
  const LOCALE_TAB_GLUED_ICON_RE = /^([a-z]{2,3}(?:[-_][a-z]{2,4})?|default)(?:close|clear|cancel|delete|delete_outline|remove|remove_circle|edit|more_vert|more_horiz|arrow_drop_down|arrow_drop_up|expand_more|expand_less|check|done|error|warning|info)$/i;
  function stripLocaleTabIconWords(value) {
    let text = String(value || '').replace(/\s+/g, ' ').trim();
    for (let guard = 0; guard < 4; guard += 1) {
      let next = text.replace(LOCALE_TAB_GLYPH_RE, '').replace(LOCALE_TAB_ICON_WORD_RE, '').trim();
      const glued = next.match(LOCALE_TAB_GLUED_ICON_RE);
      if (glued) next = glued[1];
      if (next === text) break;
      text = next;
    }
    return text;
  }

  function localeCodeFromLabel(value) {
    const raw = stripLocaleTabIconWords(value);
    if (!raw) return '';
    if (/^(?:add|new|all)$/i.test(raw)) return '';
    if (/^default$/i.test(raw)) return 'EN';
    if (!/^[a-z]{2,3}(?:[-_][a-z]{2,4})?$/i.test(raw)) return '';
    return displayLocale(normaliseLocale(raw));
  }

  function normaliseAddableLocaleLabels(labels, existingLocales = []) {
    const existing = new Set((existingLocales || []).map(localeCodeFromLabel).filter(Boolean));
    const seen = new Set();
    const result = [];
    for (const label of labels || []) {
      const locale = localeCodeFromLabel(label);
      if (!locale || existing.has(locale) || seen.has(locale)) continue;
      seen.add(locale);
      result.push(locale);
    }
    return result.sort((a, b) => a.localeCompare(b, 'en'));
  }

  function addLocaleTriggerLabelMatches(value) {
    const text = String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
    return /^(?:\+\s*)?locale$/.test(text) || /^(?:add|new)\s+locale$/.test(text);
  }

  function canRemoveLocale(value) {
    const locale = normaliseLocale(value);
    return Boolean(locale && locale !== 'EN' && locale !== 'DEFAULT');
  }

  function localeAddSelectionPlan(existingLocales, availableLocales, requestedLocales) {
    const existing = new Set((existingLocales || []).map(localeCodeFromLabel).filter(Boolean));
    const available = new Set((availableLocales || []).map(localeCodeFromLabel).filter(Boolean));
    const selected = [];
    const alreadyPresent = [];
    const missing = [];
    const seen = new Set();
    for (const raw of requestedLocales || []) {
      const locale = localeCodeFromLabel(raw);
      if (!locale || seen.has(locale)) continue;
      seen.add(locale);
      if (existing.has(locale)) alreadyPresent.push(locale);
      else if (available.has(locale)) selected.push(locale);
      else missing.push(locale);
    }
    return { selected, alreadyPresent, missing };
  }

  function localeAddActivationTarget(item = {}) {
    const row = item?.row || null;
    const control = item?.control || null;
    const rowTag = String(row?.tagName || '').toUpperCase();
    const rowRole = String(row?.getAttribute?.('role') || '').toLowerCase();
    if (row && (rowTag === 'LABEL' || rowRole === 'option' || rowRole === 'menuitem' || rowRole === 'checkbox')) return row;
    return row || control || null;
  }

  function resolveTestLocaleSelectionPlan(requestedLocales, popupLabels) {
    const requested = filterKnownLocales(requestedLocales || []);
    const labelByLocale = new Map();
    for (const rawLabel of popupLabels || []) {
      const label = String(rawLabel || '').replace(/\s+/g, ' ').trim();
      const locale = testLocaleLabelToDisplay(label);
      if (!locale || labelByLocale.has(locale)) continue;
      labelByLocale.set(locale, label);
    }
    const labels = [];
    const missing = [];
    for (const locale of requested) {
      let label = labelByLocale.get(locale);
      // Сохранённый выбор из старых двухбуквенных времён («AR»), а в окне
      // теста теперь «ar_KW»: берём единственную локаль этого языка.
      if (!label && !locale.includes('_')) {
        const sameLanguage = [...labelByLocale.keys()].filter((key) => key !== 'EN' && localeLanguage(key) === locale);
        if (sameLanguage.length === 1) label = labelByLocale.get(sameLanguage[0]);
      }
      if (!label) missing.push(locale);
      else labels.push(label);
    }
    const available = [...labelByLocale.keys()];
    const useSelectAll = requested.length > 1 && missing.length === 0 && available.length > 0 && requested.length === available.length
      && requested.every((locale) => labelByLocale.has(locale));
    return { requested, labels, missing, available, useSelectAll };
  }

  const core = {
    normaliseLocale,
    localeLanguage,
    isKnownLocale,
    localeUiLabel,
    nativeLocaleLabels,
    localeFromHtml,
    isArabicLocale,
    displayLocale,
    localeAliases,
    filterKnownLocales,
    sortLocalesForUi,
    resolveActiveLocale,
    matchLocaleToTabs,
    transformRtlHtml,
    normaliseTestPreferences,
    shouldAllowRtlFix,
    scanElementRanges,
    ensureRtlOpeningTag,
    isTextLikeSubjectFieldMeta,
    isMdsDropdownMeta,
    isMdsPopupOptionMeta,
    rtlToggleDecision,
    testLocaleLabelToDisplay,
    localeCodeFromLabel,
    normaliseAddableLocaleLabels,
    addLocaleTriggerLabelMatches,
    canRemoveLocale,
    localeAddSelectionPlan,
    localeAddActivationTarget,
    resolveTestLocaleSelectionPlan,
    labeledControlGeometryScore,
    activateNativeControl,
    setTextContentIfChanged,
    buildStoredZip,
    safeBackupName,
    findTestCampaignLocaleControl,
  };
  root.__RetKitMoEngageBridgeCore = core;

  if (typeof document === 'undefined' || !root.location || root.location.hostname !== 'dashboard-02.moengage.com') return;

  const IDS = {
    workspace: 'retkit-mo-workspace',
    sourceHost: 'retkit-mo-source-host',
    status: 'retkit-mo-status',
    localeRow: 'retkit-mo-locale-row',
    localeStrip: 'retkit-mo-locale-strip',
    localeLoading: 'retkit-mo-locale-loading',
    subjectRow: 'retkit-mo-subject-row',
    subjectInput: 'retkit-mo-subject-input',
    preheaderInput: 'retkit-mo-preheader-input',
    senderChip: 'retkit-mo-sender-chip',
    senderPopover: 'retkit-mo-sender-popover',
    doctorButton: 'retkit-mo-doctor-button',
    weightChip: 'retkit-mo-weight',
    doctorPopover: 'retkit-mo-doctor-popover',
    rtlButton: 'retkit-mo-rtl-button',
    testButton: 'retkit-mo-test-button',
    inboxButton: 'retkit-mo-inbox-button',
    originalButton: 'retkit-mo-original-button',
    uccButton: 'retkit-mo-ucc-button',
    originalPopover: 'retkit-mo-original-popover',
    testPopover: 'retkit-mo-test-popover',
    addLocaleButton: 'retkit-mo-add-locale-button',
    backupLocalesButton: 'retkit-mo-backup-locales-button',
    addLocalePopover: 'retkit-mo-add-locale-popover',
    nativeLocaleAssist: 'retkit-mo-native-locale-assist',
    bridgeStyle: 'retkit-mo-v050-style',
  };

  const STORAGE = {
    testPrefs: 'retkit-mo-v050-test-prefs',
    senderPresets: 'retkit-mo-sender-presets',
  };

  let localeTimer = null;
  let subjectTimer = null;
  let preheaderTimer = null;
  const rtlToggleStates = new Map();
  let nativeLocaleBarCache = null;

  function diagBreadcrumb(type, meta = {}) {
    try { root.__RetKitDiagnostics?.breadcrumb?.(type, meta); } catch {}
  }

  function diagIncident(type, message, meta = {}) {
    try { root.__RetKitDiagnostics?.incident?.(type, message, meta); } catch {}
  }

  function zipDosTimeDate(date = new Date()) {
    const year = Math.max(1980, date.getFullYear());
    const time = ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | ((Math.floor(date.getSeconds() / 2)) & 31);
    const day = ((year - 1980) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31);
    return { time, day };
  }

  function crc32Bytes(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function concatBytes(parts) {
    const size = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) { out.set(part, offset); offset += part.length; }
    return out;
  }

  function zipHeader(size) {
    return new Uint8Array(size);
  }

  function setU16(view, offset, value) { view.setUint16(offset, value >>> 0, true); }
  function setU32(view, offset, value) { view.setUint32(offset, value >>> 0, true); }

  function buildStoredZip(entries = []) {
    const encoder = new TextEncoder();
    const locals = [];
    const centrals = [];
    let localOffset = 0;
    const stamp = zipDosTimeDate(new Date());
    for (const entry of entries) {
      const nameBytes = encoder.encode(String(entry.name || 'file'));
      const dataBytes = encoder.encode(String(entry.text ?? ''));
      const crc = crc32Bytes(dataBytes);
      const local = zipHeader(30);
      const lv = new DataView(local.buffer);
      setU32(lv, 0, 0x04034b50);
      setU16(lv, 4, 20);
      setU16(lv, 6, 0x0800);
      setU16(lv, 8, 0);
      setU16(lv, 10, stamp.time);
      setU16(lv, 12, stamp.day);
      setU32(lv, 14, crc);
      setU32(lv, 18, dataBytes.length);
      setU32(lv, 22, dataBytes.length);
      setU16(lv, 26, nameBytes.length);
      setU16(lv, 28, 0);
      const localRecord = concatBytes([local, nameBytes, dataBytes]);
      locals.push(localRecord);

      const central = zipHeader(46);
      const cv = new DataView(central.buffer);
      setU32(cv, 0, 0x02014b50);
      setU16(cv, 4, 20);
      setU16(cv, 6, 20);
      setU16(cv, 8, 0x0800);
      setU16(cv, 10, 0);
      setU16(cv, 12, stamp.time);
      setU16(cv, 14, stamp.day);
      setU32(cv, 16, crc);
      setU32(cv, 20, dataBytes.length);
      setU32(cv, 24, dataBytes.length);
      setU16(cv, 28, nameBytes.length);
      setU16(cv, 30, 0);
      setU16(cv, 32, 0);
      setU16(cv, 34, 0);
      setU16(cv, 36, 0);
      setU32(cv, 38, 0);
      setU32(cv, 42, localOffset);
      centrals.push(concatBytes([central, nameBytes]));
      localOffset += localRecord.length;
    }
    const localBytes = concatBytes(locals);
    const centralBytes = concatBytes(centrals);
    const end = zipHeader(22);
    const ev = new DataView(end.buffer);
    setU32(ev, 0, 0x06054b50);
    setU16(ev, 4, 0);
    setU16(ev, 6, 0);
    setU16(ev, 8, entries.length);
    setU16(ev, 10, entries.length);
    setU32(ev, 12, centralBytes.length);
    setU32(ev, 16, localBytes.length);
    setU16(ev, 20, 0);
    return concatBytes([localBytes, centralBytes, end]);
  }

  function safeBackupName(value) {
    const cleaned = String(value || '').trim().replace(/[\\/:*?\"<>|]+/g, '-').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
    return cleaned || 'retkit-locale-backup';
  }

  function backupDownloadIcon() {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11"></path><path d="m8 10 4 4 4-4"></path><path d="M5 18v2h14v-2"></path></svg>';
  }

  function knownLocaleBackupFallback() {
    const strip = document.getElementById(IDS.localeStrip);
    const values = String(strip?.dataset?.locales || '')
      .split(',')
      .map((item) => displayLocale(item))
      .filter(Boolean);
    return [...new Set(values)];
  }

  async function downloadLocaleBackup() {
    const button = document.getElementById(IDS.backupLocalesButton);
    if (button?.disabled) return;
    if (button) button.disabled = true;

    let locales = [];
    let origin = '';
    let saveHandle = null;
    let folder = '';
    let filename = '';
    diagBreadcrumb('locale.backup.start', {});

    try {
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const suggested = `retkit-backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;

      // Chrome requires the native save picker to be opened while the original
      // user click is still active. Reserve the destination before any locale
      // switching/await-heavy backup work begins.
      if (typeof root.showSaveFilePicker === 'function') {
        try {
          saveHandle = await root.showSaveFilePicker({
            suggestedName: `${suggested}.zip`,
            types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }],
          });
        } catch (error) {
          if (error?.name === 'AbortError') {
            workspaceStatus('Backup cancelled', 'neutral');
            diagBreadcrumb('locale.backup.cancelled', {});
            return;
          }
          throw error;
        }
        filename = String(saveHandle?.name || `${suggested}.zip`);
        folder = safeBackupName(filename.replace(/\.zip$/i, ''));
      } else {
        const entered = typeof root.prompt === 'function' ? root.prompt('Backup name', suggested) : suggested;
        if (entered == null) return;
        folder = safeBackupName(entered);
        filename = `${folder}.zip`;
      }

      try {
        await discoverNativeLocalesDeep();
        locales = discoverNativeLocales();
      } catch (error) {
        diagBreadcrumb('locale.backup.discovery-fallback', { reason: error?.message || String(error) });
      }
      if (!locales.length) locales = knownLocaleBackupFallback();
      if (!locales.length) throw new Error('No MoEngage locales found to back up');

      origin = getNativeSelectedLocale() || getNativeEditorLocale() || getActiveLocale();
      const entries = [];
      workspaceStatus(`Backing up ${locales.length} locale(s)…`, 'neutral');
      for (let index = 0; index < locales.length; index += 1) {
        const locale = displayLocale(locales[index]);
        workspaceStatus(`Backup ${index + 1}/${locales.length} · ${locale}`, 'neutral');
        const html = String(await readNativeLocaleHtmlFast(locale) || '');
        entries.push({ name: `${folder}/${locale}/index.html`, text: html });
      }
      if (origin) await switchNativeLocale(origin, { rebind: false, preferNative: true, timeoutMs: 2400 });

      const bytes = buildStoredZip(entries);
      const blob = new Blob([bytes], { type: 'application/zip' });
      if (saveHandle?.createWritable) {
        const writable = await saveHandle.createWritable();
        await writable.write(blob);
        await writable.close();
      } else {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename || `${folder}.zip`;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
      }
      workspaceStatus(`Downloaded backup · ${locales.length} locale(s)`, 'ok');
      diagBreadcrumb('locale.backup.downloaded', { localeCount: locales.length, filename: filename || `${folder}.zip` });
    } catch (error) {
      try { if (origin) await switchNativeLocale(origin, { rebind: false, preferNative: true, timeoutMs: 2400 }); } catch {}
      diagIncident('locale_backup_failed', error?.message || String(error), { localeCount: locales.length });
      workspaceStatus(`Backup failed: ${error?.message || error}`, 'error');
    } finally {
      if (button?.isConnected) button.disabled = false;
    }
  }

  function workspaceStatus(message, tone = 'neutral') {
    const el = document.getElementById(IDS.status);
    if (!el) return;
    el.textContent = message;
    el.dataset.tone = tone;
  }

  function isVisible(element) {
    if (!element || !element.isConnected) return false;
    const style = root.getComputedStyle?.(element);
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    const rect = element.getBoundingClientRect?.();
    return !rect || rect.width > 0 || rect.height > 0;
  }

  function textOf(element) {
    return String(element?.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function setTextContentIfChanged(element, value) {
    if (!element) return false;
    const next = String(value ?? '');
    if (element.textContent === next) return false;
    element.textContent = next;
    return true;
  }

  function exactLocaleFromText(value) {
    const raw = stripLocaleTabIconWords(value);
    if (/^default$/i.test(raw)) return 'DEFAULT';
    if (/^[a-z]{2,3}(?:[-_][a-z]{2,4})?$/i.test(raw)) return normaliseLocale(raw);
    return '';
  }

  function localeCodeFromOptionElement(element) {
    if (!element) return '';
    return localeCodeFromLabel(textOf(element)) || localeCodeFromLabel(element.getAttribute?.('value'));
  }

  function injectBridgeStyle() {
    if (document.getElementById(IDS.bridgeStyle)) return;
    const style = document.createElement('style');
    style.id = IDS.bridgeStyle;
    style.textContent = `
      .rk-v050-popover { position:fixed; top:58px; right:12px; z-index:2147483647; width:min(430px,calc(100vw - 24px));
        max-height:72vh; overflow:auto; padding:10px; color:#dce6f4; background:#111823; border:1px solid #334155;
        border-radius:10px; box-shadow:0 18px 50px rgba(0,0,0,.42); font-family:Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
      .rk-v050-head { display:flex; align-items:center; gap:8px; margin-bottom:9px; padding-bottom:8px; border-bottom:1px solid #263140; }
      .rk-v050-head strong { flex:1; }
      .rk-v050-grid { display:grid; gap:8px; }
      .rk-v050-input, .rk-v050-select { width:100%; min-height:34px; border:1px solid #334155; border-radius:8px; padding:6px 8px;
        background:#0b111a; color:#e9eef7; outline:none; }
      .rk-v050-row { display:flex; align-items:center; gap:8px; }
      .rk-v050-hint { color:#8293a8; font-size:11px; line-height:1.35; }
      #${IDS.nativeLocaleAssist} { position:fixed; top:12px; left:50%; transform:translateX(-50%); z-index:2147483647; display:flex; align-items:center; gap:10px;
        max-width:min(720px,calc(100vw - 24px)); padding:9px 11px; border:1px solid #3b4d66; border-radius:10px; background:#111b28; color:#dce6f4;
        box-shadow:0 12px 34px rgba(0,0,0,.35); font:600 12px/1.35 Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
      #${IDS.nativeLocaleAssist} span { min-width:0; }
      #${IDS.nativeLocaleAssist} button { flex:0 0 auto; border:1px solid #4c75e7; background:#315be9; color:#fff; border-radius:7px; padding:6px 9px; cursor:pointer; font:700 11px/1 inherit; }
      #${IDS.localeRow} { min-height:40px; flex:0 0 40px; display:flex; align-items:center; gap:10px; padding:0 12px; background:#0f1620; border-bottom:1px solid #263140; }
      #${IDS.subjectRow} { min-height:44px; flex:0 0 44px; display:flex; align-items:center; gap:10px; padding:0 12px; background:#0d141e; border-bottom:1px solid #263140; }
      #${IDS.subjectInput} { flex:1 1 auto; min-width:120px; height:30px; border:1px solid #334155; border-radius:7px; padding:5px 9px; background:#0b111a; color:#e9eef7; outline:none; font:500 12px/1.2 Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
      #${IDS.subjectInput}:focus { border-color:#4f7cff; box-shadow:0 0 0 2px rgba(79,124,255,.16); }
      #${IDS.subjectInput} { flex:1.4 1 0; }
      #${IDS.preheaderInput} { flex:1 1 0; min-width:120px; height:30px; border:1px solid #334155; border-radius:7px; padding:5px 9px; background:#0b111a; color:#c9d4e3; outline:none; font:500 12px/1.2 Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
      #${IDS.preheaderInput}:focus { border-color:#4f7cff; box-shadow:0 0 0 2px rgba(79,124,255,.16); }
      #${IDS.senderChip} { flex:0 1 auto; max-width:260px; height:30px; display:inline-flex; align-items:center; gap:6px; border:1px solid #334155; border-radius:15px; padding:0 11px 0 9px; background:#121b28; color:#dce6f4; cursor:pointer; font:600 12px/1 Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      #${IDS.senderChip}:hover { border-color:#4f7cff; }
      #${IDS.senderChip} .rk-sender-mail { color:#7d8ea5; font-weight:500; overflow:hidden; text-overflow:ellipsis; }
      #${IDS.senderChip}[data-state="empty"] { border-color:#b7791f; color:#f6c76b; background:#2a2112; }
      .rk-sender-field { display:grid; gap:4px; min-width:0; }
      .rk-sender-two { display:grid; grid-template-columns:1fr 1.4fr; gap:8px; }
      #${IDS.weightChip} { margin-left:6px; padding:2px 8px; border-radius:10px; border:1px solid #334155; background:#111a26; color:#9fb0c6; font-size:11px; font-weight:600; white-space:nowrap; cursor:default; }
      #${IDS.weightChip}[data-level="ok"] { color:#7ee2a8; border-color:rgba(85,207,145,.35); }
      #${IDS.weightChip}[data-level="warn"] { color:#f0c46a; border-color:rgba(229,184,88,.45); }
      #${IDS.weightChip}[data-level="clip"] { color:#ff8b8b; border-color:rgba(237,111,120,.55); background:rgba(237,111,120,.10); }
      #${IDS.doctorButton} { display:inline-flex; align-items:center; justify-content:center; gap:5px; padding-left:9px; padding-right:9px; }
      #${IDS.doctorButton}.rk-doc-joined { border-top-right-radius:0; border-bottom-right-radius:0; margin-right:0; }
      #${IDS.doctorButton}.rk-doc-joined + #retkit-diagnostics-button { border-top-left-radius:0; border-bottom-left-radius:0; border-left-color:transparent; margin-left:-1px; }
      #${IDS.doctorButton} .rk-doc-label { font-size:11px; letter-spacing:.02em; }
      #${IDS.doctorButton} .rk-doc-dot { width:8px; height:8px; border-radius:50%; background:#5b6b80; }
      #${IDS.doctorButton}[data-state="pass"] .rk-doc-dot { background:#55cf91; }
      #${IDS.doctorButton}[data-state="unknown"] .rk-doc-dot { background:#e5b858; }
      #${IDS.doctorButton}[data-state="fail"] .rk-doc-dot { background:#ed6f78; box-shadow:0 0 0 3px rgba(237,111,120,.18); }
      #${IDS.doctorPopover} { width:min(520px,calc(100vw - 24px)); }
      .rk-doc-summary { display:flex; gap:10px; font-size:12px; color:#9fb0c6; margin-bottom:8px; }
      .rk-doc-summary b { color:#dce6f4; }
      .rk-doc-list { display:grid; gap:2px; }
      .rk-doc-row { display:grid; grid-template-columns:74px 1fr; gap:10px; padding:7px 8px; border-radius:8px; font-size:12px; line-height:1.35; }
      .rk-doc-row:nth-child(odd) { background:#0d141e; }
      .rk-doc-badge { align-self:start; text-align:center; font:700 10px/1 Inter,ui-sans-serif,sans-serif; letter-spacing:.04em; padding:4px 0; border-radius:6px; }
      .rk-doc-badge[data-s="PASS"] { color:#7ee2a8; background:rgba(85,207,145,.12); }
      .rk-doc-badge[data-s="FAIL"] { color:#ff8b8b; background:rgba(237,111,120,.14); }
      .rk-doc-badge[data-s="UNKNOWN"] { color:#f0c46a; background:rgba(229,184,88,.12); }
      .rk-doc-name { color:#e9eef7; font-weight:600; }
      .rk-doc-detail { color:#8293a8; }
      .rk-doc-hint { color:#c9d4e3; margin-top:2px; }
      #${IDS.senderPopover} select.rk-v050-select { -webkit-appearance:none; appearance:none; width:100%; min-height:34px; padding:6px 28px 6px 9px; border:1px solid #334155; border-radius:8px; color:#e9eef7; font:500 12px/1.2 Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; cursor:pointer;
        background:#0b111a url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%238293a8' stroke-width='1.5'/%3E%3C/svg%3E") no-repeat right 10px center; text-overflow:ellipsis; }
      #${IDS.senderPopover} select.rk-v050-select:hover { border-color:#4f7cff; }
      #${IDS.senderPopover} select.rk-v050-select:focus { outline:none; border-color:#4f7cff; box-shadow:0 0 0 2px rgba(79,124,255,.16); }
      #${IDS.senderPopover} select.rk-v050-select:disabled { opacity:.55; cursor:default; }
      #${IDS.senderPopover} select.rk-v050-select option { background:#111823; color:#e9eef7; }
      #${IDS.senderPopover} .rk-v050-row span { font-size:12px; }
      #${IDS.senderPopover} input[type="checkbox"] { accent-color:#4f7cff; }
      .rk-sender-static { min-height:34px; display:flex; align-items:center; padding:0 9px; border:1px dashed #334155; border-radius:8px; color:#9fb0c6; font-size:12px; }
      .rk-sender-presets { display:flex; flex-wrap:wrap; gap:6px; }
      .rk-sender-preset { display:inline-flex; align-items:center; gap:4px; border:1px solid #334155; border-radius:14px; background:#172130; color:#dce6f4; padding:4px 6px 4px 10px; font-size:12px; cursor:pointer; }
      .rk-sender-preset:hover { border-color:#4f7cff; }
      .rk-sender-preset[data-active="true"] { border-color:#4f7cff; background:#1c2b47; }
      .rk-sender-preset b { font-weight:600; }
      .rk-sender-preset button { border:0; background:transparent; color:#6d7f96; cursor:pointer; padding:0 2px; font-size:13px; line-height:1; }
      .rk-sender-preset button:hover { color:#ff8b8b; }
      .rk-sender-actions { display:flex; gap:8px; justify-content:flex-end; padding-top:4px; border-top:1px solid #263140; margin-top:2px; }
      .rk-sender-results { display:grid; gap:3px; font-size:12px; max-height:180px; overflow:auto; }
      .rk-sender-results div { display:flex; gap:8px; }
      .rk-sender-results .ok { color:#7ee2a8; }
      .rk-sender-results .err { color:#ff8b8b; }
      .rk-sender-results .same { color:#7d8ea5; }
      #${IDS.localeLoading} { position:absolute; inset:52px 0 0; z-index:30; display:grid; place-items:center; background:rgba(13,17,24,.94); color:#dce6f4; font:700 14px/1.3 Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; backdrop-filter:blur(1px); }
      .rk-v054-test-locales { display:flex; flex-wrap:wrap; gap:6px; padding:2px 0; }
      .rk-v054-test-locale { display:inline-flex; align-items:center; gap:5px; border:1px solid #334155; border-radius:7px; padding:5px 7px; background:#0b111a; color:#dce6f4; font-size:11px; cursor:pointer; }
      .rk-v054-test-actions { display:flex; gap:6px; flex-wrap:wrap; }
      .rk-v053-locale-label { color:#71839a; font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:.04em; }
      #${IDS.localeStrip} { display:flex; align-items:stretch; gap:2px; min-width:0; overflow-x:auto; overflow-y:hidden; scrollbar-width:thin; flex:1 1 auto; }
      #${IDS.localeStrip}::-webkit-scrollbar { height:4px; }
      #${IDS.localeStrip}::-webkit-scrollbar-thumb { background:#334155; border-radius:8px; }
      #${IDS.addLocaleButton} { flex:0 0 auto; border:1px solid #334155; border-radius:7px; background:#111b28; color:#a9b9cd; padding:6px 9px; cursor:pointer; font:600 11px/1 Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,\"Segoe UI\",sans-serif; }
      #${IDS.addLocaleButton}:hover { color:#fff; border-color:#4f7cff; }
      #${IDS.backupLocalesButton} { flex:0 0 auto; min-width:92px; height:30px; display:inline-flex; align-items:center; justify-content:center; gap:5px;
        padding:0; border:1px solid #334155; border-radius:7px; background:#111b28; color:#a9b9cd; cursor:pointer; appearance:none; -webkit-appearance:none; }
      #${IDS.backupLocalesButton}:hover { color:#fff; border-color:#4f7cff; background:#162131; }
      #${IDS.backupLocalesButton}:disabled { opacity:.5; cursor:default; }
      #${IDS.backupLocalesButton} span { font:600 11px/1 Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,\"Segoe UI\",sans-serif; }\n      #${IDS.backupLocalesButton} svg { width:15px; height:15px; display:block; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }
      .rk-v060-locale-list { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:6px; }
      .rk-v060-locale-choice { display:flex; align-items:center; gap:6px; min-height:30px; padding:5px 7px; border:1px solid #334155; border-radius:7px; background:#0b111a; color:#dce6f4; font-size:11px; }
      .rk-v061-locale-wrap { display:inline-flex; align-items:center; flex:0 0 auto; border-radius:7px; }
      .rk-v061-locale-wrap:hover { background:#162131; }
      .rk-v061-locale-remove { border:0; background:transparent; color:#657890; width:20px; height:26px; padding:0; cursor:pointer; font:700 14px/1 inherit; border-radius:5px; }
      .rk-v061-locale-remove:hover { color:#ff858c; background:rgba(255,133,140,.08); }
      .rk-v052-locale-tab { position:relative; flex:0 0 auto; border:0; background:transparent; color:#91a0b5; padding:8px 9px 7px; cursor:pointer; font:600 12px/1.1 Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
      .rk-v052-locale-tab:hover { color:#dce6f4; }
      .rk-v052-locale-tab.rk-active { color:#fff; }
      .rk-v052-locale-tab.rk-active::after { content:""; position:absolute; left:7px; right:7px; bottom:1px; height:2px; border-radius:2px; background:#4f7cff; }
      .rk-v050-primary { border:1px solid #4c75e7; background:#315be9; color:white; border-radius:8px; padding:8px 11px; cursor:pointer; font-weight:700; }
      .rk-v050-secondary { border:1px solid #334155; background:#172130; color:#dce6f4; border-radius:8px; padding:7px 10px; cursor:pointer; }
      #${IDS.rtlButton}.rk-active { background:#284fbe; border-color:#4c75e7; color:#fff; }
    `;
    document.head.appendChild(style);
  }

  function getOverlayEditor() {
    return document.querySelector(`#${IDS.sourceHost} .CodeMirror`)?.CodeMirror || null;
  }

  function getNativeEditorOutsideWorkspace() {
    const workspace = document.getElementById(IDS.workspace);
    const node = [...document.querySelectorAll('.CodeMirror')].find((candidate) => !workspace?.contains(candidate) && candidate?.CodeMirror);
    return node?.CodeMirror || null;
  }

  function getNativeEditorLocale() {
    return displayLocale(localeFromHtml(getNativeEditorOutsideWorkspace()?.getValue?.() || ''));
  }

  async function waitForNativeLocaleActivation(locale, timeoutMs = 2600) {
    const wanted = displayLocale(locale);
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const nativeSelected = getNativeSelectedLocale();
      const nativeEditorLocale = getNativeEditorLocale();
      const rendered = displayLocale(localeFromHtml(getRenderedHtml()));
      if (nativeSelected === wanted || nativeEditorLocale === wanted || rendered === wanted) return true;
      await wait(80);
    }
    return false;
  }

  function getRenderedHtml() {
    return document.querySelector('#sidePreview')?.getAttribute('srcdoc') || '';
  }

  function getActiveLocale() {
    const renderedHtml = getRenderedHtml();
    const editorHtml = getOverlayEditor()?.getValue?.() || '';
    // MoEngage can leave selected-tab metadata stale while React remounts a
    // locale editor. The actual rendered/source HTML is the authoritative state.
    // The HTML lang is only a hint now: templates often keep lang="en" in every
    // locale, so the native tab wins unless the HTML names another language.
    const native = typeof getNativeSelectedLocale === 'function' ? getNativeSelectedLocale() : '';
    const resolved = resolveActiveLocale(renderedHtml, editorHtml, native);
    let tabs = [];
    try { tabs = discoverNativeLocaleTabs().map((item) => item.locale); } catch {}
    return matchLocaleToTabs(resolved, tabs);
  }

  function pruneLegacyToolbarButtons() {
    const bar = document.querySelector(`#${IDS.workspace} .rk-topbar`);
    if (!bar) return false;
    const obsolete = ['Save', 'Apply now'];
    for (const button of [...bar.querySelectorAll('button')]) {
      if (obsolete.includes(textOf(button))) button.remove();
    }
    const version = bar.querySelector('.rk-version');
    setTextContentIfChanged(version, 'v0.13.19');
    return true;
  }

  function makeToolbarButton(id, text, handler, title = '') {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = id;
    button.className = 'rk-btn';
    button.textContent = text;
    if (title) button.title = title;
    button.addEventListener('click', handler);
    return button;
  }

  // Инбокс-тест: окно из RetKit UCC Export (window.RetKitInboxTest, вход в свой Mailgun).
  // Локали читаются только при запуске теста (как у AI: досохранить → переключить → прочитать → вернуть).
  function readSubjectNow() {
    try { const native = findNativeSubjectInput(); return native ? readNativeValue(native) : (document.getElementById(IDS.subjectInput)?.value || ''); } catch { return ''; }
  }
  async function openInboxTest() {
    const box = window.RetKitInboxTest;
    if (!box?.open) { window.alert('Инбокс-тест: нужен RetKit UCC Export 0.27+ в Tampermonkey (установите или обновите его и перезагрузите страницу).'); return; }
    const active = getActiveLocale();
    const subject = readSubjectNow();
    box.open({
      title: subject || 'MoEngage',
      current: active,
      loginOnly: true,
      getLocales: async () => {
        try { await discoverNativeLocalesDeep(); } catch {}
        const list = discoverNativeLocales();
        return (list.length ? list : [active]).filter(Boolean).map((code) => ({
          code,
          subject,
          load: async () => {
            const now = getActiveLocale();
            if (displayLocale(code) === now) return { html: getOverlayEditor()?.getValue?.() || '', subject: readSubjectNow() };
            const flush = await Promise.resolve(root.__RetKitMoEngageCore?.flushBeforeLocaleSwitch?.() || { ok: true });
            if (flush && flush.ok === false) throw new Error(`не удалось досохранить ${now}: ${flush.reason || 'неизвестно'}`);
            try {
              const read = await readNativeLocaleHtmlSettled(code);
              return { html: String(read?.html || ''), subject: readSubjectNow() };
            } finally { if (now) await switchNativeLocale(now); }
          },
        }));
      },
    });
  }

  function closeBridgePopovers(except = '') {
    for (const id of [IDS.testPopover, IDS.originalPopover, IDS.senderPopover, IDS.doctorPopover]) {
      if (id !== except) document.getElementById(id)?.remove();
    }
  }

  function getTestCampaignHeading() {
    const candidates = document.querySelectorAll('h1,h2,h3,h4,h5,h6,strong,div,span');
    return [...candidates].find((el) => textOf(el) === 'Test Campaign') || null;
  }

  function findExactMarker(label) {
    const candidates = document.querySelectorAll('label,span,div,p,strong,h1,h2,h3,h4,h5,h6');
    return [...candidates].find((el) => !isRetKitElement(el) && textOf(el) === label) || null;
  }

  function smallestCommonAncestor(elements) {
    const nodes = elements.filter(Boolean);
    if (!nodes.length) return null;
    let cursor = nodes[0];
    while (cursor && cursor !== document.body && cursor !== document.documentElement) {
      if (nodes.every((node) => cursor.contains(node))) return cursor;
      cursor = cursor.parentElement;
    }
    return null;
  }

  function findTestCampaignSection() {
    const direct = document.querySelector('.test_email_wrapper .mds-test__wrapper');
    if (direct && !isRetKitElement(direct) && /Test Campaign/i.test(textOf(direct))) return direct;

    const heading = getTestCampaignHeading();
    const locales = findExactMarker('Locales and Variations');
    const sendVia = findExactMarker('Send via');
    const email = findExactMarker('Enter user email');
    const personalise = [...document.querySelectorAll('label,span,div,p')]
      .find((el) => !isRetKitElement(el) && /^Personalise with a random user$/i.test(textOf(el))) || null;

    const strongMarkers = [locales, sendVia, email].filter(Boolean);
    if (strongMarkers.length >= 2) {
      const common = smallestCommonAncestor(heading ? [heading, ...strongMarkers] : strongMarkers);
      if (common && /Locales and Variations/.test(textOf(common)) && /Send via/.test(textOf(common))) return common;
      const fallback = smallestCommonAncestor(strongMarkers);
      if (fallback) return fallback;
    }

    if (heading) {
      let cursor = heading;
      for (let depth = 0; cursor && depth < 10; depth += 1, cursor = cursor.parentElement) {
        const text = textOf(cursor);
        if (text.includes('Locales and Variations') && text.includes('Send via')) return cursor;
      }
    }

    if (personalise && locales) return smallestCommonAncestor([personalise, locales]);
    return null;
  
  }

  function findTestCampaignLocaleControl(section) {
    if (!section?.querySelector) return null;
    return section.querySelector('[data-testid="test-campaign-variation-locale-dropdown"]')
      || findLabeledControl(section, 'Locales and Variations');
  }

  function isInsideTestCampaign(element) {
    const section = findTestCampaignSection();
    return Boolean(section && element && section.contains(element));
  }

  function localeFromOptionElement(element) {
    if (!element) return '';
    const textLocale = exactLocaleFromText(textOf(element));
    const valueLocale = exactLocaleFromText(element.getAttribute?.('value'));
    const locale = textLocale || valueLocale;
    return isKnownLocale(locale) ? locale : '';
  }

  function isRetKitElement(element) {
    return Boolean(element && (
      document.getElementById(IDS.workspace)?.contains(element) ||
      document.getElementById(IDS.testPopover)?.contains?.(element) ||
      document.getElementById(IDS.senderPopover)?.contains?.(element) ||
      document.getElementById(IDS.doctorPopover)?.contains?.(element) ||
      document.getElementById(IDS.addLocalePopover)?.contains?.(element) ||
      document.getElementById(IDS.localeLoading)?.contains?.(element) ||
      document.getElementById('retkit-mo-launcher')?.contains?.(element) ||
      // Любые окна RetKit (перенос из UCC, инбокс-тест…): их чипы локалей нельзя принять за вкладки MoEngage.
      Boolean((element.nodeType === 1 ? element : element.parentElement)?.closest?.('[id^="retkit-"],[id^="retkit_"]'))
    ));
  }

  function limitedElementWalk(rootNode, maxNodes = 500) {
    const out = [];
    const queue = rootNode?.children ? [...rootNode.children] : [];
    let visited = 0;
    while (queue.length && visited < maxNodes) {
      const node = queue.shift();
      if (!node || node === document.body || node === document.documentElement) continue;
      visited += 1;
      out.push(node);
      if (node.children?.length) queue.push(...node.children);
    }
    return out;
  }

  function nativeEditorSearchRoots() {
    const workspace = document.getElementById(IDS.workspace);
    const nativeNode = [...document.querySelectorAll('.CodeMirror')].find((node) => !workspace?.contains(node));
    const roots = [];
    let cursor = nativeNode?.parentElement || null;
    for (let depth = 0; cursor && depth < 5 && cursor !== document.body && cursor !== document.documentElement; depth += 1, cursor = cursor.parentElement) {
      roots.push(cursor);
    }
    return roots;
  }

  let nativeLocaleDeepCache = [];
  let nativeLocaleElementCache = new Map();
  let nativeLocaleDiscoveryPromise = null;
  let nativeLocaleDiscoveryTimer = null;
  let nativeLocaleDiscoveryAt = 0;

  function directElementText(element) {
    let value = '';
    for (const node of element?.childNodes || []) if (node.nodeType === 3) value += node.nodeValue || '';
    return value.replace(/\s+/g, ' ').trim();
  }

  function invalidateNativeLocaleDiscovery() {
    nativeLocaleDiscoveryAt = 0;
    nativeLocaleDeepCache = [];
    nativeLocaleElementCache = new Map();
    nativeLocaleBarCache = null;
  }

  async function discoverNativeLocalesDeep(force = false) {
    if (!force && nativeLocaleDeepCache.length && Date.now() - nativeLocaleDiscoveryAt < 10000) return nativeLocaleDeepCache;
    if (nativeLocaleDiscoveryPromise) return nativeLocaleDiscoveryPromise;
    nativeLocaleDiscoveryPromise = (async () => {
      const fastTabs = discoverNativeLocaleTabs();
      const candidates = fastTabs.map((item) => ({ locale: item.locale, element: item.element }));
      const seenElements = new Set(candidates.map((item) => item.element));
      const rootNode = document.body;
      const workspace = document.getElementById(IDS.workspace);
      if (rootNode && typeof document.createTreeWalker === 'function') {
        const walker = document.createTreeWalker(rootNode, root.NodeFilter?.SHOW_ELEMENT || 1);
        let node = walker.nextNode();
        let processed = 0;
        while (node) {
          if (!workspace?.contains(node) && !isRetKitElement(node) && !seenElements.has(node)) {
            const text = directElementText(node);
            if (text && text.length <= 18) {
              const locale = displayLocale(localeCodeFromLabel(text));
              if (locale && isKnownLocale(locale)) {
                candidates.push({ locale, element: node });
                seenElements.add(node);
              }
            }
          }
          processed += 1;
          if (processed % 500 === 0) await wait(0);
          node = walker.nextNode();
        }
      }

      // Pick a compact DOM cluster containing multiple locale labels instead of
      // treating every two-letter string on the page as a locale.
      const scores = new Map();
      for (const item of candidates) {
        let cursor = item.element?.parentElement;
        for (let depth = 0; cursor && depth < 6 && cursor !== document.body && cursor !== document.documentElement; depth += 1, cursor = cursor.parentElement) {
          if (workspace?.contains(cursor) || isRetKitElement(cursor)) continue;
          let entry = scores.get(cursor);
          if (!entry) { entry = { locales: new Set(), items: [], depth }; scores.set(cursor, entry); }
          entry.locales.add(item.locale);
          entry.items.push(item);
        }
      }
      let best = null;
      for (const [container, entry] of scores) {
        if (entry.locales.size < 2) continue;
        const compactness = Math.min(1000, String(container.textContent || '').length);
        const score = entry.locales.size * 1000 - compactness - entry.depth * 10;
        if (!best || score > best.score) best = { container, entry, score };
      }

      const found = new Map();
      if (best) {
        nativeLocaleBarCache = best.container;
        for (const item of best.entry.items) if (best.container.contains(item.element) && !found.has(item.locale)) found.set(item.locale, item.element);
      } else {
        for (const item of fastTabs) if (!found.has(item.locale)) found.set(item.locale, item.element);
      }
      const active = getActiveLocale();
      if (active && !found.has(active)) found.set(active, null);
      nativeLocaleDeepCache = sortLocalesForUi([...found.keys()]);
      nativeLocaleElementCache = found;
      nativeLocaleDiscoveryAt = Date.now();
      return nativeLocaleDeepCache;
    })().finally(() => { nativeLocaleDiscoveryPromise = null; });
    return nativeLocaleDiscoveryPromise;
  }

  function scheduleNativeLocaleDiscovery(delayMs = 20) {
    clearTimeout(nativeLocaleDiscoveryTimer);
    nativeLocaleDiscoveryTimer = setTimeout(async () => {
      nativeLocaleDiscoveryTimer = null;
      const locales = await discoverNativeLocalesDeep();
      const strip = document.getElementById(IDS.localeStrip);
      if (strip && locales.length) {
        const next = locales.join(',');
        if ((strip.dataset.locales || '') !== next) {
          strip.dataset.locales = next;
          strip.dataset.signature = '';
          renderLocaleStrip(false);
        }
      }
    }, Math.max(0, Number(delayMs) || 0));
  }

  async function findNativeAddLocaleTriggerDeep() {
    const immediate = findNativeAddLocaleTrigger();
    if (immediate) return immediate;
    const rootNode = document.body;
    const workspace = document.getElementById(IDS.workspace);
    if (!rootNode || typeof document.createTreeWalker !== 'function') return null;
    const walker = document.createTreeWalker(rootNode, root.NodeFilter?.SHOW_ELEMENT || 1);
    let node = walker.nextNode();
    let processed = 0;
    while (node) {
      if (!workspace?.contains(node) && !isRetKitElement(node)) {
        const labels = [directElementText(node), node.getAttribute?.('aria-label') || '', node.getAttribute?.('title') || '', node.getAttribute?.('data-testid') || ''];
        if (labels.some(addLocaleTriggerLabelMatches)) {
          const clickable = node.closest?.('button,a,[role="button"],[tabindex]') || node;
          if (!isRetKitElement(clickable)) return clickable;
        }
      }
      processed += 1;
      if (processed % 500 === 0) await wait(0);
      node = walker.nextNode();
    }
    return null;
  }

  function collectNativeLocaleCandidates() {
    const candidates = [];
    const seen = new Set();
    const consider = (el) => {
      if (!el || seen.has(el) || !isVisible(el) || isRetKitElement(el)) return;
      seen.add(el);
      const tag = String(el.tagName || '').toUpperCase();
      const role = String(el.getAttribute?.('role') || '').toLowerCase();
      const semantic = tag === 'BUTTON' || tag === 'A' || role === 'tab' || role === 'button' || el.hasAttribute?.('aria-selected');
      const scopedGeneric = tag === 'DIV' || tag === 'SPAN';
      if (!semantic && !scopedGeneric) return;
      const locale = localeFromOptionElement(el);
      if (!locale) return;
      const childWithSameLabel = [...el.children].some((child) => localeFromOptionElement(child) === locale);
      if (childWithSameLabel) return;
      candidates.push({ element: el, locale });
    };

    // Stay close to the native CodeMirror tree first. This keeps the expensive
    // locale detection bounded even on very large MoEngage React pages.
    for (const rootNode of nativeEditorSearchRoots()) {
      for (const el of limitedElementWalk(rootNode, 520)) consider(el);
      if (new Set(candidates.map((item) => displayLocale(item.locale))).size >= 2) return candidates;
    }

    // Last-resort fallback is semantic controls only — never every div/span.
    for (const el of document.querySelectorAll('button,a,[role="tab"],[role="button"],[aria-selected]')) consider(el);
    return candidates;
  }

  function findNativeLocaleBar() {
    if (nativeLocaleBarCache?.isConnected && isVisible(nativeLocaleBarCache)) return nativeLocaleBarCache;
    nativeLocaleBarCache = null;
    const candidates = collectNativeLocaleCandidates();
    if (candidates.length < 2) return null;
    const scores = new Map();
    for (const item of candidates) {
      let cursor = item.element.parentElement;
      for (let depth = 0; cursor && depth < 6 && cursor !== document.body && cursor !== document.documentElement; depth += 1, cursor = cursor.parentElement) {
        if (isRetKitElement(cursor)) continue;
        let entry = scores.get(cursor);
        if (!entry) {
          entry = { locales: new Set(), items: [], depthScore: depth };
          scores.set(cursor, entry);
        }
        entry.locales.add(displayLocale(item.locale));
        entry.items.push(item);
      }
    }

    let best = null;
    for (const [container, entry] of scores) {
      if (entry.locales.size < 2) continue;
      const textLength = textOf(container).length;
      const score = entry.locales.size * 1000 - Math.min(textLength, 900) - entry.depthScore * 10;
      if (!best || score > best.score) best = { container, entry, score };
    }
    nativeLocaleBarCache = best?.container || null;
    return nativeLocaleBarCache;
  }

  function discoverNativeLocaleTabs() {
    const bar = findNativeLocaleBar();
    const tabs = [];
    const seen = new Set();
    if (bar) {
      for (const el of bar.querySelectorAll('button,a,[role="tab"],[role="button"],[aria-selected],div,span')) {
        if (!isVisible(el) || isRetKitElement(el) || el.disabled) continue;
        const nativeLocale = localeCodeFromOptionElement(el);
        if (!nativeLocale) continue;
        const display = displayLocale(nativeLocale);
        if (seen.has(display)) continue;
        const childSame = [...el.children].some((child) => displayLocale(localeCodeFromOptionElement(child)) === display);
        if (childSame) continue;
        const closest = el.closest('button,a,[role="tab"],[role="button"],[tabindex]');
        const clickable = closest && bar.contains(closest) ? closest : el;
        tabs.push({ locale: display, nativeLocale, element: clickable });
        seen.add(display);
      }
    }
    for (const [locale, element] of nativeLocaleElementCache) {
      if (!element?.isConnected || seen.has(locale)) continue;
      const clickable = element.closest?.('button,a,[role="tab"],[role="button"],[tabindex]') || element;
      tabs.push({ locale, nativeLocale: normaliseLocale(locale), element: clickable });
      seen.add(locale);
    }
    return tabs;
  }

  function discoverNativeLocales() {
    const values = [...nativeLocaleDeepCache, ...discoverNativeLocaleTabs().map((item) => item.locale)];
    for (const select of document.querySelectorAll('select')) {
      if (isInsideTestCampaign(select)) continue;
      for (const option of select.options || []) {
        const locale = localeFromOptionElement(option);
        if (locale) values.push(locale);
      }
    }
    const active = getActiveLocale();
    if (active) values.push(active);
    scheduleNativeLocaleDiscovery(30);
    return sortLocalesForUi(values);
  }

  function isLocaleTabActive(element) {
    let cursor = element;
    for (let depth = 0; cursor && depth < 3; depth += 1, cursor = cursor.parentElement) {
      if (cursor.getAttribute?.('aria-selected') === 'true') return true;
      if (cursor.getAttribute?.('data-selected') === 'true' || cursor.getAttribute?.('data-active') === 'true') return true;
      const cls = String(cursor.className || '');
      if (/(?:^|[-_\s])(active|selected|current)(?:$|[-_\s])/i.test(cls)) return true;
    }
    return false;
  }

  function getNativeSelectedLocale() {
    const active = discoverNativeLocaleTabs().find((item) => isLocaleTabActive(item.element));
    return active?.locale || '';
  }

  function findDirectLocaleControl(target) {
    const aliases = new Set(localeAliases(target));
    const tab = discoverNativeLocaleTabs().find((item) => aliases.has(item.nativeLocale) || aliases.has(item.locale));
    if (tab) return { type: 'click', control: tab.element, nativeLocale: tab.nativeLocale };

    for (const select of document.querySelectorAll('select')) {
      if (isInsideTestCampaign(select)) continue;
      const options = [...(select.options || [])];
      const option = options.find((item) => aliases.has(localeCodeFromOptionElement(item)));
      if (option) return { type: 'select', control: select, option, nativeLocale: localeCodeFromOptionElement(option) };
    }
    return null;
  }

  function findLocaleDropdownTrigger() {
    const selectors = [
      '[aria-label*="locale" i]', '[title*="locale" i]', '[id*="locale" i]', '[class*="locale" i]',
      '[aria-label*="variation" i]', '[title*="variation" i]', '[id*="variation" i]', '[class*="variation" i]',
    ];
    for (const selector of selectors) {
      for (const el of document.querySelectorAll(selector)) {
        if (!isVisible(el) || document.getElementById(IDS.workspace)?.contains(el) || isInsideTestCampaign(el)) continue;
        const clickable = el.matches('button,[role="button"],[role="combobox"],select') ? el : el.querySelector('button,[role="button"],[role="combobox"],select');
        if (clickable) return clickable;
      }
    }
    return null;
  }

  function dispatchChange(element) {
    try { element.dispatchEvent(new Event('input', { bubbles: true })); } catch {}
    try { element.dispatchEvent(new Event('change', { bubbles: true })); } catch {}
  }

  function setNativeSelect(select, option) {
    if (!select || !option) return false;
    select.value = option.value;
    option.selected = true;
    dispatchChange(select);
    return true;
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function waitForLocaleListCondition(predicate, timeoutMs = 3200, intervalMs = 110) {
    const started = Date.now();
    let current = discoverNativeLocales();
    while (Date.now() - started < timeoutMs) {
      if (predicate(current)) return current;
      await wait(intervalMs);
      current = discoverNativeLocales();
    }
    return current;
  }

  function findNativeAddLocaleTrigger() {
    const bar = findNativeLocaleBar();
    const roots = [bar, bar?.parentElement, bar?.parentElement?.parentElement]
      .filter((node, index, list) => node && node !== document.body && node !== document.documentElement && list.indexOf(node) === index);
    let best = null;
    let bestScore = Infinity;
    const seen = new Set();
    const consider = (el, rootPenalty = 0) => {
      if (!el || seen.has(el) || isRetKitElement(el)) return;
      seen.add(el);
      const labels = [directElementText(el), textOf(el), el.getAttribute?.('aria-label') || '', el.getAttribute?.('title') || '', el.getAttribute?.('data-testid') || ''];
      if (!labels.some(addLocaleTriggerLabelMatches)) return;
      const clickable = el.closest?.('button,a,[role="button"],[tabindex]') || el;
      if (isRetKitElement(clickable)) return;
      const semanticsBonus = clickable.matches?.('button,[role="button"],a') ? -30 : 0;
      const score = rootPenalty + semanticsBonus + Math.min(120, directElementText(clickable).length || textOf(clickable).length) + (clickable.children?.length || 0) * 3;
      if (score < bestScore) { best = clickable; bestScore = score; }
    };
    roots.forEach((rootNode, index) => {
      const penalty = index * 12;
      for (const el of rootNode.querySelectorAll('button,a,[role="button"],[tabindex],[aria-label],[title],[data-testid]')) consider(el, penalty);
      if (!best) for (const el of limitedElementWalk(rootNode, 220)) consider(el, penalty + 30);
    });
    if (best) return best;
    for (const el of document.querySelectorAll('button,a,[role="button"],[tabindex],[aria-label],[title],[data-testid]')) consider(el, 100);
    return best;
  }

  function findLocaleRowForControl(control) {
    let cursor = control;
    for (let depth = 0; cursor && depth < 5; depth += 1, cursor = cursor.parentElement) {
      const locale = localeCodeFromLabel(textOf(cursor));
      if (locale) return { locale, row: cursor };
    }
    return null;
  }


  function collectOpenAddLocaleOptions(menuRoot) {
    const found = new Map();
    if (!menuRoot) return [];
    const searchRoot = menuRoot;
    const controls = searchRoot.querySelectorAll('input[type="checkbox"],[role="checkbox"]');
    for (const control of controls) {
      if (!isVisible(control) || isRetKitElement(control)) continue;
      const info = findLocaleRowForControl(control);
      if (!info?.locale || found.has(info.locale)) continue;
      const clickable = control.matches('input,[role="checkbox"]') ? control : info.row;
      found.set(info.locale, { locale: info.locale, control: clickable, row: info.row, menuRoot });
    }
    // Fallback stays inside the detected popup instead of scanning every div on
    // the full MoEngage page repeatedly.
    if (menuRoot) {
      for (const el of menuRoot.querySelectorAll('label,[role="option"],[role="menuitem"],li,div')) {
        if (!isVisible(el) || isRetKitElement(el)) continue;
        const locale = localeCodeFromLabel(textOf(el));
        if (!locale || found.has(locale)) continue;
        const checkbox = el.querySelector?.('input[type="checkbox"],[role="checkbox"]');
        if (!checkbox) continue;
        found.set(locale, { locale, control: checkbox, row: el, menuRoot });
      }
    }
    return [...found.values()];
  }

  function findOpenAddLocaleAction(options = []) {
    const optionRects = options.map((item) => item.row?.getBoundingClientRect?.()).filter(Boolean);
    const menuRoot = options.find((item) => item.menuRoot)?.menuRoot || null;
    if (!menuRoot) return null;

    const labelScore = (el) => {
      const label = `${textOf(el)} ${el.getAttribute?.('aria-label') || ''} ${el.getAttribute?.('title') || ''} ${el.getAttribute?.('value') || ''}`.replace(/\s+/g, ' ').trim();
      if (/^add$/i.test(label)) return 0;
      if (/^add(?:\s+(?:selected|locale|locales))?$/i.test(label)) return 1;
      if (/^apply$/i.test(label)) return 2;
      if (/^save$/i.test(label)) return 3;
      if (/^done$/i.test(label)) return 4;
      if (/^(?:confirm|create)(?:\s+locale(?:s)?)?$|^(?:continue|ok)$/i.test(label)) return 5;
      return Infinity;
    };
    const geometricDistance = (el) => {
      const rect = el.getBoundingClientRect?.();
      if (!rect || !optionRects.length) return 0;
      const left = Math.min(...optionRects.map((item) => item.left));
      const right = Math.max(...optionRects.map((item) => item.right));
      const top = Math.min(...optionRects.map((item) => item.top));
      const bottom = Math.max(...optionRects.map((item) => item.bottom));
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = cx < left ? left - cx : cx > right ? cx - right : 0;
      const dy = cy < top ? top - cy : cy > bottom ? cy - bottom : 0;
      return Math.hypot(dx, dy);
    };
    const choose = (candidates, maxDistance = Infinity) => {
      let best = null;
      let bestScore = Infinity;
      for (const el of candidates) {
        if (!isVisible(el) || isRetKitElement(el)) continue;
        const label = labelScore(el);
        const isSubmit = String(el.getAttribute?.('type') || '').toLowerCase() === 'submit';
        if (!Number.isFinite(label) && !isSubmit) continue;
        const distance = geometricDistance(el);
        if (distance > maxDistance) continue;
        const score = (Number.isFinite(label) ? label * 1000 : 6500) + distance;
        if (score < bestScore) { best = el; bestScore = score; }
      }
      return best;
    };

    // The checkbox list can be a small child mounted inside a larger dialog.
    // Walk only a few ancestors so the real footer action remains in scope.
    const roots = [];
    let cursor = menuRoot;
    for (let depth = 0; cursor && depth < 8 && cursor !== document.body && cursor !== document.documentElement; depth += 1, cursor = cursor.parentElement) {
      if (isVisible(cursor) && !isRetKitElement(cursor)) roots.push(cursor);
    }
    for (const item of options) {
      const form = item?.control?.closest?.('form') || item?.row?.closest?.('form');
      if (form && isVisible(form) && !roots.includes(form)) roots.push(form);
    }
    for (const rootNode of roots) {
      const found = choose(rootNode.querySelectorAll?.('button,[role="button"],input[type="submit"],input[type="button"],a,[tabindex]') || [], 720);
      if (found) return found;
    }

    // Current MoEngage sometimes renders the footer Add as a plain React div/span.
    // Search only inside the already-bounded picker and accept an exact action
    // label; clicking the text child is safe because the native handler bubbles.
    for (const rootNode of roots) {
      const textActions = [...(rootNode.querySelectorAll?.('div,span') || [])]
        .filter((el) => isVisible(el) && !isRetKitElement(el))
        .filter((el) => /^(?:Add|Apply|Save|Done|Confirm|Create|Continue|OK)$/i.test(textOf(el)));
      if (textActions.length) {
        textActions.sort((a, b) => {
          const ar = a.getBoundingClientRect?.(); const br = b.getBoundingClientRect?.();
          return ((ar?.width || 0) * (ar?.height || 0)) - ((br?.width || 0) * (br?.height || 0));
        });
        return textActions[0];
      }
    }

    // Some MoEngage popovers render the footer action through a sibling portal.
    // Search semantic buttons globally, but only accept controls physically near
    // the locale options; this avoids the old expensive generic DOM scan.
    return choose(document.querySelectorAll('button,[role="button"],input[type="submit"],input[type="button"],a,[tabindex]'), 720);
  }

  async function waitForOpenAddLocaleAction(options = [], timeoutMs = 1400) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const action = findOpenAddLocaleAction(options);
      if (action) return action;
      await wait(90);
    }
    return null;
  }

  function visibleAddLocaleActionLabels(options = []) {
    const roots = new Set();
    for (const item of options) {
      let cursor = item?.row || item?.control || null;
      for (let depth = 0; cursor && depth < 8 && cursor !== document.body && cursor !== document.documentElement; depth += 1, cursor = cursor.parentElement) {
        if (isVisible(cursor) && !isRetKitElement(cursor)) roots.add(cursor);
      }
      const form = item?.control?.closest?.('form') || item?.row?.closest?.('form');
      if (form) roots.add(form);
    }
    const labels = [];
    const seen = new Set();
    for (const rootNode of roots) {
      for (const el of rootNode.querySelectorAll?.('button,[role="button"],input[type="submit"],input[type="button"],a,[tabindex]') || []) {
        if (!isVisible(el) || isRetKitElement(el)) continue;
        const label = `${textOf(el)} ${el.getAttribute?.('aria-label') || ''} ${el.getAttribute?.('title') || ''} ${el.getAttribute?.('value') || ''}`.replace(/\s+/g, ' ').trim();
        if (!label || seen.has(label)) continue;
        seen.add(label);
        labels.push(label.slice(0, 120));
        if (labels.length >= 20) return labels;
      }
    }
    return labels;
  }

  function closeNativeAddLocaleMenu() {
    try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); } catch {}
    try { document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); } catch {}
  }

  function addLocaleMenuRootFromNode(node) {
    if (!node || node.nodeType !== 1) return null;
    const controls = [];
    if (node.matches?.('input[type="checkbox"],[role="checkbox"]')) controls.push(node);
    controls.push(...(node.querySelectorAll?.('input[type="checkbox"],[role="checkbox"]') || []));
    let best = null;
    let bestArea = Infinity;
    for (const control of controls) {
      let cursor = control.parentElement;
      for (let depth = 0; cursor && depth < 7 && cursor !== document.body && cursor !== document.documentElement; depth += 1, cursor = cursor.parentElement) {
        if (!isVisible(cursor) || isRetKitElement(cursor)) continue;
        const count = cursor.querySelectorAll?.('input[type="checkbox"],[role="checkbox"]')?.length || 0;
        if (count < 1) continue;
        const role = String(cursor.getAttribute?.('role') || '').toLowerCase();
        const cls = String(cursor.className || '');
        const popupLike = /dialog|menu|listbox/.test(role) || /popover|popup|dropdown|menu|modal|overlay/i.test(cls);
        if (!popupLike && count < 2) continue;
        const rect = cursor.getBoundingClientRect?.();
        const area = rect && rect.width && rect.height ? rect.width * rect.height : 1e12;
        if (area < bestArea) { best = cursor; bestArea = area; }
      }
    }
    return best;
  }

  function addLocalePopupCompletenessScore(candidate) {
    if (!candidate || !isVisible(candidate) || isRetKitElement(candidate)) return -Infinity;
    const options = collectOpenAddLocaleOptions(candidate);
    if (!options.length) return -Infinity;
    const text = textOf(candidate).replace(/\s+/g, ' ').trim();
    const checkboxCount = candidate.querySelectorAll?.('input[type="checkbox"],[role="checkbox"]')?.length || 0;
    const hasSearch = Boolean(candidate.querySelector?.('input[placeholder*="Search to select" i],input[placeholder*="search" i]'));
    const hasNewLocale = /\bNew\s+Locale\b/i.test(text);
    const hasAdd = /(?:^|\s)Add(?:\s|$)/i.test(text);
    const rect = candidate.getBoundingClientRect?.();
    const area = rect && rect.width && rect.height ? rect.width * rect.height : 1e12;
    // Prefer the complete picker (search + locale rows + New Locale/Add), then
    // the root with the most locale options. Area is only a tie-breaker so we
    // do not accidentally promote the whole campaign page.
    return (hasSearch ? 100000 : 0)
      + (hasNewLocale ? 50000 : 0)
      + (hasAdd ? 30000 : 0)
      + options.length * 5000
      + Math.min(checkboxCount, 20) * 100
      - Math.min(area / 10000, 5000);
  }

  function completeAddLocaleMenuRootFromNode(node) {
    if (!node || node.nodeType !== 1) return null;
    const seeds = [];
    if (node.matches?.('input[type="checkbox"],[role="checkbox"]')) seeds.push(node);
    seeds.push(...(node.querySelectorAll?.('input[type="checkbox"],[role="checkbox"]') || []));
    let best = null;
    let bestScore = -Infinity;
    const seen = new Set();
    for (const seed of seeds) {
      const info = findLocaleRowForControl(seed);
      if (!info?.locale) continue;
      let cursor = seed.parentElement;
      for (let depth = 0; cursor && depth < 9 && cursor !== document.body && cursor !== document.documentElement; depth += 1, cursor = cursor.parentElement) {
        if (seen.has(cursor)) continue;
        seen.add(cursor);
        const score = addLocalePopupCompletenessScore(cursor);
        if (score > bestScore) { best = cursor; bestScore = score; }
      }
    }
    return best;
  }

  function findVisibleAddLocalePopupRoot() {
    const candidates = new Set(document.querySelectorAll('[role="dialog"],[role="menu"],[role="listbox"],[aria-modal="true"],[data-popper-placement],.mds-dropdown,[class*="popover" i],[class*="dropdown-menu" i]'));
    // MoEngage's current picker does not consistently expose a dialog/listbox
    // role. Seed discovery from locale checkboxes, then score their ancestors.
    for (const control of document.querySelectorAll('input[type="checkbox"],[role="checkbox"]')) {
      if (!isVisible(control) || isRetKitElement(control)) continue;
      const info = findLocaleRowForControl(control);
      if (!info?.locale) continue;
      let cursor = control.parentElement;
      for (let depth = 0; cursor && depth < 9 && cursor !== document.body && cursor !== document.documentElement; depth += 1, cursor = cursor.parentElement) candidates.add(cursor);
    }
    let best = null;
    let bestScore = -Infinity;
    for (const candidate of candidates) {
      const score = addLocalePopupCompletenessScore(candidate);
      if (score > bestScore) { best = candidate; bestScore = score; }
    }
    return best;
  }

  function isCompleteAddLocalePopup(rootNode) {
    if (!rootNode) return false;
    const options = collectOpenAddLocaleOptions(rootNode);
    if (!options.length) return false;
    const text = textOf(rootNode).replace(/\s+/g, ' ').trim();
    const hasSearch = Boolean(rootNode.querySelector?.('input[placeholder*="Search to select" i],input[placeholder*="search" i]'));
    const hasFooter = /\bNew\s+Locale\b/i.test(text) || /(?:^|\s)Add(?:\s|$)/i.test(text);
    return hasSearch || hasFooter || options.length > 1;
  }

  function waitForNativeAddLocaleMenu(activate, timeoutMs = 1800) {
    return new Promise((resolve) => {
      let done = false;
      let observer = null;
      let settleTimer = null;
      const timers = [];
      let bestSeen = null;
      const finish = (rootNode) => {
        if (done) return;
        done = true;
        observer?.disconnect?.();
        if (settleTimer) clearTimeout(settleTimer);
        timers.forEach((timer) => clearTimeout(timer));
        resolve(rootNode || null);
      };
      const inspectBest = (allowPartial = false) => {
        const rootNode = findVisibleAddLocalePopupRoot();
        if (rootNode) bestSeen = rootNode;
        if (rootNode && (allowPartial || isCompleteAddLocalePopup(rootNode))) finish(rootNode);
      };
      const scheduleSettledInspect = () => {
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(() => inspectBest(false), 90);
      };
      if (typeof root.MutationObserver === 'function') {
        observer = new root.MutationObserver(() => scheduleSettledInspect());
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-expanded'] });
      }
      try { activate(); } catch { finish(null); return; }
      // Do not finish on the first checkbox fragment. Give React a short settle
      // window so TL/UR plus the Search/New Locale/Add footer share one root.
      timers.push(setTimeout(() => inspectBest(false), 140));
      timers.push(setTimeout(() => inspectBest(false), 320));
      timers.push(setTimeout(() => inspectBest(true), 650));
      timers.push(setTimeout(() => finish(bestSeen), timeoutMs));
    });
  }

  async function openNativeAddLocaleMenu() {
    const startedAt = root.performance?.now?.() ?? Date.now();
    const trigger = await findNativeAddLocaleTriggerDeep();
    if (!trigger) {
      const reason = 'MoEngage + Locale control was not found';
      diagIncident('locale_add_control_missing', reason, { existingLocales: discoverNativeLocales(), url: String(location?.pathname || '') });
      return { ok: false, reason, trigger: null, menuRoot: null, options: [] };
    }
    diagBreadcrumb('locale.add-menu.open', { label: textOf(trigger) });
    const menuRoot = await waitForNativeAddLocaleMenu(() => activateNativeControl(trigger));
    const elapsedMs = Math.round((root.performance?.now?.() ?? Date.now()) - startedAt);
    if (!menuRoot) {
      const reason = 'MoEngage locale menu did not open';
      diagIncident('locale_add_menu_failed', reason, { triggerText: textOf(trigger), existingLocales: discoverNativeLocales(), elapsedMs });
      return { ok: false, reason, trigger, menuRoot: null, options: [] };
    }
    const options = collectOpenAddLocaleOptions(menuRoot);
    diagBreadcrumb('locale.add-menu.ready', { elapsedMs, optionCount: options.length });
    return { ok: true, reason: '', trigger, menuRoot, options };
  }

  async function listNativeAddableLocales() {
    await discoverNativeLocalesDeep();
    const existing = discoverNativeLocales();
    const opened = await openNativeAddLocaleMenu();
    if (!opened.ok) throw new Error(opened.reason);
    const locales = normaliseAddableLocaleLabels(opened.options.map((item) => item.locale), existing);
    closeNativeAddLocaleMenu();
    return locales;
  }

  async function handOffNativeLocaleAdd(plan) {
    const workspace = document.getElementById(IDS.workspace);
    const selected = [...new Set((plan?.selected || []).map(displayLocale).filter(Boolean))];
    if (!workspace || !selected.length) return { ok: false, added: [], ...plan, reason: 'Native locale picker handoff is unavailable' };

    document.getElementById(IDS.addLocalePopover)?.remove();
    document.getElementById(IDS.nativeLocaleAssist)?.remove();
    const banner = document.createElement('div');
    banner.id = IDS.nativeLocaleAssist;
    const text = document.createElement('span');
    text.textContent = `Finish adding ${selected.join(', ')} in the native MoEngage locale picker. RetKit will return automatically when the locale appears.`;
    const back = document.createElement('button');
    back.type = 'button';
    back.textContent = 'Return to RetKit';
    banner.append(text, back);
    document.body.appendChild(banner);

    const previousVisibility = workspace.style.visibility;
    const previousOverflow = document.body.style.overflow;
    workspace.style.visibility = 'hidden';
    document.body.style.overflow = '';
    diagBreadcrumb('locale.add-native-assist.start', { requestedLocales: selected });

    return await new Promise((resolve) => {
      let done = false;
      let timer = null;
      const finish = async (reason = '') => {
        if (done) return;
        done = true;
        if (timer) clearInterval(timer);
        banner.remove();
        workspace.style.visibility = previousVisibility;
        document.body.style.overflow = previousOverflow || 'hidden';
        invalidateNativeLocaleDiscovery();
        let current = [];
        try { current = await discoverNativeLocalesDeep(); } catch {}
        const added = selected.filter((locale) => current.includes(locale));
        const missing = selected.filter((locale) => !current.includes(locale));
        renderLocaleStrip(true);
        updateLocaleUi(true);
        syncSubjectFromMoEngage(true);
        if (!missing.length) {
          diagBreadcrumb('locale.add-native-assist.done', { added });
          resolve({ ok: true, added, alreadyPresent: plan.alreadyPresent || [], missing: [], selected, reason: '' });
          return;
        }
        const pendingReason = `Locale not detected yet; refresh locales after MoEngage updates (${missing.join(', ')})`;
        diagBreadcrumb('locale.add-native-assist.returned', { requestedLocales: selected, currentLocales: current, reason: reason || 'manual' });
        resolve({ ok: false, pending: true, added, alreadyPresent: plan.alreadyPresent || [], missing, selected, reason: pendingReason });
      };
      back.addEventListener('click', () => finish('manual'));
      timer = setInterval(async () => {
        if (done) return;
        invalidateNativeLocaleDiscovery();
        try {
          const current = await discoverNativeLocalesDeep();
          if (selected.every((locale) => current.includes(locale))) finish('added');
        } catch {}
      }, 500);
    });
  }

  async function addNativeLocales(requestedLocales, options = {}) {
    await discoverNativeLocalesDeep();
    const existing = discoverNativeLocales();
    const opened = await openNativeAddLocaleMenu();
    if (!opened.ok) return { ok: false, added: [], alreadyPresent: [], missing: [], reason: opened.reason };
    const available = opened.options.map((item) => item.locale);
    const plan = localeAddSelectionPlan(existing, available, requestedLocales);
    if (plan.missing.length && !(options.skipUnavailable && plan.selected.length)) {
      closeNativeAddLocaleMenu();
      return { ok: false, added: [], ...plan, reason: `MoEngage locale(s) not available: ${plan.missing.join(', ')}` };
    }
    if (!plan.selected.length) {
      closeNativeAddLocaleMenu();
      return { ok: true, added: [], ...plan, reason: plan.alreadyPresent.length ? 'Already present' : 'No locales selected' };
    }
    const byLocale = new Map(opened.options.map((item) => [item.locale, item]));
    for (const locale of plan.selected) {
      const item = byLocale.get(locale);
      if (!item) continue;
      const activationTarget = localeAddActivationTarget(item);
      diagBreadcrumb('locale.add-option.activate', { locale, tag: String(activationTarget?.tagName || ''), role: String(activationTarget?.getAttribute?.('role') || '') });
      activateNativeControl(activationTarget);
      await wait(70);
      const isChecked = () => Boolean(item.control?.checked || item.control?.getAttribute?.('aria-checked') === 'true');
      if (!isChecked() && item.control && item.control !== activationTarget) {
        diagBreadcrumb('locale.add-option.control-fallback', { locale, tag: String(item.control?.tagName || ''), role: String(item.control?.getAttribute?.('role') || '') });
        activateNativeControl(item.control);
        await wait(70);
      }
      diagBreadcrumb('locale.add-option.state', { locale, checked: isChecked() });
    }
    // The current MoEngage picker owns the final Add action. RetKit only
    // preselects the requested native checkboxes, then hands the already-open
    // picker to the user. This avoids brittle React portal/footer automation.
    diagBreadcrumb('locale.add-native-handoff', { requestedLocales: plan.selected });
    // Перенос из UCC: сами жмём «Add» в окне MoEngage; не нашли кнопку — человек жмёт сам (баннер).
    if (options.autoConfirm) setTimeout(() => { try { clickNativeLocaleAddConfirm(opened.menuRoot); } catch {} }, 300);
    return await handOffNativeLocaleAdd(plan);
  }

  // Только кнопка самого окна выбора локалей (Add / Apply) — не выше по дереву:
  // во Flow выше лежат Done/Save редактора письма, их нажатие закрывало письмо.
  function clickNativeLocaleAddConfirm(menuRoot) {
    const re = /^(?:add|add locales?|apply)$/i;
    const scopes = [menuRoot, menuRoot?.parentElement].filter(Boolean);
    for (const scope of scopes) {
      const btn = [...(scope.querySelectorAll?.('button,[role="button"]') || [])].find((el) => isVisible(el) && !isRetKitElement(el) && !el.disabled && re.test(textOf(el)));
      if (btn) { diagBreadcrumb('locale.add-native-autoconfirm', { label: textOf(btn) }); btn.click(); return true; }
    }
    diagBreadcrumb('locale.add-native-autoconfirm.skip', {});
    return false;
  }


  function findNativeRemoveLocaleControl(target) {
    const locale = displayLocale(target);
    if (!canRemoveLocale(locale)) return { control: null, menuTrigger: null };
    const tab = discoverNativeLocaleTabs().find((item) => item.locale === locale);
    if (!tab?.element) return { control: null, menuTrigger: null };

    const roots = [];
    let cursor = tab.element;
    for (let depth = 0; cursor && depth < 4; depth += 1, cursor = cursor.parentElement) roots.push(cursor);
    let menuTrigger = null;
    for (const rootNode of roots) {
      for (const el of rootNode.querySelectorAll?.('button,[role="button"],[aria-label],[title],[aria-haspopup]') || []) {
        if (!isVisible(el) || isRetKitElement(el) || el === tab.element) continue;
        const label = `${textOf(el)} ${el.getAttribute?.('aria-label') || ''} ${el.getAttribute?.('title') || ''} ${el.getAttribute?.('value') || ''}`.replace(/\s+/g, ' ').trim();
        if (/(?:remove|delete)\s*(?:locale)?|(?:locale)\s*(?:remove|delete)/i.test(label)) return { control: el, menuTrigger: null };
        if (!menuTrigger && (el.getAttribute?.('aria-haspopup') === 'menu' || /(?:more|action|option|menu|ellipsis)/i.test(label))) menuTrigger = el;
      }
    }
    return { control: null, menuTrigger };
  }

  function findRemoveLocaleActionWithin(rootNode) {
    if (!rootNode?.querySelectorAll) return null;
    const candidates = [];
    if (rootNode.matches?.('button,[role="button"],[role="menuitem"],li')) candidates.push(rootNode);
    candidates.push(...rootNode.querySelectorAll('button,[role="button"],[role="menuitem"],li'));
    let best = null;
    for (const el of candidates) {
      if (!isVisible(el) || isRetKitElement(el)) continue;
      const label = textOf(el).replace(/\s+/g, ' ').trim();
      if (!/^(?:remove|delete)(?:\s+locale)?$/i.test(label) && !/^(?:remove|delete)\s+this\s+locale$/i.test(label)) continue;
      if (!best || textOf(el).length < textOf(best).length) best = el;
    }
    return best;
  }

  function findConfirmActionWithin(rootNode) {
    if (!rootNode?.querySelectorAll) return null;
    const candidates = [];
    if (rootNode.matches?.('button,[role="button"]')) candidates.push(rootNode);
    candidates.push(...rootNode.querySelectorAll('button,[role="button"]'));
    for (const el of candidates) {
      if (!isVisible(el) || isRetKitElement(el)) continue;
      if (/^(?:remove|delete|confirm)$/i.test(textOf(el).trim())) return el;
    }
    return null;
  }

  function waitForPopupAction(activate, finder, timeoutMs = 1200) {
    return new Promise((resolve) => {
      let done = false;
      let observer = null;
      const timers = [];
      const finish = (value) => {
        if (done) return;
        done = true;
        observer?.disconnect?.();
        timers.forEach((timer) => clearTimeout(timer));
        resolve(value || null);
      };
      const inspect = (node) => {
        if (!node || node.nodeType !== 1) return null;
        const direct = finder(node);
        if (direct) return direct;
        let cursor = node.parentElement;
        for (let depth = 0; cursor && depth < 4 && cursor !== document.body; depth += 1, cursor = cursor.parentElement) {
          const found = finder(cursor);
          if (found) return found;
        }
        return null;
      };
      if (typeof root.MutationObserver === 'function') {
        observer = new root.MutationObserver((mutations) => {
          for (const mutation of mutations) {
            for (const node of mutation.addedNodes || []) {
              const found = inspect(node);
              if (found) { finish(found); return; }
            }
          }
        });
        observer.observe(document.body, { childList: true, subtree: true });
      }
      try { activate(); } catch { finish(null); return; }
      timers.push(setTimeout(() => {
        const popups = document.querySelectorAll('[role="dialog"],[role="menu"],[role="listbox"],[aria-modal="true"],[data-popper-placement],.mds-dropdown');
        for (const popup of popups) {
          const found = finder(popup);
          if (found) { finish(found); return; }
        }
      }, 120));
      timers.push(setTimeout(() => finish(null), timeoutMs));
    });
  }

  async function handOffNativeLocaleRemove(target) {
    const locale = displayLocale(target);
    const workspace = document.getElementById(IDS.workspace);
    if (!workspace || !canRemoveLocale(locale)) return { ok: false, removed: false, reason: 'Native locale removal handoff is unavailable' };

    document.getElementById(IDS.nativeLocaleAssist)?.remove();
    const banner = document.createElement('div');
    banner.id = IDS.nativeLocaleAssist;
    const text = document.createElement('span');
    text.textContent = `Remove ${locale} in MoEngage. RetKit will return automatically when the locale disappears.`;
    const back = document.createElement('button');
    back.type = 'button';
    back.textContent = 'Return to RetKit';
    banner.append(text, back);
    document.body.appendChild(banner);

    const previousVisibility = workspace.style.visibility;
    const previousOverflow = document.body.style.overflow;
    workspace.style.visibility = 'hidden';
    document.body.style.overflow = '';
    diagBreadcrumb('locale.remove-native-assist.start', { locale });

    // Switching to the locale is non-destructive and makes the native MoEngage
    // removal affordance easier to find. The actual remove click remains manual.
    try { await switchNativeLocale(locale); } catch {}

    return await new Promise((resolve) => {
      let done = false;
      let timer = null;
      let timeout = null;
      const finish = async (reason = '') => {
        if (done) return;
        done = true;
        if (timer) clearInterval(timer);
        if (timeout) clearTimeout(timeout);
        banner.remove();
        workspace.style.visibility = previousVisibility;
        document.body.style.overflow = previousOverflow || 'hidden';
        invalidateNativeLocaleDiscovery();
        let current = [];
        try { current = await discoverNativeLocalesDeep(); } catch {}
        const removed = !current.includes(locale);
        renderLocaleStrip(true);
        updateLocaleUi(true);
        syncSubjectFromMoEngage(true);
        if (removed) {
          // A removed locale can briefly leave RetKit bound to an unmounted,
          // empty Froala editor. Rebind to whichever native locale survived.
          try { root.__RetKitMoEngageCore?.rebindNativeEditorFromMoEngage?.({ preserveCursor: false }); } catch {}
          diagBreadcrumb('locale.remove-native-assist.done', { locale });
          resolve({ ok: true, removed: true, reason: '' });
          return;
        }
        if (reason === 'timeout') diagIncident('locale_remove_native_assist_incomplete', `MoEngage did not remove ${locale}`, { locale, currentLocales: current });
        resolve({ ok: false, removed: false, reason: `MoEngage did not remove ${locale}` });
      };
      back.addEventListener('click', () => finish('manual'));
      timer = setInterval(async () => {
        if (done) return;
        invalidateNativeLocaleDiscovery();
        try {
          const current = await discoverNativeLocalesDeep();
          if (!current.includes(locale)) finish('removed');
        } catch {}
      }, 300);
      timeout = setTimeout(() => finish('timeout'), 60000);
    });
  }

  async function removeNativeLocale(target) {
    const locale = displayLocale(target);
    if (!canRemoveLocale(locale)) return { ok: false, removed: false, reason: `${locale || 'Default'} locale cannot be removed` };
    await discoverNativeLocalesDeep();
    const existing = discoverNativeLocales();
    if (!existing.includes(locale)) return { ok: true, removed: false, reason: 'Locale is not present' };

    // Removal is destructive. Do not guess at private React controls: hand the
    // final delete to the real MoEngage UI and observe the locale list until the
    // target disappears, mirroring the safe add-locale fallback.
    return await handOffNativeLocaleRemove(locale);
  }

  function findVisibleLocaleOption(target) {
    const aliases = new Set(localeAliases(target));
    const roots = [...document.querySelectorAll('[role="dialog"],[role="menu"],[role="listbox"],[aria-modal="true"],[data-popper-placement],.mds-dropdown,[class*="popover" i],[class*="dropdown-menu" i]')]
      .filter((node) => isVisible(node) && !isRetKitElement(node));
    const findWithin = (rootNode) => {
      const candidates = [];
      if (rootNode?.matches?.('[role="option"],[role="menuitem"],button,li,label')) candidates.push(rootNode);
      candidates.push(...(rootNode?.querySelectorAll?.('[role="option"],[role="menuitem"],button,li,label,[aria-selected]') || []));
      let best = null;
      for (const el of candidates) {
        if (!isVisible(el) || isRetKitElement(el)) continue;
        if (!aliases.has(localeCodeFromOptionElement(el))) continue;
        const clickable = el.closest('button,[role="option"],[role="menuitem"],li,label') || el;
        if (!best || textOf(clickable).length < textOf(best).length) best = clickable;
      }
      return best;
    };
    for (const rootNode of roots) {
      const found = findWithin(rootNode);
      if (found) return found;
    }
    // Semantic-only fallback; never scan every generic div/span on the React page.
    return findWithin(document);
  }

  let lastLocaleSwitch = null;

  // Wait until the native editor really shows `wanted` (not just the tab):
  // the editor changed since the click that selected it, and is stable.
  async function waitForLocaleContent(wanted, options = {}) {
    const timeoutMs = Number(options.timeoutMs) || 6000;
    const unchangedAfterMs = Number(options.unchangedAfterMs) || 2500;
    const pending = lastLocaleSwitch && lastLocaleSwitch.locale === wanted && !lastLocaleSwitch.settled ? lastLocaleSwitch : null;
    const baseEditor = pending ? pending.beforeEditor : null;
    const baseHtml = pending ? pending.beforeHtml : null;
    const started = pending ? pending.at : Date.now();
    let lastEditor = null;
    let lastHtml = null;
    let stableSince = Date.now();
    while (Date.now() - started < timeoutMs) {
      const native = getNativeEditorOutsideWorkspace();
      const html = String(native?.getValue?.() || '');
      const selected = getNativeSelectedLocale();
      const tabOk = !selected || selected === wanted;
      const changed = !pending || (Boolean(native) && (native !== baseEditor || html !== baseHtml));
      if (native !== lastEditor || html !== lastHtml) { lastEditor = native; lastHtml = html; stableSince = Date.now(); }
      const stableMs = Date.now() - stableSince;
      if (html && tabOk && changed && stableMs >= 300) {
        if (pending) pending.settled = true;
        return { html, confirmed: true, locale: wanted };
      }
      if (html && tabOk && !changed && Date.now() - started >= unchangedAfterMs && stableMs >= 300) {
        if (pending) pending.settled = true;
        return { html, confirmed: false, locale: wanted, reason: 'same HTML as the previous locale' };
      }
      await wait(60);
    }
    throw new Error(`MoEngage did not show ${wanted} in time`);
  }

  async function switchNativeLocale(target, options = {}) {
    const locale = displayLocale(target);
    if (!locale) return { ok: false, reason: 'Locale is empty' };
    // Текущая локаль — это выбранная вкладка MoEngage; lang в HTML не решает.
    const current = getNativeSelectedLocale() || getActiveLocale();
    if (current === locale) {
      if (options.rebind !== false) await rebindWorkspaceAfterLocaleChange(locale);
      return { ok: true, reason: 'Already active' };
    }

    // Remember what the editor showed before the click: the switch is only
    // finished when the editor stops showing this (see waitForLocaleContent).
    {
      const beforeEditor = getNativeEditorOutsideWorkspace();
      lastLocaleSwitch = { locale, beforeEditor, beforeHtml: String(beforeEditor?.getValue?.() || ''), at: Date.now(), settled: false };
    }
    // Пока MoEngage перерисовывает тяжёлую локаль (AR, большой HTML), вкладок на миг нет —
    // ждём их до 5 с, а не падаем сразу «tab … was not found».
    let direct = findDirectLocaleControl(locale);
    for (let waited = 0; !direct && waited < 5000; waited += 200) {
      await wait(200);
      direct = findDirectLocaleControl(locale);
    }
    if (direct?.type === 'select') setNativeSelect(direct.control, direct.option);
    else if (direct?.type === 'click') {
      // Вкладка в конце длинного списка может быть за краем — сначала прокрутить к ней.
      try { direct.control.scrollIntoView?.({ block: 'nearest', inline: 'center' }); } catch {}
      direct.control.click();
    }
    else {
      const trigger = findLocaleDropdownTrigger();
      if (!trigger) return { ok: false, reason: `MoEngage locale tab ${locale} was not found` };
      trigger.click();
      await wait(100);
      const option = findVisibleLocaleOption(locale);
      if (!option) return { ok: false, reason: `Locale ${locale} was not found in MoEngage` };
      option.click();
    }

    const activated = await waitForNativeLocaleActivation(locale, Number(options.timeoutMs) || 2600);
    if (!activated) return { ok: false, reason: `MoEngage did not render ${locale} after the locale click` };

    if (options.rebind !== false) {
      const rebound = await rebindWorkspaceAfterLocaleChange(locale);
      if (!rebound) return { ok: false, reason: `RetKit could not bind the ${locale} editor` };
    }
    return { ok: true, reason: '' };
  }

  // Switch MoEngage to a locale and return ITS html. MoEngage highlights the
  // tab first and swaps the editor content later; templates also keep the
  // same <html lang> in every locale. So neither the tab nor lang proves the
  // content is the new locale's: wait until the editor itself changed (new
  // instance or new value) and stayed stable. Returns { html, confirmed }.
  async function readNativeLocaleHtmlSettled(locale, options = {}) {
    const wanted = displayLocale(locale);
    if (!wanted) throw new Error('Locale is empty');
    const switched = await switchNativeLocale(wanted, { rebind: false, preferNative: true, timeoutMs: 4000 });
    if (!switched?.ok) throw new Error(switched?.reason || `Could not switch to ${wanted}`);
    return waitForLocaleContent(wanted, options);
  }

  async function readNativeLocaleHtmlFast(locale) {
    const result = await readNativeLocaleHtmlSettled(locale);
    return result.html;
  }

  async function rebindWorkspaceAfterLocaleChange(targetLocale = '') {
    const base = root.__RetKitMoEngageCore;
    if (!document.getElementById(IDS.workspace) || !base?.rebindNativeEditorFromMoEngage) return false;
    const wanted = displayLocale(targetLocale);
    // Bind RetKit only to the editor that really shows the new locale —
    // binding to the previous locale's editor is how one locale's HTML got
    // shown (and then saved) under another locale's tab.
    // waitForLocaleContent already proves the editor switched (new instance or
    // new value, then stable). <html lang> is NOT proof either way: templates
    // keep one lang for every locale, people paste a Spanish email into the
    // French tab, and lang="fr" vs FR_FR never matched literally. Rejecting by
    // lang is what left RetKit on ES while MoEngage was already on FR.
    let settled = null;
    let settleError = '';
    try { settled = await waitForLocaleContent(wanted, { timeoutMs: 8000 }); } catch (error) { settleError = String(error?.message || error); }
    const sameLanguage = (a, b) => localeLanguage(a) === localeLanguage(b);
    let lastReason = '';
    let lastLang = '';
    for (const delay of [60, 120, 220, 360, 600, 900, 1400]) {
      await wait(delay);
      const workspace = document.getElementById(IDS.workspace);
      const nativeNode = [...document.querySelectorAll('.CodeMirror')].find((node) => !workspace?.contains(node) && node?.CodeMirror);
      const native = nativeNode?.CodeMirror || null;
      if (!native) { lastReason = 'no MoEngage code editor on the page'; continue; }
      lastLang = displayLocale(localeFromHtml(native.getValue?.() || ''));
      // Only when we could not see the switch settle do we fall back to lang,
      // and then by language (FR = FR_FR), never letter-for-letter.
      if (!settled && wanted && lastLang && !sameLanguage(lastLang, wanted) && delay < 1400) { lastReason = `editor still shows ${lastLang}`; continue; }
      if (base.rebindNativeEditorFromMoEngage({ preserveCursor: false })) {
        syncSubjectFromMoEngage(true);
        diagBreadcrumb('locale.bound', { locale: wanted, settled: Boolean(settled?.confirmed), lang: lastLang });
        return true;
      }
      lastReason = 'RetKit could not attach to the MoEngage editor';
    }
    diagIncident('locale_bind_failed', `RetKit could not bind the ${wanted} editor`, {
      locale: wanted, selectedTab: getNativeSelectedLocale() || '', htmlLang: lastLang,
      settled: Boolean(settled), confirmed: Boolean(settled?.confirmed), settleError, reason: lastReason,
    });
    return false;
  }

  function setLocaleLoading(locale, visible) {
    const workspace = document.getElementById(IDS.workspace);
    if (!workspace) return;
    let loading = document.getElementById(IDS.localeLoading);
    if (!visible) {
      loading?.remove();
      return;
    }
    if (!loading) {
      loading = document.createElement('div');
      loading.id = IDS.localeLoading;
      workspace.appendChild(loading);
    }
    setTextContentIfChanged(loading, `Switching to ${displayLocale(locale) || locale}…`);
  }


  function replaceOverlayHtmlAsEdit(editor, nextHtml, origin = 'retkit-rtl') {
    if (!editor?.replaceRange || !editor?.getValue) return false;
    const previous = editor.getValue();
    if (previous === nextHtml) return true;
    const cursor = editor.getCursor?.() || { line: 0, ch: 0 };
    const scroll = editor.getScrollInfo?.() || null;
    const lastLine = Math.max(0, (editor.lineCount?.() || 1) - 1);
    const end = { line: lastLine, ch: String(editor.getLine?.(lastLine) || '').length };
    const apply = () => editor.replaceRange(String(nextHtml || ''), { line: 0, ch: 0 }, end, origin);
    if (typeof editor.operation === 'function') editor.operation(apply);
    else apply();
    try {
      const finalLine = Math.max(0, (editor.lineCount?.() || 1) - 1);
      const line = Math.min(cursor.line || 0, finalLine);
      const ch = Math.min(cursor.ch || 0, String(editor.getLine?.(line) || '').length);
      editor.setCursor?.({ line, ch });
      if (scroll) editor.scrollTo?.(scroll.left, scroll.top);
    } catch {}
    return editor.getValue() === String(nextHtml || '');
  }

  function documentRtl(html, locale) {
    const engine = root.RetKitRtlCore;
    if (!engine?.applyRtl) return null;
    const lang = (localeLanguage(locale) || 'AR').toLowerCase();
    let out;
    let illustrations = 0;
    let alreadyRtl = false;
    let frameFixed = false;
    try {
      out = engine.applyRtl(String(html || ''), {
        mode: 'document',
        lang: lang === 'en' ? 'ar' : lang,
        onReport: (report) => {
          illustrations = Array.isArray(report?.illustrations) ? report.illustrations.length : 0;
          alreadyRtl = Boolean(report?.alreadyRtl);
          frameFixed = Boolean(report?.frameFixed);
        },
      });
    } catch (error) {
      if (error?.code === 'RETKIT_RTL_MODE_CONFLICT') {
        return { error: 'это письмо уже переведено в RTL другим способом — откройте ↶ Original и примените ещё раз' };
      }
      return null;
    }
    if (out === html) return { mode: 'document', html: out, totalCount: 0, alreadyRtl };
    if (frameFixed) return { mode: 'document', html: out, totalCount: 1, blockCount: 0, sideCount: 0, illustrations: 0, frameFixed: true };
    const count = (value, re) => (String(value).match(re) || []).length;
    const blockCount = count(out, /\sdir="rtl"/g) - count(html, /\sdir="rtl"/g);
    const sideCount = count(out, /(?:padding|margin|border)-(?:left|right)|float\s*:|text-align\s*:\s*right/gi);
    return { mode: 'document', html: out, totalCount: Math.max(1, blockCount), blockCount: Math.max(0, blockCount), sideCount, illustrations };
  }

  function applyRtlFix() {
    const editor = getOverlayEditor();
    if (!editor) {
      workspaceStatus('RetKit editor is not ready', 'error');
      return;
    }

    const active = getActiveLocale();
    const localeKey = displayLocale(active) || '__CURRENT__';
    const currentHtml = editor.getValue();
    const toggleState = rtlToggleStates.get(localeKey) || null;

    if (toggleState && rtlToggleDecision(toggleState.before, toggleState.after, currentHtml) === 'revert') {
      const restored = toggleState.before;
      const changed = replaceOverlayHtmlAsEdit(editor, restored, 'retkit-rtl-revert');
      if (!changed) {
        diagIncident('rtl_fix_apply_failed', 'RetKit could not restore the RTL snapshot in the editor', { locale: active || '' });
        workspaceStatus('RTL Fix: could not restore this locale', 'error');
        return;
      }
      rtlToggleStates.delete(localeKey);
      editor.focus?.();
      diagBreadcrumb('rtl.fix.reverted', { locale: active || '', length: restored.length });
      workspaceStatus(`RTL Fix reverted${active ? ` · ${active}` : ''}`, 'ok');
      updateLocaleUi(false);
      return;
    }

    // Полная арабизация (тот же движок, что в студии): dir/lang у письма,
    // dir="rtl" на блоках, зеркальные стороны inline и в <style>. Старый
    // точечный RTL остаётся запасным, если движок не загрузился.
    const result = documentRtl(currentHtml, active) || transformRtlHtml(currentHtml, { allParagraphs: true });
    if (result.error) {
      workspaceStatus(`RTL Fix: ${result.error}`, 'error');
      return;
    }
    if (!result.totalCount) {
      workspaceStatus(result.alreadyRtl ? 'RTL Fix: письмо уже арабизировано — ничего не менял' : 'RTL Fix: nothing to change', 'ok');
      diagBreadcrumb('rtl.fix.skipped', { locale: active || '', reason: result.alreadyRtl ? 'already-rtl' : 'no-change' });
      return;
    }

    const changed = replaceOverlayHtmlAsEdit(editor, result.html, 'retkit-rtl-apply');
    if (!changed) {
      diagIncident('rtl_fix_apply_failed', 'RetKit transform succeeded but the editor did not keep the RTL HTML', {
        locale: active || '',
        beforeLength: currentHtml.length,
        afterLength: result.html.length,
      });
      workspaceStatus('RTL Fix: editor rejected the transformed HTML', 'error');
      return;
    }

    rtlToggleStates.set(localeKey, { locale: active, before: currentHtml, after: result.html });
    editor.focus?.();
    diagBreadcrumb('rtl.fix.applied', {
      locale: active || '',
      mode: result.mode || 'text',
      paragraphCount: result.paragraphCount,
      cellCount: result.cellCount,
      alignCount: result.alignCount || 0,
      beforeLength: currentHtml.length,
      afterLength: result.html.length,
    });
    workspaceStatus(result.frameFixed
      ? `RTL Fix · ${localeUiLabel(active) || 'locale'}: письмо уже арабское — снял dir="rtl" с html/body и внешнего каркаса (на Samsung письмо обрезалось). Сохраните кампанию. Ещё раз — вернуть как было`
      : result.mode === 'document'
      ? `RTL Fix · ${localeUiLabel(active) || 'locale'}: письмо арабизировано — ${result.blockCount} блоков справа налево, ${result.sideCount} сторон отзеркалено${result.illustrations ? `, карточек с картинкой на фоне оставлено на месте: ${result.illustrations}` : ''}. Ещё раз — вернуть как было`
      : `RTL Fix applied${active ? ` · ${active}` : ''}: ${result.paragraphCount} p + ${result.cellCount} td + ${result.alignCount || 0} aligned containers`, 'ok');
    updateLocaleUi(false);
  }

  function renderLocaleStrip(forceDiscovery = false) {
    const strip = document.getElementById(IDS.localeStrip);
    if (!strip) return;

    let locales = [];
    if (!forceDiscovery && strip.dataset.locales) {
      locales = strip.dataset.locales.split(',').filter(Boolean);
    } else {
      locales = discoverNativeLocales();
      strip.dataset.locales = locales.join(',');
      scheduleNativeLocaleDiscovery(forceDiscovery ? 0 : 30);
    }

    const active = getActiveLocale();
    const signature = `${active}|${locales.join(',')}`;
    if (strip.dataset.signature === signature) return;
    strip.dataset.signature = signature;
    strip.replaceChildren();

    for (const locale of locales) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = `rk-v052-locale-tab${locale === active ? ' rk-active' : ''}`;
      tab.dataset.rkLocale = String(locale).toUpperCase();
      tab.textContent = localeUiLabel(locale);
      tab.title = `Switch MoEngage to ${locale}`;
      tab.addEventListener('click', async () => {
        // Сравниваем с реально выбранной вкладкой MoEngage, а не с догадкой по lang.
        if (locale === (getNativeSelectedLocale() || getActiveLocale())) return;
        tab.disabled = true;
        setLocaleLoading(locale, true);
        workspaceStatus(`Switching MoEngage to ${locale}…`, 'neutral');
        try {
          // Save the open locale first; if MoEngage did not take it, stay here.
          const flush = await Promise.resolve(root.__RetKitMoEngageCore?.flushBeforeLocaleSwitch?.() || { ok: true });
          if (flush && flush.ok === false) {
            workspaceStatus(flush.reason, 'error');
            diagBreadcrumb('locale.switch.blocked', { from: getActiveLocale(), to: locale });
            return;
          }
          const from = getActiveLocale();
          diagBreadcrumb('locale.switch.start', { from, to: locale });
          const result = await switchNativeLocale(locale);
          diagBreadcrumb(result.ok ? 'locale.switch.done' : 'locale.switch.failed', { from, to: locale, reason: result.reason || '' });
          if (result.ok) {
            workspaceStatus(`MoEngage locale: ${locale}`, 'ok');
            renderLocaleStrip(true);
            updateLocaleUi(false);
            syncSubjectFromMoEngage(true);
          } else {
            if (!/could not bind/.test(result.reason || '')) diagIncident('locale_switch_failed', result.reason || `Switch to ${locale} failed`, { from, to: locale });
            // Не оставляем RetKit показывать одну локаль, когда MoEngage уже
            // на другой: перерисовываем вкладки по тому, что реально открыто.
            renderLocaleStrip(true);
            updateLocaleUi(false);
            workspaceStatus(`${result.reason}. Нажмите вкладку ${locale} ещё раз; если повторится — скачайте Logs.`, 'error');
          }
        } finally {
          setLocaleLoading(locale, false);
          tab.disabled = false;
        }
      });
      const wrap = document.createElement('span');
      wrap.className = 'rk-v061-locale-wrap';
      wrap.appendChild(tab);
      if (canRemoveLocale(locale)) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'rk-v061-locale-remove';
        remove.textContent = '×';
        remove.title = `Remove ${locale} from MoEngage`;
        remove.addEventListener('click', async (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!root.confirm?.(`Remove locale ${locale} from this MoEngage campaign?`)) return;
          remove.disabled = true;
          workspaceStatus(`Removing ${locale}…`, 'neutral');
          try {
            const result = await removeNativeLocale(locale);
            workspaceStatus(result.ok ? `Removed ${locale}` : result.reason, result.ok ? 'ok' : 'error');
          } finally { remove.disabled = false; }
        });
        wrap.appendChild(remove);
      }
      strip.appendChild(wrap);
    }

    if (!locales.length) {
      const hint = document.createElement('span');
      hint.className = 'rk-v050-hint';
      hint.textContent = 'Locales…';
      strip.appendChild(hint);
    }
    // Red/yellow dots of the locale check (src/shared/locale-lint.js) survive re-renders.
    try { root.__RetKitMoEngageCore?.applyLocaleLintMarks?.(); } catch {}
  }

  function findByExactText(rootNode, labels, selector = 'button,[role="button"],a,span,div,label') {
    const wanted = new Set((Array.isArray(labels) ? labels : [labels]).map((item) => String(item).trim().toLowerCase()));
    let best = null;
    for (const el of rootNode.querySelectorAll(selector)) {
      const text = textOf(el).toLowerCase();
      if (!wanted.has(text) || !isVisible(el)) continue;
      if (!best || el.children.length < best.children.length) best = el;
    }
    return best;
  }

  function findLabeledControl(section, labelText) {
    const label = findByExactText(section, labelText, 'label,span,div,p,strong');
    if (!label) return null;
    const selector = 'select,[role="combobox"],[aria-haspopup="listbox"],[aria-haspopup="menu"],[aria-expanded],button,input,[tabindex]';

    // MoEngage Test Campaign uses MDS dropdown containers. Prefer the actual
    // dropdown nearest the label rather than a nested arrow/button.
    const lr = label.getBoundingClientRect?.();
    if (lr) {
      let dropdownBest = null;
      let dropdownScore = Infinity;
      for (const dropdown of section.querySelectorAll('.mds-dropdown')) {
        if (!isVisible(dropdown) || isRetKitElement(dropdown)) continue;
        const dr = dropdown.getBoundingClientRect?.();
        if (!dr) continue;
        const vertical = Math.max(0, dr.top - lr.bottom);
        if (dr.top < lr.top - 8 || vertical > 190) continue;
        const score = labeledControlGeometryScore(lr, dr);
        if (score < dropdownScore) { dropdownBest = dropdown; dropdownScore = score; }
      }
      if (dropdownBest) return dropdownBest;
    }

    // First prefer the nearest control visually below the label. MoEngage's
    // Test Campaign uses React dropdowns whose label and trigger are siblings,
    // sometimes without for/id/data-testid links.
    let best = null;
    let bestScore = Infinity;
    for (const control of section.querySelectorAll(selector)) {
      if (control === label || !isVisible(control) || control.closest(`#${IDS.workspace}`)) continue;
      const fr = control.getBoundingClientRect?.();
      if (!lr || !fr) continue;
      const vertical = Math.max(0, fr.top - lr.bottom);
      const leftDelta = Math.abs(fr.left - lr.left);
      const sameColumnPenalty = leftDelta > Math.max(220, fr.width) ? 500 : 0;
      const score = labeledControlGeometryScore(lr, fr) + sameColumnPenalty;
      if (fr.top < lr.top - 8 || vertical > 190) continue;
      if (score < bestScore) { best = control; bestScore = score; }
    }
    if (best) return best;

    let cursor = label.parentElement;
    for (let depth = 0; cursor && depth < 7 && section.contains(cursor); depth += 1, cursor = cursor.parentElement) {
      const controls = [...cursor.querySelectorAll(selector)].filter((control) => control !== label && isVisible(control));
      if (controls.length === 1) return controls[0];
    }
    return null;
  }

  function setNativeValue(element, value) {
    if (!element) return false;
    const next = String(value ?? '');
    const isEditable = element.getAttribute?.('contenteditable') === 'true' || element.isContentEditable === true;
    if (isEditable) {
      try { element.focus?.(); } catch {}
      if (element.textContent !== next) element.textContent = next;
      try { element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: next })); }
      catch { try { element.dispatchEvent(new Event('input', { bubbles: true })); } catch {} }
      try { element.dispatchEvent(new Event('change', { bubbles: true })); } catch {}
      return true;
    }
    const proto = element.tagName === 'TEXTAREA' ? root.HTMLTextAreaElement?.prototype : root.HTMLInputElement?.prototype;
    const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    try {
      if (setter) setter.call(element, next);
      else element.value = next;
    } catch { element.value = next; }
    dispatchChange(element);
    return true;
  }

  function readNativeValue(element) {
    if (!element) return '';
    const isEditable = element.getAttribute?.('contenteditable') === 'true' || element.isContentEditable === true;
    return String(isEditable ? (element.textContent || '') : (element.value || ''));
  }



  function findFieldNearTextLabel(labelPattern) {
    const workspace = document.getElementById(IDS.workspace);
    const labels = [...document.querySelectorAll('label,span,div,p,strong')]
      .filter((el) => !workspace?.contains(el) && labelPattern.test(textOf(el)) && isVisible(el));
    const fields = [...document.querySelectorAll('input, textarea, [contenteditable="true"]')]
      .filter((el) => !workspace?.contains(el) && isVisible(el) && isTextLikeSubjectFieldElement(el));
    let best = null;
    let bestScore = Infinity;
    for (const label of labels) {
      const lr = label.getBoundingClientRect?.();
      for (const field of fields) {
        const fr = field.getBoundingClientRect?.();
        let score = 100000;
        if (lr && fr) {
          const vertical = Math.max(0, fr.top - lr.bottom);
          const reverse = Math.max(0, lr.top - fr.bottom);
          const horizontal = Math.abs((fr.left + fr.right) / 2 - (lr.left + lr.right) / 2);
          const overlap = Math.max(0, Math.min(fr.right, lr.right) - Math.max(fr.left, lr.left));
          score = vertical * 3 + reverse * 12 + horizontal * 0.2 - Math.min(overlap, 200) * 0.4;
          if (fr.top < lr.top - 12) score += 500;
          if (Math.abs(fr.top - lr.bottom) > 260) score += 1000;
        } else {
          const relation = label.compareDocumentPosition?.(field) || 0;
          score = relation & Node.DOCUMENT_POSITION_FOLLOWING ? 100 : 1000;
        }
        if (score < bestScore) { best = field; bestScore = score; }
      }
    }
    return bestScore < 1300 ? best : null;
  }


  // The Subject lookup can scan every label/span/div on the MoEngage page, and
  // the toolbar heartbeat calls it about once a second. Reuse the last match
  // while it is still mounted and visible; rescan only when React replaced it.
  let cachedNativeSubjectInput = null;

  function findNativeSubjectInput() {
    const workspace = document.getElementById(IDS.workspace);
    const cached = cachedNativeSubjectInput;
    if (cached && cached.isConnected && !workspace?.contains(cached) && isVisible(cached)) return cached;
    cachedNativeSubjectInput = locateNativeSubjectInput() || null;
    return cachedNativeSubjectInput;
  }

  function locateNativeSubjectInput() {
    const workspace = document.getElementById(IDS.workspace);
    const directSelectors = [
      'input[name*="subject" i]',
      'input[id*="subject" i]',
      'input[placeholder*="subject" i]',
      '[data-testid*="subject" i] input',
      '[contenteditable="true"][placeholder*="subject" i]',
      '#personalization_container[contenteditable="true"][placeholder*="subject" i]',
    ];
    for (const selector of directSelectors) {
      for (const input of document.querySelectorAll(selector)) {
        if (workspace?.contains(input) || !isVisible(input)) continue;
        return input;
      }
    }

    const labels = [...document.querySelectorAll('label,span,div,p')]
      .filter((el) => !workspace?.contains(el) && /^Subject\s*\*?$/i.test(textOf(el)) && isVisible(el))
      .sort((a, b) => a.children.length - b.children.length);
    for (const label of labels) {
      let cursor = label.parentElement;
      for (let depth = 0; cursor && depth < 8; depth += 1, cursor = cursor.parentElement) {
        if (workspace?.contains(cursor)) break;
        const inputs = [...cursor.querySelectorAll('input, textarea, [contenteditable="true"]')].filter((input) => isVisible(input) && !workspace?.contains(input) && isTextLikeSubjectFieldElement(input));
        if (inputs.length === 1) return inputs[0];
      }
    }
    return findFieldNearTextLabel(/^Subject\s*\*?$/i);
  }

  // ── Preview text и отправитель ──────────────────────────────────────────
  // У MoEngage у этих полей стабильные data-testid (проверено разведкой
  // 2026-10-29): редактируемые div#personalization_container. Ищем по ним.
  const NATIVE_FIELD_TESTIDS = Object.freeze({
    preview: 'email-preview-text',
    senderName: 'email-sender-name',
    replyTo: 'email-reply-address',
    replySame: 'reply-email-same-checkbox',
    replySameControl: 'reply-email-same-checkbox-control',
    fromEmail: 'from-email-address',
  });

  function findNativeField(key) {
    const testid = NATIVE_FIELD_TESTIDS[key];
    if (!testid) return null;
    const workspace = document.getElementById(IDS.workspace);
    const all = [...document.querySelectorAll(`[data-testid="${testid}"]`)].filter((el) => !workspace?.contains(el) && !isRetKitElement(el));
    return all.find((el) => isVisible(el)) || all[0] || null;
  }

  function cleanDropdownText(value) {
    return String(value || '').replace(/arrow_drop_(?:down|up)/g, '').replace(/\s+/g, ' ').trim();
  }

  // «Email Connector» без своего data-testid: ищем выпадающий список MDS
  // рядом с подписью, но не тот, что From.
  function findConnectorDropdown() {
    const from = findNativeField('fromEmail');
    const labels = [...document.querySelectorAll('label,span,div,p')]
      .filter((el) => !isRetKitElement(el) && /^Email\s*Connector\s*\*?/i.test(textOf(el)) && textOf(el).length < 40)
      .sort((a, c) => a.querySelectorAll('*').length - c.querySelectorAll('*').length);
    for (const label of labels) {
      for (let box = label.parentElement, depth = 0; box && depth < 5; box = box.parentElement, depth += 1) {
        const found = [...box.querySelectorAll('.mds-dropdown, [class*="mds-dropdown__trigger"]')]
          .find((el) => !from || (!el.contains(from) && !from.contains(el)));
        if (found) return found.closest('.mds-dropdown') || found;
      }
    }
    return null;
  }

  function senderDropdown(kind) {
    if (kind === 'connector') return findConnectorDropdown();
    const trigger = findNativeField('fromEmail');
    return trigger?.closest?.('.mds-dropdown') || trigger || null;
  }

  function dropdownValue(control) {
    if (!control) return '';
    const trigger = control.querySelector?.('.mds-dropdown__trigger') || control;
    return cleanDropdownText(textOf(trigger));
  }

  // В списке MoEngage бывают заголовки групп (жирное «Sendgrid» над
  // «IQOption») — это подпись провайдера, а не вариант.
  function isMdsGroupHeader(el) {
    if (!el) return true;
    if (el.getAttribute?.('aria-disabled') === 'true' || el.hasAttribute?.('disabled')) return true;
    if (/group|header|heading|title|label|disabled|section/i.test(String(el.className || '').replace(/mds-dropdown__popup__list__item(?!-)/g, ''))) return true;
    const weight = Number(root.getComputedStyle?.(el)?.fontWeight) || 400;
    const next = el.nextElementSibling;
    const nextWeight = next ? (Number(root.getComputedStyle?.(next)?.fontWeight) || 400) : weight;
    return weight >= 600 && nextWeight < 600;
  }

  function mdsOptionElements() {
    return [...document.querySelectorAll('.mds-dropdown__popup__list__item')]
      .filter((el) => !isRetKitElement(el) && isVisible(el) && !isMdsGroupHeader(el));
  }

  function visibleMdsOptions() {
    return mdsOptionElements().map((el) => cleanDropdownText(textOf(el))).filter(Boolean);
  }

  async function openMdsDropdown(control) {
    activateMdsDropdown(control);
    for (let i = 0; i < 10; i += 1) {
      await wait(70);
      if (visibleMdsOptions().length) return true;
    }
    const host = mdsDropdownHost(control);
    if (host) invokeReactHandler(host, 'onMouseDown', dropdownClickable(control) || control);
    for (let i = 0; i < 10; i += 1) {
      await wait(70);
      if (visibleMdsOptions().length) return true;
    }
    return false;
  }

  async function closeMdsDropdown(control) {
    if (!document.querySelector('.mds-dropdown__popup__list__item')) return;
    try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); } catch {}
    await wait(80);
    // Клик «мимо» закрывает выпадашки MDS; повторный клик по ним — последнее средство.
    if (visibleMdsOptions().length) {
      try { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); document.body.dispatchEvent(new MouseEvent('click', { bubbles: true })); } catch {}
      await wait(80);
    }
    if (visibleMdsOptions().length) activateMdsDropdown(control);
    await wait(80);
  }

  /** Варианты выпадающего списка MoEngage: открыть, прочитать, закрыть. */
  async function readSenderDropdownOptions(kind) {
    const control = senderDropdown(kind);
    if (!control) return { value: '', options: [] };
    const value = dropdownValue(control);
    if (!(await openMdsDropdown(control))) return { value, options: value ? [value] : [] };
    const options = [...new Set(visibleMdsOptions())];
    await closeMdsDropdown(control);
    return { value, options: options.length ? options : (value ? [value] : []) };
  }

  async function selectSenderDropdown(kind, wanted) {
    const control = senderDropdown(kind);
    const label = kind === 'connector' ? 'Email Connector' : 'From email';
    if (!control) return { ok: false, reason: `${label} dropdown not found` };
    if (dropdownValue(control) === wanted) return { ok: true, changed: false };
    if (!(await openMdsDropdown(control))) return { ok: false, reason: `${label} dropdown did not open` };
    const item = mdsOptionElements().find((el) => cleanDropdownText(textOf(el)) === wanted);
    if (!item) { await closeMdsDropdown(control); return { ok: false, reason: `${label}: no option “${wanted}”` }; }
    activateNativeControl(item);
    await wait(260);
    const now = dropdownValue(senderDropdown(kind));
    return now === wanted ? { ok: true, changed: true } : { ok: false, reason: `${label} stayed “${now}”` };
  }

  function readNativeSender() {
    const sameBox = findNativeField('replySame');
    return {
      found: Boolean(findNativeField('senderName')),
      connector: dropdownValue(senderDropdown('connector')),
      senderName: readNativeValue(findNativeField('senderName')).trim(),
      fromEmail: cleanDropdownText(textOf(findNativeField('fromEmail'))),
      replyTo: readNativeValue(findNativeField('replyTo')).trim(),
      replySame: sameBox ? Boolean(sameBox.checked) : true,
    };
  }

  function normaliseSenderPreset(value = {}) {
    const senderName = String(value.senderName ?? '').trim().slice(0, 120);
    const replyTo = String(value.replyTo ?? '').trim().slice(0, 200);
    const replySame = value.replySame !== false;
    const name = String(value.name ?? '').trim().slice(0, 40) || senderName;
    const connector = String(value.connector ?? '').trim().slice(0, 120);
    const fromEmail = String(value.fromEmail ?? '').trim().slice(0, 200);
    return { name, senderName, replyTo: replySame ? '' : replyTo, replySame, connector, fromEmail };
  }

  function normaliseSenderPresets(value) {
    const list = Array.isArray(value?.presets) ? value.presets : (Array.isArray(value) ? value : []);
    const seen = new Set();
    const presets = [];
    for (const item of list) {
      const preset = normaliseSenderPreset(item);
      if (!preset.senderName || seen.has(preset.name.toLowerCase())) continue;
      seen.add(preset.name.toLowerCase());
      presets.push(preset);
    }
    const last = String(value?.last || '');
    return { presets: presets.slice(0, 20), last: presets.some((p) => p.name === last) ? last : (presets[0]?.name || '') };
  }

  function readSenderPresets() {
    try { return normaliseSenderPresets(JSON.parse(localStorage.getItem(STORAGE.senderPresets) || '{}')); }
    catch { return normaliseSenderPresets({}); }
  }

  function writeSenderPresets(value) {
    const next = normaliseSenderPresets(value);
    try { localStorage.setItem(STORAGE.senderPresets, JSON.stringify(next)); } catch {}
    return next;
  }

  /** Что надо поменять, чтобы в локали стало как в desired. Пустой список — уже так. */
  function senderChangesNeeded(current = {}, desired = {}) {
    const want = normaliseSenderPreset(desired);
    const changes = [];
    if (want.connector && String(current.connector || '').trim() !== want.connector) changes.push('connector');
    if (want.fromEmail && String(current.fromEmail || '').trim() !== want.fromEmail) changes.push('fromEmail');
    if (want.senderName && String(current.senderName || '').trim() !== want.senderName) changes.push('senderName');
    if (Boolean(current.replySame) !== want.replySame) changes.push('replySame');
    if (!want.replySame && want.replyTo && String(current.replyTo || '').trim() !== want.replyTo) changes.push('replyTo');
    return changes;
  }

  function senderSummary(value = {}) {
    const name = String(value.senderName || '').trim() || '—';
    const from = String(value.fromEmail || '').trim();
    return from ? `${name} <${from}>` : name;
  }

  async function waitForNativeField(key, timeoutMs = 1600) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const el = findNativeField(key);
      if (el) return el;
      await wait(80);
    }
    return null;
  }

  // Поля отправителя живут на под-вкладке «Sender Details». Если открыта
  // «Attachments» или «Gmail annotation», их нет в DOM — откроем нужную.
  async function ensureSenderDetailsVisible() {
    if (findNativeField('senderName')) return true;
    const tab = [...document.querySelectorAll('[role="tab"],button,div,span,a')]
      .find((el) => !isRetKitElement(el) && textOf(el) === 'Sender Details' && isVisible(el));
    tab?.click?.();
    return Boolean(await waitForNativeField('senderName', 1500));
  }

  async function writeNativeSender(desired) {
    const want = normaliseSenderPreset(desired);
    if (!(await ensureSenderDetailsVisible())) return { ok: false, reason: 'Sender fields not found (open Email details → Sender Details)' };
    const before = readNativeSender();
    const changes = senderChangesNeeded(before, want);
    if (!changes.length) return { ok: true, changed: false, before, after: before };
    if (changes.includes('connector')) {
      const picked = await selectSenderDropdown('connector', want.connector);
      if (!picked.ok) return { ok: false, reason: picked.reason, before, after: readNativeSender() };
      await wait(300);
    }
    if (want.fromEmail && readNativeSender().fromEmail !== want.fromEmail) {
      const picked = await selectSenderDropdown('from', want.fromEmail);
      if (!picked.ok) return { ok: false, reason: picked.reason, before, after: readNativeSender() };
    }
    if (changes.includes('senderName')) {
      const field = findNativeField('senderName');
      setNativeValue(field, want.senderName);
      try { field.dispatchEvent(new Event('blur', { bubbles: true })); } catch {}
    }
    if (changes.includes('replySame')) {
      // Кликаем сам checkbox: клик по нарисованной галочке внутри <label>
      // браузер передаёт ещё и в input — вышло бы два переключения.
      const box = findNativeField('replySame');
      box?.click?.();
      await wait(120);
      if (readNativeSender().replySame !== want.replySame) {
        findNativeField('replySameControl')?.click?.();
        await wait(120);
      }
    }
    if (!want.replySame && want.replyTo) {
      const reply = await waitForNativeField('replyTo', 800);
      if (reply && readNativeValue(reply).trim() !== want.replyTo) {
        setNativeValue(reply, want.replyTo);
        try { reply.dispatchEvent(new Event('blur', { bubbles: true })); } catch {}
      }
    }
    await wait(160);
    const after = readNativeSender();
    const left = senderChangesNeeded(after, want);
    if (left.length) return { ok: false, reason: `MoEngage did not keep: ${left.join(', ')}`, before, after };
    return { ok: true, changed: true, before, after };
  }

  async function applySenderToLocales(desired, locales, onProgress = () => {}) {
    const core = root.__RetKitMoEngageCore;
    const targets = sortLocalesForUi(locales || []);
    const results = [];
    if (!targets.length) return results;
    const flush = await Promise.resolve(core?.flushBeforeLocaleSwitch?.() || { ok: true });
    if (!flush?.ok) return [{ locale: '', ok: false, reason: flush?.reason || 'Current locale was not saved' }];
    const origin = getNativeSelectedLocale() || getActiveLocale();
    core?.setMultiLocaleBusy?.(true, `Sender 0/${targets.length}…`);
    diagBreadcrumb('sender.apply.start', { locales: targets });
    try {
      for (let index = 0; index < targets.length; index += 1) {
        const locale = targets[index];
        onProgress(locale, `${index + 1}/${targets.length}`);
        core?.setMultiLocaleBusy?.(true, `Sender ${index + 1}/${targets.length}…`);
        const switched = await switchNativeLocale(locale, { rebind: false, preferNative: true, timeoutMs: 4000 });
        if (!switched?.ok) { results.push({ locale, ok: false, reason: switched?.reason || 'could not open locale' }); continue; }
        await wait(200);
        let written;
        try { written = await writeNativeSender(desired); } catch (error) { written = { ok: false, reason: error?.message || String(error) }; }
        results.push({ locale, ...written });
      }
    } finally {
      if (origin) { try { await switchNativeLocale(origin, { preferNative: true, rebind: true }); } catch {} }
      core?.setMultiLocaleBusy?.(false);
      syncSubjectFromMoEngage(true);
    }
    const failed = results.filter((r) => !r.ok);
    diagBreadcrumb('sender.apply.done', { done: results.filter((r) => r.ok).length, failed: failed.length });
    if (failed.length) diagIncident('sender_apply_partial', `Sender not applied in ${failed.length} locale(s)`, { failed: failed.map((f) => ({ locale: f.locale, reason: f.reason })) });
    return results;
  }

  function paintSenderChip() {
    const chip = document.getElementById(IDS.senderChip);
    if (!chip) return;
    const current = readNativeSender();
    const presets = readSenderPresets();
    const empty = current.found && !current.senderName;
    chip.dataset.state = empty ? 'empty' : (current.found ? 'ok' : 'unknown');
    const key = JSON.stringify([current.found, current.senderName, current.fromEmail, empty, presets.last]);
    if (chip.dataset.key === key) return;
    chip.dataset.key = key;
    chip.replaceChildren();
    const icon = document.createElement('span');
    icon.textContent = empty ? '⚠' : '✉';
    const name = document.createElement('span');
    name.textContent = !current.found ? 'Sender' : (empty ? (presets.last ? `Sender empty · ${presets.last}?` : 'Sender empty') : current.senderName);
    chip.append(icon, name);
    if (current.found && !empty && current.fromEmail) {
      const mail = document.createElement('span');
      mail.className = 'rk-sender-mail';
      mail.textContent = current.fromEmail;
      chip.appendChild(mail);
    }
    chip.title = current.found
      ? `Sender: ${current.senderName || '(empty)'}\nFrom: ${current.fromEmail || '—'}\nReply-to: ${current.replySame ? 'same as From' : (current.replyTo || '—')}\nClick: presets · apply to all locales`
      : 'Sender fields are not visible in MoEngage (Email details → Sender Details)';
  }

  function syncPreheaderFromMoEngage(force = false) {
    const target = document.getElementById(IDS.preheaderInput);
    const native = findNativeField('preview');
    if (!target) return false;
    target.disabled = !native;
    target.placeholder = native ? 'Preview text (preheader)' : 'Preview text — not found in MoEngage';
    if (!native || (!force && document.activeElement === target)) return false;
    const next = readNativeValue(native);
    if (target.value === next) return false;
    target.value = next;
    return true;
  }

  function commitPreheaderToMoEngage(value) {
    const native = findNativeField('preview');
    if (!native) { workspaceStatus('MoEngage Preview Text field was not found', 'error'); return false; }
    const next = String(value ?? '');
    if (readNativeValue(native) === next) return true;
    setNativeValue(native, next);
    try { native.dispatchEvent(new Event('blur', { bubbles: true })); } catch {}
    workspaceStatus('Preview text updated in MoEngage', 'ok');
    return true;
  }

  function renderSenderPopover() {
    const existing = document.getElementById(IDS.senderPopover);
    if (existing) { existing.remove(); return; }
    closeBridgePopovers(IDS.senderPopover);
    const current = readNativeSender();
    let store = readSenderPresets();
    const lastPreset = store.presets.find((p) => p.name === store.last);
    // Пустой отправитель — сразу предлагаем последний пресет.
    const start = current.found && current.senderName ? current : (lastPreset || current);
    const pop = document.createElement('div');
    pop.id = IDS.senderPopover;
    pop.className = 'rk-v050-popover';
    pop.innerHTML = `
      <div class="rk-v050-head"><strong>Sender</strong><button class="rk-v050-secondary" data-close>×</button></div>
      <div class="rk-v050-grid">
        <div class="rk-sender-presets" data-presets></div>
        <label class="rk-sender-field"><span class="rk-v050-hint">Sender name</span><input class="rk-v050-input" data-sender-name autocomplete="off" spellcheck="false" placeholder="IQ Option"></label>
        <div class="rk-sender-two">
          <label class="rk-sender-field"><span class="rk-v050-hint">Email Connector</span><select class="rk-v050-select" data-connector></select></label>
          <label class="rk-sender-field"><span class="rk-v050-hint">From</span><select class="rk-v050-select" data-from></select></label>
        </div>
        <div class="rk-v050-hint" data-dd-hint hidden></div>
        <div class="rk-sender-field">
          <label class="rk-v050-row"><input type="checkbox" data-reply-same> <span>Reply-to same as From</span></label>
          <input class="rk-v050-input" data-reply-to autocomplete="off" spellcheck="false" placeholder="reply@…">
        </div>
        <div class="rk-v050-grid">
          <div class="rk-v050-row"><span class="rk-v050-hint" style="flex:1">Locales</span>
            <button class="rk-v050-secondary" type="button" data-current>Current</button>
            <button class="rk-v050-secondary" type="button" data-all>All</button></div>
          <div class="rk-v054-test-locales" data-locales></div>
        </div>
        <div class="rk-sender-results" data-results hidden></div>
        <div class="rk-sender-actions">
          <button class="rk-v050-secondary" type="button" data-save-preset>Save as preset</button>
          <button class="rk-v050-primary" type="button" data-apply>Apply</button>
        </div>
      </div>`;
    const $ = (sel) => pop.querySelector(sel);
    const nameInput = $('[data-sender-name]');
    const sameBox = $('[data-reply-same]');
    const replyInput = $('[data-reply-to]');
    const applyBtn = $('[data-apply]');
    const fill = (value) => {
      nameInput.value = value.senderName || '';
      sameBox.checked = value.replySame !== false;
      replyInput.value = value.replySame !== false ? '' : (value.replyTo || '');
      replyInput.hidden = sameBox.checked;
    };
    const connectorSel = $('[data-connector]');
    const fromSel = $('[data-from]');
    const setOptions = (select, options, value) => {
      const list = [...new Set([value, ...options].filter(Boolean))];
      select.replaceChildren(...list.map((text) => { const o = document.createElement('option'); o.value = text; o.textContent = text; return o; }));
      if (!list.length) { const o = document.createElement('option'); o.value = ''; o.textContent = '—'; select.appendChild(o); }
      select.value = value || list[0] || '';
    };
    setOptions(connectorSel, [], start.connector || current.connector);
    setOptions(fromSel, [], start.fromEmail || current.fromEmail);
    const fillBase = fill;
    const fillAll = (value) => {
      fillBase(value);
      if (value.connector) setOptions(connectorSel, [...connectorSel.options].map((o) => o.value), value.connector);
      if (value.fromEmail) setOptions(fromSel, [...fromSel.options].map((o) => o.value), value.fromEmail);
    };
    fill(start);
    // Списки MoEngage читаем один раз при открытии окна: открыть, прочитать, закрыть.
    (async () => {
      const hint = $('[data-dd-hint]');
      try {
        const conn = await readSenderDropdownOptions('connector');
        if (!pop.isConnected) return;
        setOptions(connectorSel, conn.options, conn.value || connectorSel.value);
        const from = await readSenderDropdownOptions('from');
        if (!pop.isConnected) return;
        setOptions(fromSel, from.options, from.value || fromSel.value);
        connectorSel.disabled = conn.options.length <= 1;
        fromSel.disabled = from.options.length <= 1;
        if (conn.options.length <= 1 && from.options.length <= 1) {
          hint.hidden = false;
          hint.textContent = 'MoEngage offers one connector and one From address for this project.';
        }
      } catch (error) {
        hint.hidden = false;
        hint.textContent = `Could not read MoEngage lists: ${error?.message || error}`;
      }
    })();
    connectorSel.addEventListener('change', () => {
      const hint = $('[data-dd-hint]');
      hint.hidden = false;
      hint.textContent = 'From list depends on the connector — it is refreshed after Apply.';
    });
    sameBox.addEventListener('change', () => { replyInput.hidden = sameBox.checked; });

    const available = discoverNativeLocales();
    const active = getActiveLocale();
    if (active && !available.includes(active)) available.push(active);
    const ordered = sortLocalesForUi(available);
    const localeBox = $('[data-locales]');
    const selected = () => [...pop.querySelectorAll('input[data-test-locale]:checked')].map((i) => i.dataset.testLocale);
    const paintApply = () => {
      const n = selected().length;
      applyBtn.textContent = n > 1 ? `Apply to ${n} locales` : 'Apply';
      applyBtn.disabled = !n;
    };
    const setLocales = (list) => { renderTestLocaleChoices(localeBox, ordered, list); paintApply(); };
    // По умолчанию — все: ради этого окно и открывают.
    setLocales(ordered);
    localeBox.addEventListener('change', paintApply);
    $('[data-current]').addEventListener('click', () => setLocales(active ? [active] : []));
    $('[data-all]').addEventListener('click', () => setLocales(ordered));

    const desired = () => normaliseSenderPreset({ senderName: nameInput.value, replySame: sameBox.checked, replyTo: replyInput.value, connector: connectorSel.value, fromEmail: fromSel.value });
    const paintPresets = () => {
      const box = $('[data-presets]');
      box.replaceChildren();
      if (!store.presets.length) {
        const hint = document.createElement('span');
        hint.className = 'rk-v050-hint';
        hint.textContent = 'No presets yet — fill the fields and press “Save as preset”.';
        box.appendChild(hint);
        return;
      }
      const now = desired();
      for (const preset of store.presets) {
        const chip = document.createElement('span');
        chip.className = 'rk-sender-preset';
        chip.dataset.active = String(!senderChangesNeeded(now, preset).length && now.senderName === preset.senderName);
        chip.title = `${preset.senderName}${preset.fromEmail ? ` <${preset.fromEmail}>` : ''}${preset.connector ? ` · ${preset.connector}` : ''} · reply-to ${preset.replySame ? 'same as From' : preset.replyTo}`;
        const label = document.createElement('b');
        label.textContent = preset.name;
        const del = document.createElement('button');
        del.type = 'button';
        del.textContent = '×';
        del.title = 'Delete preset';
        del.addEventListener('click', (event) => {
          event.stopPropagation();
          store = writeSenderPresets({ presets: store.presets.filter((p) => p.name !== preset.name), last: store.last });
          paintPresets();
        });
        chip.append(label, del);
        chip.addEventListener('click', () => {
          fillAll(preset);
          store = writeSenderPresets({ ...store, last: preset.name });
          paintPresets();
        });
        box.appendChild(chip);
      }
    };
    paintPresets();
    nameInput.addEventListener('input', paintPresets);

    $('[data-save-preset]').addEventListener('click', () => {
      const value = desired();
      if (!value.senderName) { workspaceStatus('Sender name is empty — nothing to save', 'error'); return; }
      const name = (prompt('Preset name', value.senderName) || '').trim();
      if (!name) return;
      store = writeSenderPresets({ presets: [{ ...value, name }, ...store.presets.filter((p) => p.name !== name)], last: name });
      paintPresets();
      workspaceStatus(`Preset “${name}” saved`, 'ok');
    });
    $('[data-close]').addEventListener('click', () => pop.remove());

    applyBtn.addEventListener('click', async () => {
      const value = desired();
      const locales = selected();
      if (!value.senderName) { workspaceStatus('Sender name is empty', 'error'); nameInput.focus(); return; }
      if (!value.replySame && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.replyTo)) { workspaceStatus('Reply-to is not an email address', 'error'); replyInput.focus(); return; }
      const matching = store.presets.find((p) => !senderChangesNeeded(value, p).length && p.senderName === value.senderName);
      if (matching) store = writeSenderPresets({ ...store, last: matching.name });
      const results = $('[data-results]');
      results.hidden = false;
      results.replaceChildren();
      const row = (locale, text, cls) => {
        let line = results.querySelector(`[data-locale="${locale}"]`);
        if (!line) { line = document.createElement('div'); line.dataset.locale = locale; results.appendChild(line); }
        line.replaceChildren();
        const a = document.createElement('b'); a.textContent = localeUiLabel(locale) || 'current';
        const b = document.createElement('span'); b.className = cls || ''; b.textContent = text;
        line.append(a, b);
      };
      for (const control of pop.querySelectorAll('button,input')) control.disabled = true;
      let list;
      try {
        if (locales.length === 1 && locales[0] === active) {
          const one = await writeNativeSender(value);
          list = [{ locale: active, ...one }];
        } else {
          list = await applySenderToLocales(value, locales, (locale, step) => row(locale, `writing ${step}…`));
        }
      } finally {
        for (const control of pop.querySelectorAll('button,input')) control.disabled = false;
        paintApply();
      }
      for (const r of list) {
        if (!r.ok) row(r.locale, `✗ ${r.reason}`, 'err');
        else if (!r.changed) row(r.locale, 'already set', 'same');
        else row(r.locale, `✓ ${senderSummary(r.before)} → ${senderSummary(r.after)}`, 'ok');
      }
      const bad = list.filter((r) => !r.ok).length;
      workspaceStatus(bad
        ? `Sender: ${list.length - bad}/${list.length} locales done · see the list`
        : `Sender set in ${list.length} locale(s) · press MoEngage “Done/Save” to keep it`, bad ? 'error' : 'ok');
      paintSenderChip();
    });

    document.getElementById(IDS.workspace)?.appendChild(pop) || document.body.appendChild(pop);
    nameInput.focus();
  }

  // ── Вес письма ───────────────────────────────────────────────────────────
  // Те же пороги, что в студии и сборке: от 102 КБ Gmail обрезает письмо
  // («[Сообщение обрезано]»), 90–102 КБ — близко; <style> больше 16 КБ Gmail
  // выбрасывает целиком вместе с @media.
  const WEIGHT_KB = 1024;
  const WEIGHT_WARN = 90 * WEIGHT_KB;
  const WEIGHT_CLIP = 102 * WEIGHT_KB;
  const WEIGHT_GMAIL_STYLE = 16 * WEIGHT_KB;
  function utf8Bytes(text) {
    const value = String(text || '');
    try { return new TextEncoder().encode(value).length; } catch { return unescape(encodeURIComponent(value)).length; }
  }
  function measureEmailWeight(html) {
    const text = String(html || '');
    const bytes = utf8Bytes(text);
    let styleBytes = 0;
    text.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (all, css) => { styleBytes = Math.max(styleBytes, utf8Bytes(css)); return all; });
    const kb = (n) => `${(n / WEIGHT_KB).toFixed(1).replace(/\.0$/, '')} КБ`;
    const level = bytes >= WEIGHT_CLIP ? 'clip' : (bytes >= WEIGHT_WARN ? 'warn' : 'ok');
    const lines = [
      `Вес письма: ${kb(bytes)} · Gmail обрезает от ${kb(WEIGHT_CLIP)}${level === 'clip' ? ' — ЭТО ПИСЬМО ОБРЕЖЕТСЯ' : (level === 'warn' ? ' — близко к обрезке' : '')}`,
      styleBytes ? `Самый большой <style>: ${kb(styleBytes)}${styleBytes > WEIGHT_GMAIL_STYLE ? ' — больше 16 КБ, Gmail выбросит его вместе с @media' : ' — Gmail его оставит'}` : '',
      'MoEngage добавит трекинг к ссылкам — отправленное письмо будет немного тяжелее.',
    ].filter(Boolean);
    return { bytes, styleBytes, level: styleBytes > WEIGHT_GMAIL_STYLE && level === 'ok' ? 'warn' : level, label: `⚖ ${kb(bytes)}`, title: lines.join('\n') };
  }
  let weightGeneration = null;
  function paintWeightChip() {
    const head = document.querySelector(`#${IDS.workspace} #retkit-mo-editor-pane .rk-pane-head`)
      || document.querySelector(`#${IDS.workspace} .rk-pane-head`);
    if (!head) return;
    let chip = document.getElementById(IDS.weightChip);
    if (!chip) {
      chip = document.createElement('span');
      chip.id = IDS.weightChip;
      head.querySelector('strong')?.insertAdjacentElement('afterend', chip) || head.appendChild(chip);
      weightGeneration = null;
    }
    const cm = getOverlayEditor();
    if (!cm) return;
    const generation = cm.changeGeneration?.() ?? null;
    if (generation !== null && generation === weightGeneration) return;
    weightGeneration = generation;
    const m = measureEmailWeight(cm.getValue());
    chip.textContent = m.label;
    chip.title = m.title;
    chip.dataset.level = m.level;
  }

  // ── Doctor ───────────────────────────────────────────────────────────────
  // Проходит по всем местам MoEngage, за которые держится RetKit, и говорит
  // PASS / FAIL / UNKNOWN. Только чтение: ничего не кликает и не пишет.
  // UNKNOWN — «сейчас не видно» (свёрнут блок, другая под-вкладка), не поломка.
  function doctorSummary(checks = []) {
    const count = (s) => checks.filter((c) => c.status === s).length;
    const fail = count('FAIL');
    const unknown = count('UNKNOWN');
    return { pass: count('PASS'), fail, unknown, state: fail ? 'fail' : (unknown ? 'unknown' : 'pass') };
  }

  function runDoctor() {
    const checks = [];
    const add = (id, label, status, detail = '', hint = '') => checks.push({ id, label, status, detail, hint });
    const probe = root.__RetKitMoEngageCore?.doctorProbe?.() || { error: 'RetKit core is not loaded' };
    if (probe.error) add('core', 'Ядро RetKit', 'FAIL', probe.error, 'Перезагрузите страницу; если не помогло — переустановите расширение.');

    add('editor', 'Редактор кода MoEngage', probe.nativeEditor ? 'PASS' : 'FAIL',
      probe.nativeEditor ? `${Math.round((probe.nativeLength || 0) / 1024)} КБ HTML` : 'CodeMirror не найден',
      probe.nativeEditor ? '' : 'Откройте шаг с Template Editor и включите режим кода </>.');
    add('codeview', 'Кнопка Code View', probe.codeViewButton ? 'PASS' : 'FAIL',
      probe.codeViewButton ? 'через неё RetKit сохраняет правки' : 'кнопка </> редактора не найдена',
      probe.codeViewButton ? '' : 'Без неё правки не дойдут до MoEngage. Прокрутите к Template Editor.');
    add('body', 'Письмо в MoEngage не пустое', probe.nativeBodyEmpty ? 'FAIL' : (probe.nativeEditor ? 'PASS' : 'UNKNOWN'),
      probe.nativeBodyEmpty ? 'код пустой, а превью с письмом' : '',
      probe.nativeBodyEmpty ? 'Перезагрузите страницу и откройте локаль заново. Ничего не сохраняйте.' : '');
    add('preview', 'Превью MoEngage', probe.renderedLength ? 'PASS' : 'UNKNOWN',
      probe.renderedLength ? 'RetKit показывает рендер MoEngage' : 'превью ещё не готово',
      probe.renderedLength ? '' : 'RetKit покажет локальное превью; это не мешает правкам.');

    let tabs = [];
    try { tabs = sortLocalesForUi(discoverNativeLocales()); } catch {}
    add('locales', 'Вкладки локалей', tabs.length ? 'PASS' : 'FAIL', tabs.length ? tabs.map(localeUiLabel).join(', ') : 'не найдены',
      tabs.length ? '' : 'Прокрутите страницу к вкладкам Default / ar_KW… или перезагрузите её.');
    const tab = (() => { try { return displayLocale(getNativeSelectedLocale() || ''); } catch { return ''; } })();
    const bound = displayLocale(probe.boundLocale || '');
    if (probe.workspaceOpen) {
      const same = !tab || !bound || tab === bound || localeLanguage(tab) === localeLanguage(bound);
      add('bound', 'RetKit и MoEngage на одной локали', !tab ? 'UNKNOWN' : (same ? 'PASS' : 'FAIL'),
        tab ? `MoEngage: ${localeUiLabel(tab)} · RetKit: ${localeUiLabel(bound) || '—'}` : 'вкладка MoEngage не распознана',
        same ? '' : 'Нажмите нужную локаль в строке LOCALES RetKit — он перечитает её.');
    }

    const field = (key, label, hintIfMissing) => {
      const el = key === 'subject' ? findNativeSubjectInput() : (key === 'connector' ? senderDropdown('connector') : findNativeField(key));
      const value = key === 'connector' || key === 'fromEmail' ? dropdownValue(key === 'fromEmail' ? senderDropdown('from') : el) : readNativeValue(el).trim();
      add(`field-${key}`, label, el ? 'PASS' : 'UNKNOWN', el ? (value ? `«${value.slice(0, 60)}»` : 'пусто') : 'не видно на странице', el ? '' : hintIfMissing);
    };
    const senderHint = 'Разверните Email details → Sender Details в MoEngage.';
    field('subject', 'Subject', senderHint);
    field('preview', 'Preheader (Preview Text)', senderHint);
    field('senderName', 'Sender Name', senderHint);
    field('connector', 'Email Connector', senderHint);
    field('fromEmail', 'From email', senderHint);
    field('replyTo', 'Reply-to', senderHint);
    const senderEmpty = findNativeField('senderName') && !readNativeValue(findNativeField('senderName')).trim();
    if (senderEmpty) add('sender-empty', 'Sender Name заполнен', 'FAIL', 'пусто — MoEngage не отправит', 'Кнопка отправителя в строке Subject → пресет → Apply.');

    add('test', 'Блок Test Campaign', findTestCampaignSection() ? 'PASS' : 'UNKNOWN', findTestCampaignSection() ? 'Send test готов' : 'не видно',
      findTestCampaignSection() ? '' : 'Нужен только для Send test: он ниже на странице MoEngage.');
    add('sync', 'Правки дошли до MoEngage', probe.applying || probe.multiLocaleBusy ? 'UNKNOWN' : (probe.dirty ? 'FAIL' : 'PASS'),
      probe.applying ? 'идёт запись' : (probe.multiLocaleBusy ? 'идёт работа по локалям' : (probe.dirty ? 'есть несохранённая правка' : 'всё записано')),
      probe.dirty && !probe.applying ? 'Подождите 2–3 с или сделайте паузу в наборе. Не держит дольше — смотрите Logs.' : '');
    add('originals', 'Хранилище «Original»', root.__RetKitOriginals ? 'PASS' : 'UNKNOWN', root.__RetKitOriginals ? 'можно вернуть исходное письмо' : 'не загружено',
      root.__RetKitOriginals ? '' : 'Кнопка ↶ Original не будет работать в этой вкладке.');
    let storageOk = false;
    try { localStorage.setItem('retkit-doctor-probe', '1'); localStorage.removeItem('retkit-doctor-probe'); storageOk = true; } catch {}
    add('storage', 'Память браузера (пресеты)', storageOk ? 'PASS' : 'FAIL', storageOk ? '' : 'localStorage недоступен',
      storageOk ? '' : 'Пресеты отправителя не сохранятся. Проверьте, не режим ли инкогнито.');

    const summary = doctorSummary(checks);
    diagBreadcrumb('doctor.run', { pass: summary.pass, fail: summary.fail, unknown: summary.unknown, failed: checks.filter((c) => c.status === 'FAIL').map((c) => c.id) });
    return { checks, summary, at: new Date().toISOString() };
  }

  function doctorReportText(result) {
    const version = textOf(document.querySelector(`#${IDS.workspace} .rk-version`)) || '';
    const lines = [`RetKit Doctor ${version} · ${result.at}`, `${location.origin}${location.pathname}`,
      `PASS ${result.summary.pass} · FAIL ${result.summary.fail} · UNKNOWN ${result.summary.unknown}`, ''];
    for (const c of result.checks) lines.push(`${c.status.padEnd(7)} ${c.label}${c.detail ? ` — ${c.detail}` : ''}${c.hint ? `\n        → ${c.hint}` : ''}`);
    return lines.join('\n');
  }

  function paintDoctorButton(result) {
    const button = document.getElementById(IDS.doctorButton);
    if (!button || !result) return;
    button.dataset.state = result.summary.state;
    button.title = `Doctor: PASS ${result.summary.pass} · FAIL ${result.summary.fail} · UNKNOWN ${result.summary.unknown}\nПроверка всех мест MoEngage, с которыми работает RetKit`;
  }

  function renderDoctorPopover() {
    const existing = document.getElementById(IDS.doctorPopover);
    if (existing) { existing.remove(); return; }
    closeBridgePopovers(IDS.doctorPopover);
    const pop = document.createElement('div');
    pop.id = IDS.doctorPopover;
    pop.className = 'rk-v050-popover';
    pop.innerHTML = `
      <div class="rk-v050-head"><strong>Doctor</strong><button class="rk-v050-secondary" data-close>×</button></div>
      <div class="rk-doc-summary" data-summary></div>
      <div class="rk-doc-list" data-list></div>
      <div class="rk-sender-actions">
        <button class="rk-v050-secondary" type="button" data-copy>Скопировать отчёт</button>
        <button class="rk-v050-primary" type="button" data-run>Проверить снова</button>
      </div>`;
    let last = null;
    const paint = () => {
      last = runDoctor();
      paintDoctorButton(last);
      const s = last.summary;
      pop.querySelector('[data-summary]').innerHTML = `<span><b>${s.pass}</b> PASS</span><span><b>${s.fail}</b> FAIL</span><span><b>${s.unknown}</b> UNKNOWN</span>`;
      const list = pop.querySelector('[data-list]');
      list.replaceChildren();
      const order = { FAIL: 0, UNKNOWN: 1, PASS: 2 };
      for (const c of [...last.checks].sort((a, b2) => order[a.status] - order[b2.status])) {
        const row = document.createElement('div');
        row.className = 'rk-doc-row';
        const badge = document.createElement('span');
        badge.className = 'rk-doc-badge';
        badge.dataset.s = c.status;
        badge.textContent = c.status;
        const body = document.createElement('div');
        const name = document.createElement('div');
        name.className = 'rk-doc-name';
        name.textContent = c.label;
        body.appendChild(name);
        if (c.detail) { const d = document.createElement('div'); d.className = 'rk-doc-detail'; d.textContent = c.detail; body.appendChild(d); }
        if (c.hint) { const h = document.createElement('div'); h.className = 'rk-doc-hint'; h.textContent = `→ ${c.hint}`; body.appendChild(h); }
        row.append(badge, body);
        list.appendChild(row);
      }
    };
    pop.querySelector('[data-close]').addEventListener('click', () => pop.remove());
    pop.querySelector('[data-run]').addEventListener('click', paint);
    pop.querySelector('[data-copy]').addEventListener('click', async (event) => {
      const copyBtn = event.currentTarget;
      const text = doctorReportText(last || runDoctor());
      let ok = false;
      try { await navigator.clipboard.writeText(text); ok = true; } catch {
        // Запасной путь, если буфер обмена не разрешён странице.
        try {
          const area = document.createElement('textarea');
          area.value = text; area.style.cssText = 'position:fixed;opacity:0';
          pop.appendChild(area); area.select(); ok = document.execCommand('copy'); area.remove();
        } catch {}
      }
      if (!ok) {
        copyBtn.textContent = 'Не скопировалось';
        workspaceStatus('Не удалось скопировать отчёт Doctor', 'error');
        return;
      }
      copyBtn.textContent = '✓ Скопировано';
      copyBtn.classList.add('rk-v050-primary');
      copyBtn.classList.remove('rk-v050-secondary');
      for (const b2 of pop.querySelectorAll('button')) b2.disabled = true;
      workspaceStatus('Отчёт Doctor в буфере обмена — вставьте его в чат', 'ok');
      setTimeout(() => pop.remove(), 900);
    });
    document.getElementById(IDS.workspace)?.appendChild(pop) || document.body.appendChild(pop);
    paint();
  }

  let doctorTimer = null;
  function scheduleSilentDoctor(delay = 2500) {
    clearTimeout(doctorTimer);
    doctorTimer = setTimeout(() => { try { paintDoctorButton(runDoctor()); } catch {} }, delay);
  }

  function syncSubjectFromMoEngage(force = false) {
    const changed = syncSubjectOnlyFromMoEngage(force);
    if (!root.__RetKitMoEngageCore?.isMultiLocaleBusy?.()) {
      try { syncPreheaderFromMoEngage(force); } catch {}
      try { paintSenderChip(); } catch {}
    }
    try { paintWeightChip(); } catch {}
    return changed;
  }

  function syncSubjectOnlyFromMoEngage(force = false) {
    const multiLocaleBusy = Boolean(root.__RetKitMoEngageCore?.isMultiLocaleBusy?.());
    if (multiLocaleBusy) return false;
    const target = document.getElementById(IDS.subjectInput);
    const native = findNativeSubjectInput();
    if (!target || !native) return false;
    if (!force && document.activeElement === target) return false;
    const next = readNativeValue(native);
    if (target.value === next) return false;
    target.value = next;
    return true;
  }

  function commitSubjectToMoEngage(value) {
    const native = findNativeSubjectInput();
    if (!native) {
      workspaceStatus('MoEngage Subject field was not found', 'error');
      return false;
    }
    const next = String(value ?? '');
    if (readNativeValue(native) === next) return true;
    setNativeValue(native, next);
    try { native.dispatchEvent(new Event('blur', { bubbles: true })); } catch {}
    workspaceStatus('Subject updated in MoEngage', 'ok');
    return true;
  }

  function findPersonaliseSwitch(section) {
    const direct = section.querySelector('input[name="Personalized preview" i], input[name="Personalised preview" i]');
    if (direct) return direct;
    const label = [...section.querySelectorAll('label,span,div,p')].find((el) => /Personalise with a random user/i.test(textOf(el)));
    if (!label) return null;
    let cursor = label;
    for (let depth = 0; cursor && depth < 5 && section.contains(cursor); depth += 1, cursor = cursor.parentElement) {
      const control = cursor.querySelector('input[type="checkbox"],[role="switch"]');
      if (control) return control;
    }
    return null;
  }

  function setSwitchState(control, checked) {
    if (!control) return false;
    const current = control.matches('input') ? Boolean(control.checked) : control.getAttribute('aria-checked') === 'true';
    if (current !== Boolean(checked)) control.click();
    return true;
  }

  function findPortalAction(label, options = {}) {
    const workspace = document.getElementById(IDS.workspace);
    const localeBar = options.excludeLocaleBar ? findNativeLocaleBar() : null;
    const wanted = String(label || '').trim().toLowerCase();
    let best = null;
    let bestScore = Infinity;
    for (const el of document.querySelectorAll('[role="option"],[role="menuitem"],li,label,button,a,span,div')) {
      if (isRetKitElement(el) || localeBar?.contains(el) || !isVisible(el) || textOf(el).toLowerCase() !== wanted) continue;
      const clickable = el.closest('[role="option"],[role="menuitem"],li,label,button,a') || el;
      const roleScore = clickable.matches?.('[role="option"],[role="menuitem"]') ? 0 : clickable.matches?.('li,label') ? 10 : 30;
      const score = roleScore + textOf(clickable).length + clickable.children.length * 4;
      if (score < bestScore) { best = clickable; bestScore = score; }
    }
    return best;
  }

  function testLocalePortalLabels(locale) {
    return nativeLocaleLabels(locale);
  }

  function dropdownClickable(control) {
    if (!control) return null;
    if (control.tagName === 'SELECT') return control;
    if (isMdsDropdownMeta({ className: control.className })) {
      return control.querySelector('.mds-dropdown__trigger, .mds-dropdown__trigger__inner, button, [role="button"], [tabindex]') || control;
    }
    return control.matches?.('button,[role="button"],[role="combobox"]')
      ? control
      : control.querySelector?.('button,[role="button"],[role="combobox"],[tabindex]') || control;
  }

  async function waitForPortalAction(label, options = {}, timeout = 1800) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const found = findPortalAction(label, options);
      if (found) return found;
      await wait(80);
    }
    return null;
  }

  async function waitForMdsPopupOption(label, timeout = 2200) {
    const wanted = String(label || '').replace(/\s+/g, ' ').trim();
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const items = [...document.querySelectorAll('.mds-dropdown__popup__list__item')];
      const found = items.find((el) => !isRetKitElement(el) && isMdsPopupOptionMeta({ className: el.className, text: textOf(el) }, wanted));
      if (found) return found;
      await wait(70);
    }
    return null;
  }

  function testLocalePopupFromAction(action) {
    let cursor = action;
    for (let depth = 0; cursor && depth < 8 && cursor !== document.body; depth += 1, cursor = cursor.parentElement) {
      const text = textOf(cursor);
      if (/Clear all/i.test(text) && /Select all/i.test(text) && /(?:Default|\bEN\b)/i.test(text)) return cursor;
    }
    return null;
  }

  function collectTestLocaleOptions(popup) {
    if (!popup) return [];
    const options = [];
    const seen = new Set();
    const selectors = [
      '[data-testid^="test-campaign-variation-locale-dropdown-option-"]',
      '.mds-dropdown__popup__list__item',
      '[role="option"]',
    ];

    for (const el of popup.querySelectorAll(selectors.join(','))) {
      const row = el.closest?.('[data-testid^="test-campaign-variation-locale-dropdown-option-"],.mds-dropdown__popup__list__item,[role="option"]') || el;
      if (!popup.contains(row) || seen.has(row) || !isVisible(row)) continue;
      const labelNode = row.querySelector?.('.mds-dropdown__popup__list__item__label') || row;
      const label = textOf(labelNode);
      const locale = testLocaleLabelToDisplay(label);
      if (!locale || !isKnownLocale(locale)) continue;
      seen.add(row);
      options.push({ locale, label, option: row });
    }
    return options;
  }

  function collectTestLocalePopupLabels(popup) {
    const exact = collectTestLocaleOptions(popup).map((item) => item.label);
    if (exact.length) return exact;

    // Fallback for older MDS builds that did not expose option test ids/classes.
    if (!popup) return [];
    const labels = [];
    const seen = new Set();
    for (const el of popup.querySelectorAll('label,[role="option"],li,button,span,div')) {
      const text = textOf(el);
      if (!text || text.length > 24) continue;
      const locale = testLocaleLabelToDisplay(text);
      if (!locale || !isKnownLocale(locale)) continue;
      if (seen.has(text)) continue;
      const sameChild = [...el.children].some((child) => textOf(child) === text);
      if (sameChild) continue;
      seen.add(text);
      labels.push(text);
    }
    return labels;
  }

  function findTestLocaleOptionInPopup(popup, wantedLabel) {
    if (!popup) return null;
    const wanted = String(wantedLabel || '').replace(/\s+/g, ' ').trim();
    const wantedLocale = testLocaleLabelToDisplay(wanted);
    const exact = collectTestLocaleOptions(popup).find((item) => item.locale === wantedLocale || item.label.toLowerCase() === wanted.toLowerCase());
    if (exact) return exact.option;

    let best = null;
    let bestScore = Infinity;
    for (const el of popup.querySelectorAll('label,[role="option"],li,button,span,div')) {
      if (textOf(el).toLowerCase() !== wanted.toLowerCase()) continue;
      const clickable = el.closest('.mds-dropdown__popup__list__item,label,[role="option"],li,button') || el;
      if (!popup.contains(clickable)) continue;
      const score = clickable.children.length * 5 + textOf(clickable).length;
      if (score < bestScore) { best = clickable; bestScore = score; }
    }
    return best;
  }

  function findVisibleTestLocalePopup(control) {
    const trigger = dropdownClickable(control) || control;
    const triggerRect = trigger?.getBoundingClientRect?.() || null;
    const candidates = [];
    const seen = new Set();
    const consider = (node) => {
      if (!node || seen.has(node) || isRetKitElement(node) || !isVisible(node)) return;
      seen.add(node);
      const labels = collectTestLocalePopupLabels(node);
      if (!labels.length) return;
      const rect = node.getBoundingClientRect?.();
      let distance = 0;
      if (triggerRect && rect) {
        const tx = triggerRect.left + triggerRect.width / 2;
        const ty = triggerRect.top + triggerRect.height / 2;
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        distance = Math.hypot(cx - tx, cy - ty);
      }
      candidates.push({ node, labels, distance, area: (rect?.width || 0) * (rect?.height || 0) });
    };

    for (const node of document.querySelectorAll('.mds-dropdown__popup,[role="listbox"],[role="menu"],.mds-popover')) consider(node);
    if (!candidates.length) {
      for (const option of document.querySelectorAll('.mds-dropdown__popup__list__item,[role="option"],label,li')) {
        if (!isVisible(option) || isRetKitElement(option)) continue;
        const locale = testLocaleLabelToDisplay(textOf(option));
        if (!locale || !isKnownLocale(locale)) continue;
        let cursor = option;
        for (let depth = 0; cursor && depth < 7 && cursor !== document.body; depth += 1, cursor = cursor.parentElement) {
          consider(cursor);
          if (candidates.length) break;
        }
      }
    }
    candidates.sort((a, b) => (a.distance - b.distance) || (a.area - b.area));
    return candidates[0]?.node || null;
  }

  function isTestLocaleOptionChecked(option) {
    if (!option) return false;
    const checkbox = option.matches?.('input[type="checkbox"]')
      ? option
      : option.querySelector?.('input[type="checkbox"],[role="checkbox"]');
    if (checkbox?.matches?.('input[type="checkbox"]')) return Boolean(checkbox.checked);
    const aria = checkbox?.getAttribute?.('aria-checked') ?? option.getAttribute?.('aria-checked');
    if (aria === 'true') return true;
    if (aria === 'false') return false;
    return /(?:^|[-_\s])(selected|checked|active)(?:$|[-_\s])/i.test(String(option.className || ''));
  }

  function setTestLocaleOptionState(option, checked) {
    if (!option) return false;
    if (isTestLocaleOptionChecked(option) === Boolean(checked)) return true;
    activateNativeControl(option);
    return true;
  }

  function findExactTestLocalePopup(control = null) {
    const popups = [...document.querySelectorAll('[data-testid="test-campaign-variation-locale-dropdown-popup"]')]
      .filter((popup) => popup?.isConnected && !isRetKitElement(popup) && isVisible(popup));
    if (!popups.length) return null;

    const trigger = dropdownClickable(control) || control;
    const triggerRect = trigger?.getBoundingClientRect?.() || null;
    const scored = popups.map((popup, index) => {
      const rect = popup.getBoundingClientRect?.();
      const optionCount = collectTestLocaleOptions(popup).length;
      const actionCount = Number(Boolean(findTestLocalePopupAction(popup, 'Select all')))
        + Number(Boolean(findTestLocalePopupAction(popup, 'Clear all')));
      let distance = 0;
      if (triggerRect && rect) {
        const tx = triggerRect.left + triggerRect.width / 2;
        const ty = triggerRect.top + triggerRect.height / 2;
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        distance = Math.hypot(cx - tx, cy - ty);
      }
      // Prefer a populated, current portal. Tether may leave older visible-looking
      // nodes in the DOM while React mounts the replacement. Later DOM nodes win ties.
      const score = (actionCount ? 0 : 4000) + (optionCount ? 0 : 2000) - optionCount * 40 + distance - index * 0.01;
      return { popup, score };
    });
    scored.sort((a, b) => a.score - b.score);
    return scored[0]?.popup || null;
  }

  function findTestLocalePopupAction(popup, label) {
    if (!popup) return null;
    const wanted = String(label || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const candidates = popup.querySelectorAll('[role="button"],button,a,span,div');
    for (const el of candidates) {
      if (!isVisible(el) || textOf(el).toLowerCase() !== wanted) continue;
      return el.closest('[role="button"],button,a') || el;
    }
    return null;
  }

  async function waitForTestLocalePopup(control, timeout = 1100) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const popup = findExactTestLocalePopup(control) || findVisibleTestLocalePopup(control);
      if (popup) return popup;
      await wait(70);
    }
    return null;
  }

  async function waitForTestLocaleAction(control, label, timeout = 2600) {
    const started = Date.now();
    let lastPopup = null;
    while (Date.now() - started < timeout) {
      const popup = findExactTestLocalePopup(control) || findVisibleTestLocalePopup(control);
      if (popup) {
        lastPopup = popup;
        const action = findTestLocalePopupAction(popup, label);
        if (action) return { popup, action };
      }
      await wait(80);
    }
    return { popup: lastPopup, action: null };
  }

  async function waitForTestLocaleOptions(control, requiredLocales = [], timeout = 2800) {
    const required = filterKnownLocales(requiredLocales || []);
    const started = Date.now();
    let last = { popup: null, options: [] };
    while (Date.now() - started < timeout) {
      const popup = findExactTestLocalePopup(control) || findVisibleTestLocalePopup(control);
      if (popup) {
        const options = collectTestLocaleOptions(popup);
        last = { popup, options };
        const available = new Set(options.map((item) => item.locale));
        if (!required.length || required.every((locale) => available.has(locale))) return last;
      }
      await wait(80);
    }
    return last;
  }

  async function setExactTestLocaleOptions(control, selectedLocales, campaignLocales, timeout = 3200) {
    const selected = new Set(filterKnownLocales(selectedLocales || []));
    const campaign = filterKnownLocales(campaignLocales || []);
    const required = campaign.length ? campaign : [...selected];
    let state = await waitForTestLocaleOptions(control, required, timeout);
    if (!state.popup) return { ok: false, reason: 'Test Campaign locale dropdown did not expose options' };

    const available = new Set(state.options.map((item) => item.locale));
    const missing = required.filter((locale) => !available.has(locale));
    if (missing.length) return { ok: false, reason: `Test Campaign locales not found: ${missing.join(', ')}`, available: [...available] };

    // Set the exact checkbox state instead of depending on Clear all / Select all.
    // This survives MDS remounts because every click re-acquires the live portal.
    for (const locale of required) {
      state = await waitForTestLocaleOptions(control, [locale], 1400);
      const item = state.options.find((entry) => entry.locale === locale);
      if (!item) return { ok: false, reason: `Test Campaign locale option was not found: ${locale}` };
      const should = selected.has(locale);
      if (isTestLocaleOptionChecked(item.option) !== should) {
        activateNativeControl(item.option);
        await wait(140);
      }
    }

    const verify = await waitForTestLocaleOptions(control, required, 1800);
    const byLocale = new Map(verify.options.map((item) => [item.locale, item]));
    const wrong = required.filter((locale) => {
      const item = byLocale.get(locale);
      return !item || isTestLocaleOptionChecked(item.option) !== selected.has(locale);
    });
    return wrong.length
      ? { ok: false, reason: `MoEngage did not keep Test Campaign locales: ${wrong.join(', ')}` }
      : { ok: true };
  }

  async function openTestLocalePopup(control) {
    const trigger = control?.matches?.('[data-testid="test-campaign-variation-locale-dropdown"]')
      ? control
      : control?.querySelector?.('[data-testid="test-campaign-variation-locale-dropdown"]') || dropdownClickable(control) || control;

    const exactPopup = () => [...document.querySelectorAll('[data-testid="test-campaign-variation-locale-dropdown-popup"]')]
      .filter((popup) => popup?.isConnected && !isRetKitElement(popup))
      .at(-1) || null;

    const readActions = (popup) => {
      if (!popup) return { popup: null, selectAll: null, clearAll: null };
      const actions = [...popup.querySelectorAll('.mds-dropdown__popup__select-deselect-all,[role="button"],button,span')];
      const exact = (label) => actions.find((el) => textOf(el).replace(/\s+/g, ' ').trim().toLowerCase() === label.toLowerCase()) || null;
      return { popup, selectAll: exact('Select all'), clearAll: exact('Clear all') };
    };

    let popup = exactPopup();
    if (popup && /Select all/i.test(textOf(popup)) && /(?:Default|\bEN\b)/i.test(textOf(popup))) return readActions(popup);

    const host = trigger?.closest?.('.mds-dropdown') || mdsDropdownHost(control);
    const target = trigger?.querySelector?.('.mds-dropdown__trigger__inner') || trigger || host;
    if (!host || !invokeReactHandler(host, 'onMouseDown', target)) {
      return { popup: null, selectAll: null, clearAll: null };
    }

    const started = Date.now();
    while (Date.now() - started < 1800) {
      popup = exactPopup();
      if (popup && /Select all/i.test(textOf(popup)) && /(?:Default|\bEN\b)/i.test(textOf(popup))) {
        return readActions(popup);
      }
      await wait(50);
    }
    return readActions(popup);
  }

  async function waitForTestLocalePlan(control, selectedLocales, timeout = 1800) {
    const selected = filterKnownLocales(selectedLocales || []);
    const started = Date.now();
    let opened = await openTestLocalePopup(control);
    let plan = { requested: selected, labels: [], missing: selected, available: [], useSelectAll: false };

    while (opened.popup && Date.now() - started < timeout) {
      const labels = collectTestLocalePopupLabels(opened.popup);
      plan = resolveTestLocaleSelectionPlan(selected, labels);
      if (!plan.missing.length) return { opened, plan };
      await wait(90);
      const livePopup = findExactTestLocalePopup(control) || findVisibleTestLocalePopup(control);
      if (livePopup && livePopup !== opened.popup) {
        opened = {
          popup: livePopup,
          selectAll: findTestLocalePopupAction(livePopup, 'Select all'),
          clearAll: findTestLocalePopupAction(livePopup, 'Clear all'),
        };
      }
    }
    return { opened, plan };
  }

  async function waitForTestLocaleChecked(control, locale, checked = true, timeout = 1200) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const popup = findExactTestLocalePopup(control) || findVisibleTestLocalePopup(control);
      if (popup) {
        const item = collectTestLocaleOptions(popup).find((entry) => entry.locale === displayLocale(locale));
        if (item && isTestLocaleOptionChecked(item.option) === Boolean(checked)) return true;
      }
      await wait(80);
    }
    return false;
  }

  async function selectExplicitTestLocales(section, selectedLocales) {
    const control = findTestCampaignLocaleControl(section);
    if (!control) return { ok: false, reason: 'Locales and Variations control was not found' };
    const selected = filterKnownLocales(selectedLocales || []);
    if (!selected.length) return { ok: false, reason: 'Select at least one locale for the test' };

    if (control.tagName === 'SELECT') {
      const options = [...control.options];
      let matches = 0;
      for (const option of options) {
        const shown = displayLocale(localeFromOptionElement(option));
        const should = selected.includes(shown);
        option.selected = should;
        if (should) matches += 1;
      }
      if (!matches) return { ok: false, reason: 'Selected locales are not available in Test Campaign' };
      dispatchChange(control);
      return { ok: true };
    }

    let opened = await openTestLocalePopup(control);
    if (!opened.popup) return { ok: false, reason: 'Test Campaign locale dropdown did not open' };

    const readRows = (popup) => [...popup.querySelectorAll('[data-testid^="test-campaign-variation-locale-dropdown-option-"],.mds-dropdown__popup__list__item')]
      .map((row) => {
        const labelNode = row.querySelector?.('.mds-dropdown__popup__list__item__label') || row;
        const label = textOf(labelNode).replace(/\s+/g, ' ').trim();
        return { row, label, locale: testLocaleLabelToDisplay(label) };
      })
      .filter((item, index, all) => item.locale && isKnownLocale(item.locale) && all.findIndex((x) => x.row === item.row) === index);

    let rows = readRows(opened.popup);
    const available = [...new Set(rows.map((item) => item.locale))];
    const missing = selected.filter((locale) => !available.includes(locale));
    if (missing.length) return { ok: false, reason: `Test Campaign locales not found: ${missing.join(', ')}`, meta: { availableLocales: available } };

    const wantsAll = available.length > 1 && selected.length === available.length && selected.every((locale) => available.includes(locale));

    if (wantsAll) {
      const selectAll = opened.selectAll || [...opened.popup.querySelectorAll('.mds-dropdown__popup__select-deselect-all,[role="button"],span')]
        .find((el) => /^Select all$/i.test(textOf(el).trim()));
      if (!selectAll) return { ok: false, reason: 'Test Campaign Select all action was not found', meta: { availableLocales: available } };
      if (!activateReactClickable(selectAll)) return { ok: false, reason: 'Test Campaign Select all action could not be invoked' };

      const started = Date.now();
      while (Date.now() - started < 1800) {
        const liveSection = findTestCampaignSection() || section;
        const liveControl = findTestCampaignLocaleControl(liveSection) || control;
        if (/All\s+Locales\s+selected/i.test(textOf(liveControl))) {
          return { ok: true, selectedLocales: selected, usedSelectAll: true };
        }
        await wait(60);
      }
      return { ok: false, reason: 'MoEngage did not keep All Locales selected', meta: { localeText: textOf(findTestCampaignLocaleControl(findTestCampaignSection() || section) || control) } };
    }

    const clearAll = opened.clearAll || [...opened.popup.querySelectorAll('.mds-dropdown__popup__select-deselect-all,[role="button"],span')]
      .find((el) => /^Clear all$/i.test(textOf(el).trim()));
    if (clearAll) {
      activateReactClickable(clearAll);
      await wait(180);
    }

    for (const locale of selected) {
      let popup = [...document.querySelectorAll('[data-testid="test-campaign-variation-locale-dropdown-popup"]')]
        .filter((el) => el?.isConnected && !isRetKitElement(el)).at(-1) || null;
      if (!popup) {
        opened = await openTestLocalePopup(findTestCampaignLocaleControl(findTestCampaignSection() || section) || control);
        popup = opened.popup;
      }
      rows = readRows(popup);
      const item = rows.find((entry) => entry.locale === locale);
      if (!item) return { ok: false, reason: `Test Campaign locale option was not found: ${locale}` };
      if (!isTestLocaleOptionChecked(item.row)) {
        activateReactClickable(item.row);
        await wait(160);
      }
    }

    const verifyStarted = Date.now();
    while (Date.now() - verifyStarted < 1600) {
      const popup = [...document.querySelectorAll('[data-testid="test-campaign-variation-locale-dropdown-popup"]')]
        .filter((el) => el?.isConnected && !isRetKitElement(el)).at(-1) || null;
      if (popup) {
        const byLocale = new Map(readRows(popup).map((item) => [item.locale, isTestLocaleOptionChecked(item.row)]));
        if (selected.every((locale) => byLocale.get(locale) === true)) return { ok: true, selectedLocales: selected, usedSelectAll: false };
      }
      await wait(70);
    }
    return { ok: false, reason: `MoEngage did not keep Test Campaign locales: ${selected.join(', ')}` };
  }


  const TEST_SEND_VIA_OPTIONS = [
    'Email ID (Non-registered users)',
    'Email ID (Registered users)',
    'Custom Segment',
    'Unique ID',
    'Mobile Number',
  ];

  async function selectNativeSendVia(section, wantedMode) {
    const wanted = TEST_SEND_VIA_OPTIONS.includes(wantedMode)
      ? wantedMode
      : 'Email ID (Non-registered users)';
    const control = findLabeledControl(section, 'Send via');
    if (!control) return { ok: false, reason: 'Send via control was not found' };

    if (control.tagName === 'SELECT') {
      const option = [...control.options].find((item) => textOf(item) === wanted || String(item.value) === wanted);
      if (!option) return { ok: false, reason: `Send via option was not found: ${wanted}` };
      setNativeSelect(control, option);
      return { ok: true };
    }

    if (textOf(control).includes(wanted)) return { ok: true };
    const sendViaTrigger = dropdownClickable(control);
    activateMdsDropdown(control);
    let option = await waitForMdsPopupOption(wanted, 850);
    if (!option) option = await waitForPortalAction(wanted, {}, 550);
    if (!option) {
      const host = mdsDropdownHost(control);
      if (host) invokeReactHandler(host, 'onMouseDown', sendViaTrigger || control);
      option = await waitForMdsPopupOption(wanted, 850);
      if (!option) option = await waitForPortalAction(wanted, {}, 550);
    }
    if (!option) {
      try { sendViaTrigger?.dispatchEvent?.(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true, cancelable: true })); } catch {}
      option = await waitForMdsPopupOption(wanted, 700);
      if (!option) option = await waitForPortalAction(wanted, {}, 700);
    }
    if (!option) return { ok: false, reason: `Send via dropdown did not expose option: ${wanted}` };
    activateNativeControl(option);
    await wait(240);
    if (!textOf(control).includes(wanted)) {
      await wait(220);
      if (!textOf(control).includes(wanted)) return { ok: false, reason: `MoEngage did not switch Send via to ${wanted}` };
    }
    return { ok: true };
  }

  function findTestCampaignEmailField(section) {
    if (!section?.querySelector) return null;
    return section.querySelector(
      'input[placeholder*="Enter user email" i], textarea[placeholder*="Enter user email" i], input[type="email"], textarea[placeholder*="email" i]'
    ) || findLabeledControl(section, 'Enter user email');
  }

  function getTestCampaignButton(section) {
    if (!section?.querySelectorAll) return null;
    return [...section.querySelectorAll('button')].find((button) => /^(?:Test|Rerun Test)$/i.test(textOf(button))) || null;
  }

  function testCampaignState(section) {
    const emailField = findTestCampaignEmailField(section);
    const sendViaControl = findLabeledControl(section, 'Send via');
    const localeControl = findTestCampaignLocaleControl(section);
    const switchControl = findPersonaliseSwitch(section);
    const testButton = getTestCampaignButton(section);
    const emailValue = readNativeValue(emailField);
    return {
      sectionConnected: Boolean(section?.isConnected),
      emailFieldFound: Boolean(emailField),
      emailValueLength: emailValue.length,
      emailHasAtSign: emailValue.includes('@'),
      sendViaText: String(textOf(sendViaControl)).slice(0, 120),
      localeText: String(textOf(localeControl)).slice(0, 160),
      personalise: switchControl
        ? (switchControl.matches?.('input') ? Boolean(switchControl.checked) : switchControl.getAttribute?.('aria-checked') === 'true')
        : null,
      testButtonFound: Boolean(testButton),
      testButtonText: testButton ? textOf(testButton) : '',
      testButtonDisabled: testButton ? Boolean(testButton.disabled) : null,
    };
  }

  function dispatchEnterKey(element) {
    if (!element) return false;
    try { element.focus?.(); } catch {}
    const init = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    for (const type of ['keydown', 'keypress', 'keyup']) {
      try { element.dispatchEvent(new KeyboardEvent(type, init)); }
      catch { try { element.dispatchEvent(new Event(type, { bubbles: true, cancelable: true })); } catch {} }
    }
    return true;
  }

  async function waitForNativeTestButton(section, timeout = 3600) {
    const started = Date.now();
    let currentSection = section;
    let button = null;
    while (Date.now() - started < timeout) {
      currentSection = findTestCampaignSection() || currentSection;
      button = getTestCampaignButton(currentSection);
      if (button && !button.disabled) return { section: currentSection, button };
      await wait(120);
    }
    return { section: currentSection, button: button || getTestCampaignButton(currentSection) };
  }

  async function submitNativeTestCampaign(preferences) {
    const prefs = normaliseTestPreferences(preferences);
    let section = findTestCampaignSection();
    if (!section) return { ok: false, reason: 'MoEngage Test Campaign section was not found' };
    section.scrollIntoView?.({ block: 'center' });
    await wait(120);

    const selectedLocales = prefs.locales.length ? prefs.locales : [getActiveLocale()].filter(Boolean);

    // Recorded native MoEngage flow: pick locales first. Changing Send via after
    // that preserves the locale selection but remounts/clears the recipient field.
    // Doing Send via first was the source of the repeated empty locale portal.
    const localeResult = await selectExplicitTestLocales(section, selectedLocales);
    if (!localeResult.ok) return { ...localeResult, meta: { ...(localeResult.meta || {}), ...testCampaignState(section) } };

    section = findTestCampaignSection() || section;
    const sendViaResult = await selectNativeSendVia(section, prefs.sendVia);
    if (!sendViaResult.ok) return { ...sendViaResult, meta: testCampaignState(section) };
    await wait(220);

    section = findTestCampaignSection() || section;
    const localeControl = findTestCampaignLocaleControl(section);
    if (selectedLocales.length > 1 && !/All\s+Locales\s+selected/i.test(textOf(localeControl))) {
      return { ok: false, reason: 'MoEngage lost the locale selection after changing Send via', meta: testCampaignState(section) };
    }

    const emailField = findTestCampaignEmailField(section);
    if (!emailField) return { ok: false, reason: 'Test Campaign email field was not found', meta: testCampaignState(section) };
    if (!prefs.email || !prefs.email.includes('@')) return { ok: false, reason: 'Enter a test email address' };

    try { emailField.focus?.(); } catch {}
    setNativeValue(emailField, prefs.email);
    await wait(120);

    const switchControl = findPersonaliseSwitch(section);
    if (switchControl) setSwitchState(switchControl, prefs.personalise);
    await wait(160);

    let ready = await waitForNativeTestButton(section, 2600);
    if (ready.button?.disabled) {
      section = ready.section || findTestCampaignSection() || section;
      const liveEmailField = findTestCampaignEmailField(section) || emailField;
      if (liveEmailField) {
        setNativeValue(liveEmailField, prefs.email);
        await wait(160);
      }
      ready = await waitForNativeTestButton(section, 1800);
    }

    section = ready.section || findTestCampaignSection() || section;
    const testButton = ready.button || getTestCampaignButton(section);
    if (!testButton) return { ok: false, reason: 'Native MoEngage Test/Rerun Test button was not found', meta: testCampaignState(section) };
    if (testButton.disabled) return { ok: false, reason: 'Native MoEngage Test button is still disabled after RetKit filled the form.', meta: testCampaignState(section) };

    const accepted = root.confirm?.(`Send MoEngage test email to ${prefs.email}?\nLocales: ${selectedLocales.join(', ')}`);
    if (accepted === false) return { ok: false, reason: 'Cancelled' };

    const beforeLabel = textOf(testButton);
    const invoked = activateReactClickable(testButton);
    diagBreadcrumb('test.submit.native-react-click', { beforeLabel, invoked, locales: selectedLocales, sendVia: prefs.sendVia });
    if (!invoked) return { ok: false, reason: 'Native MoEngage Test button could not be invoked', meta: testCampaignState(section) };

    let acknowledged = false;
    const ackStarted = Date.now();
    while (Date.now() - ackStarted < 3600) {
      const liveSection = findTestCampaignSection() || section;
      const liveButton = getTestCampaignButton(liveSection);
      const liveLabel = textOf(liveButton);
      if ((/^Test$/i.test(beforeLabel) && /^Rerun Test$/i.test(liveLabel)) || liveButton?.disabled || !liveButton) {
        acknowledged = true;
        break;
      }
      await wait(120);
    }
    diagBreadcrumb('test.submit.native-ack', { acknowledged, beforeLabel });
    return { ok: true, reason: '', acknowledged };
  }

  function readTestPreferences() {
    try {
      return normaliseTestPreferences(JSON.parse(localStorage.getItem(STORAGE.testPrefs) || '{}'));
    } catch {
      return normaliseTestPreferences({});
    }
  }

  function writeTestPreferences(value) {
    const prefs = normaliseTestPreferences(value);
    localStorage.setItem(STORAGE.testPrefs, JSON.stringify(prefs));
    return prefs;
  }

  function renderTestLocaleChoices(container, availableLocales, selectedLocales) {
    if (!container) return;
    const available = sortLocalesForUi(availableLocales || []);
    const selected = new Set(filterKnownLocales(selectedLocales || []));
    container.replaceChildren();
    for (const locale of available) {
      const label = document.createElement('label');
      label.className = 'rk-v054-test-locale';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.testLocale = locale;
      checkbox.checked = selected.has(locale);
      const text = document.createElement('span');
      text.textContent = localeUiLabel(locale);
      label.append(checkbox, text);
      container.appendChild(label);
    }
  }

  function renderTestPopover() {
    const existing = document.getElementById(IDS.testPopover);
    if (existing) { existing.remove(); return; }
    closeBridgePopovers(IDS.testPopover);
    const prefs = readTestPreferences();
    const pop = document.createElement('div');
    pop.id = IDS.testPopover;
    pop.className = 'rk-v050-popover';
    const nativeTestReady = Boolean(findTestCampaignSection());
    const availableLocales = discoverNativeLocales();
    const active = getActiveLocale();
    if (active && !availableLocales.includes(active)) availableLocales.push(active);
    const orderedLocales = sortLocalesForUi(availableLocales);
    const initialLocales = prefs.locales.length ? prefs.locales : (active ? [active] : orderedLocales.slice(0, 1));

    pop.innerHTML = `
      <div class="rk-v050-head"><strong>Send test via MoEngage</strong><button class="rk-v050-secondary" data-close>×</button></div>
      <div class="rk-v050-grid">
        <div class="rk-v050-hint" data-native-status>${nativeTestReady ? 'Native Test Campaign found' : 'Native Test Campaign is not visible yet'}</div>
        <label class="rk-v050-grid"><span class="rk-v050-hint">Recipient email</span><input class="rk-v050-input" data-email type="email" autocomplete="email"></label>
        <label class="rk-v050-grid"><span class="rk-v050-hint">Send via</span><select class="rk-v050-select" data-send-via>
          <option>Email ID (Non-registered users)</option>
          <option>Email ID (Registered users)</option>
          <option>Custom Segment</option>
          <option>Unique ID</option>
          <option>Mobile Number</option>
        </select></label>
        <div class="rk-v050-grid">
          <span class="rk-v050-hint">Locales to send</span>
          <div class="rk-v054-test-actions">
            <button class="rk-v050-secondary" type="button" data-current>Current</button>
            <button class="rk-v050-secondary" type="button" data-all>All</button>
            <button class="rk-v050-secondary" type="button" data-none>Clear</button>
          </div>
          <div class="rk-v054-test-locales" data-test-locales></div>
        </div>
        <label class="rk-v050-row"><input data-personalise type="checkbox"> <span>Personalise with a random user</span></label>
        <div class="rk-v050-hint">RetKit fills the native Test Campaign section and presses MoEngage's own Test button. Choose one locale, several locales, or all of them.</div>
        <div class="rk-v050-row"><button class="rk-v050-primary" data-send>Send test</button><button class="rk-v050-secondary" data-open-native>Show native Test Campaign</button></div>
      </div>`;

    pop.querySelector('[data-email]').value = prefs.email;
    pop.querySelector('[data-send-via]').value = prefs.sendVia;
    pop.querySelector('[data-personalise]').checked = prefs.personalise;
    const localeContainer = pop.querySelector('[data-test-locales]');
    renderTestLocaleChoices(localeContainer, orderedLocales, initialLocales);

    const setSelected = (locales) => renderTestLocaleChoices(localeContainer, orderedLocales, locales);
    pop.querySelector('[data-current]').addEventListener('click', () => setSelected(active ? [active] : []));
    pop.querySelector('[data-all]').addEventListener('click', () => setSelected(orderedLocales));
    pop.querySelector('[data-none]').addEventListener('click', () => setSelected([]));
    pop.querySelector('[data-close]').addEventListener('click', () => pop.remove());
    pop.querySelector('[data-open-native]').addEventListener('click', () => {
      const section = findTestCampaignSection();
      if (!section) { workspaceStatus('Native Test Campaign section not found', 'error'); return; }
      pop.remove();
      closeWorkspaceForNativeSection();
      section.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    pop.querySelector('[data-send]').addEventListener('click', async () => {
      const locales = [...pop.querySelectorAll('input[data-test-locale]:checked')].map((input) => input.dataset.testLocale);
      const next = writeTestPreferences({
        email: pop.querySelector('[data-email]').value,
        locales,
        personalise: pop.querySelector('[data-personalise]').checked,
        sendVia: pop.querySelector('[data-send-via]').value,
      });
      workspaceStatus('Preparing native Test Campaign…', 'neutral');
      diagBreadcrumb('test.submit.start', { locales: next.locales, sendVia: next.sendVia });
      let result;
      try {
        result = await submitNativeTestCampaign(next);
      } catch (error) {
        const message = error?.message || String(error);
        diagIncident('test_campaign_failed', message, { locales: next.locales, sendVia: next.sendVia });
        workspaceStatus(`Test failed: ${message}`, 'error');
        return;
      }
      if (result.ok) {
        diagBreadcrumb('test.submit.requested', { locales: next.locales, sendVia: next.sendVia });
        workspaceStatus(`Test requested for ${next.email} · ${next.locales.join(', ')}`, 'ok');
        pop.remove();
      } else if (result.reason !== 'Cancelled') {
        diagIncident('test_campaign_failed', result.reason, { locales: next.locales, sendVia: next.sendVia, ...(result.meta || {}) });
        workspaceStatus(result.reason, 'error');
      }
    });
    document.body.appendChild(pop);
  }

  async function renderAddLocalePopover() {
    document.getElementById(IDS.addLocalePopover)?.remove();
    const pop = document.createElement('div');
    pop.id = IDS.addLocalePopover;
    pop.className = 'rk-v050-popover';
    pop.innerHTML = `<div class="rk-v050-head"><strong>Add locale from MoEngage</strong><button class="rk-v050-secondary" data-close>×</button></div><div class="rk-v050-grid"><div class="rk-v050-hint" data-locale-state>Reading locales offered by MoEngage…</div><div class="rk-v060-locale-list" data-locales></div><div class="rk-v050-row"><button class="rk-v050-primary" type="button" data-add disabled>Add selected</button></div></div>`;
    document.body.appendChild(pop);
    pop.querySelector('[data-close]')?.addEventListener('click', () => pop.remove());

    const stateEl = pop.querySelector('[data-locale-state]');
    const list = pop.querySelector('[data-locales]');
    const addButton = pop.querySelector('[data-add]');
    workspaceStatus('Reading locales available in MoEngage…', 'neutral');

    let locales;
    try {
      locales = await listNativeAddableLocales();
    } catch (error) {
      const message = error?.message || String(error);
      if (stateEl) stateEl.textContent = message;
      workspaceStatus(message, 'error');
      return;
    }
    if (!pop.isConnected) return;
    if (!locales.length) {
      if (stateEl) stateEl.textContent = 'No additional MoEngage locales are available.';
      workspaceStatus('No additional MoEngage locales are available', 'ok');
      return;
    }

    if (stateEl) stateEl.textContent = 'Only locales currently offered by MoEngage are shown.';
    for (const locale of locales) {
      const label = document.createElement('label');
      label.className = 'rk-v060-locale-choice';
      label.innerHTML = `<input type="checkbox" data-locale="${locale}"> <span>${localeUiLabel(locale)}</span>`;
      list.appendChild(label);
    }
    addButton.disabled = false;
    addButton.addEventListener('click', async () => {
      const selected = [...pop.querySelectorAll('input[data-locale]:checked')].map((input) => input.dataset.locale).filter(Boolean);
      if (!selected.length) { workspaceStatus('Select at least one locale', 'neutral'); return; }
      addButton.disabled = true;
      workspaceStatus(`Adding locale(s): ${selected.join(', ')}…`, 'neutral');
      try {
        const result = await addNativeLocales(selected);
        if (result.ok) {
          workspaceStatus(`Added MoEngage locale(s): ${result.added.join(', ') || result.alreadyPresent.join(', ')}`, 'ok');
          pop.remove();
          renderLocaleStrip(true);
        } else workspaceStatus(result.reason, result?.pending ? 'neutral' : 'error');
      } finally { if (addButton.isConnected) addButton.disabled = false; }
    });
    workspaceStatus(`MoEngage offers ${locales.length} additional locale(s)`, 'ok');
  }

  function closeWorkspaceForNativeSection() {
    const close = [...document.querySelectorAll(`#${IDS.workspace} .rk-topbar button`)].find((button) => textOf(button) === 'Close');
    close?.click();
  }

  function handOffNativeTestCampaign() {
    const workspace = document.getElementById(IDS.workspace);
    const section = findTestCampaignSection();
    if (!workspace || !section) {
      workspaceStatus('Native Test Campaign section not found', 'error');
      return { ok: false, reason: 'Native Test Campaign section not found' };
    }

    document.getElementById(IDS.testPopover)?.remove();
    document.getElementById(IDS.nativeLocaleAssist)?.remove();

    const banner = document.createElement('div');
    banner.id = IDS.nativeLocaleAssist;
    const text = document.createElement('span');
    text.textContent = 'Send the test manually in MoEngage. RetKit is hidden while you work in the native Test Campaign form.';
    const back = document.createElement('button');
    back.type = 'button';
    back.textContent = 'Return to RetKit';
    banner.append(text, back);
    document.body.appendChild(banner);

    const previousVisibility = workspace.style.visibility;
    const previousOverflow = document.body.style.overflow;
    workspace.style.visibility = 'hidden';
    document.body.style.overflow = '';
    diagBreadcrumb('test.native-handoff.start', {});

    try {
      section.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      setTimeout(() => {
        try { root.scrollBy?.({ top: -48, left: 0, behavior: 'smooth' }); } catch {}
      }, 180);
    } catch {}

    const finish = () => {
      banner.remove();
      workspace.style.visibility = previousVisibility;
      document.body.style.overflow = previousOverflow || 'hidden';
      updateLocaleUi(false);
      syncSubjectFromMoEngage(true);
      diagBreadcrumb('test.native-handoff.return', {});
      workspaceStatus('Returned from native Test Campaign', 'ok');
    };

    back.addEventListener('click', finish, { once: true });
    return { ok: true, reason: '' };
  }

  function updateLocaleUi(forceDiscovery = false) {
    const multiLocaleBusy = Boolean(root.__RetKitMoEngageCore?.isMultiLocaleBusy?.());
    if (multiLocaleBusy) return;
    const locale = getActiveLocale();
    const rtlButton = document.getElementById(IDS.rtlButton);
    if (rtlButton) {
      const currentHtml = getOverlayEditor()?.getValue?.() || '';
      const localeKey = displayLocale(locale) || '__CURRENT__';
      const toggleState = rtlToggleStates.get(localeKey) || null;
      const activeToggle = Boolean(toggleState
        && rtlToggleDecision(toggleState.before, toggleState.after, currentHtml) === 'revert');
      rtlButton.classList.toggle('rk-active', activeToggle);
    }
    renderLocaleStrip(forceDiscovery);
  }

  function ensureBridgeToolbar() {
    const workspace = document.getElementById(IDS.workspace);
    const bar = workspace?.querySelector('.rk-topbar');
    if (!bar) return;
    pruneLegacyToolbarButtons();
    injectBridgeStyle();

    const statusEl = document.getElementById(IDS.status);
    if (!document.getElementById(IDS.rtlButton)) {
      const button = makeToolbarButton(IDS.rtlButton, 'RTL Fix', applyRtlFix, 'Toggle RTL on the currently open locale; click again to restore it');
      bar.insertBefore(button, statusEl || bar.querySelector('.rk-spacer'));
    }
    if (!document.getElementById(IDS.originalButton)) {
      const button = makeToolbarButton(IDS.originalButton, '↶ Original', renderOriginalPopover, 'Return to the version this email had before RetKit first changed it');
      button.style.display = 'none';
      bar.insertBefore(button, statusEl || bar.querySelector('.rk-spacer'));
      refreshOriginalButton(true);
    }
    if (!document.getElementById(IDS.testButton)) {
      const button = makeToolbarButton(IDS.testButton, 'Send test', handOffNativeTestCampaign, 'Open the native MoEngage Test Campaign form');
      bar.insertBefore(button, statusEl || bar.querySelector('.rk-spacer'));
    }
    if (!document.getElementById(IDS.inboxButton)) {
      const button = makeToolbarButton(IDS.inboxButton, '📨 Inbox test', openInboxTest, 'Скриншоты письма в Gmail, Outlook, Apple Mail… (Mailgun Inspect, ваш вход). Нужен RetKit UCC Export 0.27+');
      bar.insertBefore(button, statusEl || bar.querySelector('.rk-spacer'));
    }
    if (!document.getElementById(IDS.doctorButton)) {
      const button = makeToolbarButton(IDS.doctorButton, '', renderDoctorPopover, 'Doctor — проверка всех мест MoEngage, с которыми работает RetKit');
      const dot = document.createElement('span');
      dot.className = 'rk-doc-dot';
      const label = document.createElement('span');
      label.className = 'rk-doc-label';
      label.textContent = 'Doctor';
      button.replaceChildren(dot, label);
      bar.insertBefore(button, statusEl || bar.querySelector('.rk-spacer'));
      // Тихая проверка после открытия: точка сразу показывает, всё ли на месте.
      scheduleSilentDoctor(2500);
    }

    const doctorBtn = document.getElementById(IDS.doctorButton);
    const logsBtn = document.getElementById('retkit-diagnostics-button');
    if (doctorBtn && logsBtn && logsBtn.parentElement === bar && doctorBtn.nextElementSibling !== logsBtn) {
      bar.insertBefore(doctorBtn, logsBtn);
    }
    doctorBtn?.classList.toggle('rk-doc-joined', Boolean(logsBtn && doctorBtn.nextElementSibling === logsBtn));

    let row = document.getElementById(IDS.localeRow);
    if (!row) {
      row = document.createElement('div');
      row.id = IDS.localeRow;
      const label = document.createElement('span');
      label.className = 'rk-v053-locale-label';
      label.textContent = 'Locales';
      const strip = document.createElement('div');
      strip.id = IDS.localeStrip;
      strip.setAttribute('aria-label', 'MoEngage locales');
      const backupLocales = document.createElement('button');
      backupLocales.type = 'button';
      backupLocales.id = IDS.backupLocalesButton;
      backupLocales.textContent = 'Backup ZIP';
      backupLocales.title = 'Download all locale HTML as a ZIP backup';
      backupLocales.addEventListener('click', downloadLocaleBackup);
      const addLocale = document.createElement('button');
      addLocale.type = 'button';
      addLocale.id = IDS.addLocaleButton;
      addLocale.textContent = '+ Locale';
      addLocale.title = 'Add a locale offered by MoEngage';
      addLocale.addEventListener('click', renderAddLocalePopover);
      row.append(label, strip, backupLocales, addLocale);
      bar.insertAdjacentElement('afterend', row);
      updateLocaleUi(true);
    } else {
      if (!document.getElementById(IDS.backupLocalesButton)) {
        const backupLocales = document.createElement('button');
        backupLocales.type = 'button';
        backupLocales.id = IDS.backupLocalesButton;
        backupLocales.textContent = 'Backup ZIP';
      backupLocales.title = 'Download all locale HTML as a ZIP backup';
        backupLocales.addEventListener('click', downloadLocaleBackup);
        const addLocaleExisting = document.getElementById(IDS.addLocaleButton);
        if (addLocaleExisting) row.insertBefore(backupLocales, addLocaleExisting);
        else row.appendChild(backupLocales);
      }
      if (!document.getElementById(IDS.addLocaleButton)) {
        const addLocale = document.createElement('button');
        addLocale.type = 'button';
        addLocale.id = IDS.addLocaleButton;
        addLocale.textContent = '+ Locale';
        addLocale.title = 'Add a locale offered by MoEngage';
        addLocale.addEventListener('click', renderAddLocalePopover);
        row.appendChild(addLocale);
      }
      updateLocaleUi(false);
    }

    let subjectRow = document.getElementById(IDS.subjectRow);
    if (!subjectRow) {
      subjectRow = document.createElement('div');
      subjectRow.id = IDS.subjectRow;
      const label = document.createElement('span');
      label.className = 'rk-v053-locale-label';
      label.textContent = 'Subject';
      const input = document.createElement('input');
      input.id = IDS.subjectInput;
      input.type = 'text';
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.placeholder = 'MoEngage subject';
      input.addEventListener('input', () => {
        clearTimeout(subjectTimer);
        subjectTimer = setTimeout(() => commitSubjectToMoEngage(input.value), 260);
      });
      input.addEventListener('change', () => commitSubjectToMoEngage(input.value));
      const preLabel = document.createElement('span');
      preLabel.className = 'rk-v053-locale-label';
      preLabel.textContent = 'Preheader';
      const pre = document.createElement('input');
      pre.id = IDS.preheaderInput;
      pre.type = 'text';
      pre.autocomplete = 'off';
      pre.spellcheck = false;
      pre.placeholder = 'Preview text (preheader)';
      pre.addEventListener('input', () => {
        clearTimeout(preheaderTimer);
        preheaderTimer = setTimeout(() => commitPreheaderToMoEngage(pre.value), 260);
      });
      pre.addEventListener('change', () => commitPreheaderToMoEngage(pre.value));
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.id = IDS.senderChip;
      chip.addEventListener('click', renderSenderPopover);
      subjectRow.append(label, input, preLabel, pre, chip);
      row.insertAdjacentElement('afterend', subjectRow);
      syncSubjectFromMoEngage(true);
    } else {
      syncSubjectFromMoEngage(false);
    }
  }

  async function setNativeLocaleHtmlFast(locale, html, options = {}) {
    const wanted = displayLocale(locale);
    if (!wanted) return { ok: false, locale: wanted, reason: 'Locale is empty' };
    const switched = await switchNativeLocale(wanted, { rebind: false, preferNative: true, timeoutMs: 2400 });
    if (!switched?.ok) return { ok: false, locale: wanted, reason: switched?.reason || `Could not switch to ${wanted}` };
    const native = getNativeEditorOutsideWorkspace();
    if (!native) return { ok: false, locale: wanted, reason: `Native editor for ${wanted} was not found` };
    const before = String(native.getValue?.() || '');
    if (Object.prototype.hasOwnProperty.call(options, 'expectedBefore') && before !== String(options.expectedBefore ?? '')) {
      return { ok: false, locale: wanted, reason: `${wanted}: content changed since scan` };
    }
    const commit = root.__RetKitMoEngageCore?.commitNativeHtml;
    if (typeof commit !== 'function') return { ok: false, locale: wanted, reason: 'Native commit helper is unavailable' };
    const next = String(html ?? '');
    const result = await Promise.resolve(commit(next, { fast: true, locale: wanted }));
    return { ok: Boolean(result?.ok), locale: wanted, tentative: true, reason: result?.reason || '' };
  }

  async function setNativeLocaleHtmlStable(locale, html, options = {}) {
    const wanted = displayLocale(locale);
    if (!wanted) return { ok: false, locale: wanted, reason: 'Locale is empty' };
    let current;
    try { current = await readNativeLocaleHtmlSettled(wanted); } catch (error) {
      return { ok: false, locale: wanted, reason: error?.message || String(error) };
    }
    const equivalent = root.__RetKitMoEngageCore?.htmlEquivalentForSync;
    const same = (a, b) => (typeof equivalent === 'function' ? equivalent(a, b) : a === b);
    // Never write on top of something other than what the replacement was
    // computed from: that is how one locale's HTML ends up in another.
    if (Object.prototype.hasOwnProperty.call(options, 'expectedBefore') && !same(current.html, String(options.expectedBefore ?? ''))) {
      return { ok: false, locale: wanted, reason: `${wanted}: the editor does not show the HTML that was read for this locale — not written` };
    }
    const commit = root.__RetKitMoEngageCore?.commitNativeHtml;
    if (typeof commit !== 'function') return { ok: false, locale: wanted, reason: 'Native commit helper is unavailable' };
    const next = String(html ?? '');
    const result = await Promise.resolve(commit(next, { fast: false, locale: wanted }));
    const actual = String(getNativeEditorOutsideWorkspace()?.getValue?.() || '');
    const stillThere = getNativeSelectedLocale() ? getNativeSelectedLocale() === wanted : true;
    const persisted = Boolean(result?.ok) && stillThere && same(actual, next);
    return {
      ok: persisted,
      locale: wanted,
      persisted,
      reason: persisted ? '' : (result?.reason || `${wanted}: MoEngage did not keep the HTML`),
    };
  }

  async function setNativeSingleHtml(html) {
    if (discoverNativeLocaleTabs().length) return { ok: false, reason: 'В письме есть вкладки локалей — пишу по локалям, не в один HTML' };
    if (!getNativeEditorOutsideWorkspace() && !document.querySelector('.CodeMirror')) return { ok: false, reason: 'Не найден HTML-редактор MoEngage (шаг Content)' };
    const commit = root.__RetKitMoEngageCore?.commitNativeHtml;
    if (typeof commit !== 'function') return { ok: false, reason: 'Native commit helper is unavailable' };
    const next = String(html ?? '');
    const equivalent = root.__RetKitMoEngageCore?.htmlEquivalentForSync;
    const same = (a, b) => (typeof equivalent === 'function' ? equivalent(a, b) : a === b);
    const result = await Promise.resolve(commit(next, { fast: false, locale: 'EN' }));
    await wait(400);
    const actual = String(getNativeEditorOutsideWorkspace()?.getValue?.() || '');
    const ok = Boolean(result?.ok) && same(actual, next);
    return { ok, reason: ok ? '' : (result?.reason || 'MoEngage не удержал HTML') };
  }

  async function verifyNativeLocaleHtmlFast(locale, expectedHtml) {
    const wanted = displayLocale(locale);
    if (!wanted) return { ok: false, locale: wanted, reason: 'Locale is empty' };
    try {
      const actual = String(await readNativeLocaleHtmlFast(wanted));
      const expected = String(expectedHtml ?? '');
      return { ok: actual === expected, locale: wanted, reason: actual === expected ? '' : `${wanted}: persisted HTML differs after React settled` };
    } catch (error) {
      return { ok: false, locale: wanted, reason: error?.message || String(error) };
    }
  }

  async function setNativeLocaleHtml(locale, html, options = {}) {
    const wanted = displayLocale(locale);
    const original = getActiveLocale();
    if (!wanted) return { ok: false, locale: wanted, reason: 'Locale is empty' };
    if (!root.__RetKitAiWorkspaceApi?.setHtml) return { ok: false, locale: wanted, reason: 'RetKit editor writer is unavailable' };
    if (original !== wanted) {
      const switched = await switchNativeLocale(wanted);
      if (!switched?.ok) return { ok: false, locale: wanted, reason: switched?.reason || `Could not switch to ${wanted}` };
    }
    const next = String(html ?? '');
    const applied = await Promise.resolve(root.__RetKitAiWorkspaceApi.setHtml(next));
    const kept = String(getOverlayEditor()?.getValue?.() || '') === next;
    const ok = Boolean(applied && kept);
    if (!ok) diagIncident('locale_html_write_failed', `MoEngage did not keep HTML for ${wanted}`, { locale: wanted, html: next });
    if (options.restore !== false && original && original !== wanted) await switchNativeLocale(original);
    return { ok, locale: wanted, reason: ok ? '' : `MoEngage did not keep HTML for ${wanted}` };
  }

  root.__RetKitMoEngageBridgeApi = {
    getActiveLocale,
    readSender: () => readNativeSender(),
    runDoctor: () => runDoctor(),
    applySender: (value, locales) => applySenderToLocales(value, locales),
    // Только вкладка MoEngage, без подсказок из текста редактора RetKit.
    getNativeTabLocale: () => { try { return displayLocale(getNativeSelectedLocale() || ''); } catch { return ''; } },
    listLocales: async () => { await discoverNativeLocalesDeep(); return discoverNativeLocales(); },
    listAvailableLocales: () => listNativeAddableLocales(),
    addLocales: (locales, options) => addNativeLocales(locales, options || {}),
    removeLocale: (locale) => removeNativeLocale(locale),
    switchLocale: (locale, options) => switchNativeLocale(locale, options || {}).then((result) => Boolean(result?.ok)),
    readLocaleHtmlFast: (locale) => readNativeLocaleHtmlFast(locale),
    readLocaleHtmlSettled: (locale, options) => readNativeLocaleHtmlSettled(locale, options || {}),
    setLocaleHtml: (locale, html, options) => setNativeLocaleHtml(locale, html, options),
    setLocaleHtmlFast: (locale, html, options) => setNativeLocaleHtmlFast(locale, html, options),
    setLocaleHtmlStable: (locale, html, options) => setNativeLocaleHtmlStable(locale, html, options),
    // Письмо без вкладок локалей (один HTML, напр. Flow): есть ли редактор и запись прямо в него.
    invalidateLocales: () => invalidateNativeLocaleDiscovery(),
    seenLocaleTabs: () => { try { return discoverNativeLocaleTabs().map((t) => t.locale); } catch { return []; } },
    hasNativeEditor: () => Boolean(getNativeEditorOutsideWorkspace()) || Boolean(document.querySelector('.CodeMirror')),
    setSingleHtml: (html) => setNativeSingleHtml(html),
    verifyLocaleHtmlFast: (locale, html) => verifyNativeLocaleHtmlFast(locale, html),
    refreshUi: () => { updateLocaleUi(true); syncSubjectFromMoEngage(true); },
    getSubject: () => {
      const native = findNativeSubjectInput();
      return native ? readNativeValue(native) : (document.getElementById(IDS.subjectInput)?.value || '');
    },
    setSubject: (value) => commitSubjectToMoEngage(value),
    getLocaleHtml: async (locale) => {
      const wanted = displayLocale(locale);
      const original = getActiveLocale();
      if (!wanted) return '';
      if (original !== wanted) {
        const switched = await switchNativeLocale(wanted);
        if (!switched?.ok) throw new Error(switched?.reason || `Could not switch to ${wanted}`);
      }
      const html = getOverlayEditor()?.getValue?.() || '';
      if (original && original !== wanted) await switchNativeLocale(original);
      return html;
    },
  };

  // ─── Original version (first-touch backup) ────────────────────────────────
  // The core captures the HTML right before RetKit's first write per campaign +
  // locale. This button appears only when such a snapshot exists and lets the
  // user return to it. Snapshots expire on their own (see original-snapshots.js).
  function originalsApi() {
    return root.__RetKitOriginals || null;
  }

  function currentOriginalContext() {
    const api = originalsApi();
    if (!api) return null;
    return { campaign: api.campaignKeyFromUrl(root.location?.href || ''), locale: getActiveLocale() || 'default' };
  }

  let originalRefreshTick = 0;
  let originalButtonKey = '';
  async function refreshOriginalButton(force = false) {
    const button = document.getElementById(IDS.originalButton);
    const api = originalsApi();
    if (!button || !api?.store) return;
    originalRefreshTick += 1;
    if (!force && originalRefreshTick % 3 !== 0) return;
    const context = currentOriginalContext();
    if (!context) return;
    const key = api.snapshotKey(context.campaign, context.locale);
    try {
      const entry = await api.store.get(context.campaign, context.locale);
      button.style.display = entry ? '' : 'none';
      originalButtonKey = entry ? key : '';
      if (entry) button.title = `Original ${context.locale} from ${formatOriginalTime(entry.capturedAt)} — click to compare or restore`;
    } catch {
      button.style.display = 'none';
    }
  }

  function formatOriginalTime(ms) {
    try {
      return new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    } catch {
      return String(new Date(ms));
    }
  }

  function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    return value >= 1024 ? `${Math.round(value / 1024)} KB` : `${value} B`;
  }

  async function renderOriginalPopover() {
    const existing = document.getElementById(IDS.originalPopover);
    if (existing) { existing.remove(); return; }
    closeBridgePopovers(IDS.originalPopover);
    const api = originalsApi();
    const context = currentOriginalContext();
    if (!api?.store || !context) return;
    const entry = await api.store.get(context.campaign, context.locale);
    if (!entry) { refreshOriginalButton(true); return; }

    const editor = getOverlayEditor();
    const core = root.__RetKitMoEngageCore;
    const current = editor?.getValue?.() || '';
    const same = Boolean(core?.htmlEquivalentForSync?.(current, entry.html));

    const pop = document.createElement('div');
    pop.id = IDS.originalPopover;
    pop.className = 'rk-v050-popover';
    const head = document.createElement('div');
    head.className = 'rk-v050-head';
    const title = document.createElement('strong');
    title.textContent = `Original · ${entry.locale}`;
    const close = document.createElement('button');
    close.className = 'rk-v050-secondary';
    close.textContent = '×';
    close.addEventListener('click', () => pop.remove());
    head.append(title, close);

    const grid = document.createElement('div');
    grid.className = 'rk-v050-grid';
    const info = document.createElement('div');
    info.className = 'rk-v050-hint';
    info.textContent = `Saved ${formatOriginalTime(entry.capturedAt)} before RetKit's first change · ${formatBytes(entry.bytes)}. `
      + (same ? 'The email is currently identical to it.' : 'The email has changed since then.')
      + ' Kept in this browser only; removed automatically after 14 days without use.';

    const row = document.createElement('div');
    row.className = 'rk-v050-row';
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'rk-v050-primary';
    restore.textContent = 'Restore original';
    const emptySnapshot = typeof api.hasBodyContent === 'function' && !api.hasBodyContent(entry.html);
    restore.disabled = same || !editor || emptySnapshot;
    if (emptySnapshot) {
      restore.textContent = 'Saved original is EMPTY — cannot restore';
      restore.title = 'MoEngage handed RetKit an empty email when this was saved. Restoring it would erase the email.';
    }
    restore.addEventListener('click', () => {
      if (restore.dataset.armed !== '1') {
        restore.dataset.armed = '1';
        restore.textContent = 'Click again to restore';
        setTimeout(() => {
          if (!restore.isConnected) return;
          restore.dataset.armed = '';
          restore.textContent = 'Restore original';
        }, 4000);
        return;
      }
      api.pendingExactRestore = { html: entry.html, at: Date.now() };
      const text = core?.beautifyEmailHtml ? core.beautifyEmailHtml(entry.html) : entry.html;
      const last = editor.lastLine();
      // An undoable edit: Cmd/Ctrl+Z in the editor brings the newer version back.
      editor.replaceRange(text, { line: editor.firstLine?.() ?? 0, ch: 0 }, { line: last, ch: (editor.getLine(last) || '').length }, '+retkit-restore-original');
      diagBreadcrumb?.('original.restore', { locale: entry.locale, bytes: entry.bytes });
      diagIncident?.('original_restored', `Original restored for ${entry.locale}`, { locale: entry.locale, bytes: entry.bytes, capturedAt: entry.capturedAt, html: entry.html });
      workspaceStatus(`Restoring original ${entry.locale}… (Cmd/Ctrl+Z undoes it)`, 'neutral');
      pop.remove();
    });
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'rk-v050-secondary';
    copy.textContent = 'Copy original HTML';
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(entry.html); copy.textContent = 'Copied'; } catch { copy.textContent = 'Copy failed'; }
    });
    const discard = document.createElement('button');
    discard.type = 'button';
    discard.className = 'rk-v050-secondary';
    discard.textContent = 'Forget';
    discard.title = 'Delete this saved original now';
    discard.addEventListener('click', async () => {
      await api.store.discard(context.campaign, context.locale);
      pop.remove();
      refreshOriginalButton(true);
      workspaceStatus(`Saved original ${entry.locale} removed`, 'neutral');
    });
    row.append(restore, copy, discard);
    grid.append(info, row);
    pop.append(head, grid);
    document.body.appendChild(pop);
  }

  function bootOriginals() {
    const api = originalsApi();
    if (!api || api.store) return;
    try {
      api.store = api.createStore({ version: '0.13.19' }); // version: scripts/version-files.mjs
      api.contextProvider = currentOriginalContext;
      api.onChange = () => refreshOriginalButton(true);
      api.store.prune().catch(() => {});
    } catch {}
  }

  function bootBridge() {
    bootOriginals();
    injectBridgeStyle();
    ensureBridgeToolbar();

    // Do not observe the entire MoEngage document. Locale discovery scans a
    // large React tree and a global MutationObserver can create an expensive
    // feedback loop during editor/preview remounts. A light heartbeat only
    // ensures the bridge UI exists; locale discovery itself is cached.
    localeTimer = setInterval(() => {
      if (document.hidden) return;
      if (document.getElementById(IDS.workspace)) { ensureBridgeToolbar(); syncSubjectFromMoEngage(false); refreshOriginalButton(false); }
      else closeBridgePopovers();
    }, 1200);

    root.addEventListener?.('beforeunload', () => {
      if (localeTimer) clearInterval(localeTimer);
      if (subjectTimer) clearTimeout(subjectTimer);
    });
    console.log('[RetKit] MoEngage bridge v0.13.19 loaded');
  }

  bootBridge();
})(typeof globalThis !== 'undefined' ? globalThis : this);
