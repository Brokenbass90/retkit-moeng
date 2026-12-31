// ==UserScript==
// @name         RetKit UCC Export
// @namespace    https://github.com/Brokenbass90/retkit-moeng
// @version      0.32.0
// @retkit-news  Агент может создавать письма в UCC пакетом: одно окно «Создать в INT/PROD» со списком писем и локалей.
// @description  UCC: «⬇ ZIP письма» и мост в RetKit for MoEngage — открытое письмо (HTML + Subject всех локалей, отправитель) забирается кнопкой в MoEngage. В UCC только чтение.
// @match        https://ucc.iqoption.com/*
// @match        https://ucc.int.iqoption.com/*
// @match        https://dashboard-02.moengage.com/*
// @match        http://localhost:3000/*
// @match        http://127.0.0.1:3000/*
// @match        https://retention-tool-kit-127e48dd48c6.herokuapp.com/*
// @match        https://app.mailgun.com/*
// @updateURL    https://raw.githubusercontent.com/Brokenbass90/retkit-moeng/main/dist/retkit-ucc-export.user.js
// @downloadURL  https://raw.githubusercontent.com/Brokenbass90/retkit-moeng/main/dist/retkit-ucc-export.user.js
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_listValues
// @grant        GM_deleteValue
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_openInTab
// @grant        GM_removeValueChangeListener
// @connect      127.0.0.1
// @connect      ucc.iqoption.com
// @connect      ucc.int.iqoption.com
// @connect      raw.githubusercontent.com
// @connect      retention-tool-kit-127e48dd48c6.herokuapp.com
// @connect      localhost
// @sandbox      JavaScript
// @run-at       document-idle
// ==/UserScript==

/* @include inbox-window.js — окно инбокс-тестов (тот же модуль, что public/inbox-test.js студии) */

/* @include mailgun-driver.js — инбокс-тесты через вход в свой Mailgun (сборка вставляет src/ucc/mailgun-driver.js) */

/* @include direct-link.js — прямая связь агента с RetKit в UCC и MoEngage без окна связи */
/* @include ucc-create.js — создание писем в UCC пакетом по команде агента (одно окно подтверждения) */
/* @include confirm-bus.js — окно подтверждения во всех вкладках UCC */
/* @include dock.js — ⚙ где на экране кнопки RetKit (углы, перетаскивание) и × свернуть в язычок */

/* @include placeholder-qa.js — проверка плейсхолдеров (сборка вставляет сюда src/ucc/placeholder-qa.js) */

/*
 * Зачем: перенос системных писем из UCC (в MoEngage и куда угодно) — это
 * «открыть письмо → в каждой локали Ctrl+A, Ctrl+C → скопировать тему →
 * посмотреть настройки». Тут то же самое одной кнопкой.
 *
 * Только чтение: скрипт делает те же GET-запросы, что и сама страница
 * (/api/email/templates/<id>, /api/email/senders/, /api/email/categories).
 * Ничего не сохраняет в UCC и не жмёт кнопки. Токен микросервиса (JWT) из
 * ответа в архив не попадает.
 *
 * Архив: <имя письма>/
 *          params.txt           — название, id, микросервис, отправитель, категория, локали
 *          subjects.txt         — тема каждой локали
 *          <локаль>/index.html  — код локали как в редакторе
 *          <локаль>/subject.txt
 */
(function () {
  'use strict';
  // Под Tampermonkey с @grant страница — unsafeWindow; в тестах — обычный window.
  const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  if (W.__retkitUccExport) return;
  if (location.host === 'app.mailgun.com') return; // там работает только mailgun-driver.js
  const IS_UCC = /(^|\.)ucc(\.int)?\.iqoption\.com$/.test(location.host);
  // Студия RetKit (Retention Future) на своей машине: «Код» → перенос локалей в UCC.
  const IS_STUDIO = /^(localhost|127\.0\.0\.1):3000$/.test(location.host) || /^retention-tool-kit[\w-]*\.herokuapp\.com$/.test(location.host);

  // ─── ZIP без зависимостей (метод STORE) ───────────────────────────────────
  const CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function makeZip(files) {
    const enc = new TextEncoder();
    const chunks = []; const central = []; let offset = 0;
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    for (const file of files) {
      const name = enc.encode(file.path);
      const data = typeof file.content === 'string' ? enc.encode(file.content) : file.content;
      const crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
      local.setUint16(8, 0, true); local.setUint16(10, dosTime, true); local.setUint16(12, dosDate, true);
      local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
      chunks.push(new Uint8Array(local.buffer), name, data);
      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true);
      cen.setUint16(10, 0, true); cen.setUint16(12, dosTime, true); cen.setUint16(14, dosDate, true);
      cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
      cen.setUint16(28, name.length, true); cen.setUint32(42, offset, true);
      central.push(new Uint8Array(cen.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const centralSize = central.reduce((s, c) => s + c.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
    return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
  }

  // ─── Данные письма ────────────────────────────────────────────────────────
  async function getJson(url) {
    const res = await (W.fetch || fetch)(url, { cache: 'no-store', credentials: 'include', headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
  }
  /** GET в UCC с любого сайта: свой UCC — fetch, другой (MoEngage, студия) — GM_xmlhttpRequest со входом человека. Без кеша. */
  function getJsonAt(host, path) {
    if (!host || host === location.host) return getJson(path);
    const xhr = typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : (typeof GM !== 'undefined' && GM.xmlHttpRequest);
    const env = /\.int\./.test(host) ? 'INT' : 'PROD';
    if (!xhr) return Promise.reject(new Error('Tampermonkey не дал доступ к UCC (нет GM_xmlhttpRequest)'));
    return new Promise((resolve, reject) => xhr({
      method: 'GET', url: `https://${host}${path}`, nocache: true, headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
      onload: (r) => {
        if (r.status === 401 || r.status === 403) { reject(new Error(`нет входа в UCC ${env} — откройте UCC в браузере и войдите`)); return; }
        if (r.status < 200 || r.status >= 300) { reject(new Error(`UCC ${env} ${path}: HTTP ${r.status}`)); return; }
        try { resolve(JSON.parse(r.responseText)); } catch { reject(new Error(`UCC ${env} ответил не JSON — возможно, нужен вход`)); }
      },
      onerror: () => reject(new Error(`UCC ${env} недоступен (VPN?)`)),
    }));
  }
  /** «https://ucc.int.iqoption.com/email-templates/4097/edit» | «…/presets/121/edit» → { host, kind, id } */
  function parseUccUrl(text) {
    const m = String(text || '').trim().match(/^(?:https?:\/\/)?(ucc(?:\.int)?\.iqoption\.com)\/(email-templates|presets)\/(\d+)/i);
    return m ? { host: m[1].toLowerCase(), kind: m[2].toLowerCase() === 'presets' ? 'preset' : 'email', id: m[3] } : null;
  }
  function asList(value) {
    if (Array.isArray(value)) return value;
    for (const key of ['data', 'items', 'results', 'senders', 'categories']) if (Array.isArray(value?.[key])) return value[key];
    return [];
  }
  function describe(item) {
    if (!item) return '';
    const main = item.email || item.address || item.from || item.name || item.title || '';
    const extra = item.name && item.name !== main ? ` (${item.name})` : '';
    return `${main}${extra}`.trim() || JSON.stringify(item);
  }
  function safe(value, fallback) {
    const s = String(value || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim();
    return s || fallback;
  }

  // Список отправителей: на части стендов /api/email/senders/ без параметров отвечает 400.
  async function getSenders(tpl, host) {
    for (const url of [`/api/email/senders/?brand_id=${tpl.brand_id}`, '/api/email/senders', '/api/email/senders/']) {
      try { const list = asList(await getJsonAt(host, url)); if (list.length) return list; } catch {}
    }
    return [];
  }
  async function collect(id, kind = pageKind(), host = location.host) {
    const tpl = await getJsonAt(host, `${apiOf(kind)}/${id}`);
    const [senders, categories] = await Promise.all([
      getSenders(tpl, host),
      getJsonAt(host, '/api/email/categories').then(asList).catch(() => []),
    ]);
    const sender = senders.find((s) => s.id === tpl.email_sender_id);
    const category = categories.find((c) => c.id === tpl.email_category_id);
    const locales = (tpl.locales || []).map((l) => ({
      code: l.locale?.short_name || l.locale?.name || String(l.locale_id),
      name: l.locale?.name || '',
      title: l.locale?.title || '',
      status: l.status?.name || String(l.status_id ?? ''),
      subject: l.subject || '',
      html: l.html_body || '',
    }));
    return {
      id: tpl.id,
      kind,
      name: tpl.name || `${kind === 'preset' ? 'preset' : 'template'}-${id}`,
      host,
      microservice: tpl.microservice_name || tpl.microservice?.Name || '',
      microserviceTitle: tpl.microservice?.Title || '',
      brandId: tpl.brand_id,
      sender: describe(sender) || (tpl.email_sender_id != null ? `id ${tpl.email_sender_id}` : ''),
      senderEmail: sender?.email || sender?.address || '',
      senderName: sender?.name && sender.name !== (sender.email || '') ? sender.name : '',
      category: describe(category) || (tpl.email_category_id != null ? `id ${tpl.email_category_id}` : ''),
      presetId: tpl.preset_id,
      status: tpl.status_id,
      updatedAt: tpl.updated_at,
      locales,
    };
  }

  function filesFor(mail) {
    const root = safe(mail.name, `template-${mail.id}`);
    const params = [
      `Name: ${mail.name}`,
      `Template ID: ${mail.id}`,
      `UCC: ${uccUrl(mail.host, mail.kind, mail.id)}`,
      `Microservice: ${mail.microservice}${mail.microserviceTitle && mail.microserviceTitle !== mail.microservice ? ` (${mail.microserviceTitle})` : ''}`,
      `Sender: ${mail.sender}`,
      `Category: ${mail.category}`,
      `Brand ID: ${mail.brandId ?? ''}`,
      `Preset ID: ${mail.presetId ?? '-'}`,
      `Updated: ${mail.updatedAt || ''}`,
      `Locales (${mail.locales.length}): ${mail.locales.map((l) => l.code.toUpperCase()).join(', ')}`,
      '',
      ...mail.locales.map((l) => `${l.code.toUpperCase()}\t${l.status}\t${l.subject}`),
      '',
    ].join('\n');
    const files = [
      { path: `${root}/params.txt`, content: params },
      { path: `${root}/subjects.txt`, content: mail.locales.map((l) => `${l.code}\t${l.subject}`).join('\n') + '\n' },
    ];
    for (const l of mail.locales) {
      const dir = `${root}/${safe(l.code, 'locale')}`;
      files.push({ path: `${dir}/index.html`, content: l.html });
      files.push({ path: `${dir}/subject.txt`, content: `${l.subject}\n` });
    }
    return { root, files };
  }

  async function exportZip(id) {
    const mail = await collect(id);
    const { root, files } = filesFor(mail);
    const url = URL.createObjectURL(makeZip(files));
    Object.assign(document.createElement('a'), { href: url, download: `${root}.zip` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    return { name: mail.name, locales: mail.locales.length };
  }

  // ─── Кнопка ───────────────────────────────────────────────────────────────
  const BUTTON_ID = 'retkit-ucc-export';
  // UCC: письма (/email-templates/<id>) и пресеты (/presets/<id>). API у них одинаковый,
  // отличается только путь: /api/email/templates/<id> и /api/email/presets/<id> (chunk 1384).
  const KINDS = {
    email: { page: 'email-templates', api: '/api/email/templates', word: 'письмо' },
    preset: { page: 'presets', api: '/api/email/presets', word: 'пресет' },
  };
  function pageRef() {
    const m = location.pathname.match(/\/(email-templates|presets)\/(\d+)/);
    return m ? { kind: m[1] === 'presets' ? 'preset' : 'email', id: m[2] } : null;
  }
  function templateId() { return pageRef()?.id || null; }
  function pageKind() { return pageRef()?.kind || 'email'; }
  function apiOf(kind) { return (KINDS[kind] || KINDS.email).api; }
  function uccUrl(host, kind, id) { return `https://${host}/${(KINDS[kind] || KINDS.email).page}/${id}/edit`; }
  const wordOf = (kind) => (KINDS[kind] || KINDS.email).word;
  // Раньше тут была отдельная кнопка «⬇ ZIP письма». Теперь всё в одной кнопке RetKit (см. uccLink):
  // ZIP, перенос в MoEngage, перенос в другое письмо UCC (INT ⇄ PROD). Старую кнопку убираем.
  function sync() { document.getElementById(BUTTON_ID)?.remove(); }

  // ─── Мост в RetKit for MoEngage ───────────────────────────────────────────
  // Вкладки UCC и MoEngage — разные сайты. Связь — общее хранилище этого скрипта
  // в Tampermonkey (GM_setValue + GM_addValueChangeListener), оно одно на все вкладки.
  //   UCC: раз в 2 с пишет «присутствие» (какое письмо открыто), отвечает на запрос
  //        письма готовым заданием (футер заменён, локали сопоставлены). Только GET.
  //   MoEngage: публикует window.__RetKitUccLink — им пользуется RetKit for MoEngage
  //        (кнопка «⇄ UCC», зелёная, когда вкладка UCC с письмом на связи).
  const MAP = {
    // Зеркало tools/ucc-footer-map.json (тест следит, чтобы совпадали).
    replace: {
      // Адрес зависит от компании пользователя — блок address сам подставляет нужный (не iq_company_address_text с одним адресом).
      '{{embedded.company_address}}': "{{ContentBlock['address']}}",
      '{{embedded.risk_warning}}': "{{ContentBlock['iq_risk_warning_noreg_{LANG}']}}",
      '{{embedded.company_terms_link}}': "{{ContentBlock['iq_terms_noreg_url']}}",
      '{{embedded.domain}}/traderoom/': 'https://iqbroker.co/lp/multilink/asset?aff=7&amp;afftrack=mail_system&amp;retrack=system',
      '{{embedded.unsubscribe_link}}': "{{ContentBlock['iq_unsubscribe']}}",
    },
    // Атрибуты ссылок UCC → MoEngage (универсальная ссылка приложения).
    attributes: { ' universal="true"': ' universal-link="true"' },
    moengageLocales: { en: 'en_US', ar: 'ar_KW', es: 'es_ES', pt: 'pt_PT', th: 'th_TH', id: 'id_ID', vi: 'vi_VN', fr: 'fr_FR' },
    // Отписка MoEngage: видимой ссылке отписки (href = блок iq_unsubscribe) — data-msys-managepref="1"
    // (лендинг выбора рассылок). Скрытую глобальную отписку (data-msys-unsubscribe) не добавляем.
    managePrefAttr: ' data-msys-managepref="1"',
  };
  const PLACEHOLDER_RE = /\{\{\s*[^{}]+?\s*\}\}/g;

  function applyFooter(html, code) {
    const lang = String(code || '').toUpperCase();
    let out = String(html || '');
    for (const [from, to] of Object.entries(MAP.replace)) if (to) out = out.split(from).join(to.split('{LANG}').join(lang));
    for (const [from, to] of Object.entries(MAP.attributes || {})) out = out.split(from).join(to);
    return addManagePref(out);
  }

  /** Ссылке отписки (href = блок iq_unsubscribe) — атрибут data-msys-managepref="1", если его ещё нет. */
  function addManagePref(html) {
    return html.replace(/<a\b[^>]*>/gi, (tag) => (/iq_unsubscribe/.test(tag) && !/data-msys-/i.test(tag) ? tag.replace(/^<a\b/i, `<a${MAP.managePrefAttr}`) : tag));
  }
  /** Цвет фона футера (последний background до адреса/Terms) — ссылкой этого цвета отписка «спрятана». */
  function footerBg(html) {
    const anchor = Math.max(html.indexOf("ContentBlock['address']"), html.indexOf("iq_terms_noreg_url"));
    const part = anchor > 0 ? html.slice(0, anchor) : html;
    const all = [...part.matchAll(/background(?:-color)?\s*:\s*(#[0-9a-fA-F]{3,6})\b/g)].map((m) => m[1].toLowerCase()).filter((c) => !/^#f{3}(f{3})?$/.test(c));
    return all.length ? all[all.length - 1] : '#ebeff6';
  }
  /** Письмо (результат collect) → задание для MoEngage. */
  function transferFor(mail, { defaultFromEn = true } = {}) {
    const locales = []; const skipped = []; const empty = []; const placeholders = {};
    for (const l of mail.locales) {
      const code = String(l.code || '').toLowerCase();
      const mo = MAP.moengageLocales[code] || '';
      const html = applyFooter(l.html, code);
      if (!mo) { skipped.push(code.toUpperCase()); continue; }
      if (!String(l.html || '').trim()) { empty.push(code.toUpperCase()); continue; }
      for (const m of html.match(PLACEHOLDER_RE) || []) if (!/ContentBlock\[/.test(m)) placeholders[m] = (placeholders[m] || 0) + 1;
      locales.push({ ucc: code.toUpperCase(), mo, subject: l.subject, html });
    }
    // Default — запасная локаль MoEngage, без неё кампания не сохраняется. Берём EN.
    const en = locales.find((l) => l.ucc === 'EN');
    if (defaultFromEn && en) locales.unshift({ ...en, mo: 'Default' });
    return {
      id: mail.id, name: mail.name, host: mail.host, uccUrl: uccUrl(mail.host, mail.kind, mail.id),
      microservice: mail.microservice, sender: mail.sender, senderEmail: mail.senderEmail || '', senderName: mail.senderName || '',
      category: mail.category, locales, skipped, empty, placeholders,
      footerLeftovers: Object.keys(MAP.replace).filter((k) => locales.some((l) => l.html.includes(k))),
    };
  }

  const VERSION = '0.32.0';
  // Ход любого переноса (UCC↔UCC, студия→UCC, UCC/студия→MoEngage): виден в кнопке RetKit,
  // даже если окно переноса закрыли и открыли снова.
  const PROGRESS = 'retkit.progress';
  const KEY = { pull: 'retkit.ucc.pull', reply: 'retkit.ucc.reply', push: 'retkit.ucc.push', status: 'retkit.ucc.status' };
  const gm = {
    get: (k, d) => { try { return GM_getValue(k, d); } catch { return d; } },
    set: (k, v) => { try { GM_setValue(k, v); return true; } catch { return false; } },
    on: (k, fn) => { try { GM_addValueChangeListener(k, (_n, _o, v, remote) => fn(v, remote)); return true; } catch { return false; } },
    keys: () => { try { return GM_listValues(); } catch { return []; } },
    del: (k) => { try { GM_deleteValue(k); } catch {} },
  };
  // Каждая вкладка UCC пишет своё присутствие в свой ключ: открыто несколько писем — видны все.
  const TAB = Math.random().toString(36).slice(2, 10);
  const PRESENCE_PREFIX = 'retkit.ucc.presence.';
  const MO_PREFIX = 'retkit.mo.presence.';
  // Фоновую вкладку браузер «усыпляет»: таймеры срабатывают раз в минуту. Поэтому вкладка считается
  // на связи 3 минуты после последнего сигнала; закрытая удаляет себя сама (pagehide), мусор чистится через 10 мин.
  const ALIVE_MS = 3 * 60 * 1000;
  const STALE_MS = 10 * 60 * 1000;
  const now = () => Date.now();

  function uccLink() {
    const metaCache = new Map(); // id → { name, microservice }
    async function heartbeat() {
      const id = templateId();
      if (!id) { gm.set(PRESENCE_PREFIX + TAB, { ts: now(), tab: TAB, host: location.host, id: null }); return; }
      const kind = pageKind();
      let meta = metaCache.get(`${kind}:${id}`);
      if (!meta) {
        meta = { name: '', microservice: '' };
        metaCache.set(`${kind}:${id}`, meta);
        getJson(`${apiOf(kind)}/${id}`).then((tpl) => {
          meta.name = tpl.name || ''; meta.microservice = tpl.microservice_name || tpl.microservice?.Name || '';
          meta.locales = (tpl.locales || []).length;
        }).catch(() => metaCache.delete(`${kind}:${id}`));
      }
      gm.set(PRESENCE_PREFIX + TAB, { ts: now(), tab: TAB, host: location.host, id, kind, name: meta.name, microservice: meta.microservice, locales: meta.locales || 0 });
    }
    gm.on(KEY.pull, async (req, remote) => {
      if (!remote || !req?.requestId || now() - (req.ts || 0) > 60000) return;
      const id = templateId();
      if (!id || pageKind() !== 'email' || (req.id && String(req.id) !== String(id)) || (req.host && req.host !== location.host)) return; // спрашивают не про наше письмо
      try {
        const mail = await collect(id);
        gm.set(KEY.reply, { requestId: req.requestId, ts: now(), transfer: transferFor(mail) });
      } catch (error) {
        gm.set(KEY.reply, { requestId: req.requestId, ts: now(), error: error?.message || String(error) });
      }
    });
    if (IS_UCC) {
      heartbeat();
      setInterval(heartbeat, 2000);
      try { document.addEventListener('visibilitychange', heartbeat); } catch {}
      try { W.addEventListener('pagehide', () => gm.del(PRESENCE_PREFIX + TAB)); } catch {}
    }

    // Кнопка моста в UCC: показывает, какие письма MoEngage открыты, и запускает перенос в выбранное.
    const PILL_ID = 'retkit-ucc-pill';
    const MENU_ID = 'retkit-ucc-menu';
    let activeRequest = '';
    function moTabs() {
      const list = [];
      for (const k of gm.keys()) {
        if (!String(k).startsWith(MO_PREFIX)) continue;
        const p = gm.get(k, null);
        const age = p ? now() - (p.ts || 0) : Infinity;
        if (age > STALE_MS) { gm.del(k); continue; }
        if (age < ALIVE_MS && p.editor) list.push(p);
      }
      return list;
    }
    const moLabel = (t) => `${t.title || 'письмо MoEngage'}${t.campaign ? ` · …${String(t.campaign).slice(-4)}` : ''}`;
    function el2(tag, css, text) { const n = document.createElement(tag); if (css) n.style.cssText = css; if (text != null) n.textContent = text; return n; }

    // ─── UCC ⇄ UCC (INT ⇄ PROD) ────────────────────────────────────────────────
    // Как работает (ничего не сохраняем в UCC — Save жмёт человек):
    //   1. В письме-источнике: RetKit ▾ → «Перенести в PROD/INT».
    //   2. Окно переноса: откуда → куда. Куда — открытая вкладка того же письма или ссылка/номер.
    //      Целевое письмо читаем (GET через GM_xmlhttpRequest — свой вход человека) и показываем,
    //      какие локали перенесутся, а каких в цели нет (их добавляют «+» в UCC).
    //   3. «Открыть и перенести» — в хранилище кладём задание для целевого письма и открываем его.
    //   4. Целевая вкладка сама показывает помощник: локаль за локалью «Вставить → Save → Дальше».
    const JOBS = 'retkit.ucc.u2u.jobs'; // { "<host>:<id>": задание }
    const GUIDE_ID = 'retkit-ucc-guide';
    const envName = (host) => (/\.int\./.test(host) ? 'INT' : 'PROD');
    const otherHost = (host) => (/\.int\./.test(host) ? host.replace('.int.', '.') : host.replace(/^ucc\./, 'ucc.int.'));
    const jobKey = (host, id, kind) => (kind === 'preset' ? `${host}:preset:${id}` : `${host}:${id}`);
    const myMeta = () => metaCache.get(`${pageKind()}:${templateId()}`) || {};
    const getJobs = () => gm.get(JOBS, {}) || {};
    const myJob = () => { const id = templateId(); return id ? getJobs()[jobKey(location.host, id, pageKind())] || null : null; };
    function saveJob(job) {
      const all = getJobs();
      for (const [k, j] of Object.entries(all)) if (now() - (j.ts || 0) > 24 * 3600 * 1000) delete all[k];
      if (job) all[jobKey(job.to.host, job.to.id, job.to.kind)] = job;
      gm.set(JOBS, all);
    }
    function dropJob(job) { const all = getJobs(); delete all[jobKey(job.to.host, job.to.id, job.to.kind)]; gm.set(JOBS, all); }

    function uccTabs() {
      const list = [];
      for (const k of gm.keys()) {
        if (!String(k).startsWith(PRESENCE_PREFIX)) continue;
        const p = gm.get(k, null);
        if (!p || p.tab === TAB || !p.id) continue;
        if (now() - (p.ts || 0) < ALIVE_MS) list.push(p);
      }
      // Одно письмо в нескольких вкладках — один пункт (самый свежий сигнал).
      const seen = new Map();
      for (const p of list.sort((a, b) => (b.ts || 0) - (a.ts || 0))) {
        const key = `${p.host}:${p.kind || 'email'}:${p.id}`;
        if (!seen.has(key)) seen.set(key, p);
      }
      return [...seen.values()];
    }

    /** Чтение письма в другом UCC (другой сайт) — через Tampermonkey, с входом человека. Только GET. */
    function readOther(host, id, kind = 'email') {
      return uccApi(host).get(`${apiOf(kind)}/${id}`);
    }
    /** «…/email-templates/4097/edit», «…/presets/121/edit» или «4097» → { host, id, kind } */
    function parseTarget(text, fallbackHost, fallbackKind = 'email') {
      const s = String(text || '').trim();
      const m = s.match(/https?:\/\/([^/]+)\/(email-templates|presets)\/(\d+)/);
      if (m) return { host: m[1], id: m[3], kind: m[2] === 'presets' ? 'preset' : 'email' };
      if (/^\d+$/.test(s)) return { host: fallbackHost, id: s, kind: fallbackKind };
      return null;
    }
    const codesOf = (tpl) => (tpl.locales || []).map((l) => String(l.locale?.short_name || l.locale?.name || '').toLowerCase()).filter(Boolean);

    // ─── Окно переноса (в письме-источнике) ───────────────────────────────────
    /** Источник переноса: это письмо UCC (по умолчанию) или студия. */
    function uccSource() {
      const mine = myMeta();
      const kind = pageKind();
      return {
        kind,
        title: `Перенос ${kind === 'preset' ? 'пресета ' : ''}${envName(location.host)} → ${envName(otherHost(location.host))}`,
        fromLabel: `Откуда · UCC ${envName(location.host)}`,
        fromText: `${mine.name || `id ${templateId()}`}${mine.microservice ? ` · ${mine.microservice}` : ''} · ${mine.locales || '?'} лок.`,
        name: mine.name, microservice: mine.microservice,
        toHost: otherHost(location.host), anyEnv: false,
        isHere: true, // источник — это письмо: из диалога можно открыть проверку
        collect: () => collect(templateId(), kind),
        from: (src) => ({ host: location.host, label: envName(location.host), id: src.id, name: src.name, microservice: src.microservice }),
      };
    }
    const CATS_ERR = (byCat) => Object.values(byCat || {}).some((list) => list.some((i) => i.level === 'error'));
    function openTransfer(source = uccSource()) {
      document.getElementById(MENU_ID)?.remove();
      let toHost = source.toHost;
      const srcKind = source.kind || 'email';
      const C = { bg: '#0f1520', card: '#161e2c', line: '#263246', mute: '#8b97ab', text: '#e8eef8', blue: '#3b6cf6', green: '#16a34a' };
      const box = el2('div', `position:fixed;left:20px;bottom:64px;z-index:99999;width:460px;max-height:80vh;display:flex;flex-direction:column;background:${C.bg};color:${C.text};border:1px solid ${C.line};border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,.5);font:13px/1.45 system-ui,-apple-system,sans-serif;overflow:hidden`);
      box.id = MENU_ID;
      // Шапка
      const head = el2('div', `display:flex;align-items:flex-start;gap:10px;padding:14px 16px 12px;border-bottom:1px solid ${C.line}`);
      const ht = el2('div', 'flex:1;min-width:0');
      ht.append(el2('div', 'font-weight:700;font-size:15px', source.title));
      ht.append(el2('div', `color:${C.mute};font-size:12px;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis`, `${source.fromLabel.replace(/^Откуда · /, '')} · ${source.fromText}`));
      const x = el2('button', `background:none;border:0;color:${C.mute};font-size:18px;line-height:1;cursor:pointer;padding:2px`, '×'); x.onclick = () => box.remove();
      head.append(ht, x);
      const body = el2('div', 'padding:12px 16px;overflow:auto;flex:1');
      const foot = el2('div', `padding:12px 16px 14px;border-top:1px solid ${C.line};background:${C.card}`);
      box.append(head, body, foot);
      const mine = { name: source.name, microservice: source.microservice };

      // Куда
      body.append(el2('div', `color:${C.mute};font-size:11px;letter-spacing:.04em;text-transform:uppercase;margin-bottom:6px`, 'Куда'));
            const paints = [];
      if (source.anyEnv) {
        const envRow = el2('div', `display:flex;gap:2px;padding:3px;border-radius:9px;background:${C.card};border:1px solid ${C.line};margin-bottom:8px`);
        for (const h of ['ucc.int.iqoption.com', 'ucc.iqoption.com']) {
          const b = el2('button', 'flex:1;padding:6px;border-radius:7px;border:0;cursor:pointer;font:700 12px system-ui,sans-serif', envName(h));
          const paint = () => { b.style.background = toHost === h ? (envName(h) === 'PROD' ? '#b45309' : C.blue) : 'transparent'; b.style.color = toHost === h ? '#fff' : C.mute; };
          b.onclick = () => { toHost = h; for (const f of paints) f(); input.placeholder = placeholder(); renderOpen(); check(); };
          paints.push(paint); paint();
          envRow.append(b);
        }
        body.append(envRow);
      }
      const placeholder = () => `ссылка на письмо или пресет ${envName(toHost)} (или номер письма)`;
      const input = el2('input', `width:100%;box-sizing:border-box;padding:9px 11px;border-radius:9px;border:1px solid ${C.line};background:#0a0f18;color:${C.text};font:13px system-ui,sans-serif;outline:none`);
      input.placeholder = placeholder();
      input.onfocus = () => { input.style.borderColor = C.blue; };
      input.onblur = () => { input.style.borderColor = C.line; };
      body.append(input);
      const openWrap = el2('div', 'margin-top:6px');
      body.append(openWrap);
      const allOpen = uccTabs();
      const same = allOpen.find((t) => mine.name && t.name === mine.name && t.host === toHost && (t.kind || 'email') === srcKind && (t.microservice || '') === (mine.microservice || ''));
      if (same) input.value = uccUrl(same.host, same.kind, same.id);
      function renderOpen() {
        openWrap.textContent = '';
        const open = allOpen.filter((t) => source.anyEnv || t.host === toHost);
        if (!open.length) return;
        openWrap.append(el2('div', `color:${C.mute};font-size:11px;margin:2px 0 4px`, 'Открыто в браузере:'));
        const row = el2('div', 'display:flex;flex-wrap:wrap;gap:6px');
        for (const t of open) {
          const b = el2('button', `display:inline-flex;align-items:center;gap:6px;padding:4px 9px;border-radius:7px;border:1px solid ${C.line};background:${C.card};color:${C.text};cursor:pointer;font:12px system-ui,sans-serif`);
          b.append(el2('span', `padding:0 5px;border-radius:4px;font-size:10px;font-weight:700;background:${envName(t.host) === 'PROD' ? '#78350f' : '#1e3a8a'}`, envName(t.host)));
          if (t.kind === 'preset') b.append(el2('span', 'color:#c4b5fd;font-size:11px', 'пресет'));
          b.append(el2('span', '', t.name || 'без имени'), el2('span', `color:${C.mute}`, `#${t.id}`));
          b.onclick = () => { toHost = t.host; for (const f of paints) f(); input.value = uccUrl(t.host, t.kind, t.id); check(); };
          row.append(b);
        }
        openWrap.append(row);
      }
      renderOpen();
      const result = el2('div', 'margin-top:12px');
      body.append(result);
      // Подвал: главная кнопка + статус + запасной путь
      const go = el2('button', `display:block;width:100%;padding:11px;border-radius:10px;border:0;background:#334155;color:#fff;font:700 14px system-ui,sans-serif;cursor:not-allowed`, 'Укажите письмо или пресет');
      go.disabled = true;
      const status = el2('div', 'margin-top:8px;white-space:pre-line;font-size:12px');
      const alt = el2('button', `display:none;margin-top:8px;padding:0;border:0;background:none;color:${C.mute};font:12px system-ui,sans-serif;cursor:pointer;text-decoration:underline`, '');
      foot.append(go, status, alt);
      foot.append(el2('div', `margin-top:6px;color:#64748b;font-size:11px`, 'Создаёт недостающие локали и сохраняет код + Subject. «Set as Ready» не нажимает. Можно заливать повторно.'));
      document.body.appendChild(box);

      let timer = 0;
      let target = null;
      let busy = false;
      input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(check, 400); });
      const chip = (c, bg, fg = '#fff') => el2('span', `padding:2px 7px;border-radius:6px;background:${bg};color:${fg};font:600 11px system-ui,sans-serif`, c.toUpperCase());
      function group(title, list, bg, fg) {
        if (!list.length) return;
        const row = el2('div', 'margin-top:8px');
        row.append(el2('div', `color:${C.mute};font-size:12px;margin-bottom:4px`, `${title} (${list.length})`));
        const chips = el2('div', 'display:flex;flex-wrap:wrap;gap:4px');
        for (const c of list) chips.append(chip(c, bg, fg));
        row.append(chips);
        result.append(row);
      }
      function setGo(state, text) {
        go.textContent = text;
        go.disabled = state !== 'ready';
        go.style.cursor = state === 'ready' ? 'pointer' : 'not-allowed';
        go.style.background = state === 'ready' ? (target && envName(target.host) === 'PROD' ? '#b45309' : C.green) : '#334155';
      }
      // Каждая проверка получает номер; рисует только последняя (иначе два одновременных
      // check — ввод ссылки и клик по письму — рисовали карточку цели дважды).
      let checkSeq = 0;
      let mismatch = false;
      async function check() {
        if (busy) return;
        const my = ++checkSeq;
        result.textContent = ''; status.textContent = ''; alt.style.display = 'none';
        target = parseTarget(input.value, toHost, srcKind);
        if (!target) {
          setGo('off', 'Укажите письмо или пресет');
          if (input.value.trim()) result.append(el2('div', 'color:#fbbf24', 'Нужна ссылка вида …/email-templates/4097/edit, …/presets/121/edit или номер письма.'));
          return;
        }
        setGo('off', 'Читаю…');
        try {
          const [src, dst] = await Promise.all([source.collect(), readOther(target.host, target.id, target.kind)]);
          if (my !== checkSeq) return;
          result.textContent = '';
          const dstMap = new Map((dst.locales || []).map((l) => [String(l.locale?.short_name || l.locale?.name || '').toLowerCase(), l]));
          const srcCodes = src.locales.map((l) => l.code.toLowerCase());
          const create = srcCodes.filter((c) => !dstMap.has(c));
          const changed = src.locales.filter((l) => dstMap.has(l.code) && (!sameHtml(dstMap.get(l.code).html_body, l.html) || (l.subject && l.subject !== dstMap.get(l.code).subject))).map((l) => l.code);
          const same = srcCodes.filter((c) => dstMap.has(c) && !changed.includes(c));
          const onlyTarget = [...dstMap.keys()].filter((c) => c && !srcCodes.includes(c));
          const sameName = !src.name || dst.name === src.name;
          mismatch = !sameName;
          const card = el2('div', `display:flex;gap:8px;align-items:center;padding:9px 11px;border-radius:10px;background:${C.card};border:1px solid ${sameName ? C.line : '#b45309'}`);
          card.append(el2('span', `padding:1px 6px;border-radius:5px;font:700 10px system-ui,sans-serif;background:${envName(target.host) === 'PROD' ? '#78350f' : '#1e3a8a'}`, envName(target.host)));
          card.append(el2('span', `color:${target.kind === 'preset' ? '#c4b5fd' : C.mute};font-size:12px`, wordOf(target.kind)));
          card.append(el2('b', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', `«${dst.name}»`));
          card.append(el2('span', `color:${C.mute};font-size:12px`, `#${target.id}`));
          result.append(card);
          if (!sameName) result.append(el2('div', 'margin-top:4px;color:#fbbf24;font-size:12px', `⚠ Имя не совпадает с «${src.name}» — проверьте, что это то письмо.`));
          group('Перезапишется', changed, '#166534');
          group(`Создастся в ${envName(target.host)}`, create, '#1d4ed8');
          group('Без изменений', same, '#273449', '#94a3b8');
          group(`Есть только в ${envName(target.host)} — не трогаем`, onlyTarget, 'transparent', '#64748b');
          if (!src.locales.some((l) => l.subject)) result.append(el2('div', `margin-top:8px;color:${C.mute};font-size:12px`, 'Subject в источнике нет — в UCC останется прежний.'));
          // Проверка источника перед заливкой: те же правила, что «🧪 Проверить плейсхолдеры».
          let qaErrors = 0;
          try {
            const QA = qaModule();
            if (QA) {
              const rep = QA.check({ template: src.name, locales: src.locales.map((l) => ({ code: l.code.toLowerCase(), subject: l.subject || '', html: l.html })), registry: gm.get(QA_REGISTRY, {}) || {}, contracts: gm.get(QA_CONTRACTS, {}) || {} });
              const sm = rep.summary;
              qaErrors = sm.syntaxErrors + (sm.contractErrors || 0) + sm.contentErrors + sm.linkErrors;
              const bad = rep.locales.filter((l) => CATS_ERR(l.issues)).map((l) => l.code.toUpperCase());
              const qaRow = el2('div', `margin-top:10px;padding:8px 10px;border-radius:9px;font-size:12px;background:${qaErrors ? '#2a1215' : '#0f2a1a'};border:1px solid ${qaErrors ? '#7f1d1d' : '#14532d'};color:${qaErrors ? '#fca5a5' : '#86efac'}`,
                qaErrors ? `🧪 В источнике ошибок: ${qaErrors} (${bad.join(', ')})${sm.contractErrors == null ? ' · контракт не проверен' : ''}` : `🧪 Проверка источника: ошибок нет${sm.contractErrors == null ? ' (контракт не проверен)' : ''}${sm.warnings ? ` · предупреждений ${sm.warnings}` : ''}`);
              if (qaErrors && source.isHere) {
                const look = el2('button', 'margin-left:8px;padding:2px 8px;border-radius:6px;border:1px solid #7f1d1d;background:transparent;color:#fecaca;cursor:pointer;font:600 11px system-ui,sans-serif', 'Посмотреть');
                look.onclick = () => { box.remove(); openQA(); };
                qaRow.append(look);
              }
              result.append(qaRow);
            }
          } catch {}
          const n = changed.length + create.length;
          setGo('ready', `${qaErrors ? '⚠ ' : ''}${n ? `⚡ Залить в ${wordOf(target.kind)} ${envName(target.host)} · ${n} лок.` : `↻ Залить ещё раз (изменений нет)`}`);
          alt.style.display = 'inline';
          alt.textContent = `или открыть ${wordOf(target.kind)} ${envName(target.host)} и вставлять по локали →`;
          alt.onclick = () => {
            saveJob({ ts: now(), from: source.from(src), to: { host: target.host, id: String(target.id), kind: target.kind, name: dst.name },
              locales: src.locales.map((l) => ({ code: l.code.toLowerCase(), subject: l.subject, html: l.html })), done: {} });
            const tabOpen = allOpen.find((t) => String(t.id) === String(target.id) && t.host === target.host && (t.kind || 'email') === target.kind);
            if (tabOpen) { status.style.color = '#86efac'; status.textContent = `Помощник появился во вкладке ${wordOf(target.kind)} ${envName(target.host)} — перейдите туда.`; return; }
            W.open(uccUrl(target.host, target.kind, target.id), '_blank');
            box.remove();
          };
        } catch (error) {
          if (my !== checkSeq) return;
          setGo('off', 'Не получилось прочитать');
          result.append(el2('div', 'color:#fecaca', `✕ ${error?.message || error}`));
        }
      }
      go.onclick = async () => {
        if (go.disabled || !target || busy) return;
        // Боевое письмо с другим именем — только после явного подтверждения.
        if (envName(target.host) === 'PROD' && mismatch && !W.confirm?.(`Залить в БОЕВОЕ письмо UCC #${target.id}? Его имя не совпадает с письмом в студии — перезапишутся его локали.`)) return;
        busy = true; setGo('off', 'Собираю локали…'); status.style.color = C.mute; status.textContent = '';
        try {
          // Каждый раз — свежие локали источника: поправили в студии → заливаем исправленное.
          const src = await source.collect();
          const locs = src.locales.map((l) => ({ code: l.code.toLowerCase(), subject: l.subject || '', html: l.html }));
          const r = await pushToUcc(target, locs, { report: (t) => setGo('off', t), fromName: src.name });
          busy = false;
          if (!r) { check(); return; }
          const link = el2('a', 'display:inline-block;margin-top:4px;color:#93c5fd;font-weight:600', `↗ Открыть ${wordOf(target.kind)} в UCC ${envName(target.host)}`);
          link.href = uccUrl(target.host, target.kind, target.id); link.target = '_blank';
          await check(); // показать актуальное состояние цели (обычно «Без изменений»)
          status.style.color = r.failed.length ? '#fbbf24' : '#86efac';
          status.textContent = pushSummary(r);
          status.append(document.createTextNode('\n'), link);
        } catch (error) {
          busy = false;
          status.style.color = '#fecaca'; status.textContent = `✕ ${error?.message || error}`;
          setGo('ready', '↻ Повторить');
        }
      };
      if (input.value) check();
    }

    // ─── Перенос в MoEngage (из письма UCC или из студии) ─────────────────────
    // Открытое письмо MoEngage (вкладка с RetKit for MoEngage) получает задание через
    // хранилище Tampermonkey (KEY.push) и само раскладывает HTML + тему по локалям,
    // футер — блоками MoEngage (tools/ucc-footer-map.json). Создать письмо или локаль
    // в MoEngage скрипт не может: окно заранее говорит, что сделать человеку.
    // Default в MoEngage = EN (вкладка Default так и называется, а в списке локалей она — EN).
    const normMo = (x) => { const v = String(x || '').trim().toLowerCase().replace('-', '_'); return v === 'default' ? 'en' : v; };
    function openMoTransfer(source) {
      document.getElementById(MENU_ID)?.remove();
      const box = el2('div', 'position:fixed;left:20px;bottom:64px;z-index:99999;width:440px;max-height:78vh;overflow:auto;background:#0f1722;color:#e6edf7;border:1px solid #2a3647;border-radius:12px;box-shadow:0 18px 40px rgba(0,0,0,.45);font:12px/1.5 sans-serif;padding:14px 16px');
      box.id = MENU_ID;
      const head = el2('div', 'display:flex;justify-content:space-between;align-items:center;font-weight:700;font-size:14px', `Перенос ${source.label} → MoEngage`);
      const x = el2('button', 'background:none;border:0;color:#8a98ad;font-size:16px;cursor:pointer', '×'); x.onclick = () => box.remove(); head.append(x);
      box.append(head);
      const card = (label, text) => { const c = el2('div', 'margin-top:8px;padding:8px 10px;border-radius:9px;background:#152030;border:1px solid #334155'); c.append(el2('div', 'color:#8a98ad;font-size:11px;text-transform:uppercase', label), el2('div', 'font-weight:600', text)); return c; };
      box.append(card(`Откуда · ${source.label}`, source.text));
      box.append(el2('div', 'text-align:center;color:#64748b;font-size:16px;margin:2px 0', '↓'));
      const to = el2('div', 'padding:8px 10px;border-radius:9px;background:#152030;border:1px dashed #475569');
      to.append(el2('div', 'color:#8a98ad;font-size:11px;text-transform:uppercase', 'Куда · письмо MoEngage'));
      const result = el2('div', 'margin-top:10px');
      const tabsMo = moTabs();
      if (!tabsMo.length) {
        to.append(el2('div', 'margin-top:6px;color:#fbbf24', 'Нет открытого письма MoEngage.'));
        to.append(el2('div', 'margin-top:4px;color:#cbd5e1;white-space:pre-line', '1. Создайте в MoEngage кампанию (Email) или откройте нужную.\n2. Дойдите до шага Content — откроется редактор с RetKit.\n3. Добавьте локали («+ Locale»), в которые переносим.\nПисьмо появится здесь само.'));
      }
      let chosen = null;
      for (const t of tabsMo) {
        const b = el2('button', 'display:block;width:100%;text-align:left;margin-top:6px;padding:7px 9px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#e6edf7;cursor:pointer;font:inherit');
        b.append(el2('b', '', moLabel(t)), el2('span', 'color:#8a98ad;margin-left:6px', t.locales?.length ? `${t.locales.length} лок.` : 'локали не видны'));
        b.onclick = () => { chosen = t; for (const n of to.querySelectorAll?.('button') || []) n.style.borderColor = '#334155'; b.style.borderColor = '#60a5fa'; check(); };
        to.append(b);
      }
      box.append(to, result);
      // Окно закрыли во время переноса и открыли снова — показать, что перенос идёт / чем закончился.
      const pg = gm.get(PROGRESS, null);
      if (pg && /^MoEngage/.test(pg.text || '') && now() - (pg.ts || 0) < (pg.state === 'running' ? 15 * 60000 : 3 * 60000)) {
        const line = el2('div', `margin-top:8px;padding:7px 9px;border-radius:8px;background:${pg.state === 'running' ? '#1e3a8a' : pg.state === 'done' ? '#14532d' : '#7c2d12'}`, `${pg.state === 'running' ? '⏳ ' : ''}${pg.text}`);
        line.dataset.moOut = '1';
        box.insertBefore(line, to);
        if (pg.state === 'running' && pg.requestId) activeRequest = pg.requestId;
      }
      document.body.appendChild(box);
      if (tabsMo.length === 1) { chosen = tabsMo[0]; check(); }

      let transfer = null;
      async function check() {
        result.textContent = '';
        if (!chosen) return;
        result.append(el2('div', 'color:#94a3b8', 'Готовлю перенос…'));
        try {
          const mail = await source.collect();
          transfer = transferFor(mail);
          result.textContent = '';
          const have = new Set((chosen.locales || []).map(normMo));
          const known = have.size > 0;
          const write = transfer.locales.filter((l) => !known || have.has(normMo(l.mo)));
          const absent = known ? transfer.locales.filter((l) => !have.has(normMo(l.mo))) : [];
          const legend = (list, color, title) => {
            if (!list.length) return;
            const row = el2('div', 'margin-top:6px');
            row.append(el2('div', 'color:#8a98ad', title));
            const chips = el2('div', 'display:flex;flex-wrap:wrap;gap:4px;margin-top:3px');
            for (const c of list) chips.append(el2('span', `padding:2px 7px;border-radius:6px;background:${color}`, c));
            row.append(chips);
            result.append(row);
          };
          legend(write.map((l) => l.mo), '#14532d', `Перенесётся (${write.length}): код + тема, футер — блоками MoEngage`);
          legend(absent.map((l) => l.mo), '#7c2d12', `Нет в этом письме MoEngage (${absent.length}) — добавьте «+ Locale» в MoEngage, потом перенесите ещё раз`);
          legend(transfer.skipped, '#334155', `Таких локалей в MoEngage пока нет (${transfer.skipped.length}) — пропущу; попросить завести`);
          legend(transfer.empty, '#7c2d12', `Пустой HTML (${transfer.empty.length}) — пропущу`);
          const ph = Object.keys(transfer.placeholders || {});
          if (ph.length) legend(ph.slice(0, 8).concat(ph.length > 8 ? [`+${ph.length - 8}`] : []), '#713f12', `Плейсхолдеры, которых MoEngage не знает (${ph.length}) — останутся текстом, нужна замена`);
          if (transfer.footerLeftovers?.length) legend(transfer.footerLeftovers, '#7c2d12', 'Футер UCC остался — карта футера не сработала');
          if (!known) result.append(el2('div', 'margin-top:6px;color:#fbbf24', 'Список локалей письма MoEngage не виден — откройте шаг Content. Перенесу в те, что найдутся.'));
          if (!write.length) { result.append(el2('div', 'margin-top:8px;color:#fecaca', 'Нечего переносить: в письме MoEngage нет ни одной нужной локали.')); return; }
          const go = el2('button', 'display:block;width:100%;margin-top:12px;padding:10px;border-radius:9px;border:0;background:#2563eb;color:#fff;font:600 13px sans-serif;cursor:pointer', `Залить в MoEngage (${write.length} лок.) →`);
          go.onclick = () => {
            activeRequest = `push-${transfer.id}-${now().toString(36)}`;
            gm.set(KEY.push, { requestId: activeRequest, ts: now(), targetTab: chosen.tab, auto: true, transfer });
            go.disabled = true;
            out.textContent = `Отправлено в «${moLabel(chosen)}» — переношу…`;
          };
          const out = el2('div', 'margin-top:8px;color:#cbd5e1;white-space:pre-wrap');
          out.dataset.moOut = '1';
          result.append(go, out);
          result.append(el2('div', 'margin-top:6px;color:#64748b', 'Кампанию в MoEngage сохраняете вы (Save as draft). Ничего не публикуется.'));
        } catch (error) {
          result.textContent = '';
          result.append(el2('div', 'color:#fecaca', `✕ ${error?.message || error}`));
        }
      }
    }
    gm.on(KEY.status, (st) => {
      if (st?.requestId) {
        const text = st.state === 'running' ? `MoEngage: переношу ${st.done || 0}/${st.total || '?'}` : st.state === 'done' ? (st.failed ? `MoEngage: перенесено ${st.ok}, ошибок ${st.failed}` : `MoEngage: перенесено ${st.ok} — сохраните кампанию`) : `MoEngage: ${st.error || 'ошибка'}`;
        if (IS_UCC || IS_STUDIO) gm.set(PROGRESS, { ts: now(), state: st.state === 'done' && st.failed ? 'partial' : st.state, text, requestId: st.requestId });
      }
      if (!st || st.requestId !== activeRequest) return;
      const out = document.getElementById(MENU_ID)?.querySelector?.('[data-mo-out]');
      if (!out) return;
      if (st.state === 'running') out.textContent = `Переношу… ${st.done || 0}/${st.total || '?'}${st.last ? `\n${st.last}` : ''}`;
      if (st.state === 'done') { out.textContent = st.failed ? `Перенесено ${st.ok}, ошибок ${st.failed} — подробности в окне RetKit (MoEngage)` : `✓ Перенесено ${st.ok} лок. Сохраните кампанию в MoEngage.`; out.style.color = st.failed ? '#fbbf24' : '#86efac'; }
      if (st.state === 'error') { out.textContent = `✕ ${st.error || 'ошибка'}`; out.style.color = '#fecaca'; }
    });
    function uccMoSource() {
      const mine = myMeta();
      return { label: `UCC ${envName(location.host)}`, text: `${pageKind() === 'preset' ? 'пресет ' : ''}${mine.name || `id ${templateId()}`} · ${mine.locales || '?'} лок.`, collect: () => collect(templateId()) };
    }

    // ─── Помощник в целевом письме ────────────────────────────────────────────
    function localeTabs() {
      return [...(document.querySelectorAll?.('.ant-tabs-tab') || [])]
        .map((el) => ({ el, code: String(el.innerText || el.textContent || '').trim().toLowerCase() }))
        .filter((t) => /^[a-z]{2,3}$/.test(t.code));
    }
    function activeLocale() {
      const t = document.querySelector?.('.ant-tabs-tab-active');
      return String(t?.innerText || t?.textContent || '').trim().toLowerCase();
    }
    function aceEditor() {
      const el = document.querySelector?.('.ace_editor');
      const ace = W.ace;
      if (!el || !ace?.edit) throw new Error('редактор кода UCC не найден');
      return ace.edit(el);
    }
    function subjectInput() {
      const inputs = [...(document.querySelectorAll?.('input') || [])];
      return inputs.find((i) => /subject/i.test(i.closest?.('div')?.innerText || '')) || null;
    }
    function setSubject(input, text) {
      const proto = W.HTMLInputElement?.prototype;
      const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(input, text); else input.value = text;
      input.dispatchEvent(new W.Event('input', { bubbles: true }));
      input.dispatchEvent(new W.Event('change', { bubbles: true }));
    }
    /** Вставить в ОТКРЫТУЮ локаль её HTML и Subject из задания. Ничего не сохраняет. */
    function insertActive(job) {
      const code = activeLocale();
      const loc = job.locales.find((l) => l.code === code);
      if (!loc) throw new Error(`в письме-источнике нет локали ${code.toUpperCase() || '?'}`);
      if (envName(location.host) === 'PROD' && !job.prodOk) {
        if (!W.confirm?.(`Это PROD UCC. Переносим «${job.from.name}» из ${job.from.label || envName(job.from.host)}.\nКод вставляется в редактор, сохраняете вы кнопкой Save. Продолжить?`)) return null;
        job.prodOk = true;
      }
      const ed = aceEditor();
      ed.setValue(loc.html, -1);
      if (ed.getValue() !== loc.html) throw new Error('редактор не принял код');
      const subj = loc.subject ? subjectInput() : null;
      if (subj) setSubject(subj, loc.subject);
      job.done = { ...(job.done || {}), [code]: true };
      saveJob(job);
      return { code, subject: Boolean(subj) };
    }

    // ─── Заливка в письмо/пресет UCC (API UCC — тот же, что у кнопок «+» и Save) ─
    // Из кода UCC (chunk 1384), письма и пресеты одинаково:
    //   addLocales  = POST <api>/<id>/locales [{locale_id}]
    //   save locale = PUT  <api>/<id>/locales/<запись локали> {subject, html_body}
    // <api> = /api/email/templates или /api/email/presets. «Set as Ready» НЕ делаем — это решение человека.
    // Свой UCC — обычный fetch; другой (студия → UCC, INT → PROD) — GM_xmlhttpRequest со входом человека.
    // Всё без кеша: иначе повторная заливка «видит» старый ответ и считает, что не сохранилось.
    function uccApi(host) {
      const local = host === location.host;
      const xhr = typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : (typeof GM !== 'undefined' && GM.xmlHttpRequest);
      async function call(method, path, body) {
        const url = local ? path : `https://${host}${path}`;
        const short = `${method} ${path.replace(/^\/api\//, '/api/')}`;
        let status; let text;
        if (local) {
          const res = await (W.fetch || fetch)(url, { method, cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
          status = res.status;
          text = res.text ? await res.text() : JSON.stringify(await res.json().catch(() => ({})));
        } else {
          if (!xhr) throw new Error('Tampermonkey не дал доступ к UCC (нет GM_xmlhttpRequest)');
          ({ status, text } = await new Promise((resolve, reject) => xhr({
            method, url, data: body === undefined ? undefined : JSON.stringify(body), nocache: true,
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Cache-Control': 'no-cache' },
            onload: (r) => resolve({ status: r.status, text: r.responseText }),
            onerror: () => reject(new Error(`UCC ${envName(host)} недоступен (VPN?)`)),
          })));
        }
        if (status === 401) throw new Error(`нет входа в UCC ${envName(host)} — откройте его во вкладке и войдите`);
        if (status === 403) throw new Error(`UCC ${envName(host)}: нет прав (403)`);
        let data = {};
        try { data = text ? JSON.parse(text) : {}; } catch { if (method === 'GET') throw new Error(`UCC ${envName(host)} ответил не JSON — возможно, нужен вход`); }
        if (status < 200 || status >= 300 || data?.error || data?.errors) throw new Error(`UCC ${short}: ${status} ${JSON.stringify(data?.error || data?.errors || '').slice(0, 200)}`);
        return data;
      }
      return { get: (p) => call('GET', p), send: call };
    }
    /** Каталог локалей UCC (на каждом стенде свой): короткий код → locale_id. Из /api/init, иначе из списка писем. */
    const localeCatalogs = {};
    async function getLocaleCatalog(host = location.host) {
      if (localeCatalogs[host]) return localeCatalogs[host];
      const api = uccApi(host);
      const map = {};
      const take = (arr) => { for (const x of arr || []) { const code = String(x?.short_name || x?.locale?.short_name || '').toLowerCase(); const id = x?.locale_id ?? (x?.short_name ? x?.id : undefined); if (code && id != null && map[code] == null) map[code] = id; } };
      const walk = (v, depth = 0) => {
        if (!v || depth > 4) return;
        if (Array.isArray(v)) { if (v.some((x) => x && (x.short_name || x.locale?.short_name))) take(v); else v.forEach((x) => walk(x, depth + 1)); return; }
        if (typeof v === 'object') for (const x of Object.values(v)) walk(x, depth + 1);
      };
      try { walk(await api.get('/api/init')); } catch {}
      if (Object.keys(map).length < 10) {
        try {
          const list = await api.get('/api/email/templates?with=locales&page=1&perpage=100');
          for (const t of asList(list).concat(list?.templates || [])) take(t.locales);
        } catch {}
      }
      localeCatalogs[host] = map;
      return map;
    }
    const sameHtml = (a, b) => String(a || '').replace(/\s+/g, ' ').trim() === String(b || '').replace(/\s+/g, ' ').trim();
    /**
     * Залить локали в письмо/пресет UCC: создать недостающие, в каждую — код + Subject.
     * target = { host, kind, id }; locales = [{ code, subject, html }]. Можно повторять сколько угодно —
     * каждый раз перезаписывает. ask(plan) → true/false (подтверждение человека).
     */
    async function pushToUcc(target, locales, { report: report0 = () => {}, ask = (m) => W.confirm?.(m), fromName = '' } = {}) {
      const where = `${wordOf(target.kind)} UCC ${envName(target.host)} #${target.id}`;
      const report = (t) => { try { report0(t); } catch {} gm.set(PROGRESS, { ts: now(), state: 'running', text: `${where}: ${t}` }); };
      try {
        const r = await pushToUccInner(target, locales, { report, ask, fromName });
        if (r) gm.set(PROGRESS, { ts: now(), state: r.failed.length ? 'partial' : 'done', text: `${where}: сохранено ${r.ok.length}${r.failed.length ? `, ошибок ${r.failed.length}` : ''}` });
        return r;
      } catch (error) {
        gm.set(PROGRESS, { ts: now(), state: 'error', text: `${where}: ${error?.message || error}` });
        throw error;
      }
    }
    async function pushToUccInner(target, locales, { report, ask, fromName }) {
      const api = uccApi(target.host);
      const base = `${apiOf(target.kind)}/${target.id}`;
      let tpl = await api.get(base);
      const codeOf = (l) => String(l.locale?.short_name || '').toLowerCase();
      const have = new Map((tpl.locales || []).map((l) => [codeOf(l), l]));
      const missing = locales.map((l) => l.code).filter((c) => !have.has(c));
      const catalog = missing.length ? await getLocaleCatalog(target.host) : {};
      const creatable = missing.filter((c) => catalog[c] != null);
      const unknown = missing.filter((c) => catalog[c] == null);
      const changed = locales.filter((l) => have.has(l.code) && (!sameHtml(have.get(l.code).html_body, l.html) || (l.subject && l.subject !== have.get(l.code).subject))).map((l) => l.code);
      const same = locales.filter((l) => have.has(l.code) && !changed.includes(l.code)).map((l) => l.code);
      const up = (list) => list.map((c) => c.toUpperCase()).join(', ') || '—';
      const isProd = envName(target.host) === 'PROD';
      const plan = `${isProd ? '⚠ PROD UCC\n' : ''}${target.kind === 'preset' ? 'Пресет' : 'Письмо'} ${envName(target.host)} «${tpl.name}»${fromName && fromName !== tpl.name ? `\n⚠ имя не совпадает с «${fromName}»` : ''}\n\n` +
        `• создать локали (${creatable.length}): ${up(creatable)}\n` +
        `• перезаписать изменённые (${changed.length}): ${up(changed)}\n` +
        (same.length ? `• без изменений (${same.length}): ${up(same)}\n` : '') +
        (unknown.length ? `• нет в каталоге UCC — пропущу (${unknown.length}): ${up(unknown)}\n` : '') +
        `\n«Set as Ready» не нажимаю. Залить?`;
      if (!ask(plan)) return null;
      // Резервная копия того, что перезапишется: «↶ Откатить последнюю заливку» в меню этого письма.
      if (changed.length) saveBackup(target, tpl, changed.map((c) => have.get(c)).map((rec) => ({ code: codeOf(rec), subject: rec.subject || '', html: rec.html_body || '' })), fromName);
      if (creatable.length) {
        report(`Создаю локали: ${up(creatable)}…`);
        await api.send('POST', `${base}/locales`, creatable.map((c) => ({ locale_id: catalog[c] })));
        tpl = await api.get(base);
      }
      const records = new Map((tpl.locales || []).map((l) => [codeOf(l), l]));
      const res = { ok: [], failed: [], skipped: unknown.slice(), warn: [], name: tpl.name };
      let n = 0;
      for (const l of locales) {
        const rec = records.get(l.code);
        if (!rec) { if (!res.skipped.includes(l.code)) res.skipped.push(l.code); continue; }
        n += 1;
        report(`Заливаю ${l.code.toUpperCase()}… ${n}/${locales.length - res.skipped.length}`);
        try {
          await api.send('PUT', `${base}/locales/${rec.id}`, { subject: l.subject || rec.subject || '', html_body: l.html });
          res.ok.push(l.code);
        } catch (error) { res.failed.push(`${l.code.toUpperCase()}: ${error.message}`); }
      }
      // Проверка: перечитать (без кеша). Пробелы UCC может переформатировать — это не ошибка.
      try {
        const after = await api.get(base);
        for (const rec of after.locales || []) {
          const src = locales.find((x) => x.code === codeOf(rec));
          if (src && res.ok.includes(src.code) && !sameHtml(rec.html_body, src.html)) res.warn.push(src.code.toUpperCase());
        }
      } catch {}
      // Открытые вкладки этого письма узнают, что код обновился (покажут «обновите страницу»).
      gm.set('retkit.ucc.updated', { ts: now(), host: target.host, kind: target.kind, id: String(target.id), from: fromName });
      return res;
    }
    // ─── Резервные копии перед перезаписью ───────────────────────────────────
    // По 3 последних на письмо, не больше 40 писем (старые удаляются). Хранятся в Tampermonkey.
    const BACKUP_PREFIX = 'retkit.ucc.backup.';
    const backupKey = (t) => `${BACKUP_PREFIX}${t.host}|${t.kind || 'email'}|${t.id}`;
    function saveBackup(target, tpl, locales, fromName) {
      try {
        const key = backupKey(target);
        const list = gm.get(key, []) || [];
        list.unshift({ ts: now(), name: tpl.name, from: fromName || '', locales });
        gm.set(key, list.slice(0, 3));
        const all = gm.keys().filter((k) => k.startsWith(BACKUP_PREFIX)).map((k) => [k, (gm.get(k, []) || [])[0]?.ts || 0]).sort((a, b) => b[1] - a[1]);
        for (const [k] of all.slice(40)) gm.del(k);
      } catch {}
    }
    function lastBackup() {
      const id = templateId();
      if (!id) return null;
      return (gm.get(backupKey({ host: location.host, kind: pageKind(), id }), []) || [])[0] || null;
    }
    async function rollback() {
      const b = lastBackup();
      if (!b) return;
      const target = { host: location.host, kind: pageKind(), id: templateId() };
      const when = new Date(b.ts).toLocaleString();
      const r = await pushToUcc(target, b.locales, {
        fromName: `копия от ${when}`,
        ask: (plan) => W.confirm?.(`↶ Откат к копии от ${when} (до заливки${b.from ? ` из «${b.from}»` : ''}).\n\n${plan}`),
      });
      if (!r) return;
      const key = backupKey(target);
      const list = gm.get(key, []) || [];
      // Сама откатная заливка сохранила свою копию первой — убираем её и использованную.
      gm.set(key, list.filter((x) => x.ts !== b.ts && !(x.from || '').startsWith('копия от ')));
      W.alert?.(`${pushSummary(r)}\n\nСтраница обновится, чтобы показать откат.`);
      try { W.location.reload(); } catch {}
    }
    try { W.__retkitUccBackup = { last: lastBackup, rollback }; } catch {}
    function pushSummary(r) {
      return `✓ Сохранено: ${r.ok.length}${r.failed.length ? `\n✕ Ошибки: ${r.failed.join('; ')}` : ''}${r.skipped.length ? `\nПропущено (нет в каталоге UCC): ${r.skipped.map((c) => c.toUpperCase()).join(', ')}` : ''}${r.warn.length ? `\n⚠ После сохранения код отличается: ${r.warn.join(', ')} — проверьте в UCC` : ''}`;
    }
    // Вкладка этого письма/пресета: код поменяли из другого места → плашка «обновите страницу».
    gm.on('retkit.ucc.updated', (u, remote) => {
      if (!remote || !u || u.host !== location.host || String(u.id) !== String(templateId()) || (u.kind || 'email') !== pageKind()) return;
      document.getElementById('retkit-ucc-updated')?.remove();
      const bar = el2('div', 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:100000;display:flex;gap:12px;align-items:center;padding:10px 14px;border-radius:10px;background:#14532d;color:#ecfdf5;font:600 13px/1.3 system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.35)');
      bar.id = 'retkit-ucc-updated';
      bar.append(el2('span', '', `Код обновлён${u.from ? ` из «${u.from}»` : ''}. Несохранённые правки на странице будут потеряны.`));
      const b = el2('button', 'padding:6px 12px;border-radius:7px;border:0;background:#fff;color:#14532d;font:700 12px system-ui,sans-serif;cursor:pointer', 'Обновить страницу');
      b.onclick = () => { try { W.location.reload(); } catch {} };
      const x = el2('button', 'background:none;border:0;color:#bbf7d0;cursor:pointer;font-size:15px', '×'); x.onclick = () => bar.remove();
      bar.append(b, x);
      document.body.appendChild(bar);
    });

    let guideNote = '';
    let guideSig = '';
    function renderGuide() {
      const job = myJob();
      let g = document.getElementById(GUIDE_ID);
      if (!job) { g?.remove(); guideSig = ''; return; }
      // Перерисовываем только когда что-то поменялось — иначе окно «мигает» под курсором.
      const sig = JSON.stringify([job.ts, job.done, activeLocale(), localeTabs().map((t) => t.code), guideNote]);
      if (g && g.isConnected !== false && sig === guideSig) return;
      guideSig = sig;
      if (!g) { g = el2('div', ''); g.id = GUIDE_ID; document.body.appendChild(g); }
      g.style.cssText = 'position:fixed;left:20px;bottom:64px;z-index:99998;width:400px;background:#0f1722;color:#e6edf7;border:2px solid #f59e0b;border-radius:12px;box-shadow:0 18px 40px rgba(0,0,0,.45);font:12px/1.5 sans-serif;padding:12px 14px';
      g.textContent = '';
      const targetCodes = localeTabs().map((t) => t.code);
      const todo = job.locales.filter((l) => targetCodes.length === 0 || targetCodes.includes(l.code));
      const missing = targetCodes.length ? job.locales.filter((l) => !targetCodes.includes(l.code)).map((l) => l.code) : [];
      const doneN = todo.filter((l) => job.done?.[l.code]).length;
      const act = activeLocale();
      const head = el2('div', 'display:flex;justify-content:space-between;align-items:center');
      head.append(el2('b', 'font-size:13px', `Перенос из ${job.from.label || envName(job.from.host)} · ${doneN}/${todo.length}`));
      const close = el2('button', 'background:none;border:0;color:#8a98ad;cursor:pointer;font:inherit', 'завершить ✕');
      close.onclick = () => { if (doneN === todo.length || W.confirm?.('Остановить перенос? Уже сохранённое останется.')) { dropJob(job); renderGuide(); } };
      head.append(close);
      g.append(head);
      g.append(el2('div', 'color:#94a3b8;margin:2px 0 8px', `«${job.from.name}» → это письмо${job.to.name && job.to.name !== job.from.name ? ' ⚠ имена разные' : ''}`));
      const chips = el2('div', 'display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px');
      for (const l of todo) {
        const c = el2('button', `padding:3px 8px;border-radius:6px;border:${l.code === act ? '2px solid #60a5fa' : '1px solid transparent'};background:${job.done?.[l.code] ? '#14532d' : '#1e293b'};color:#e6edf7;cursor:pointer;font:inherit`, `${job.done?.[l.code] ? '✓ ' : ''}${l.code.toUpperCase()}`);
        c.onclick = () => { localeTabs().find((t) => t.code === l.code)?.el.click(); guideNote = ''; setTimeout(renderGuide, 400); };
        chips.append(c);
      }
      g.append(chips);
      const inJob = todo.some((l) => l.code === act);
      const steps = el2('div', 'background:#152030;border-radius:9px;padding:8px 10px');
      if (!inJob) {
        steps.append(el2('div', 'color:#fbbf24', act ? `Открыта ${act.toUpperCase()} — её нет в источнике. Выберите локаль выше.` : 'Выберите локаль выше.'));
      } else {
        const done = job.done?.[act];
        steps.append(el2('div', 'font-weight:600;margin-bottom:6px', `Локаль ${act.toUpperCase()}`));
        const ins = el2('button', `width:100%;padding:9px;border-radius:8px;border:0;background:${done ? '#334155' : '#2563eb'};color:#fff;font:600 13px sans-serif;cursor:pointer`, done ? `↻ Вставить ${act.toUpperCase()} ещё раз` : `1. Вставить ${act.toUpperCase()} (${job.locales.some((l) => l.subject) ? 'код + Subject' : 'код'})`);
        ins.onclick = () => {
          try { const r = insertActive(job); if (!r) return; const hasSubj = job.locales.find((l) => l.code === r.code)?.subject; guideNote = r.subject || !hasSubj ? '' : 'Поле Subject не найдено — тему вставьте вручную.'; }
          catch (error) { guideNote = `✕ ${error.message}`; }
          renderGuide();
        };
        steps.append(ins);
        steps.append(el2('div', `margin:6px 0;color:${done ? '#86efac' : '#64748b'}`, '2. Проверьте превью и нажмите Save в UCC'));
        const next = todo.find((l) => !job.done?.[l.code] && l.code !== act);
        const nb = el2('button', 'width:100%;padding:8px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#e6edf7;font:inherit;cursor:pointer', next ? `3. Дальше: ${next.code.toUpperCase()} →` : (doneN === todo.length ? '✓ Все локали вставлены — завершить' : '3. Дальше →'));
        nb.onclick = () => {
          if (!next) { if (doneN === todo.length) { dropJob(job); renderGuide(); } return; }
          localeTabs().find((t) => t.code === next.code)?.el.click();
          guideNote = ''; setTimeout(renderGuide, 400);
        };
        steps.append(nb);
      }
      const allBtn = el2('button', 'width:100%;margin-bottom:8px;padding:10px;border-radius:9px;border:0;background:#16a34a;color:#fff;font:700 13px sans-serif;cursor:pointer', `⚡ Перенести всё сразу (${todo.length + missing.length} лок.)`);
      allBtn.title = 'Создаст недостающие локали и сохранит в каждую код и тему. «Set as Ready» не нажимает.';
      allBtn.onclick = async () => {
        allBtn.disabled = true;
        try {
          const r = await pushToUcc({ host: location.host, kind: pageKind(), id: templateId() }, job.locales, { report: (t) => { allBtn.textContent = t; }, fromName: job.from.name });
          if (!r) { allBtn.disabled = false; renderGuide(); return; }
          W.alert?.(`${pushSummary(r)}\n\nСтраница обновится, чтобы показать локали.`);
          if (!r.failed.length) dropJob(job);
          try { W.location.reload(); } catch {}
        } catch (error) { guideNote = `✕ ${error.message}`; allBtn.disabled = false; guideSig = ''; renderGuide(); }
      };
      g.append(allBtn);
      g.append(el2('div', 'color:#64748b;margin:2px 0 6px', 'или по одной локали:'));
      g.append(steps);
      if (guideNote) g.append(el2('div', `margin-top:6px;color:${guideNote.startsWith('✕') ? '#fecaca' : '#fbbf24'}`, guideNote));
      if (missing.length) g.append(el2('div', 'margin-top:8px;color:#fdba74', `Нет в этом письме: ${missing.map((c) => c.toUpperCase()).join(', ')} — их создаст «⚡ Перенести всё» (или добавьте «+» вручную).`));
    }
    gm.on(JOBS, () => renderGuide());

    function section(menu, title) { menu.append(el2('div', 'color:#7d8ba1;font-size:11px;text-transform:uppercase;margin:10px 0 4px', title)); }
    function itemButton(label, sub, onClick) {
      const b = el2('button', 'display:block;width:100%;text-align:left;background:#152030;border:1px solid #243246;color:#e6edf7;border-radius:9px;padding:8px 10px;margin-bottom:6px;cursor:pointer;font:inherit');
      b.append(el2('b', '', label));
      if (sub) b.append(el2('span', 'color:#8a98ad;margin-left:6px', sub));
      b.onclick = onClick;
      return b;
    }

    function openMenu() {
      document.getElementById(MENU_ID)?.remove();
      const menu = el2('div', 'position:fixed;left:20px;bottom:64px;z-index:99999;width:380px;max-height:70vh;overflow:auto;background:#0f1722;color:#e6edf7;border:1px solid #2a3647;border-radius:12px;box-shadow:0 18px 40px rgba(0,0,0,.45);font:12px/1.45 sans-serif;padding:12px 14px');
      menu.id = MENU_ID;
      const head = el2('div', 'display:flex;justify-content:space-between;align-items:center;font-weight:600;font-size:13px', `RetKit · UCC ${envName(location.host)}`);
      const x = el2('button', 'background:none;border:0;color:#8a98ad;font-size:16px;cursor:pointer', '×'); x.onclick = () => menu.remove(); head.append(x);
      menu.append(head);
      const out = el2('div', 'margin-top:8px;color:#cbd5e1;white-space:pre-wrap');

      section(menu, 'Это письмо');
      menu.append(itemButton('⬇ ZIP письма', 'все локали: HTML + Subject + параметры', async () => {
        out.textContent = 'Собираю ZIP…';
        try { const r = await exportZip(templateId()); out.textContent = `✓ ZIP: ${r.locales} локалей`; out.style.color = '#86efac'; }
        catch (error) { out.textContent = `✕ ${error.message}`; out.style.color = '#fecaca'; }
      }));
      menu.append(itemButton('🧪 Проверить плейсхолдеры', 'все локали: ошибки красным, письмо с тестовыми данными', () => { menu.remove(); openQA(); }));
      menu.append(itemButton(aiOnline() ? '🤖 AI на связи — окно связи' : '🤖 Подключить AI (Claude / Codex)', 'агент читает письма UCC и проверяет плейсхолдеры; ничего не меняет', () => { menu.remove(); if (aiOnline()) { try { AI.win.focus(); } catch {} } else openAiLink(); }));
      const to = envName(otherHost(location.host));
      const bk = lastBackup();
      if (bk) menu.append(itemButton('↶ Откатить последнюю заливку', `вернуть ${bk.locales.length} лок. как было ${new Date(bk.ts).toLocaleString()}${bk.from ? ` (до «${bk.from}»)` : ''}`, () => { menu.remove(); rollback(); }));
      menu.append(itemButton(`⇄ Перенести в UCC ${to}`, `в то же письмо в ${to}: код + Subject по локалям`, () => openTransfer()));

      section(menu, '→ MoEngage');
      const mo = moTabs();
      if (!mo.length) menu.append(el2('div', 'color:#8a98ad', 'Нет открытых писем MoEngage (откройте письмо на шаге контента).'));
      menu.append(itemButton('→ Перенести в MoEngage', mo.length ? `открыто: ${mo.map(moLabel).join(', ')}` : 'сначала откройте письмо в MoEngage', () => openMoTransfer(uccMoSource())));
      menu.append(out);
      document.body.appendChild(menu);
    }

    // ─── Проверка плейсхолдеров (src/ucc/placeholder-qa.js) ──────────────────
    // Только чтение: берём все локали письма/пресета, проверяем и показываем
    // «аналог» письма с тестовыми значениями. Свой словарь — в хранилище Tampermonkey.
    const QA_REGISTRY = 'retkit.qa.registry';
    const QA_CONTRACTS = 'retkit.qa.contracts'; // свои контракты писем (вкладка «Контракт»)
    const qaModule = () => (typeof RetKitPlaceholderQA !== 'undefined' && RetKitPlaceholderQA) || (typeof window !== 'undefined' && window.RetKitPlaceholderQA) || W.RetKitPlaceholderQA;
    /**
     * Письмо для проверки: все локали из API UCC; если это письмо открыто здесь —
     * открытая локаль берётся прямо из редактора, с несохранёнными правками (●).
     */
    async function mailForCheck(id = templateId(), kind = pageKind()) {
      const mail = await collect(id, kind);
      const locales = mail.locales.map((l) => ({ code: String(l.code).toLowerCase(), status: l.status, subject: l.subject, html: l.html }));
      if (String(id) === String(templateId()) && kind === pageKind()) {
        try {
          const code = activeLocale();
          const live = locales.find((l) => l.code === code);
          if (live) {
            const html = aceEditor().getValue();
            const subj = subjectInput();
            const subject = subj ? String(subj.value ?? '') : live.subject;
            if (html && (html !== live.html || subject !== live.subject)) Object.assign(live, { html, subject, unsaved: true });
          }
        } catch {}
      }
      return { mail, locales };
    }
    // ─── «✉ Отправить тест» с данными ────────────────────────────────────────
    // Кнопка Email Testing в UCC шлёт только сохранённый шаблон (POST /api/email/templates/<id>/test
    // { locales:[id записи локали], emails:[…] }), свой HTML ей не передать. Поэтому письмо с
    // подставленными значениями кладётся в отдельный служебный шаблон PROD — «песочницу» (её имя
    // начинается с retkit.test), и тест шлётся штатной функцией UCC из неё. Письмо человека не
    // меняется; его кнопка Email Testing по-прежнему шлёт голые плейсхолдеры. INT тесты на почту
    // не отправляет — песочница только в PROD. Футер — тестовыми значениями (UCC в тестах его не подставляет).
    const SEND_HOST = 'ucc.iqoption.com';
    const SANDBOX_KEY = 'retkit.ucc.sandbox.v2'; // { [brand_id]: id служебной копии в PROD }
    const SANDBOX_NAME = 'retkit.test-sandbox';
    const TEST_EMAILS_KEY = 'retkit.ucc.test.emails';
    const emailOk = (e) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(e);
    const isSandbox = (tpl) => String(tpl?.name || '').toLowerCase().startsWith(SANDBOX_NAME);
    /**
     * Служебная копия письма в PROD для отправки тестов (создаётся сама, одна на бренд):
     * это письмо → «Replicate» UCC (POST …/copy) с именем retkit.test-sandbox.
     * Человек про неё не думает: в окне только локали и почта.
     */
    async function ensureSandbox(api, mail, report) {
      const map = gm.get(SANDBOX_KEY, {}) || {};
      // Шаблон PROD, с которого берём бренд, отправителя и категорию: это письмо, если оно в PROD, иначе его тёзка в PROD.
      let src = null;
      if (mail.host === SEND_HOST) src = await api.get(`/api/email/templates/${mail.id}`);
      else {
        report('Ищу это письмо в PROD…');
        for (let p = 1; p <= 10 && !src; p += 1) {
          const list = asList(await api.get(`/api/email/templates?page=${p}&perpage=100&sort_order=descend&sort_by=updated_at`));
          const hit = list.find((t) => t.name === mail.name);
          if (hit) src = await api.get(`/api/email/templates/${hit.id}`);
          if (list.length < 100) break;
        }
        if (!src) throw new Error(`письма «${mail.name}» нет в PROD — отправка тестов идёт через PROD (INT на почту не шлёт). Перенесите письмо в PROD или откройте там похожее.`);
      }
      if (isSandbox(src)) return src; // открыта сама служебная копия
      const brand = String(src.brand_id ?? 'x');
      if (map[brand]) {
        try { const sb = await api.get(`/api/email/templates/${map[brand]}`); if (isSandbox(sb)) return { sb, src }; } catch {}
      }
      // Нет в памяти — может, уже создана раньше (другим браузером): ищем по имени.
      for (let p = 1; p <= 10; p += 1) {
        const list = asList(await api.get(`/api/email/templates?page=${p}&perpage=100&sort_order=descend&sort_by=updated_at`));
        const hit = list.find((t) => isSandbox(t) && String(t.brand_id ?? 'x') === brand);
        if (hit) { map[brand] = hit.id; gm.set(SANDBOX_KEY, map); return { sb: await api.get(`/api/email/templates/${hit.id}`), src }; }
        if (list.length < 100) break;
      }
      report('Создаю служебную копию для тестов (один раз)…');
      const created = await api.send('POST', `/api/email/templates/${src.id}/copy`, {
        name: SANDBOX_NAME, email_category_id: src.email_category_id, email_sender_id: src.email_sender_id,
        microservice_name: src.microservice_name, brand_id: src.brand_id, ...(src.company_id ? { company_id: src.company_id } : {}),
        locales: (src.locales || []).map((l) => ({ locale_id: l.locale_id })),
      });
      let id = created?.id ?? created?.data?.id ?? created?.template?.id;
      if (!id) {
        const list = asList(await api.get('/api/email/templates?page=1&perpage=100&sort_order=descend&sort_by=updated_at'));
        id = list.find((t) => isSandbox(t) && String(t.brand_id ?? 'x') === brand)?.id;
      }
      if (!id) throw new Error('UCC не вернул служебную копию — попробуйте ещё раз');
      map[brand] = id; gm.set(SANDBOX_KEY, map);
      return { sb: await api.get(`/api/email/templates/${id}`), src };
    }
    async function sendTestViaSandbox({ mail, locales, emails, report = () => {} }) {
      const api = uccApi(SEND_HOST);
      const got = await ensureSandbox(api, mail, report);
      let tpl = got.sb || got;
      const src = got.src || null;
      if (!isSandbox(tpl)) throw new Error('служебная копия не найдена');
      const base = `/api/email/templates/${tpl.id}`;
      // Отправитель как у письма (бренд тот же — копия на бренд).
      if (src && src.email_sender_id && src.email_sender_id !== tpl.email_sender_id) {
        await api.send('PUT', base, { name: tpl.name, company_id: tpl.company_id, email_sender_id: src.email_sender_id });
      }
      const codeOf = (l) => String(l.locale?.short_name || '').toLowerCase();
      let have = new Map((tpl.locales || []).map((l) => [codeOf(l), l]));
      const missing = locales.map((l) => l.code).filter((c) => !have.has(c));
      if (missing.length) {
        const catalog = await getLocaleCatalog(SEND_HOST);
        const add = missing.filter((c) => catalog[c] != null);
        if (add.length) {
          await api.send('POST', `${base}/locales`, add.map((c) => ({ locale_id: catalog[c] })));
          tpl = await api.get(base);
          have = new Map((tpl.locales || []).map((l) => [codeOf(l), l]));
        }
      }
      const ids = [];
      const skipped = [];
      for (const l of locales) {
        const rec = have.get(l.code);
        if (!rec) { skipped.push(l.code.toUpperCase()); continue; }
        report(`Готовлю ${l.code.toUpperCase()}…`);
        await api.send('PUT', `${base}/locales/${rec.id}`, { subject: l.subject, html_body: l.html });
        ids.push(rec.id);
      }
      if (!ids.length) throw new Error(`нет локалей для отправки${skipped.length ? ` (нет в каталоге UCC: ${skipped.join(', ')})` : ''}`);
      report('Отправляю…');
      await api.send('POST', `${base}/test`, { locales: ids, emails });
      return { sent: ids.length, skipped, sandbox: tpl.id };
    }
    const SEND_ID = 'retkit-send-test';
    function closeSendTest() { document.getElementById(SEND_ID)?.remove(); }
    function openSendTest(payload, mail) {
      closeSendTest();
      const C = { bg: '#0f1520', card: '#161e2c', line: '#263246', mute: '#8b97ab', text: '#e8eef8', blue: '#3b6cf6', green: '#16a34a' };
      const box = el2('div', `position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:2147483646;width:420px;max-height:85vh;overflow:auto;background:${C.bg};color:${C.text};border:1px solid ${C.line};border-radius:14px;box-shadow:0 30px 80px rgba(0,0,0,.6);font:13px/1.45 system-ui,-apple-system,sans-serif;padding:16px`);
      box.id = SEND_ID;
      const head = el2('div', 'display:flex;align-items:center;gap:8px');
      head.append(el2('b', 'flex:1;font-size:15px', '✉ Тест с данными'));
      const x = el2('button', `background:none;border:0;color:${C.mute};font-size:18px;cursor:pointer`, '×'); x.onclick = closeSendTest; head.append(x);
      box.append(head);
      box.append(el2('div', `color:${C.mute};font-size:12px;margin:2px 0 4px`, `${mail.name} · ${payload.mode === 'empty' ? 'пустые значения' : 'значения из вкладки «Значения»'}`));
      const label = (t) => el2('div', `color:${C.mute};font-size:12px;margin:12px 0 5px`, t);
      box.append(label('Локали'));
      const chosen = new Set([payload.current].filter((c) => payload.locales.some((l) => l.code === c)));
      if (!chosen.size && payload.locales[0]) chosen.add(payload.locales[0].code);
      const chips = el2('div', 'display:flex;flex-wrap:wrap;gap:5px');
      const paintChips = () => {
        chips.textContent = '';
        for (const l of payload.locales) {
          const on = chosen.has(l.code);
          const b = el2('button', `padding:4px 9px;border-radius:7px;border:1px solid ${on ? C.blue : C.line};background:${on ? '#1d4ed8' : C.card};color:${C.text};cursor:pointer;font:600 12px system-ui,sans-serif`, `${l.code.toUpperCase()}${l.errors ? ` ✕${l.errors}` : ''}`);
          b.onclick = () => { if (on) chosen.delete(l.code); else chosen.add(l.code); paintChips(); paintGo(); };
          chips.append(b);
        }
        const all = el2('button', `padding:4px 9px;border-radius:7px;border:1px dashed ${C.line};background:transparent;color:${C.mute};cursor:pointer;font:12px system-ui,sans-serif`, chosen.size === payload.locales.length ? 'снять все' : 'все');
        all.onclick = () => { if (chosen.size === payload.locales.length) chosen.clear(); else for (const l of payload.locales) chosen.add(l.code); paintChips(); paintGo(); };
        chips.append(all);
      };
      paintChips();
      box.append(chips);
      box.append(label('Отправить на (до 10 адресов через запятую)'));
      const to = el2('input', `width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid ${C.line};background:#0a0f18;color:${C.text};font:13px system-ui,sans-serif`);
      to.placeholder = 'name@company.com';
      to.value = String(gm.get(TEST_EMAILS_KEY, '') || '');
      box.append(to);
      const subj = el2('div', `margin-top:10px;padding:8px 10px;border-radius:8px;background:${C.card};font-size:12px;white-space:pre-wrap`);
      box.append(subj);
      if (payload.errors) box.append(el2('div', 'margin-top:8px;color:#fca5a5;font-size:12px', `⚠ Ошибок плейсхолдеров: ${payload.errors} — сломанное придёт пустым.`));
      const go = el2('button', 'display:block;width:100%;margin-top:12px;padding:10px;border-radius:10px;border:0;color:#fff;font:700 14px system-ui,sans-serif', '');
      const status = el2('div', 'margin-top:8px;font-size:12px;white-space:pre-line');
      box.append(go, status);
      box.append(el2('div', 'margin-top:8px;color:#64748b;font-size:11px', 'Это письмо в UCC не меняется: его Email Testing шлёт плейсхолдеры как раньше.'));
      const emails = () => String(to.value).split(',').map((e) => e.trim()).filter(Boolean);
      function paintGo() {
        const list = emails();
        const bad = list.filter((e) => !emailOk(e));
        const cur = payload.locales.find((l) => chosen.has(l.code));
        subj.textContent = cur ? `Subject ${cur.code.toUpperCase()}: ${cur.subject || '(пусто)'}` : 'Выберите локаль';
        const ready = chosen.size && list.length && list.length <= 10 && !bad.length;
        go.disabled = !ready;
        go.style.background = ready ? C.green : '#334155';
        go.style.cursor = ready ? 'pointer' : 'not-allowed';
        go.textContent = !chosen.size ? 'Выберите локали' : !list.length ? 'Укажите почту' : list.length > 10 ? 'Не больше 10 адресов' : bad.length ? `Неверный адрес: ${bad[0]}` : `Send · ${chosen.size} лок.`;
      }
      to.addEventListener('input', paintGo);
      go.onclick = async () => {
        if (go.disabled) return;
        const list = emails();
        const locs = payload.locales.filter((l) => chosen.has(l.code));
        gm.set(TEST_EMAILS_KEY, list.join(', '));
        go.disabled = true; go.style.background = '#334155';
        status.style.color = C.mute; status.textContent = '';
        try {
          const r = await sendTestViaSandbox({ mail, locales: locs, emails: list, report: (t) => { go.textContent = t; } });
          status.style.color = '#86efac';
          status.textContent = `✓ Test emails sent: ${r.sent} лок. → ${list.join(', ')}${r.skipped.length ? `\nПропущено: ${r.skipped.join(', ')}` : ''}`;
        } catch (error) {
          status.style.color = '#fca5a5';
          status.textContent = `✕ ${error?.message || error}`;
        }
        paintGo();
      };
      paintGo();
      document.body.appendChild(box);
      try { to.focus(); } catch {}
    }
    try { W.__retkitUccSendTest = { sendTestViaSandbox, openSendTest, ensureSandbox }; } catch {}

    // Инбокс-тест: окно из inbox-window.js, Mailgun — через вход человека (mailgun-driver.js).
    function openInbox({ title, current, mode, getLocales, modes }) {
      if (!W.RetKitInboxTest) { W.alert?.('RetKit: модуль инбокс-тестов не загрузился — переустановите RetKit UCC Export'); return; }
      W.RetKitInboxTest.open({
        title, current, mode, getLocales, loginOnly: true,
        modes: modes || [
          { id: 'filled', label: 'Тестовые данные', hint: 'Плейсхолдеры заполнены тестовыми значениями — как увидит пользователь' },
          { id: 'empty', label: 'Пустые', hint: 'Плейсхолдеры пустые — не развалится ли письмо без данных' },
          { id: 'raw', label: 'Как в коде', hint: 'Без подстановки — видны {{плейсхолдеры}}' },
        ],
      });
    }
    try { W.__retkitOpenInbox = openInbox; } catch {}

    async function openQA() {
      const QA = qaModule();
      if (!QA) { W.alert?.('RetKit: модуль проверки не загрузился — переустановите RetKit UCC Export'); return; }
      let mail;
      let locales;
      try { ({ mail, locales } = await mailForCheck()); } catch (error) { W.alert?.(`RetKit: не прочитал письмо — ${error.message}`); return; }
      QA.openInspector({
        title: `${mail.name}${pageKind() === 'preset' ? ' (пресет)' : ''}`,
        template: mail.name, // по имени шаблона берётся контракт письма (какие переменные передаёт сервис)
        env: `UCC ${envName(location.host)}`,
        locales,
        registry: gm.get(QA_REGISTRY, {}) || {},
        onSaveRegistry: (added) => gm.set(QA_REGISTRY, { ...(gm.get(QA_REGISTRY, {}) || {}), ...added }),
        contracts: gm.get(QA_CONTRACTS, {}) || {},
        onSaveContracts: (changed) => gm.set(QA_CONTRACTS, { ...(gm.get(QA_CONTRACTS, {}) || {}), ...changed }),
        onSendTest: (payload) => openSendTest(payload, mail),
        onInboxTest: (p) => openInbox({ title: mail.name, current: p.current, mode: p.mode, getLocales: async (mode) => p.getLocales(mode) }),
        onClose: closeSendTest, // закрыли проверку — закрывается и окно отправки
        onExport: (report) => {
          const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
          Object.assign(document.createElement('a'), { href: url, download: `qa-${safe(mail.name, 'mail')}.json` }).click();
          setTimeout(() => URL.revokeObjectURL(url), 3000);
        },
      });
    }

    // ─── Связь с агентом (Claude / Codex) через студию ───────────────────────
    // Как в MoEngage: окно связи — страница студии (relay.html) с той же меткой
    // браузера, что и ссылка агента (MCP). Агент шлёт команды студии, окно связи
    // передаёт их сюда postMessage. Здесь только чтение: письма UCC агент читает
    // и проверяет, но ничего не меняет и не сохраняет.
    const STUDIO_DEFAULT = 'https://retention-tool-kit-127e48dd48c6.herokuapp.com';
    const AI = { win: null, origin: '', timer: null, last: 0 };
    const studioBase = () => String(gm.get('retkit.studio.url', '') || STUDIO_DEFAULT).replace(/\/+$/, '');
    const aiOnline = () => Boolean(AI.win && !AI.win.closed && Date.now() - AI.last < 20000) || Boolean(directState.ucc?.online);
    function aiStatus() {
      return { page: 'ucc', env: envName(location.host), host: location.host, url: location.href, templateId: templateId(), kind: pageKind(), locale: activeLocale() || '', version: VERSION };
    }
    function aiPost(msg) { try { AI.win?.postMessage({ source: 'retkit', from: 'ucc', ...msg }, AI.origin); } catch {} }
    function openAiLink() {
      const url = `${studioBase()}/relay.html?from=ucc`;
      AI.origin = new URL(url).origin;
      AI.win = W.open(url, 'retkit-agent-relay-ucc', 'width=440,height=520');
      if (!AI.win) { W.alert?.('Браузер не дал открыть окно связи — разрешите всплывающие окна для UCC'); return; }
      clearInterval(AI.timer);
      const beat = () => { if (AI.win?.closed) { clearInterval(AI.timer); return; } aiPost({ type: 'hello' }); aiPost({ type: 'status', status: aiStatus() }); };
      beat();
      AI.timer = setInterval(beat, 3000);
    }
    const textCap = (html, max) => (html.length > max ? { html: html.slice(0, max), truncated: html.length } : { html });
    // ─── Создание писем пакетом (агент → одно окно подтверждения у человека) ───
    /** Окно подтверждения. answer(true|false) — решение человека; возвращает «убрать окно». */
    function showCreatePlan(sum, answer) {
        document.getElementById('retkit-ucc-create')?.remove();
        const prod = sum.env === 'PROD';
        const box = el2('div', 'position:fixed;inset:0;z-index:2147483600;background:rgba(2,6,23,.55);display:flex;align-items:center;justify-content:center;font:13px/1.45 system-ui,sans-serif');
        box.id = 'retkit-ucc-create';
        const card = el2('div', `width:min(640px,94vw);max-height:86vh;overflow:auto;background:#0f1722;color:#e6edf7;border-radius:14px;padding:16px 18px;box-shadow:0 20px 60px rgba(0,0,0,.5);border:2px solid ${prod ? '#dc2626' : '#2563eb'}`);
        card.append(el2('div', `font:700 15px system-ui,sans-serif;margin-bottom:6px;color:${prod ? '#fca5a5' : '#e6edf7'}`, `${prod ? '⚠ БОЕВОЙ UCC (PROD) · ' : ''}RetKit: создать письма в UCC ${sum.env} — ${sum.items.length}`));
        const said = [sum.labels?.brand, sum.labels?.company || 'без компании', sum.labels?.category || 'без категории'].filter(Boolean).join(' · ');
        card.append(el2('div', 'color:#94a3b8;margin-bottom:8px', said));
        for (const it of sum.items) {
          const row = el2('div', 'padding:6px 8px;margin:4px 0;border-radius:8px;background:#111c2b;border:1px solid #1f2a3a');
          row.append(el2('b', '', it.name));
          row.append(el2('span', `margin-left:8px;color:${/обновить/.test(it.action) ? '#fbbf24' : '#86efac'}`, it.action));
          if (it.microservice) row.append(el2('span', 'margin-left:8px;color:#93c5fd', it.microservice));
          if (it.status === 'Ready') row.append(el2('b', 'margin-left:8px;color:#fca5a5', 'сейчас Ready — код и темы будут перезаписаны'));
          row.append(el2('div', 'color:#94a3b8;font-size:12px', `локали: ${it.locales.map((c) => c.toUpperCase()).join(', ')}${it.unknown.length ? ` · нет в UCC, пропущу: ${it.unknown.map((c) => c.toUpperCase()).join(', ')}` : ''}`));
          card.append(row);
        }
        card.append(el2('div', 'color:#94a3b8;margin-top:8px', '«Set as Ready» не нажимается. Письмо с тем же именем не дублируется — обновляются его локали (копия старых — в «↶ Откатить»).'));
        const bar = el2('div', 'display:flex;gap:8px;justify-content:flex-end;margin-top:12px');
        const no = el2('button', 'padding:8px 14px;border-radius:8px;border:1px solid #334155;background:transparent;color:#e6edf7;cursor:pointer', 'Отмена');
        const yes = el2('button', `padding:8px 14px;border-radius:8px;border:0;background:${prod ? '#dc2626' : '#2563eb'};color:#fff;font-weight:700;cursor:pointer`, `Создать в ${sum.env}`);
        bar.append(no, yes); card.append(bar); box.append(card); document.body.append(box);
        no.onclick = () => answer(false);
        yes.onclick = () => answer(true);
        yes.focus?.();
        return () => box.remove();
    }
    function showCreateWait(text) {
      document.getElementById('retkit-ucc-wait')?.remove();
      const box = el2('div', 'position:fixed;left:50%;top:18px;transform:translateX(-50%);z-index:2147483600;padding:12px 18px;border-radius:10px;background:#0f1722;color:#e6edf7;border:2px solid #2563eb;box-shadow:0 12px 40px rgba(0,0,0,.45);font:600 13px/1.45 system-ui,sans-serif', text);
      box.id = 'retkit-ucc-wait';
      document.body.append(box);
      return () => box.remove();
    }
    const CREATE_BUS = IS_UCC && typeof RetKitConfirmBus !== 'undefined' ? RetKitConfirmBus.make({ gm, tab: TAB, show: showCreatePlan, wait: showCreateWait }) : null;
    try { W.addEventListener('pagehide', () => CREATE_BUS?.leave()); } catch {}
    const confirmCreatePlan = (sum) => (CREATE_BUS ? CREATE_BUS.ask(sum) : Promise.resolve(false));
    /** Адреса справочников, которые эта страница UCC уже загружала сама (фильтры Brand, Company, Microservice…). Только чтение. */
    function pageApiUrls(host) {
      if (host !== location.host) return [];
      try {
        return W.performance.getEntriesByType('resource').map((e) => new URL(e.name))
          .filter((u) => u.host === host && u.pathname.startsWith('/api/') && !/\/\d+(\/|$)|\/(copy|test|logout|delete)\b/.test(u.pathname))
          .map((u) => u.pathname + u.search);
      } catch { return []; }
    }
    const UCC_CREATE = typeof RetKitUccCreate !== 'undefined' ? RetKitUccCreate.make({
      uccApi, getLocaleCatalog, pushInner: pushToUccInner, asList, uccUrl, envName, confirmPlan: confirmCreatePlan, pageApiUrls,
    }) : null;
    const AI_TOOLS = {
      async status() { return aiStatus(); },
      async options(args = {}) {
        if (!UCC_CREATE) throw new Error('модуль создания писем не загрузился — переустановите RetKit UCC Export');
        return UCC_CREATE.options(args);
      },
      async create_templates(args = {}) {
        if (!UCC_CREATE) throw new Error('модуль создания писем не загрузился — переустановите RetKit UCC Export');
        if (args.dryRun || !CREATE_BUS) return UCC_CREATE.create(args);
        // Человек видит в UCC, что команда дошла: готовлю → окно «Создать» → создаю.
        const n = Array.isArray(args.items) ? args.items.length : 0;
        let stop = CREATE_BUS.preparing(`RetKit: готовлю письма к созданию (${n}). Сейчас появится окно «Создать»…`);
        try {
          return await UCC_CREATE.create(args, async (sum) => {
            stop();
            const yes = await confirmCreatePlan(sum);
            if (yes) stop = CREATE_BUS.preparing(`RetKit: создаю письма (${n}). Не закрывайте вкладки UCC…`);
            return yes;
          });
        } finally { stop(); }
      },
      async read_email({ id, kind, locale, html = true, maxChars = 120000 } = {}) {
        const { mail, locales } = await mailForCheck(id || templateId(), kind || pageKind());
        const want = locale ? String(locale).toLowerCase() : '';
        return {
          id: mail.id, kind: mail.kind, name: mail.name, env: envName(mail.host), url: uccUrl(mail.host, mail.kind, mail.id),
          status: mail.status, updatedAt: mail.updatedAt, microservice: mail.microservice, sender: mail.sender,
          locales: locales.filter((l) => !want || l.code === want).map((l) => ({
            code: l.code, status: l.status, subject: l.subject, unsaved: Boolean(l.unsaved), bytes: l.html.length,
            ...(html ? textCap(l.html, Math.max(1000, Number(maxChars) || 120000)) : {}),
          })),
        };
      },
      async check_placeholders({ id, kind } = {}) {
        const QA = qaModule();
        if (!QA) throw new Error('модуль проверки не загрузился — переустановите RetKit UCC Export');
        const { mail, locales } = await mailForCheck(id || templateId(), kind || pageKind());
        const report = QA.check({ title: mail.name, template: mail.name, env: `UCC ${envName(mail.host)}`, locales, registry: gm.get(QA_REGISTRY, {}) || {}, contracts: gm.get(QA_CONTRACTS, {}) || {} });
        return { id: mail.id, url: uccUrl(mail.host, mail.kind, mail.id), ...report };
      },
      async preview_text({ id, kind, locale, values, mode, sections } = {}) {
        const QA = qaModule();
        if (!QA) throw new Error('модуль проверки не загрузился');
        const { mail, locales } = await mailForCheck(id || templateId(), kind || pageKind());
        const l = locales.find((x) => x.code === String(locale || 'en').toLowerCase());
        if (!l) throw new Error(`нет локали ${locale}; есть: ${locales.map((x) => x.code).join(', ')}`);
        const registry = { ...QA.DEFAULT_REGISTRY, ...(gm.get(QA_REGISTRY, {}) || {}) };
        const contract = QA.contractFor(mail.name, { ...QA.CONTRACTS, ...(gm.get(QA_CONTRACTS, {}) || {}) });
        const opts = { registry, contract, values: values || {}, mode: mode === 'empty' ? 'empty' : 'filled', sections: sections || {} };
        return {
          id: mail.id, locale: l.code, mode: opts.mode, unsaved: Boolean(l.unsaved),
          subject: QA.previewText(l.subject, opts), text: QA.previewText(l.html, opts),
          note: '⟦…⟧ — ошибка плейсхолдера или значение, которого у пользователя не будет',
        };
      },
      async open_check({ id } = {}) {
        if (id && String(id) !== String(templateId())) throw new Error(`Окно проверки открывается на открытом письме. Сейчас открыто ${templateId() || 'не письмо'}; попросите человека открыть ${uccUrl(location.host, pageKind(), id)}`);
        await openQA();
        return { opened: true, id: templateId() };
      },
      async list_templates({ query = '', kind = 'email', pages = 5 } = {}) {
        const q = String(query).toLowerCase();
        const found = [];
        for (let p = 1; p <= Math.min(10, Number(pages) || 5); p += 1) {
          const list = asList(await getJsonAt(location.host, `${apiOf(kind)}?page=${p}&perpage=100&sort_order=descend&sort_by=updated_at`));
          for (const t of list) if (!q || String(t.name || '').toLowerCase().includes(q) || String(t.id) === q) found.push({ id: t.id, name: t.name, status: t.status_id, updatedAt: t.updated_at, url: uccUrl(location.host, kind, t.id) });
          if (list.length < 100) break;
        }
        return { env: envName(location.host), kind, query, items: found.slice(0, 100), total: found.length };
      },
    };
    try {
      W.addEventListener('message', async (event) => {
        if (!AI.origin || event.origin !== AI.origin || event.source !== AI.win) return;
        const msg = event.data;
        if (!msg || msg.source !== 'retkit-relay') return;
        AI.last = Date.now();
        if (msg.type !== 'command') return;
        const tool = String(msg.tool || '').replace(/^ucc_/, '');
        try {
          if (!Object.prototype.hasOwnProperty.call(AI_TOOLS, tool)) throw new Error(`неизвестная команда ${msg.tool}`);
          const result = await AI_TOOLS[tool](msg.args || {});
          aiPost({ type: 'result', id: msg.id, ok: true, result });
        } catch (error) {
          aiPost({ type: 'result', id: msg.id, ok: false, error: error?.message || String(error) });
        }
      });
    } catch {}
    if (IS_UCC) startDirect('ucc', async (tool, args) => {
      const name = String(tool || '').replace(/^ucc_/, '');
      if (!Object.prototype.hasOwnProperty.call(AI_TOOLS, name)) throw new Error(`неизвестная команда ${tool}`);
      return AI_TOOLS[name](args || {});
    }, async () => aiStatus());

    /** Короткая строка хода переноса для кнопки: ⏳ идёт / ✓ готово (2 мин) / ⚠ ошибки (2 мин). */
    function progressLine() {
      const pg = gm.get(PROGRESS, null);
      if (!pg) return '';
      const age = now() - (pg.ts || 0);
      if (pg.state === 'running' && age < 15 * 60000) return `⏳ ${pg.text}`;
      if (age < 2 * 60000) return `${pg.state === 'done' ? '✓' : '⚠'} ${pg.text}`;
      return '';
    }
    function syncPill() {
      const id = templateId();
      let pill = document.getElementById(PILL_ID);
      if (!id) { pill?.remove(); document.getElementById(MENU_ID)?.remove(); return; }
      if (!pill) {
        pill = el2('button', 'position:fixed;left:20px;bottom:20px;z-index:99999;padding:10px 16px;border-radius:999px;border:0;font:600 13px/1 sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.25);display:flex;align-items:center;gap:7px;cursor:pointer;max-width:360px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis');
        pill.id = PILL_ID; pill.type = 'button';
        pill.onclick = () => (document.getElementById(MENU_ID) ? document.getElementById(MENU_ID).remove() : openMenu());
        document.body.appendChild(pill);
      }
      const links = moTabs().length;
      const job = myJob();
      pill.style.background = job ? '#b45309' : links ? '#15803d' : '#3b5bfd';
      pill.style.color = '#fff';
      pill.textContent = '';
      const d = el2('span', `width:8px;height:8px;border-radius:50%;flex:0 0 8px;background:${links ? '#4ade80' : '#cbd5e1'}`);
      const pg = progressLine();
      pill.append(d, document.createTextNode(pg ? `RetKit ▾ · ${pg}` : job ? `RetKit ▾ · перенос из ${job.from.label || envName(job.from.host)}` : `RetKit ▾${links ? ` · MoEngage: ${links}` : ''}`));
      if (pg && /^⏳/.test(pg)) pill.style.background = '#1d4ed8';
      renderGuide();
      pill.title = 'RetKit: ZIP письма, перенос в MoEngage, перенос в другое письмо UCC';
    }
    // Клик мимо окна (и мимо кнопки) — окно закрывается.
    try {
      document.addEventListener('mousedown', (e) => {
        const menu = document.getElementById(MENU_ID);
        if (!menu) return;
        const pill = document.getElementById(PILL_ID);
        const t = e.target;
        if (menu.contains?.(t) || pill?.contains?.(t)) return;
        menu.remove();
      }, true);
    } catch {}
    if (IS_STUDIO) {
      // Студия: кнопка «→ UCC» во вкладке «Код», когда студия отдаёт локали письма.
      const studioApi = () => W.RetKitStudioExport;
      function studioSource() {
        const info = studioApi()?.info?.() || {};
        return {
          title: 'Перенос из студии → UCC',
          fromLabel: `Откуда · студия RetKit (${info.mode === 'constructor' ? 'Конструктор' : 'Код'})`,
          fromText: `${info.name || 'письмо'} · ${(info.locales || []).length} лок.: ${(info.locales || []).map((c) => c.toUpperCase()).join(', ')}`,
          name: info.name || '', microservice: '',
          toHost: 'ucc.int.iqoption.com', anyEnv: true,
          collect: async () => {
            const r = await studioApi().allLocales();
            return { id: 'studio', name: r.name || info.name || '', microservice: '', locales: r.locales.map((l) => ({ code: String(l.code).toLowerCase(), subject: l.subject || '', html: l.html })) };
          },
          from: (src) => ({ host: 'studio', label: 'студии', id: 'studio', name: src.name, microservice: '' }),
        };
      }
      // Студия сама рисует кнопку «Перенести в UCC» (нижняя панель «Кода») и зовёт этот мост.
      try {
        W.__retkitUccBridge = {
          version: VERSION,
          openFromStudio: () => openTransfer(studioSource()),
          openMoFromStudio: () => {
            const src = studioSource();
            openMoTransfer({
              label: 'студии',
              text: src.fromText,
              collect: async () => {
                const m = await src.collect();
                return { ...m, id: m.name || 'studio', host: location.host, microservice: '', sender: '', category: '' };
              },
            });
          },
        };
      } catch {}
      function syncStudio() {
        let b = document.getElementById(PILL_ID);
        const api = studioApi();
        // Своя кнопка студии есть — плавающая не нужна.
        if (!api || document.getElementById('toUccBtn')) { b?.remove(); return; }
        const info = api.info?.() || { locales: [] };
        const n = (info.locales || []).length;
        if (!b) {
          b = el2('button', 'position:fixed;left:20px;bottom:20px;z-index:99999;padding:10px 16px;border-radius:999px;border:0;background:#3b5bfd;color:#fff;font:600 13px/1 sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer');
          b.id = PILL_ID; b.type = 'button';
          b.title = 'RetKit: перенести локали этого письма в письмо UCC (INT или PROD)';
          b.onclick = () => {
            if (document.getElementById(MENU_ID)) { document.getElementById(MENU_ID).remove(); return; }
            if (!(studioApi()?.info?.()?.locales || []).length) { W.alert?.('RetKit → UCC: откройте письмо с локалями (из базы или HTML + папка локалей) — тогда его можно перенести в UCC.'); return; }
            openTransfer(studioSource());
          };
          document.body.appendChild(b);
        }
        const pg = progressLine();
        b.textContent = pg || (n ? `→ UCC · ${n} лок.` : '→ UCC');
        b.style.opacity = n ? '1' : '.6';
      }
      syncStudio();
      setInterval(syncStudio, 2000);
      return;
    }
    syncPill();
    setInterval(syncPill, 2000);
  }

  function moengageLink() {
    const listeners = { presence: new Set(), push: new Set() };
    const pending = new Map();
    gm.on(KEY.reply, (r) => { const p = pending.get(r?.requestId); if (p) { pending.delete(r.requestId); r.error ? p.reject(new Error(r.error)) : p.resolve(r.transfer); } });
    function tabs() {
      const list = [];
      for (const k of gm.keys()) {
        if (!String(k).startsWith(PRESENCE_PREFIX)) continue;
        const p = gm.get(k, null);
        const ageMs = p ? now() - (p.ts || 0) : Infinity;
        if (ageMs > STALE_MS) { gm.del(k); continue; } // вкладку закрыли без pagehide
        if (ageMs < ALIVE_MS && p.id) list.push({ id: p.id, kind: p.kind || 'email', name: p.name || '', microservice: p.microservice || '', locales: p.locales || 0, host: p.host || '', tab: p.tab, ageMs, url: uccUrl(p.host, p.kind || 'email', p.id) });
      }
      // одно письмо в двух вкладках — одна строка
      const seen = new Set();
      return list.filter((x) => (seen.has(`${x.host}#${x.kind}#${x.id}`) ? false : seen.add(`${x.host}#${x.kind}#${x.id}`))).sort((a, b) => a.name.localeCompare(b.name));
    }
    let lastSig = '';
    setInterval(() => {
      const list = tabs();
      const sig = JSON.stringify(list.map((x) => [x.host, x.id, x.name]));
      if (sig === lastSig) return;
      lastSig = sig;
      for (const fn of listeners.presence) { try { fn(list); } catch {} }
    }, 2000);
    gm.on(KEY.push, (req, remote) => { if (remote && req?.transfer && (!req.targetTab || req.targetTab === TAB)) for (const fn of listeners.push) { try { fn(req); } catch {} } });
    // Присутствие этой вкладки MoEngage — для индикатора в UCC.
    function moTitle() {
      const pick = (sel) => { try { return String(document.querySelector(sel)?.value || document.querySelector(sel)?.textContent || '').trim(); } catch { return ''; } };
      return pick('input[name*="campaign" i][name*="name" i]') || pick('[data-testid*="campaign-name" i]') || String(document.title || '').replace(/\s*[|·-]\s*MoEngage.*$/i, '').trim();
    }
    let moLocales = []; let moLocalesAt = 0;
    function moBeat() {
      // RetKit открыт (полноэкранный редактор письма) или видны вкладки локалей MoEngage.
      let locale = '';
      const a = W.__RetKitMoEngageBridgeApi;
      try { locale = a?.getNativeTabLocale?.() || ''; } catch {}
      let single = false; try { single = Boolean(a?.hasNativeEditor?.()); } catch {}
      const editor = (Boolean(document.getElementById('retkit-mo-workspace')) || Boolean(locale) || single) && !/settings/i.test(String(location.href || ''));
      if (editor && a?.listLocales && now() - moLocalesAt > 15000) {
        moLocalesAt = now();
        Promise.resolve(a.listLocales()).then((l) => { moLocales = Array.isArray(l) ? l.map(String) : []; }).catch(() => {});
      }
      const campaign = (String(location.href || '').match(/[0-9a-f]{24}/i) || [''])[0];
      gm.set(MO_PREFIX + TAB, { ts: now(), tab: TAB, title: moTitle(), campaign, locales: moLocales, path: location.pathname + location.hash, editor });
    }
    moBeat();
    setInterval(moBeat, 2000);
    try { document.addEventListener('visibilitychange', moBeat); } catch {}
    try { W.addEventListener('pagehide', () => gm.del(MO_PREFIX + TAB)); } catch {}
    W.__RetKitUccLink = {
      version: VERSION,
      /** Письма, открытые сейчас во вкладках UCC: [{ id, name, microservice, locales, host }]. */
      tabs,
      /** Совместимость: первое открытое письмо. */
      presence() {
        const list = tabs();
        const p = list[0];
        return { online: list.length > 0, count: list.length, id: p?.id || null, name: p?.name || '', microservice: p?.microservice || '', locales: p?.locales || 0, host: p?.host || '' };
      },
      /** Ссылка UCC → { host, kind, id } или null. */
      parseUrl: parseUccUrl,
      /**
       * Забрать письмо/пресет UCC по ссылке напрямую (вкладка UCC не нужна, нужен вход в UCC в этом браузере).
       * Каждый раз свежее — без кеша.
       */
      async pullUrl(url) {
        const ref = parseUccUrl(url);
        if (!ref) throw new Error('Нужна ссылка вида https://ucc.int.iqoption.com/email-templates/4097/edit (или …/presets/121/edit)');
        return transferFor(await collect(ref.id, ref.kind, ref.host));
      },
      /** Забрать задание переноса: сначала напрямую из UCC (свежее), не вышло — через открытую вкладку UCC. */
      async pull({ id, host, kind = 'email', timeoutMs = 20000 } = {}) {
        if (id && host) {
          try { return transferFor(await collect(id, kind, host)); } catch (error) { if (/нет входа|не JSON/.test(error?.message || '')) throw error; }
        }
        return this.pullViaTab({ id, host, timeoutMs });
      },
      /** Через открытую вкладку UCC (старый путь). */
      pullViaTab({ id, host, timeoutMs = 20000 } = {}) {
        const requestId = `pull-${now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => { pending.delete(requestId); reject(new Error('UCC не ответил: откройте письмо в UCC (вкладка должна быть открыта)')); }, timeoutMs);
          pending.set(requestId, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
          if (!gm.set(KEY.pull, { requestId, ts: now(), id: id || null, host: host || null })) { clearTimeout(timer); pending.delete(requestId); reject(new Error('Хранилище Tampermonkey недоступно')); }
        });
      },
      onPresence(fn) { listeners.presence.add(fn); return () => listeners.presence.delete(fn); },
      onPush(fn) { listeners.push.add(fn); return () => listeners.push.delete(fn); },
      /** Ход переноса, начатого из UCC, — кнопка UCC показывает его. */
      reportStatus(requestId, patch) { gm.set(KEY.status, { ...patch, requestId, ts: now() }); },
    };
    try { W.dispatchEvent(new W.CustomEvent('retkit:ucc-link-ready')); } catch {}
  }

  // ─── Конвейер: команды из почтового ящика RetKit bridge (127.0.0.1:43118) ──
  // claude → ucc { type:'open', uccId }: открыть письмо (переход по адресу), затем
  //   ucc → mo     { type:'transfer', uccId, host, transfer }  — код для заливки,
  //   ucc → claude { type:'summary', uccId, ... }               — короткая сводка без HTML.
  // В UCC — только GET. Если bridge не запущен, цикл тихо ждёт.
  const MAILBOX = 'http://127.0.0.1:43118/mailbox';
  const PENDING_KEY = 'retkit.ucc.mailbox.pending';
  async function mbPost(to, body) {
    const res = await (W.fetch || fetch)(`${MAILBOX}/post`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from: 'ucc', to, ...body }) });
    if (!res.ok) throw new Error(`mailbox HTTP ${res.status}`);
    return res.json();
  }
  function summaryOf(t) {
    return {
      uccId: t.id, host: t.host, name: t.name, microservice: t.microservice, sender: t.sender, senderEmail: t.senderEmail, senderName: t.senderName,
      locales: t.locales.map((l) => ({ ucc: l.ucc, mo: l.mo, subject: l.subject, bytes: l.html.length })),
      skipped: t.skipped, empty: t.empty, placeholders: Object.keys(t.placeholders || {}), footerLeftovers: t.footerLeftovers,
    };
  }
  async function exportFor(cmd) {
    try {
      const mail = await collect(cmd.uccId);
      const transfer = transferFor(mail);
      await mbPost('mo', { type: 'transfer', uccId: String(transfer.id), host: transfer.host, transfer });
      await mbPost('claude', { type: 'summary', cmd: cmd.id, ...summaryOf(transfer) });
    } catch (error) {
      try { await mbPost('claude', { type: 'error', cmd: cmd.id, uccId: cmd.uccId, error: error?.message || String(error) }); } catch {}
    }
  }
  function uccMailbox() {
    let after = 0;
    let started = false;
    async function handle(cmd) {
      if (cmd.type !== 'open' || !cmd.uccId) return;
      // Без перехода: письмо читается через API UCC по номеру с любой страницы UCC.
      // (Перезагрузка страницы запускает вход UCC, который ломает адрес.)
      await exportFor(cmd);
    }
    const AFTER_KEY = 'retkit.ucc.mailbox.after';
    const saveAfter = (v) => { try { sessionStorage.setItem(AFTER_KEY, String(v)); } catch {} };
    async function loop() {
      // Номер последней обработанной команды переживает переход на другое письмо:
      // команды, пришедшие во время перезагрузки, не теряются.
      try { after = Number(sessionStorage.getItem(AFTER_KEY) || 0); started = after > 0; } catch {}
      let fails = 0;
      for (;;) {
        try {
          const url = `${MAILBOX}/poll?to=ucc&after=${after}&wait=${started ? 25000 : 0}`;
          const res = await (W.fetch || fetch)(url);
          const data = await res.json();
          if (!started || (data.lastId || 0) < after) { after = data.lastId || 0; saveAfter(after); started = true; continue; } // новая вкладка или перезапуск bridge — старые команды не выполняем
          for (const m of data.messages || []) {
            after = Math.max(after, m.id); saveAfter(after);
            if (m.from !== 'claude') continue;
            if (m.type === 'status') { await mbPost('claude', { type: 'status', cmd: m.id, url: location.href, templateId: templateId(), version: VERSION }).catch(() => {}); continue; }
            await handle(m);
          }
          fails = 0;
        } catch {
          // Мост RetKit не запущен — стучимся всё реже (5 с → 1 мин), чтобы не засорять консоль.
          fails += 1;
          await new Promise((r) => setTimeout(r, Math.min(60000, 5000 * 2 ** Math.min(fails - 1, 4))));
        }
      }
    }
    // Команда пришла до перехода на нужное письмо — выполнить после загрузки (и доложить, если не вышло).
    try {
      const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null');
      if (pending) {
        sessionStorage.removeItem(PENDING_KEY);
        const started = Date.now();
        const wait = () => {
          if (String(templateId()) === String(pending.uccId)) { exportFor(pending); return; }
          if (Date.now() - started > 30000) { mbPost('claude', { type: 'error', cmd: pending.id, uccId: pending.uccId, error: `UCC не открыл письмо ${pending.uccId}: сейчас ${location.href}` }).catch(() => {}); return; }
          setTimeout(wait, 500);
        };
        setTimeout(wait, 1000);
      }
    } catch {}
    mbPost('claude', { type: 'ready', url: location.href, templateId: templateId(), version: VERSION }).catch(() => {});
    loop();
  }

  // ─── «Вышла новая версия» ─────────────────────────────────────────────────
  // Tampermonkey сам обновляет скрипты раз в сутки. Чтобы после пуша в main не ждать:
  // раз в 30 мин сверяем версии на GitHub с установленными и показываем плашку
  // «Обновить» — один клик открывает установку Tampermonkey (там «Обновить»).
  const RAW = 'https://raw.githubusercontent.com/Brokenbass90/retkit-moeng/main/dist/';
  const SCRIPTS = [
    { file: 'retkit-ucc-export.user.js', name: 'RetKit UCC Export', installed: () => VERSION },
    { file: 'retkit-moengage.user.js', name: 'RetKit for MoEngage', installed: () => W.__RetKitMoEngageVersion || gm.get('retkit.mo.installed', '') },
  ];
  const newer = (a, b) => { const x = String(a).split('.').map(Number); const y = String(b).split('.').map(Number); for (let i = 0; i < 3; i += 1) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
  const news = {};
  function remoteVersion(file) {
    const xhr = typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : (typeof GM !== 'undefined' && GM.xmlHttpRequest);
    if (!xhr) return Promise.resolve('');
    return new Promise((resolve) => xhr({
      method: 'GET', url: `${RAW}${file}?t=${now()}`, nocache: true, headers: { Range: 'bytes=0-1500' },
      onload: (r) => {
        const head = String(r.responseText || '');
        news[file] = ((head.match(/@retkit-news\s+(.+)/) || [])[1] || '').trim().slice(0, 240);
        resolve((head.match(/@version\s+(\d+\.\d+\.\d+)/) || [])[1] || '');
      },
      onerror: () => resolve(''), ontimeout: () => resolve(''), timeout: 15000,
    }));
  }
  async function checkUpdates() {
    try {
      if (W.__RetKitMoEngageVersion) gm.set('retkit.mo.installed', W.__RetKitMoEngageVersion);
      const hidden = gm.get('retkit.update.hidden', {}) || {};
      const found = [];
      for (const s of SCRIPTS) {
        const have = s.installed();
        if (!have) continue; // скрипт не установлен в этом браузере — не навязываем
        const latest = await remoteVersion(s.file);
        if (latest && newer(latest, have) && !(hidden[s.file] === latest && now() - (hidden.ts || 0) < 4 * 3600000)) found.push({ ...s, have, latest });
      }
      showUpdateBar(found);
    } catch {}
  }
  function showUpdateBar(list) {
    document.getElementById('retkit-update-bar')?.remove();
    if (!list.length || !document.body) return;
    const bar = document.createElement('div');
    bar.id = 'retkit-update-bar';
    bar.style.cssText = 'position:fixed;left:16px;top:16px;z-index:2147483000;max-width:360px;padding:10px 12px;border-radius:12px;background:#0f1722;color:#e6edf7;border:1px solid #3b82f6;box-shadow:0 12px 30px rgba(0,0,0,.4);font:12px/1.45 system-ui,sans-serif';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;margin-bottom:6px';
    title.textContent = '⬆ Вышла новая версия RetKit';
    title.style.cssText += ';display:flex;align-items:center;gap:8px';
    const x = document.createElement('button');
    x.type = 'button'; x.textContent = '×'; x.title = 'Закрыть (напомню позже)';
    x.style.cssText = 'margin-left:auto;background:none;border:0;color:#8b97ab;font:18px/1 system-ui,sans-serif;cursor:pointer;padding:0 2px';
    x.onclick = () => { const h = { ts: now() }; for (const s2 of list) h[s2.file] = s2.latest; gm.set('retkit.update.hidden', h); bar.remove(); };
    title.append(x);
    bar.append(title);
    for (const s of list) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:4px';
      const t = document.createElement('span');
      t.style.flex = '1';
      t.textContent = `${s.name}: ${s.have} → ${s.latest}`;
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = 'Обновить';
      b.style.cssText = 'padding:5px 10px;border-radius:7px;border:0;background:#2563eb;color:#fff;font:600 12px system-ui,sans-serif;cursor:pointer';
      b.onclick = () => { W.open(`${RAW}${s.file}`, '_blank'); };
      row.append(t, b);
      bar.append(row);
      // Что нового — строкой из заголовка новой версии (@retkit-news), чтобы человек знал, зачем обновлять.
      if (news[s.file]) {
        const n = document.createElement('div');
        n.style.cssText = 'margin:2px 0 2px;color:#cbd5e1';
        n.textContent = `Что нового: ${news[s.file]}`;
        bar.append(n);
      }
    }
    const note = document.createElement('div');
    note.style.cssText = 'margin-top:6px;color:#8b97ab';
    note.textContent = 'Откроется Tampermonkey — нажмите «Обновить», потом обновите эту вкладку.';
    const later = document.createElement('button');
    later.type = 'button';
    later.textContent = 'позже';
    later.style.cssText = 'margin-left:6px;background:none;border:0;color:#8b97ab;text-decoration:underline;cursor:pointer;font:12px system-ui,sans-serif';
    later.onclick = () => { const h = { ts: now() }; for (const s of list) h[s.file] = s.latest; gm.set('retkit.update.hidden', h); bar.remove(); };
    note.append(later);
    bar.append(note);
    document.body.appendChild(bar);
  }
  // Один раз после обновления: что поменялось в установленной версии (видно сразу, без ожидания следующей плашки).
  const WHATS_NEW = { '0.32.0': 'Окно «Создать письма» появляется во всех открытых вкладках UCC — подтвердить можно в любой. Пока список готовится, UCC это показывает. Команда из студии больше не теряется при обновлении вкладки.', '0.31.0': 'Создание писем из студии: у каждого письма пачки может быть свой микросервис. Письмо с таким же именем у другого бренда, компании или микросервиса больше не перезаписывается.', '0.30.0': 'Новое: окно «＋ Создать письма в UCC» в конструкторе студии («Выгрузить ▾») — бренд, компания, микросервис, категория, отправитель и имена для всего пакета; письма создаются черновиками на INT после вашего «Создать» здесь, в UCC.', '0.29.0': 'Новое: агент создаёт письма в UCC пакетом — имя, бренд, компания, микросервис, категория, отправитель и все локали. Перед записью — одно окно «Создать в INT/PROD» со списком; «Set as Ready» не нажимается.', '0.28.9': 'Кнопки RetKit теперь спрятаны в синий язычок «RK» у правого края — клик открывает их. ⚙ над кнопками: угол экрана или потянуть куда удобно; × — снова в язычок.' };
  function showWhatsNew() {
    try {
      const seen = gm.get('retkit.news.seen', '');
      if (seen === VERSION || !WHATS_NEW[VERSION] || !document.body) return;
      gm.set('retkit.news.seen', VERSION);
      const box = document.createElement('div');
      box.id = 'retkit-whats-new';
      box.style.cssText = 'position:fixed;left:16px;top:16px;z-index:2147483000;max-width:360px;padding:10px 12px;border-radius:12px;background:#0f1722;color:#e6edf7;border:1px solid #22c55e;box-shadow:0 12px 30px rgba(0,0,0,.4);font:12px/1.45 system-ui,sans-serif';
      const head = document.createElement('div');
      head.style.cssText = 'font-weight:700;margin-bottom:4px;display:flex;gap:8px;align-items:center';
      head.textContent = `✓ RetKit обновлён до ${VERSION}`;
      const x = document.createElement('button');
      x.type = 'button'; x.textContent = '×';
      x.style.cssText = 'margin-left:auto;background:none;border:0;color:#8b97ab;font:18px/1 system-ui,sans-serif;cursor:pointer;padding:0 2px';
      x.onclick = () => box.remove();
      head.append(x);
      const body = document.createElement('div');
      body.textContent = `Что нового: ${WHATS_NEW[VERSION]}`;
      box.append(head, body);
      document.body.appendChild(box);
      setTimeout(() => box.remove(), 20000);
    } catch {}
  }
  if (typeof sessionStorage !== 'undefined') setTimeout(showWhatsNew, 2500);
  try { W.__retkitUpdates = { checkUpdates, newer }; } catch {}
  // ⚙ и × над кнопкой RetKit (UCC и студия): где на экране и свернуть в язычок.
  try { if ((IS_UCC || IS_STUDIO) && typeof RetKitDock !== 'undefined') RetKitDock.mount({ ids: ['retkit-ucc-pill'], windows: ['retkit-ucc-menu'] }); } catch {}
  if (typeof sessionStorage !== 'undefined') { setTimeout(checkUpdates, 8000); setInterval(checkUpdates, 30 * 60000); }

  // ─── Прямая связь с агентом (без окна связи) ──────────────────────────────
  // Ссылка человека запоминается при открытии студии или окна связи из любого продукта;
  // дальше UCC и MoEngage сами на связи с агентом. Подробно — src/ucc/direct-link.js.
  const directXhr = typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : (typeof GM !== 'undefined' && GM.xmlHttpRequest);
  const directOpenTab = (url) => { try { GM_openInTab(url, { active: true }); } catch { try { W.open(url, '_blank'); } catch {} } };
  const directState = { ucc: null, moengage: null };
  try {
    W.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || msg.source !== 'retkit-relay' || msg.type !== 'link') return;
      if (!/^(https:\/\/retention-tool-kit[\w-]*\.herokuapp\.com|https?:\/\/(localhost|127\.0\.0\.1):3000)$/.test(event.origin)) return;
      RetKitDirect.save(gm, RetKitDirect.parse(msg.prompt));
    });
  } catch {}
  function startDirect(channel, run, status) {
    if (typeof sessionStorage === 'undefined' || !directXhr) return null; // в тестах (vm) не запускаем
    return RetKitDirect.start({ gm, channel, tab: TAB, xhr: directXhr, openTab: directOpenTab, run, status,
      onState: (st) => { directState[channel] = st; } });
  }
  try { W.__retkitDirect = { link: () => gm.get(RetKitDirect.LINK, null), state: () => ({ ...directState }), forget: () => gm.del(RetKitDirect.LINK) }; } catch {}

  W.__retkitUccExport = { collect, filesFor, makeZip, exportZip, transferFor, applyFooter, summaryOf, MAP };
  if (IS_UCC) {
    sync();
    setInterval(sync, 1000); // UCC — одностраничное приложение, адрес меняется без перезагрузки
    uccLink();
    if (typeof sessionStorage !== "undefined") uccMailbox(); // в тестах (vm) ящика нет
  } else if (IS_STUDIO) {
    uccLink();
    // Открыта студия — запоминаем личную ссылку человека для прямой связи UCC и MoEngage с агентом.
    if (typeof fetch === 'function' && typeof sessionStorage !== 'undefined') {
      fetch('/api/mcp/link', { credentials: 'same-origin' }).then((r) => r.json()).then((d) => { if (d?.ok && d.url) RetKitDirect.save(gm, RetKitDirect.parse(d.url)); }).catch(() => {});
    }
  } else if (/moengage\.com$/.test(location.host)) {
    moengageLink();
    const agent = () => W.__RetKitAgentRelay;
    startDirect('moengage',
      async (tool, args) => { if (!agent()?.run) throw new Error('RetKit for MoEngage не загрузился на этой вкладке'); return agent().run(tool, args); },
      async () => ({ ...(agent()?.pulse?.() || { workspaceOpen: Boolean(document.getElementById('retkit-mo-workspace')) }), url: location.href }));
  }
})();

