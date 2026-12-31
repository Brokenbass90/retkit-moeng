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

/* ── inbox-window.js ── */
/* global unsafeWindow */
/**
 * public/inbox-test.js — окно «Инбокс-тесты»: как письмо выглядит в почтовых клиентах
 * (Gmail, Outlook, Apple Mail…). Как в Litmus: выбрал локали и клиенты → «Запустить» →
 * через минуту-две сетка скриншотов. Провайдер — Mailgun Inspect: через вход человека в его
 * Mailgun (расширение RetKit UCC Export, window.RetKitMailgun) или, запасной путь, через его API-ключ.
 *
 * Самостоятельный модуль («коробка»): студия, а потом UCC и MoEngage открывают одно и то же окно:
 *   RetKitInboxTest.open({
 *     title: 'mail-welcome',
 *     getLocales: async () => [{ code: 'EN', subject: '…', html: '…' }],
 *     current: 'EN',               // какая локаль выбрана по умолчанию
 *     api: '',                     // адрес студии ('' — эта же страница)
 *     storage: { get(k), set(k, v) }, // где хранить ключ человека (по умолчанию localStorage этого сайта)
 *     modes: [{ id, label }], mode,  // режим плейсхолдеров (UCC): getLocales(mode) отдаёт локали в этом режиме
 *     loginOnly: true,             // в расширениях: только вход в свой Mailgun (студии с ключом там нет)
 *   })
 *   Локаль может прийти без html, но с load() → { html, subject }: читается только при запуске теста (MoEngage).
 *   })
 *
 * У каждого свой Mailgun: ключ и регион человек подключает в окне. Они хранятся только
 * в его браузере и уходят в студию заголовками с каждым запросом; студия их не сохраняет.
 */
(function (root) {
  'use strict';
  const ID = 'retkit-inbox';
  const POLL_MS = 5000;
  const MAX_POLL_MS = 15 * 60 * 1000;

  function open(o = {}) {
    const doc = root.document;
    doc.getElementById(ID)?.remove();
    const base = String(o.api || '').replace(/\/+$/, '');
    const KEY = 'retkit.mailgun';
    const store = o.storage || {
      get: (k) => { try { return JSON.parse(root.localStorage.getItem(k) || 'null'); } catch { return null; } },
      set: (k, v) => { try { if (v == null) root.localStorage.removeItem(k); else root.localStorage.setItem(k, JSON.stringify(v)); } catch {} },
    };
    const account = () => { const a = store.get(KEY); return a && a.key ? a : null; };
    const authHeaders = () => { const a = account(); return a ? { 'X-Mailgun-Key': a.key, 'X-Mailgun-Region': a.region || 'us' } : {}; };
    const req = async (path, opts = {}) => {
      const res = await fetch(`${base}${path}`, { credentials: 'include', ...opts, headers: { 'Content-Type': 'application/json', ...authHeaders() } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) { const e = new Error(data.error || `HTTP ${res.status}`); e.code = data.code; throw e; }
      return data;
    };
    const h = (tag, css, text) => { const n = doc.createElement(tag); if (css) n.style.cssText = css; if (text != null) n.textContent = text; return n; };
    const btn = (label, on, primary) => {
      const b = h('button', `padding:7px 12px;border-radius:9px;border:1px solid ${primary ? '#16a34a' : '#2a3647'};background:${primary ? '#16a34a' : '#161e2c'};color:#e8eef8;font:600 12px system-ui,sans-serif;cursor:pointer`, label);
      b.type = 'button'; b.onclick = on; return b;
    };
    const state = { mode: o.mode || (o.modes && o.modes[0]?.id) || '', status: null, clients: [], chosen: new Set(), locales: [], chosenLoc: new Set(), runs: [], tab: 'run', timers: [], quota: null, warned: false, mgState: '' };
    // Режим «через вход в свой Mailgun»: его даёт расширение RetKit UCC Export (window.RetKitMailgun).
    const MG = () => root.RetKitMailgun || null;
    const loginMode = () => !!MG() && (o.loginOnly || (!state.useKey && !account()));

    const wrap = h('div', 'position:fixed;inset:12px;z-index:2147483640;display:flex;flex-direction:column;background:#0b111b;color:#e8eef8;border:1px solid #263246;border-radius:14px;box-shadow:0 30px 80px rgba(0,0,0,.6);font:13px/1.45 system-ui,-apple-system,sans-serif;overflow:hidden;text-align:left');
    wrap.id = ID;
    const head = h('div', 'display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid #1f2a3b');
    const title = h('div', 'flex:1;min-width:0');
    title.append(h('div', 'font-weight:700;font-size:15px', `📨 Инбокс-тесты · ${o.title || 'письмо'}`));
    const sub = h('div', 'font-size:12px;color:#8b97ab', 'Подключаюсь…');
    title.append(sub);
    const tabs = h('div', 'display:flex;gap:6px');
    const close = () => { for (const t of state.timers) clearTimeout(t); wrap.remove(); doc.removeEventListener('keydown', onKey, true); };
    const onKey = (e) => { if (e.key === 'Escape') { if (doc.getElementById(`${ID}-full`)) doc.getElementById(`${ID}-full`).remove(); else close(); } };
    const quotaBox = h('div', 'font:600 12px system-ui,sans-serif;padding:6px 10px;border-radius:9px;display:none');
    head.append(title, quotaBox, tabs, btn('✕', close));
    const body = h('div', 'flex:1;display:flex;min-height:0');
    const side = h('div', 'width:300px;flex:0 0 300px;border-right:1px solid #1f2a3b;overflow:auto;padding:12px');
    const main = h('div', 'flex:1;overflow:auto;padding:14px;min-width:0');
    body.append(side, main);
    wrap.append(head, body);
    doc.body.appendChild(wrap);
    doc.addEventListener('keydown', onKey, true);

    function popup(titleText, msg, buttons) {
      return new Promise((resolve) => {
        const m = h('div', 'position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center');
        const card = h('div', 'max-width:420px;background:#111a28;border:1px solid #3b4a63;border-radius:12px;padding:16px;color:#e8eef8;font:13px/1.5 system-ui,sans-serif');
        card.append(h('div', 'font-weight:700;font-size:15px;margin-bottom:6px', titleText), h('div', 'color:#cbd5e1;margin-bottom:12px', msg));
        const row = h('div', 'display:flex;gap:8px;justify-content:flex-end');
        for (const [t, v, primary] of buttons) row.append(btn(t, () => { m.remove(); resolve(v); }, primary));
        card.append(row); m.append(card); doc.body.appendChild(m);
      });
    }
    function paintQuota() {
      const q = state.quota;
      if (!loginMode() || !q || q.left == null) { quotaBox.style.display = 'none'; return; }
      const left = q.left;
      const color = left <= 0 ? ['#450a0a', '#fca5a5'] : left < 100 ? ['#422006', '#fcd34d'] : ['#052e16', '#86efac'];
      quotaBox.style.display = '';
      quotaBox.style.background = color[0]; quotaBox.style.color = color[1];
      quotaBox.textContent = `Превью: осталось ${left}${q.total ? ` из ${q.total}` : ''}`;
      if (left < 100 && !state.warned) {
        state.warned = true;
        popup('Превью заканчиваются', left <= 0
          ? `Бесплатные превью закончились. Каждое следующее Mailgun спишет по $${q.overage || 0.15}.`
          : `Осталось ${left} превью в этом периоде. Дальше Mailgun берёт $${q.overage || 0.15} за каждое.`, [['Понятно', true, true]]);
      }
    }
    if (!doc.getElementById(`${ID}-css`)) {
      const st = doc.createElement('style'); st.id = `${ID}-css`;
      st.textContent = `@keyframes rkSpin{to{transform:rotate(360deg)}}@keyframes rkShine{0%{background-position:-200px 0}100%{background-position:200px 0}}
        .rk-spin{display:inline-block;width:14px;height:14px;border:2px solid #334155;border-top-color:#60a5fa;border-radius:50%;animation:rkSpin .8s linear infinite;vertical-align:-2px;margin-right:6px}
        .rk-skel{background:linear-gradient(90deg,#1e293b 0,#334155 50%,#1e293b 100%);background-size:400px 100%;animation:rkShine 1.4s ease-in-out infinite}`;
      doc.head.appendChild(st);
    }
    const spinner = () => { const sp = h('span', ''); sp.className = 'rk-spin'; return sp; };
    const label = (t) => h('div', 'color:#8b97ab;font-size:11px;text-transform:uppercase;letter-spacing:.04em;margin:12px 0 6px', t);
    function paintTabs() {
      tabs.textContent = '';
      for (const [k, t] of [['run', 'Тест'], ['history', 'История']]) {
        const b = btn(t, () => { state.tab = k; paint(); });
        if (state.tab === k) { b.style.background = '#1d4ed8'; b.style.borderColor = '#3b82f6'; }
        tabs.append(b);
      }
    }
    const cost = () => state.chosen.size * state.chosenLoc.size;
    function connectForm(note) {
      const box = h('div', 'padding:10px;border-radius:10px;background:#111a28;border:1px solid #263246');
      box.append(h('div', 'font-weight:700;margin-bottom:4px', 'Подключить свой Mailgun'));
      box.append(h('div', 'color:#8b97ab;font-size:12px;margin-bottom:8px', note || 'Приватный API-ключ вашего аккаунта Mailgun (с доступом к Inspect). Превью тратятся с вашего тарифа. Ключ хранится только в этом браузере.'));
      const key = h('input', 'width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid #2a3647;background:#0a0f18;color:#e8eef8;font:12px ui-monospace,Menlo,monospace');
      key.type = 'password'; key.placeholder = 'API-ключ Mailgun'; key.autocomplete = 'off';
      const region = h('select', 'width:100%;box-sizing:border-box;margin-top:6px;padding:7px 9px;border-radius:8px;border:1px solid #2a3647;background:#0a0f18;color:#e8eef8;font:12px system-ui,sans-serif');
      for (const [v, t] of [['us', 'Регион: US (api.mailgun.net)'], ['eu', 'Регион: EU (api.eu.mailgun.net)']]) { const op = h('option', '', t); op.value = v; region.append(op); }
      const msg = h('div', 'margin-top:6px;font-size:12px');
      const go = btn('Подключить', async () => {
        const k = key.value.trim();
        if (!k) { msg.style.color = '#fca5a5'; msg.textContent = 'Вставьте ключ'; return; }
        store.set(KEY, { key: k, region: region.value });
        msg.style.color = '#8b97ab'; msg.textContent = 'Проверяю ключ…';
        try { await load(); } catch {}
        if (!state.clients.length) { store.set(KEY, null); msg.style.color = '#fca5a5'; msg.textContent = `✕ ${sub.textContent.replace(/^✕\s*/, '') || 'Mailgun не принял ключ'}`; }
      }, true);
      go.style.marginTop = '8px'; go.style.width = '100%';
      box.append(key, region, go, msg);
      return box;
    }
    // Расширения нет или оно старое: одна кнопка — Tampermonkey сам предложит обновить.
    function extensionBox() {
      const box = h('div', 'padding:10px;margin-bottom:10px;border-radius:10px;background:#1e293b;border:1px solid #3b82f6');
      box.append(h('div', 'font-weight:700;margin-bottom:4px', 'Войти в свой Mailgun — без ключа'),
        h('div', 'color:#cbd5e1;font-size:12px;margin-bottom:8px', '1) Нажмите «Обновить расширение» → в Tampermonkey «Обновить». 2) Обновите эту страницу.'));
      const b = btn('⬆ Обновить расширение', () => root.open(state.extUrl || 'https://raw.githubusercontent.com/Brokenbass90/retkit-moeng/main/dist/retkit-ucc-export.user.js', '_blank'), true);
      b.style.width = '100%'; box.append(b);
      if (state.extVersion) box.append(h('div', 'color:#8b97ab;font-size:11px;margin-top:6px', `Версия на этом компьютере: ${state.extVersion}`));
      return box;
    }
    function accountLine() {
      const st = state.status;
      const a = account();
      const row = h('div', 'display:flex;gap:8px;align-items:center;font-size:12px;color:#8b97ab;margin-bottom:4px');
      if (a) {
        row.append(h('span', 'flex:1', `Ваш Mailgun · …${a.key.slice(-4)} · ${String(a.region || 'us').toUpperCase()}`));
        row.append(btn('Отключить', () => { store.set(KEY, null); load(); }));
      } else if (st?.account === 'shared') {
        row.append(h('span', 'flex:1', 'Общий ключ студии'));
        row.append(btn('Подключить свой', () => { state.showConnect = true; paintSide(); }));
      } else if (st?.account === 'mock') row.append(h('span', 'flex:1', 'Подставной режим (MOCK)'));
      return row;
    }
    function paintSide() {
      side.textContent = '';
      const st = state.status;
      if (loginMode()) {
        const row = h('div', 'display:flex;gap:8px;align-items:center;font-size:12px;color:#8b97ab;margin-bottom:4px;flex-wrap:wrap');
        if (state.mgState === 'need_login') {
          const box = h('div', 'padding:10px;border-radius:10px;background:#111a28;border:1px solid #263246;width:100%');
          box.append(h('div', 'font-weight:700;margin-bottom:4px', 'Войдите в свой Mailgun'), h('div', 'color:#8b97ab;font-size:12px;margin-bottom:8px', 'Открылась вкладка Mailgun — войдите своим логином и паролем. Окно подхватит вход само. Пароль видит только Mailgun.'));
          const b = btn('Открыть Mailgun', () => MG().login(), true); b.style.width = '100%';
          box.append(b); side.append(box);
        } else if (state.mgState === 'error') {
          row.append(h('span', 'flex:1;color:#fca5a5', 'Mailgun не ответил'), btn('Повторить', load));
          side.append(row);
        } else if (!state.clients.length) {
          const wait = h('div', 'color:#8b97ab'); wait.append(spinner(), 'Проверяю вход в Mailgun…'); side.append(wait);
        } else {
          if (state.extOld) { const u = btn(`⬆ Обновить расширение до ${state.extVersion}`, () => root.open(state.extUrl, '_blank'), true); u.style.width = '100%'; u.style.marginBottom = '8px'; side.append(u); }
          row.append(h('span', 'flex:1', '✓ Ваш Mailgun'), btn('↻', load), ...(o.loginOnly ? [] : [btn('Через API-ключ', () => { state.useKey = true; state.clients = []; state.chosen = new Set(); load(); })]));
          side.append(row);
        }
        if (!state.clients.length) { if (!o.loginOnly) side.append(h('div', 'margin-top:14px'), btn('Подключить через API-ключ', () => { state.useKey = true; load(); })); return; }
      } else if (st && (!st.configured || state.showConnect)) {
        if (state.showConnect && st.configured) side.append(btn('← Назад', () => { state.showConnect = false; paintSide(); }));
        if (!MG()) side.append(extensionBox());
        side.append(connectForm());
        return;
      }
      if (st && !loginMode()) side.append(accountLine());
      if (o.modes?.length) {
        side.append(label('Плейсхолдеры'));
        const seg = h('div', 'display:flex;padding:2px;border-radius:9px;border:1px solid #2a3647;background:#161e2c;gap:2px');
        for (const m of o.modes) {
          const on = state.mode === m.id;
          const b = h('button', `flex:1;padding:6px 4px;border-radius:7px;border:0;cursor:pointer;font:600 11px system-ui,sans-serif;color:#e8eef8;background:${on ? '#1d4ed8' : 'transparent'}`, m.label);
          b.type = 'button'; if (m.hint) b.title = m.hint;
          b.onclick = async () => { if (on) return; state.mode = m.id; await loadLocales(); paintSide(); };
          seg.append(b);
        }
        side.append(seg);
      }
      side.append(label('Локали'));
      const lc = h('div', 'display:flex;flex-wrap:wrap;gap:5px');
      for (const l of state.locales) {
        const on = state.chosenLoc.has(l.code);
        const b = h('button', `padding:4px 9px;border-radius:7px;border:1px solid ${on ? '#3b82f6' : '#2a3647'};background:${on ? '#1d4ed8' : '#161e2c'};color:#e8eef8;cursor:pointer;font:600 12px system-ui,sans-serif`, l.code.toUpperCase());
        b.type = 'button';
        b.onclick = () => { if (on) state.chosenLoc.delete(l.code); else state.chosenLoc.add(l.code); paintSide(); };
        lc.append(b);
      }
      if (!state.locales.length) lc.append(h('div', 'color:#fca5a5', 'В письме нет HTML для теста'));
      side.append(lc);
      side.append(label('Почтовые клиенты'));
      const quick = h('div', 'display:flex;gap:6px;margin-bottom:6px;flex-wrap:wrap');
      quick.append(btn('Основные', () => { state.chosen = new Set(state.clients.filter((c) => c.isDefault).map((c) => c.id)); paintSide(); }));
      quick.append(btn('Все', () => { state.chosen = new Set(state.clients.map((c) => c.id)); paintSide(); }));
      quick.append(btn('Снять', () => { state.chosen.clear(); paintSide(); }));
      side.append(quick);
      let cat = null;
      for (const c of state.clients) {
        if (c.category !== cat) { cat = c.category; side.append(h('div', 'color:#64748b;font-size:11px;margin:8px 0 3px', cat || (loginMode() ? 'Клиенты' : 'Другие'))); }
        const row = h('label', 'display:flex;gap:7px;align-items:center;padding:3px 0;cursor:pointer;font-size:12px');
        const cb = h('input', '');
        cb.type = 'checkbox'; cb.checked = state.chosen.has(c.id);
        cb.onchange = () => { if (cb.checked) state.chosen.add(c.id); else state.chosen.delete(c.id); paintCost(); };
        row.append(cb, h('span', 'flex:1', c.name), h('span', 'color:#64748b', c.os));
        side.append(row);
      }
      costBox = h('div', 'position:sticky;bottom:-12px;background:#0b111b;padding:10px 0 2px;margin-top:10px');
      side.append(costBox);
      paintCost();
    }
    let costBox = null;
    function paintCost() {
      if (!costBox) return;
      costBox.textContent = '';
      const n = cost();
      const left = loginMode() ? state.quota?.left : state.status?.spend?.left;
      costBox.append(h('div', `font-size:12px;color:${left != null && n > left ? '#fca5a5' : '#cbd5e1'}`, `Будет потрачено превью: ${n} (${state.chosenLoc.size} лок. × ${state.chosen.size} клиент.)${left != null ? ` · осталось ${left}` : ''}`));
      const go = btn(`▶ Запустить тест${n ? ` · ${n}` : ''}`, run, true);
      go.style.cssText += ';width:100%;margin-top:8px;padding:10px;font-size:14px';
      if (!n || (!loginMode() && left != null && n > left)) { go.disabled = true; go.style.opacity = '.5'; go.style.cursor = 'not-allowed'; }
      costBox.append(go);
    }

    async function runLogin() {
      const n = cost();
      const q = state.quota || {};
      if (q.left != null && n > q.left) {
        const over = n - Math.max(0, q.left);
        const ok = await popup('Тест выйдет за лимит', `Нужно ${n} превью, осталось ${Math.max(0, q.left)}. Mailgun спишет ${over} × $${q.overage || 0.15} = $${(over * (q.overage || 0.15)).toFixed(2)}.`, [['Отмена', false], ['Запустить всё равно', true, true]]);
        if (!ok) return;
      } else if (n > 20) {
        const ok = await popup('Запустить тест?', `${n} превью (${state.chosenLoc.size} лок. × ${state.chosen.size} клиент.)`, [['Отмена', false], ['Запустить', true, true]]);
        if (!ok) return;
      }
      const clients = state.clients.filter((c) => state.chosen.has(c.id)).map((c) => ({ id: c.mgId, name: c.name, os: c.os }));
      const win = null; // Mailgun работает в фоновой вкладке; окно — только по кнопке «Догрузить в окне»
      const items = state.locales.filter((x) => state.chosenLoc.has(x.code)).map((l) => {
        const it = { mode: (o.modes || []).find((m) => m.id === state.mode)?.label || '', code: l.code, subject: l.subject, id: 'mg', test: null, error: '', note: 'в очереди', started: Date.now(), l, clientNames: clients.map((c) => `${c.name}${/dark/i.test(c.os) ? ' · тёмная' : ''}`) };
        state.runs.unshift(it); return it;
      });
      paintMain();
      // Прелоадер: секунды тикают, пока идёт хоть один тест.
      const tick = setInterval(() => { if (!doc.getElementById(ID) || !state.runs.some((x) => x.id === 'mg' && !x.test && !x.error)) { clearInterval(tick); return; } if (state.tab === 'run') paintMain(); }, 1000);
      // По одной локали: одна вкладка Mailgun за раз.
      for (const it of items.reverse()) {
        if (!String(it.l.html || '').trim() && typeof it.l.load === 'function') {
          it.note = 'читаю локаль…'; paintMain();
          try { const d = await it.l.load(); it.l = { ...it.l, html: d.html, subject: d.subject || it.l.subject }; } catch (error) { it.error = `не прочитал локаль: ${error.message}`; paintMain(); continue; }
          if (!String(it.l.html || '').trim()) { it.error = 'локаль пустая'; paintMain(); continue; }
        }
        it.note = 'отправляю в Mailgun (фоновая вкладка закроется сама)…'; paintMain();
        const labels = { opening: 'заполняю форму Mailgun…', running: 'отправляю в Mailgun…', rendering: 'Mailgun рендерит — обычно 30–90 с', need_login: 'войдите в Mailgun во вкладке', need_focus: 'Mailgun не отдаёт скриншоты в фоне — нажмите «Догрузить в окне»' };
        try {
          const r = await MG().run({ name: `${o.title || 'RetKit'} ${it.code.toUpperCase()}`, subject: it.l.subject || o.title, html: it.l.html, clients, popup: win }, (u) => {
            it.note = labels[u.state] || u.state;
            if (u.state === 'need_login') { state.mgState = 'need_login'; paintSide(); }
            if (u.state === 'need_focus') { it.focusUrl = u.testUrl; it.job = u.job; }
            if (u.quota) { state.quota = { ...state.quota, ...u.quota }; }
            paintMain();
          });
          it.test = { finished: true, done: r.shots.length, total: clients.length, shots: r.shots.map((s) => ({ name: s.name, os: s.os, status: 'complete', thumb: s.data, full: s.data })) };
          it.url = r.testUrl;
          if (r.quota) state.quota = { ...state.quota, ...r.quota };
          if (r.missing) it.error = `не пришло скриншотов: ${r.missing}`;
        } catch (error) { it.error = error.message; }
        state.mgState = '';
        paintQuota(); paintMain(); paintCost();
      }
      try { win?.close(); } catch {}
    }
    async function run() {
      const n = cost();
      if (!n) return;
      if (loginMode()) return runLogin();
      if (n > 20 && !root.confirm?.(`Запустить тест: ${n} превью из тарифа (${state.chosenLoc.size} лок. × ${state.chosen.size} клиент.)?`)) return;
      const clients = [...state.chosen];
      for (const l of state.locales.filter((x) => state.chosenLoc.has(x.code))) {
        const runItem = { code: l.code, subject: l.subject, id: '', test: null, error: '', started: Date.now() };
        state.runs.unshift(runItem);
        paintMain();
        try {
          const r = await req('/api/inbox/tests', { method: 'POST', body: JSON.stringify({ subject: l.subject, html: l.html, clients, label: `${o.title || ''} ${l.code.toUpperCase()}`.trim() }) });
          runItem.id = r.id;
          if (r.spend) state.status.spend = r.spend;
          poll(runItem);
        } catch (error) { runItem.error = error.message; }
        paintMain(); paintCost();
      }
    }
    function poll(runItem) {
      const tick = async () => {
        if (!doc.getElementById(ID)) return;
        try {
          const r = await req(`/api/inbox/tests/${encodeURIComponent(runItem.id)}`);
          runItem.test = r.test;
          runItem.error = '';
        } catch (error) { runItem.error = error.message; }
        paintMain();
        if (!runItem.test?.finished && Date.now() - runItem.started < MAX_POLL_MS) state.timers.push(setTimeout(tick, POLL_MS));
      };
      state.timers.push(setTimeout(tick, 1500));
    }
    const shotUrl = (u) => (u && /^https:/i.test(u) ? u : u);
    function img(src, css) {
      const i = h('img', css);
      i.loading = 'lazy';
      i.referrerPolicy = 'no-referrer';
      i.src = shotUrl(src);
      // Прямую ссылку браузер не открыл — берём картинку через студию (с ключом человека в заголовке).
      i.onerror = async () => {
        if (i.dataset.proxied || !/^https:/i.test(src)) return;
        i.dataset.proxied = '1';
        try {
          const res = await fetch(`${base}/api/inbox/shot?u=${encodeURIComponent(src)}`, { credentials: 'include', headers: authHeaders() });
          if (res.ok) i.src = URL.createObjectURL(await res.blob());
        } catch {}
      };
      return i;
    }
    function full(shot, code) {
      doc.getElementById(`${ID}-full`)?.remove();
      const m = h('div', 'position:fixed;inset:0;z-index:2147483645;background:rgba(0,0,0,.8);display:flex;flex-direction:column;align-items:center;padding:20px;overflow:auto');
      m.id = `${ID}-full`;
      m.onclick = (e) => { if (e.target === m) m.remove(); };
      const bar = h('div', 'display:flex;gap:10px;align-items:center;color:#fff;margin-bottom:10px;font:600 14px system-ui,sans-serif');
      bar.append(h('span', '', `${code} · ${shot.name}${shot.os ? ` · ${shot.os}` : ''}`), btn('✕', () => m.remove()));
      m.append(bar, img(shot.full || shot.thumb, 'width:min(560px,92vw);height:auto;background:#fff;border-radius:6px;flex:0 0 auto'));
      doc.body.appendChild(m);
    }
    function paintRun(r) {
      const box = h('div', 'margin-bottom:18px');
      const t = r.test;
      const head2 = h('div', 'display:flex;gap:10px;align-items:baseline;margin-bottom:8px');
      head2.append(h('b', 'font-size:14px', r.code.toUpperCase()), ...(r.mode ? [h('span', 'font-size:11px;color:#8b97ab;border:1px solid #2a3647;border-radius:6px;padding:1px 6px', r.mode)] : []), h('span', 'color:#cbd5e1;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', r.subject || t?.subject || ''));
      const pending = r.id === 'mg' && !t && !r.error;
      const statusEl = h('span', `font-size:12px;color:${r.error ? '#fca5a5' : t?.finished ? '#86efac' : '#93c5fd'}`, r.error ? `✕ ${r.error}` : pending ? `${r.note || ''} · ${Math.round((Date.now() - r.started) / 1000)} с` : !r.id ? 'Создаю тест…' : t ? (t.finished ? `✓ готово ${t.done}/${t.total}` : `⏳ ${t.done}/${t.total} — обычно 1–3 мин`) : '⏳ отправлено в Mailgun…');
      if (pending) statusEl.prepend(spinner());
      head2.append(statusEl);
      if (pending) { const st = btn('■ Остановить', () => { try { MG()?.stop?.(); } catch {} for (const x of state.runs) if (x.id === 'mg' && !x.test && !x.error) x.error = 'остановлено'; paintMain(); }); st.style.marginLeft = '8px'; head2.append(st); }
      if (r.focusUrl && !t) { const f = btn('Догрузить в окне', () => MG().showResults(r.focusUrl, r.job), true); f.style.marginLeft = '8px'; head2.append(f); }
      if (r.url) { const a = h('a', 'color:#93c5fd;font-size:12px', 'открыть в Mailgun ↗'); a.href = r.url; a.target = '_blank'; a.rel = 'noopener'; head2.append(a); }
      box.append(head2);
      const grid = h('div', 'display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px');
      if (pending) {
        for (const name of r.clientNames || []) {
          const card = h('div', 'border:1px solid #263246;border-radius:10px;overflow:hidden;background:#111a28');
          const sk = h('div', 'height:220px'); sk.className = 'rk-skel';
          card.append(sk, h('div', 'padding:6px 8px;font-size:12px;color:#8b97ab', name));
          grid.append(card);
        }
      }
      for (const s of t?.shots || []) {
        const card = h('div', `border:1px solid ${s.status === 'bounced' ? '#7f1d1d' : '#263246'};border-radius:10px;overflow:hidden;background:#111a28;cursor:${s.status === 'complete' ? 'zoom-in' : 'default'}`);
        const pic = h('div', 'height:220px;background:#e5e7eb;display:flex;align-items:flex-start;justify-content:center;overflow:hidden');
        if (s.status === 'complete' && (s.thumb || s.full)) pic.append(img(s.thumb || s.full, 'width:100%;display:block'));
        else pic.append(h('div', `margin:auto;color:${s.status === 'bounced' ? '#b91c1c' : '#64748b'};font-size:12px;padding:8px;text-align:center`, s.status === 'bounced' ? `Не доставлено${s.bounce ? `: ${s.bounce}` : ''}` : '⏳ рендерится…'));
        card.append(pic, h('div', 'padding:6px 8px;font-size:12px', s.name), h('div', 'padding:0 8px 7px;font-size:11px;color:#8b97ab', [s.os, s.category].filter(Boolean).join(' · ')));
        if (s.status === 'complete') card.onclick = () => full(s, r.code.toUpperCase());
        grid.append(card);
      }
      box.append(grid);
      return box;
    }
    function paintMain() {
      if (state.tab !== 'run') return;
      main.textContent = '';
      if (!state.runs.length) {
        main.append(h('div', 'color:#8b97ab;max-width:520px', 'Выберите локали и почтовые клиенты слева и нажмите «Запустить тест». Mailgun покажет письмо в каждом клиенте; скриншоты появятся здесь через 1–3 минуты. Тестируется текущий код письма — сохранять ничего не нужно.'));
        return;
      }
      for (const r of state.runs) main.append(paintRun(r));
    }
    async function paintHistory() {
      main.textContent = '';
      if (loginMode()) {
        main.append(h('div', 'color:#8b97ab;margin-bottom:8px', 'Мы ничего не храним. Все ваши тесты лежат в Mailgun.'));
        const a = h('a', 'color:#93c5fd', 'Открыть мои тесты в Mailgun ↗'); a.href = 'https://app.mailgun.com/inspect/email-testing'; a.target = '_blank'; a.rel = 'noopener';
        main.append(a); return;
      }
      main.append(h('div', 'color:#8b97ab', 'Загружаю историю…'));
      try {
        const r = await req('/api/inbox/tests');
        main.textContent = '';
        if (!r.tests.length) { main.append(h('div', 'color:#8b97ab', 'Тестов пока нет.')); return; }
        for (const t of r.tests) {
          const row = h('div', 'display:flex;gap:10px;align-items:center;padding:8px 10px;border-radius:9px;border:1px solid #1f2a3b;margin-bottom:6px;cursor:pointer');
          row.append(h('span', 'flex:1', t.subject || t.id), h('span', 'color:#8b97ab;font-size:12px', t.date ? new Date(t.date).toLocaleString() : ''));
          row.onclick = () => { const item = { code: '—', subject: t.subject, id: t.id, test: null, error: '', started: Date.now() }; state.runs.unshift(item); state.tab = 'run'; paint(); poll(item); };
          main.append(row);
        }
      } catch (error) { main.textContent = ''; main.append(h('div', 'color:#fca5a5', `✕ ${error.message}`)); }
    }
    function paint() {
      paintTabs();
      paintQuota();
      paintSide();
      if (state.tab === 'history') paintHistory(); else paintMain();
    }

    function applyCatalog(r) {
      state.quota = r.quota || state.quota || null;
      const keyOf = MG().clientKey;
      const prev = state.chosen;
      state.clients = (r.clients || []).map((c) => ({ id: keyOf(c), mgId: c.id, name: c.name, os: c.os, category: /dark mode/i.test(c.os) ? 'Тёмная тема' : 'Светлая тема' }))
        .sort((a, b) => (a.category === b.category ? 0 : a.category === 'Светлая тема' ? -1 : 1));
      const defs = new Set(MG().pickDefaults(r.clients || []));
      for (const c of state.clients) c.isDefault = defs.has(c.id);
      state.chosen = prev && prev.size ? new Set([...prev].filter((id) => state.clients.some((c) => c.id === id))) : new Set(state.clients.filter((c) => c.isDefault).map((c) => c.id));
    }
    async function loadLogin() {
      state.mgState = '';
      // На диске сборка новее установленной — предложим обновить одной кнопкой.
      if (!state.extChecked && !o.loginOnly) {
        state.extChecked = true;
        try {
          const e = await req('/api/inbox/extension');
          const cmp = (x, y) => { const a = String(x).split('.').map(Number), b = String(y).split('.').map(Number); for (let i = 0; i < 3; i += 1) { if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0); } return 0; };
          if (e.available) { state.extUrl = /^https?:/.test(e.url) ? e.url : `${base}${e.url}`; state.extVersion = e.version; state.extOld = cmp(e.version, MG().extVersion || '0') > 0; }
        } catch {}
      }
      const cached = MG().cached?.();
      if (cached?.clients?.length && !state.clients.length) { applyCatalog(cached); sub.textContent = 'Ваш Mailgun · вход через браузер · обновляю остаток превью…'; paint(); }
      sub.textContent = 'Ваш Mailgun · проверяю вход (фоновая вкладка)…';
      paint();
      try {
        const r = await MG().status((u) => {
          if (u.state === 'need_login') { state.mgState = 'need_login'; sub.textContent = 'Войдите в Mailgun во вкладке, которая открылась'; paintSide(); }
        });
        state.mgState = '';
        applyCatalog(r);
        sub.textContent = `Ваш Mailgun · вход через браузер${state.clients.length ? ` · клиентов: ${state.clients.length}` : ''}`;
      } catch (error) { state.mgState = 'error'; sub.textContent = `✕ Mailgun: ${error.message}`; }
      paint();
    }
    async function load() {
      if (loginMode()) return loadLogin();
      if (o.loginOnly) { sub.textContent = 'Нужен RetKit UCC Export 0.27+ — обновите расширение в Tampermonkey'; paint(); return; }
      if (!MG() && !state.extChecked) {
        state.extChecked = true;
        try { const e = await req('/api/inbox/extension'); if (e.available) { state.extUrl = /^https?:/.test(e.url) ? e.url : `${base}${e.url}`; state.extVersion = e.version; } } catch {}
      }
      state.clients = []; state.chosen = new Set(); state.showConnect = false;
      try {
        try { state.status = await req('/api/inbox/status'); } catch (error) {
          if (/404/.test(error.message)) throw new Error('сервер студии старый — перезапустите студию (npm start), инбокс-тесты появились в новой версии');
          throw error;
        }
        const st = state.status;
        sub.textContent = !st.configured ? 'Не подключено — подключите свой Mailgun'
          : `${st.account === 'mock' ? 'Подставной режим (MOCK)' : st.account === 'own' ? 'Ваш Mailgun Inspect' : 'Mailgun Inspect (общий ключ)'}${st.spend ? ` · превью сегодня: осталось ${st.spend.left} из ${st.spend.limit}` : ''}`;
        if (st.configured) {
          try {
            state.clients = (await req('/api/inbox/clients')).clients;
            state.chosen = new Set(state.clients.filter((c) => c.isDefault).map((c) => c.id));
          } catch (error) { sub.textContent = `✕ Mailgun: ${error.message}`; }
        }
      } catch (error) { sub.textContent = `✕ ${error.message}`; }
      paint();
    }
    async function loadLocales() {
      try { state.locales = (await o.getLocales(state.mode)).filter((l) => String(l.html || '').trim() || typeof l.load === 'function'); } catch (error) { sub.textContent = `✕ письмо: ${error.message}`; }
      state.chosenLoc = new Set([...state.chosenLoc].filter((c) => state.locales.some((l) => l.code === c)));
    }
    (async () => {
      // Письмо читаем независимо от Mailgun: локали видны, даже если Mailgun не подключён.
      await loadLocales();
      const cur = String(o.current || '').toLowerCase();
      const first = state.locales.find((l) => l.code.toLowerCase() === cur) || state.locales.find((l) => /^en/i.test(l.code)) || state.locales[0];
      if (first) state.chosenLoc.add(first.code);
      if (!MG()) await new Promise((r) => { const t = setTimeout(r, 1200); root.addEventListener?.('retkit:mailgun-ready', () => { clearTimeout(t); r(); }, { once: true }); });
      await load();
    })();
    return { close };
  }

  root.RetKitInboxTest = { open };
})(typeof unsafeWindow !== 'undefined' ? unsafeWindow : typeof window !== 'undefined' ? window : globalThis); // в Tampermonkey — окно страницы (его видят UCC, MoEngage и студия)


/* ── mailgun-driver.js ── */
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


/* ── direct-link.js ── */
/**
 * src/ucc/direct-link.js — прямая связь агента (Claude / Codex) с RetKit в UCC и MoEngage.
 *
 * Раньше связь шла через маленькое «окно связи» студии, которое надо было держать открытым,
 * отдельно в UCC и отдельно в MoEngage. Теперь:
 *   • личная ссылка человека (…/mcp/<ключ>) запоминается в Tampermonkey один раз — при открытии
 *     любой страницы студии или окна связи («Подключить AI» в любом продукте);
 *   • дальше каждая вкладка UCC и MoEngage сама опрашивает студию по этой ссылке
 *     (POST <студия>/mcp/<ключ>/relay/poll) — окна не нужно.
 * Одну очередь опрашивает одна вкладка на канал (последняя видимая), чтобы команда агента не ушла
 * в забытую фоновую вкладку.
 */
// eslint-disable-next-line no-unused-vars
const RetKitDirect = (() => {
  const LINK = 'retkit.direct.link';
  const LEAD = (channel) => `retkit.direct.leader.${channel}`;
  const LEAD_STALE_MS = 45000;
  const isLocal = (origin) => /\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(String(origin || ''));

  /** Ссылка из текста «для агента» или URL: https://студия/mcp/<48 hex>. */
  function parse(text) {
    const m = /(https?:\/\/[^\s/"']+)\/mcp\/([0-9a-f]{48})/i.exec(String(text || ''));
    return m ? { origin: m[1].replace(/\/+$/, ''), key: m[2].toLowerCase() } : null;
  }

  /** Запомнить ссылку. Облачная студия важнее локальной: до localhost облачный агент не достаёт. */
  function save(gm, link, now = Date.now) {
    if (!link?.key || !link?.origin) return false;
    const cur = gm.get(LINK, null);
    if (cur && cur.key === link.key && cur.origin === link.origin) return false;
    if (isLocal(link.origin) && cur && !isLocal(cur.origin)) return false;
    gm.set(LINK, { origin: link.origin, key: link.key, at: now() });
    return true;
  }

  function request(xhr, url, body, timeout) {
    return new Promise((resolve, reject) => {
      if (!xhr) { reject(new Error('нет GM_xmlhttpRequest')); return; }
      xhr({
        method: 'POST', url, timeout, nocache: true,
        headers: { 'Content-Type': 'application/json' },
        data: JSON.stringify(body),
        onload: (r) => {
          if (r.status === 404) { reject(Object.assign(new Error('ссылка устарела'), { stale: true })); return; }
          try { resolve(JSON.parse(r.responseText || '{}')); } catch { reject(new Error(`студия ответила ${r.status}`)); }
        },
        onerror: () => reject(new Error('студия недоступна')),
        ontimeout: () => reject(new Error('таймаут')),
      });
    });
  }

  /**
   * Запустить опрос для канала.
   * @param {{gm:any, channel:'ucc'|'moengage', tab:string, run:(tool:string,args:object)=>Promise<any>,
   *          status:()=>Promise<any>|any, xhr:Function, openTab?:Function, now?:()=>number,
   *          visible?:()=>boolean, onState?:(s:object)=>void, sleep?:(ms:number)=>Promise<void>, once?:boolean}} o
   */
  function start(o) {
    const now = o.now || Date.now;
    const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const visible = o.visible || (() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
    const state = { online: false, origin: '', error: '', lastAt: 0, leader: false };
    const emit = () => { try { o.onState?.({ ...state }); } catch {} };
    const lead = () => o.gm.get(LEAD(o.channel), null);
    const claim = () => o.gm.set(LEAD(o.channel), { tab: o.tab, at: now() });
    function isLeader() {
      const l = lead();
      if (l && l.tab === o.tab) { claim(); return true; }
      if (!l || now() - (l.at || 0) > LEAD_STALE_MS) { claim(); return true; }
      return false;
    }
    // Ведущая вкладка — последняя, на которую человек посмотрел.
    try {
      if (visible()) claim();
      document.addEventListener('visibilitychange', () => { if (visible()) claim(); });
      window.addEventListener('focus', claim);
      window.addEventListener('pagehide', () => { const l = lead(); if (l?.tab === o.tab) o.gm.del?.(LEAD(o.channel)); });
    } catch {}
    let stopped = false;
    let backoff = 3000;
    (async function loop() {
      while (!stopped) {
        const link = o.gm.get(LINK, null);
        state.leader = isLeader();
        if (!link?.key || !state.leader) {
          if (state.online) { state.online = false; emit(); }
          if (o.once) return;
          await sleep(3000);
          continue;
        }
        const base = `${link.origin}/mcp/${link.key}/relay`;
        try {
          let status = null;
          try { status = await o.status(); } catch {}
          const data = await request(o.xhr, `${base}/poll`, { channel: o.channel, status, claims: true }, 30000);
          backoff = 3000;
          if (!state.online || state.origin !== link.origin) { state.online = true; state.origin = link.origin; state.error = ''; emit(); }
          state.lastAt = now();
          const cmd = data?.command;
          // Сначала «беру»: студия знает, что команда дошла. Отказ — её уже взяла другая вкладка.
          const mine = !cmd?.id || !cmd.claim || (await request(o.xhr, `${base}/result`, { channel: o.channel, id: cmd.id, claim: true }, 15000))?.ok === true;
          if (cmd?.id && mine) {
            let reply;
            try {
              if (cmd.tool === 'open_page') {
                const url = String(cmd.args?.url || '');
                if (!/^https?:\/\//.test(url)) throw new Error('плохой адрес');
                o.openTab?.(url);
                reply = { ok: true, result: { shown: true } };
              } else {
                reply = { ok: true, result: await o.run(String(cmd.tool || ''), cmd.args || {}) };
              }
            } catch (error) {
              reply = { ok: false, error: error?.message || String(error) };
            }
            await request(o.xhr, `${base}/result`, { channel: o.channel, id: cmd.id, ...reply }, 30000).catch(() => {});
          }
          if (o.once) return;
        } catch (error) {
          state.online = false; state.error = error?.message || String(error); emit();
          if (error?.stale) { const cur = o.gm.get(LINK, null); if (cur?.key === link.key) o.gm.del?.(LINK); }
          if (o.once) return;
          await sleep(backoff);
          backoff = Math.min(60000, backoff * 2);
        }
      }
    })();
    return { stop: () => { stopped = true; }, state: () => ({ ...state }) };
  }

  return { LINK, parse, save, start, isLocal };
})();

/* ── ucc-create.js ── */
/* RetKit UCC Export — создание писем в UCC пакетом (команды агента options / create_templates).
 *
 * Как создаётся письмо: копией письма-образца (POST <api>/<образец>/copy — тот же
 * вызов, что кнопка «Copy» в UCC и служебная копия для тестов) с новым именем и
 * параметрами; не вышло — прямым созданием (POST /api/email/templates). Дальше —
 * обычная заливка: недостающие локали + в каждую код и Subject (pushInner).
 * Письмо с таким же именем на стенде уже есть — не создаём второе, а обновляем его.
 * «Set as Ready» не нажимаем никогда. Перед записью — одно окно на весь пакет.
 */
(function uccCreateModule(root) {
  const API = '/api/email/templates';
  const PARAM_KEYS = ['brand_id', 'company_id', 'microservice_name', 'email_category_id', 'email_sender_id'];
  const presetKeyOf = (tpl) => Object.keys(tpl || {}).find((k) => /preset/i.test(k) && /_id$/.test(k)) || '';
  const hostOf = (env) => (String(env || 'int').toLowerCase() === 'prod' ? 'ucc.iqoption.com' : 'ucc.int.iqoption.com');
  const nameOf = (x) => (x && typeof x === 'object' ? x.name || x.title || x.Title || x.Name || x.short_name || '' : '');
  const STATUS = { 1: 'Draft', 3: 'Ready' };
  const DICT_KINDS = [['companies', /compan/i], ['microservices', /micro-?_?service/i], ['categories', /categor/i], ['brands', /brand/i]];
  const kindOf = (key) => DICT_KINDS.find(([, re]) => re.test(String(key || '')))?.[0] || '';

  /** Справочники из ответа UCC (/api/init и списки фильтров): вид списка — по имени поля или адреса. */
  function collectDicts(value, key, out, brandId = null, depth = 0) {
    if (!value || typeof value !== 'object' || depth > 5) return;
    if (Array.isArray(value)) {
      const kind = kindOf(key);
      for (const x of value) {
        if (kind === 'microservices') {
          const name = typeof x === 'string' ? x : x?.Name || x?.name || '';
          if (name) out.microservices.set(name, (typeof x === 'object' && (x.Title || x.title)) || out.microservices.get(name) || '');
          continue;
        }
        if (!x || typeof x !== 'object') continue;
        const id = x.id ?? x.Id;
        if (kind && id != null && nameOf(x)) {
          const prev = out[kind].get(String(id)) || {};
          const own = x.brand_id ?? (kind === 'companies' ? brandId : null) ?? prev.brand_id ?? null;
          out[kind].set(String(id), { id, name: nameOf(x), ...(kind === 'companies' ? { brand_id: own } : {}) });
        }
        const inner = kind === 'brands' && id != null ? id : brandId;
        for (const [k, v] of Object.entries(x)) if (v && typeof v === 'object') collectDicts(v, k, out, inner, depth + 1);
      }
      return;
    }
    for (const [k, v] of Object.entries(value)) if (v && typeof v === 'object') collectDicts(v, /^(data|items|results|list)$/.test(k) ? key : k, out, brandId, depth + 1);
  }

  function make({ uccApi, getLocaleCatalog, pushInner, asList, uccUrl, envName, confirmPlan, pageApiUrls = () => [] }) {
    async function recent(api, pages = 3) {
      const out = [];
      for (let p = 1; p <= pages; p += 1) {
        const list = asList(await api.get(`${API}?page=${p}&perpage=100&sort_order=descend&sort_by=updated_at`));
        out.push(...list);
        if (list.length < 100) break;
      }
      return out;
    }

    async function sendersOf(api, brand_id) {
      for (const url of [`/api/email/senders/?brand_id=${brand_id}`, '/api/email/senders']) {
        try {
          const list = asList(await api.get(url)).map((s) => ({ id: s.id, name: [s.email || s.address || '', s.name || ''].filter(Boolean).join(' · '), brand_id: s.brand_id ?? null }))
            .filter((s) => s.brand_id == null || String(s.brand_id) === String(brand_id));
          if (list.length) return list;
        } catch {}
      }
      return [];
    }

    /** Полные справочники стенда: /api/init + те же адреса, из которых страница UCC наполняет свои фильтры. */
    async function dictionaries(api, host) {
      const out = { brands: new Map(), companies: new Map(), microservices: new Map(), categories: new Map() };
      const urls = ['/api/init', '/api/email/categories', ...pageApiUrls(host).filter((u) => kindOf(u.split('?')[0]))];
      await Promise.all([...new Set(urls)].slice(0, 12).map(async (url) => {
        try { collectDicts(await api.get(url), url.split('?')[0].split('/').pop(), out); } catch {}
      }));
      return out;
    }

    const dictCache = {};
    async function dictionariesOnce(api, host) {
      dictCache[host] = dictCache[host] || await dictionaries(api, host);
      return dictCache[host];
    }
    /** Параметры словами — для окна подтверждения (человек не обязан знать id). */
    function labelsOf(dict, base) {
      const name = (kind, id) => (id == null ? '' : dict[kind].get(String(id))?.name || `#${id}`);
      return { brand: name('brands', base.brand_id), company: name('companies', base.company_id), category: name('categories', base.email_category_id) };
    }

    /**
     * Что можно выбрать на стенде: бренды, компании, микросервисы, категории, отправители (brand_id), пресеты,
     * локали + готовые наборы из писем. only: 'senders' — быстро, только отправители бренда.
     */
    async function options({ env = 'int', brand_id, only } = {}) {
      const host = hostOf(env);
      const api = uccApi(host);
      if (only === 'senders') return { env: envName(host), brand_id, senders: brand_id == null ? [] : await sendersOf(api, brand_id) };
      const [list, dict, catalog, presetList, senders] = await Promise.all([
        recent(api, 3), dictionariesOnce(api, host), getLocaleCatalog(host),
        api.get('/api/email/presets?page=1&perpage=100&sort_order=descend&sort_by=updated_at').then(asList).catch(() => []),
        brand_id != null ? sendersOf(api, brand_id) : [],
      ]);
      const micro = new Map(); const combos = new Map();
      // Письма дополняют справочники: чего нет в списках стенда, но уже используется.
      for (const t of list) {
        if (t.brand_id != null && !dict.brands.get(String(t.brand_id))?.name) dict.brands.set(String(t.brand_id), { id: t.brand_id, name: nameOf(t.brand) || t.brand_name || '' });
        if (t.company_id != null) {
          const known = dict.companies.get(String(t.company_id));
          dict.companies.set(String(t.company_id), { id: t.company_id, name: known?.name || nameOf(t.company) || t.company_name || '', brand_id: known?.brand_id ?? t.brand_id ?? null });
        }
        const service = t.microservice_name || t.microservice?.Name || '';
        if (service) {
          micro.set(service, (micro.get(service) || 0) + 1);
          if (!dict.microservices.get(service)) dict.microservices.set(service, t.microservice?.Title || '');
        }
        const key = [t.brand_id, t.company_id, service, t.email_category_id, t.email_sender_id].join('|');
        if (!combos.has(key)) combos.set(key, { like: t.id, example: t.name, brand_id: t.brand_id, company_id: t.company_id ?? null, microservice_name: service, email_category_id: t.email_category_id, email_sender_id: t.email_sender_id, count: 0 });
        combos.get(key).count += 1;
      }
      const byName = (a, b) => String(a.name).localeCompare(String(b.name));
      const services = [...dict.microservices.keys()].sort((a, b) => (micro.get(b) || 0) - (micro.get(a) || 0) || a.localeCompare(b));
      return {
        env: envName(host), host,
        brands: [...dict.brands.values()].sort(byName),
        companies: [...dict.companies.values()].sort(byName),
        microservices: services,
        microserviceTitles: Object.fromEntries(services.filter((n) => dict.microservices.get(n)).map((n) => [n, dict.microservices.get(n)])),
        categories: [...dict.categories.values()].sort(byName),
        senders, presets: presetList.map((p) => ({ id: p.id, name: p.name, brand_id: p.brand_id ?? null })),
        locales: Object.keys(catalog).sort(),
        sets: [...combos.values()].sort((a, b) => b.count - a.count).slice(0, 25),
        note: 'Проще всего: like = id письма с нужными параметрами (из sets) — новое письмо возьмёт его бренд, компанию, микросервис, категорию, отправителя и пресет. Поля params переопределяют отдельные значения, null — «без значения». Новое письмо — всегда Draft.',
      };
    }

    const serviceOf = (t) => t?.microservice_name || t?.microservice?.Name || '';
    /**
     * Все письма стенда с этим именем. Имя в UCC не уникально: «fraud» есть у десятков брендов
     * и компаний, поэтому какое из них «то самое», решает sameMail. cache — на один вызов create.
     */
    async function findByName(api, name, cache = {}) {
      const exact = (list) => list.filter((t) => t.name === name);
      const q = String(name).toLowerCase();
      for (const key of ['name', 'search']) {
        try {
          const list = asList(await api.get(`${API}?page=1&perpage=100&${key}=${encodeURIComponent(name)}`));
          // Стенд понял фильтр — значит, лишних имён в ответе нет и страница одна.
          if (list.length && list.length < 100 && list.every((t) => String(t.name || '').toLowerCase().includes(q)) && exact(list).length) return exact(list);
        } catch {}
      }
      if (!cache.all) {
        cache.all = [];
        for (let page = 1; page <= 60; page += 5) {
          const lists = await Promise.all([0, 1, 2, 3, 4].map((i) => api.get(`${API}?page=${page + i}&perpage=100&sort_order=descend&sort_by=updated_at`).then(asList)));
          for (const list of lists) cache.all.push(...list);
          if (lists.some((list) => list.length < 100)) break;
        }
      }
      const seen = new Set();
      return exact(cache.all).filter((t) => !seen.has(t.id) && seen.add(t.id));
    }
    /** То же письмо: совпали и бренд, и компания, и микросервис. */
    const sameMail = (t, base) => ['brand_id', 'company_id'].every((k) => String(t[k] ?? '') === String(base[k] ?? '')) && serviceOf(t) === String(base.microservice_name || '');

    async function pickDonor(api, like, params) {
      if (like != null && like !== '') {
        if (/^\d+$/.test(String(like))) return api.get(`${API}/${like}`);
        const hits = await findByName(api, String(like));
        const hit = hits.find((t) => params.brand_id != null && String(t.brand_id) === String(params.brand_id)) || hits[0];
        if (!hit) throw new Error(`письмо-образец «${like}» не найдено`);
        return api.get(`${API}/${hit.id}`);
      }
      const list = await recent(api, 3);
      // Самое похожее письмо: бренд обязателен, дальше — сколько параметров совпало.
      const score = (t) => PARAM_KEYS.filter((k) => params[k] != null && String(t[k]) === String(params[k])).length;
      const hit = list.filter((t) => params.brand_id == null || String(t.brand_id) === String(params.brand_id)).sort((a, b) => score(b) - score(a))[0]
        || (params.brand_id != null && params.email_sender_id != null && params.microservice_name ? list[0] : null);
      if (!hit) throw new Error('не нашёл письмо-образец: укажите like (id письма с нужными параметрами) — ucc_options покажет наборы');
      return api.get(`${API}/${hit.id}`);
    }

    function cleanName(s) { return String(s || '').trim().replace(/\s+/g, '_').slice(0, 120); }

    /**
     * args: { env: 'int'|'prod', like?, params?: {brand_id, company_id, microservice_name, email_category_id, email_sender_id, preset_id},
     *         items: [{ name, locales: [{ code, subject, html }], params?: { microservice_name } }], dryRun? }
     * microservice_name письма важнее общего. Письмо обновляется, только если совпали имя, бренд, компания и микросервис.
     */
    async function create(args = {}, confirm = confirmPlan) {
      const host = hostOf(args.env);
      const env = envName(host);
      const api = uccApi(host);
      const items = (Array.isArray(args.items) ? args.items : []).map((it) => ({ name: cleanName(it.name), locales: (it.locales || []).map((l) => ({ code: String(l.code || '').toLowerCase(), subject: String(l.subject || ''), html: String(l.html || '') })).filter((l) => l.code && l.html), service: String(it.params?.microservice_name || '') }));
      if (!items.length) throw new Error('нет писем (items)');
      for (const it of items) if (!it.name) throw new Error('у письма нет имени');
      // Из окна студии id приходят строкой («5»), а UCC ждёт число.
      const params = Object.fromEntries(Object.entries(args.params || {}).map(([k, v]) => [k, /_id$/.test(k) && typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v]));
      // Свой микросервис у каждого письма: общий тогда необязателен.
      if (!params.microservice_name && items.every((it) => it.service)) params.microservice_name = items[0].service;
      const donor = await pickDonor(api, args.like, params);
      const presetKey = presetKeyOf(donor);
      const base = {};
      for (const k of PARAM_KEYS) if (donor[k] != null) base[k] = donor[k];
      if (presetKey && donor[presetKey] != null) base[presetKey] = donor[presetKey];
      const has = (k) => params[k] !== undefined && params[k] !== '';
      // Другой бренд — компания, отправитель и пресет образца к нему не относятся.
      if (has('brand_id') && String(params.brand_id) !== String(donor.brand_id)) for (const k of ['company_id', 'email_sender_id', presetKey]) delete base[k];
      for (const k of PARAM_KEYS) if (has(k)) base[k] = params[k]; // null — «без компании»
      if (has('preset_id')) base[presetKey || 'preset_id'] = params.preset_id;
      for (const k of Object.keys(base)) if (base[k] === null && donor[k] == null) delete base[k]; // у образца этого и так нет
      const lost = [['brand_id', 'бренд'], ['microservice_name', 'микросервис'], ['email_sender_id', 'отправитель']].filter(([k]) => base[k] == null || base[k] === '').map(([, t]) => t);
      if (lost.length) throw new Error(`не выбрано: ${lost.join(', ')}`);
      const catalog = await getLocaleCatalog(host);

      // План: что создаём, что обновляем (имя уже есть), каких локалей нет в UCC.
      const plan = [];
      const cache = {};
      for (const it of items) {
        const own = { ...base, microservice_name: it.service || base.microservice_name };
        const named = await findByName(api, it.name, cache);
        const hits = named.filter((t) => sameMail(t, own));
        if (hits.length > 1) throw new Error(`писем «${it.name}» с такими же брендом, компанией и микросервисом несколько: ${hits.map((t) => `#${t.id}`).join(', ')} — дайте своему другое имя`);
        const exist = hits[0];
        const unknown = it.locales.filter((l) => catalog[l.code] == null).map((l) => l.code);
        plan.push({ ...it, base: own, namesakes: named.length - hits.length, exist: exist ? { id: exist.id, status: exist.status_id } : null, unknown });
      }
      const seen = new Set();
      for (const p of plan) { if (seen.has(p.name)) throw new Error(`два письма с одним именем «${p.name}»`); seen.add(p.name); }
      const summary = {
        env, host, donor: { id: donor.id, name: donor.name },
        params: base,
        labels: labelsOf(await dictionariesOnce(api, host), base),
        items: plan.map((p) => ({ name: p.name, microservice: p.base.microservice_name, namesakes: p.namesakes, action: p.exist ? `обновить #${p.exist.id}` : 'создать', ...(p.exist ? { id: p.exist.id, status: STATUS[p.exist.status] || String(p.exist.status ?? ''), url: uccUrl(host, 'email', p.exist.id) } : {}), locales: p.locales.map((l) => l.code), unknown: p.unknown })),
      };
      if (args.dryRun) return { dryRun: true, ...summary };

      const ok = await confirm(summary);
      if (!ok) return { cancelled: true, ...summary };

      const results = [];
      for (const p of plan) {
        const r = { name: p.name, env };
        try {
          let id = p.exist?.id;
          if (!id) {
            const wanted = p.locales.map((l) => catalog[l.code]).filter((x) => x != null).map((locale_id) => ({ locale_id }));
            const body = { name: p.name, ...p.base, locales: wanted };
            const attempts = [
              () => api.send('POST', `${API}/${donor.id}/copy`, body),
              () => api.send('POST', `${API}/${donor.id}/copy`, { ...body, locales: (donor.locales || []).map((l) => ({ locale_id: l.locale_id })) }),
              () => api.send('POST', API, body),
            ];
            const errors = [];
            let created = null;
            for (const go of attempts) {
              try { created = await go(); break; } catch (error) { errors.push(error.message); }
            }
            if (!created && errors.length === attempts.length) throw new Error(`UCC не создал письмо: ${errors.join(' | ')}`);
            id = created?.id ?? created?.data?.id ?? created?.template?.id ?? (await findByName(api, p.name)).find((t) => sameMail(t, p.base))?.id;
            if (!id) throw new Error('UCC создал письмо, но не вернул id — найдите его по имени в UCC');
            r.created = true;
          }
          r.id = id;
          r.url = uccUrl(host, 'email', id);
          const pushed = await pushInner({ host, kind: 'email', id }, p.locales, { report: () => {}, ask: () => true, fromName: p.name });
          r.ok = pushed?.ok || []; r.failed = pushed?.failed || []; r.skipped = pushed?.skipped || []; r.warn = pushed?.warn || [];
          // Что получилось на самом деле: статус, параметры, лишние локали образца.
          try {
            const now = await api.get(`${API}/${id}`);
            r.status = STATUS[now.status_id] || String(now.status_id ?? '');
            if (r.created) {
              const mine = new Set(p.locales.map((l) => String(catalog[l.code])));
              const extra = (now.locales || []).filter((l) => !mine.has(String(l.locale_id))).map((l) => String(l.locale?.short_name || l.locale_id).toLowerCase());
              if (extra.length) r.extraLocales = extra;
              const differ = PARAM_KEYS.filter((k) => k in p.base && now[k] !== undefined && String(now[k] ?? '') !== String(p.base[k] ?? ''));
              if (differ.length) r.paramsDiffer = differ.map((k) => `${k}: в UCC ${now[k]}, просили ${p.base[k]}`);
            }
          } catch {}
        } catch (error) {
          r.error = error?.message || String(error);
        }
        results.push(r);
      }
      return { env, donor: summary.donor, params: base, results, note: '«Set as Ready» не нажимался — статус меняет человек.' };
    }

    return { options, create, hostOf, presetKeyOf };
  }

  root.RetKitUccCreate = { make, hostOf, presetKeyOf };
})(typeof window !== 'undefined' ? window : globalThis);

/* ── confirm-bus.js ── */
/* RetKit UCC Export — окно «Создать письма?» во всех открытых вкладках UCC.
 *
 * Команду из студии забирает одна вкладка UCC, а человек может смотреть на другую — и
 * раньше окна не видел. Вопрос идёт через хранилище Tampermonkey во все вкладки, ответ
 * можно дать в любой; пишет в UCC по-прежнему только вкладка, которая взяла команду.
 */
const RetKitConfirmBus = (() => {
  const KEY = 'retkit.ucc.confirm';
  const ALIVE = 'retkit.ucc.confirm.alive';
  const LIVE_MS = 90000; // фоновой вкладке браузер даёт таймер раз в минуту

  /**
   * @param {{ gm:any, tab:string, show:(sum:object, answer:(yes:boolean)=>void)=>(()=>void),
   *   wait:(text:string)=>(()=>void), now?:()=>number, every?:Function, stopEvery?:Function, later?:Function }} o
   *   show рисует окно, wait — строку «готовлю»; оба возвращают функцию «убрать».
   */
  function make({ gm, tab, show, wait, now = Date.now, every = setInterval, stopEvery = clearInterval, later = setTimeout }) {
    let shown = null; // { id, hide }
    let mine = null; // { id, done }
    const hide = () => { try { shown?.hide(); } catch {} shown = null; };
    const answer = (id, yes) => {
      if (mine?.id === id) mine.done(yes);
      else gm.set(KEY, { id, state: yes ? 'yes' : 'no', by: tab, ts: now() });
      hide();
    };
    function draw(v) {
      if (shown?.id === v.id && shown.state === v.state) return;
      hide();
      if (v.state === 'prep') shown = { id: v.id, state: v.state, hide: wait(v.text || 'RetKit готовит список писем…') };
      if (v.state === 'ask') shown = { id: v.id, state: v.state, hide: show(v.sum, (yes) => answer(v.id, yes)) };
    }
    gm.on(KEY, (v, remote) => {
      if (!remote || !v?.id) return;
      if (v.state === 'yes' || v.state === 'no') { if (mine?.id === v.id) mine.done(v.state === 'yes'); if (shown?.id === v.id) hide(); return; }
      if (v.state === 'end') { if (shown?.id === v.id) hide(); return; }
      draw(v);
    });
    // Вкладку открыли или обновили, пока вопрос ждёт ответа в другой.
    const waiting = gm.get(KEY, null);
    if (waiting?.state === 'ask' && waiting.by !== tab && now() - (gm.get(ALIVE, 0) || 0) < LIVE_MS) draw(waiting);

    /** Начали готовить план: сразу видно, что UCC получил команду. Возвращает «закончили». */
    function preparing(text) {
      const v = { id: `${tab}-${now()}`, state: 'prep', text, by: tab, ts: now() };
      gm.set(KEY, v); draw(v);
      return () => { const cur = gm.get(KEY, null); if (cur?.id === v.id) gm.set(KEY, { id: v.id, state: 'end', by: tab, ts: now() }); if (shown?.id === v.id) hide(); };
    }
    /** Спросить человека во всех вкладках. 8 минут без ответа — «нет». */
    function ask(sum) {
      return new Promise((resolve) => {
        const v = { id: `${tab}-${now()}-ask`, state: 'ask', sum, by: tab, ts: now() };
        const beat = () => gm.set(ALIVE, now());
        beat();
        const timer = every(beat, 5000);
        mine = { id: v.id, done: (yes) => {
          if (mine?.id !== v.id) return;
          mine = null; stopEvery(timer); hide();
          gm.set(KEY, { id: v.id, state: 'end', by: tab, ts: now() });
          resolve(Boolean(yes));
        } };
        gm.set(KEY, v); draw(v);
        later(() => { if (mine?.id === v.id) mine.done(false); }, 8 * 60000);
      });
    }
    /** Вкладка закрывается — её вопрос больше некому выполнить. */
    function leave() { if (mine) mine.done(false); }
    return { ask, preparing, leave };
  }
  return { make, KEY, ALIVE };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = RetKitConfirmBus;

/* ── dock.js ── */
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


/* ── placeholder-qa.js ── */
/*
 * RetKit Placeholder QA — проверка плейсхолдеров письма UCC по всем локалям.
 *
 *   analyze(html, registry)   → токены, ошибки (строка, кусок кода, подсказка)
 *   render(html, opts)        → «аналог конечного письма»: плейсхолдеры заменены
 *                               тестовыми значениями, сломанные — красным
 *   compareLocales(locales)   → расхождения плейсхолдеров между локалями
 *   localeChecks(locales)     → пустые локали, Subject (пробелы, не переведён), пропавшие плейсхолдеры
 *   safePreview(html)         → превью без запросов наружу (CSP, без пикселей)
 *   openInspector(opts)       → окно поверх страницы: локали слева, письмо, ошибки
 *
 * Только чтение. Ничего не отправляет наружу, ИИ не нужен: правила + парсер секций.
 * Синтаксис — Mustache, как в UCC: {{var}}, {{{raw}}}, {{&raw}}, {{! комментарий }},
 * {{#sec}}…{{/sec}}, {{^sec}}…{{/sec}}, {{embedded.x}}. Истинность секций — как в mustache.js.
 * Отчёт по группам: синтаксис / контракт / содержимое локали / симуляция пустых (не ошибка).
 */
(function (root) {
  'use strict';

  // Словарь известных плейсхолдеров: ключ → тестовое значение. Собран из писем UCC
  // (loyalty, cashback, 2fa, withdrawal…). Дополняется прямо в окне («+ в словарь»).
  const DEFAULT_REGISTRY = {
    level_name: { mock: 'Gold', optional: true, note: 'название уровня; у уровня без бейджа приходит пустым' },
    level_number: { mock: '2', note: 'номер уровня' },
    level_gift_boxes_quantity: { mock: '3', note: 'кол-во гифт-боксов' },
    level_gift_boxes_visible: { mock: true, type: 'bool', note: 'показывать блок гифт-боксов' },
    cashback_visible: { mock: true, type: 'bool', note: 'показывать блок кэшбэка' },
    cashback_rate_percent: { mock: '5', note: '% кэшбэка' },
    cashback_amount: { mock: '$25.00', note: 'сумма кэшбэка' },
    expires_at: { mock: '31.12.2026', note: 'срок действия' },
    withdrawal_amount: { mock: '$100.00', note: 'сумма вывода' },
    code: { mock: '482913', note: 'код подтверждения' },
    period_start: { mock: '01.12.2026', note: 'начало периода кэшбэка' },
    period_end: { mock: '07.12.2026', note: 'конец периода кэшбэка' },
    month_gift_boxes_visible: { mock: true, type: 'bool', note: 'показывать ежемесячные гифт-боксы' },
    month_gift_boxes_quantity: { mock: '2', note: 'кол-во ежемесячных гифт-боксов' },
    withdrawals_is_standard: { mock: false, type: 'bool', note: 'вывод: стандартный' },
    withdrawals_is_fast: { mock: true, type: 'bool', note: 'вывод: быстрый' },
    withdrawals_is_instant: { mock: false, type: 'bool', note: 'вывод: мгновенный' },
    personal_manager_is_personal: { mock: true, type: 'bool', note: 'персональный менеджер' },
    personal_manager_is_elite: { mock: false, type: 'bool', note: 'элитный менеджер' },
    'embedded.company_address': { mock: 'IQ Option Ltd, 41 Nevis Street, Saint Vincent and the Grenadines', note: 'футер' },
    'embedded.risk_warning': { mock: 'General Risk Warning: the financial products offered by the company carry a high level of risk…', note: 'футер' },
    'embedded.company_terms_link': { mock: 'https://iqoption.com/terms', type: 'link', note: 'футер' },
    'embedded.unsubscribe_link': { mock: 'https://iqoption.com/unsubscribe', type: 'link', note: 'футер' },
    'embedded.company_email': { mock: 'support@iqoption.com', note: 'email поддержки' },
    'embedded.domain': { mock: 'https://iqoption.com', type: 'link', note: 'домен бренда' },
    'embedded.brand_name': { mock: 'IQ Option', note: 'бренд' },
  };

  // Устаревшие ключи: бэкенд их больше не передаёт. Ключ → на что заменить.
  const DEPRECATED = {
    boxes_count: 'level_gift_boxes_quantity',
  };

  // Контракт письма: какие переменные передаёт сервис именно этому шаблону UCC.
  // Ключ ищется в имени шаблона (loyalty-program.welcome.email и т. п.).
  // {{embedded.*}} подставляет платформа — разрешены всегда.
  // Чего нет в контракте письма — ошибка, даже если ключ есть в общем словаре
  // (так «As a {{level_name}} trader» в cashback-credited выходит «As a  trader»).
  const CONTRACTS = {
    'loyalty-program.gift-box-level-up': ['level_name', 'level_number', 'level_gift_boxes_quantity', 'expires_at'],
    'loyalty-program.gift-box-monthly': ['level_name', 'level_number', 'expires_at'],
    'loyalty-program.welcome': ['level_name', 'level_number', 'cashback_visible', 'cashback_rate_percent', 'level_gift_boxes_visible', 'level_gift_boxes_quantity', 'month_gift_boxes_visible', 'month_gift_boxes_quantity', 'withdrawals_is_standard', 'withdrawals_is_fast', 'withdrawals_is_instant', 'personal_manager_is_personal', 'personal_manager_is_elite'],
    'cashback.cashback-credited': ['cashback_amount', 'cashback_rate_percent', 'period_start', 'period_end'],
    'cashback.cashback-reminder': ['cashback_amount'],
  };
  function contractFor(name, contracts = CONTRACTS) {
    const n = String(name || '').toLowerCase().replace(/[_\s]+/g, '-');
    const hit = Object.keys(contracts).sort((a, b) => b.length - a.length).find((k) => n.includes(k.toLowerCase()) || n.includes(k.toLowerCase().replace(/^[^.]+\./, '')));
    return hit ? { name: hit, keys: contracts[hit] } : null;
  }

  // Группы в отчёте: синтаксис / контракт письма / содержимое локали / симуляция (не ошибка).
  const CAT = {
    braces: 'syntax', case: 'syntax', typo: 'syntax', unknown: 'syntax', section: 'syntax', spaces: 'syntax', unverified: 'syntax',
    deprecated: 'contract', contract: 'contract', missing: 'contract',
    empty: 'content', subject: 'content', link: 'links', image: 'links',
    optional: 'sim',
  };
  const CAT_TITLE = { syntax: 'Синтаксис', contract: 'Контракт письма', content: 'Содержимое локали', links: 'Ссылки и картинки', sim: 'Симуляция: если значение пустое (не ошибка)' };
  const CATS = ['syntax', 'contract', 'content', 'links', 'sim'];

  /**
   * Ссылки и картинки одной локали: пустой/«#» href, javascript:, http вместо https,
   * пробелы в адресе, относительные адреса; картинки без src, по http, без alt.
   * Плейсхолдер в адресе ({{embedded.unsubscribe_link}}) — это нормально.
   */
  function linkChecks(html) {
    const src = String(html || '');
    const scan = blankNonContent(src);
    const out = [];
    const add = (level, type, index, raw, message, fix = null) => out.push({ level, type, cat: 'links', message, line: lineAt(src, index), raw, snippet: snippetAt(src, index, raw.length), fix, index });
    const attr = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')); return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null; };
    const isTpl = (u) => /^\s*\{\{/.test(u);
    for (const m of scan.matchAll(/<a\b[^>]*>/gi)) {
      const tag = src.slice(m.index, m.index + m[0].length);
      const href = attr(tag, 'href');
      if (href == null) continue; // якорь без href — не ссылка
      const h = href.trim();
      if (!h || h === '#') {
        // Обёртка вокруг одной картинки (<a href="#"><img></a>) — частый приём вёрстки, не кнопка: пропускаем.
        const close = scan.indexOf('</a>', m.index);
        const inner = close > 0 ? src.slice(m.index + m[0].length, close) : '';
        const text = inner.replace(/<[^>]*>/g, '').replace(/&nbsp;|&zwnj;|\s/g, '');
        if (text) add('error', 'link', m.index, tag, `Пустая ссылка (href ${h ? '«#»' : 'пустой'}) на «${text.slice(0, 40)}» — кнопка никуда не ведёт.`);
      }
      else if (/^javascript:/i.test(h)) add('error', 'link', m.index, tag, 'Ссылка javascript: — почтовые клиенты её вырежут.');
      else if (isTpl(h) || /^(mailto|tel):/i.test(h)) { /* плейсхолдер или почта/телефон — ок */ }
      else if (/^http:\/\//i.test(h)) add('warn', 'link', m.index, tag, `Ссылка по http: ${h.slice(0, 80)} — нужен https.`, h.replace(/^http:/i, 'https:'));
      else if (!/^https:\/\//i.test(h)) add('error', 'link', m.index, tag, `Относительная или битая ссылка: «${h.slice(0, 80)}» — в письме не откроется.`);
      if (h && /\s/.test(h.replace(/\{\{[^}]*\}\}/g, ''))) add('error', 'link', m.index, tag, `Пробел в адресе ссылки: «${h.slice(0, 80)}».`, h.replace(/\s+/g, ''));
    }
    const noAlt = [];
    for (const m of scan.matchAll(/<img\b[^>]*>/gi)) {
      const tag = src.slice(m.index, m.index + m[0].length);
      const s = (attr(tag, 'src') || '').trim();
      if (!s) add('error', 'image', m.index, tag, 'Картинка без src — будет пустое место или «битая» иконка.');
      else if (isTpl(s) || /^data:/i.test(s)) { /* ок */ }
      else if (/^http:\/\//i.test(s)) add('warn', 'image', m.index, tag, `Картинка по http — Gmail и Apple Mail могут не показать: ${s.slice(0, 80)}`, s.replace(/^http:/i, 'https:'));
      else if (!/^https:\/\//i.test(s)) add('error', 'image', m.index, tag, `Относительный адрес картинки «${s.slice(0, 80)}» — в письме не загрузится.`);
      if (attr(tag, 'alt') == null) noAlt.push(m.index);
    }
    // Без alt — одной строкой на локаль и как справка: в наших шаблонах это норма вёрстки, не ошибка.
    if (noAlt.length) out.push({ level: 'info', type: 'image', cat: 'links', message: `Картинок без alt: ${noAlt.length} — при выключенных картинках на их месте будет пусто.`, line: lineAt(src, noAlt[0]), raw: '', snippet: '', fix: null, index: noAlt[0] });
    return out;
  }

  // Верифицирован: встроенный ключ (сверен с разработкой) или отмечен «✓ сверено» в окне.
  // Добавленный вручную или импортом без отметки — не верифицирован: жёлтым.
  function isVerified(key, registry = DEFAULT_REGISTRY) {
    const r = registry[key];
    if (!r) return false;
    if (r.verified === true) return true;
    if (r.verified === false) return false;
    return Boolean(DEFAULT_REGISTRY[key]) && r === DEFAULT_REGISTRY[key];
  }

  // Правильный токен: {{key}}, {{#key}}, {{^key}}, {{/key}}, {{{key}}}. Пробелы внутри допускаем, но предупреждаем.
  const TOKEN_RE = /\{\{(\{?)[ \t]*([#^\/!&]?)[ \t]*([A-Za-z_][\w.\-]*)[ \t]*(\}?)\}\}/g;

  /** <style>, <script> и обычные комментарии не проверяем (в CSS тоже фигурные скобки) — пробелы вместо них, позиции сохраняются. */
  function blankNonContent(html) {
    return String(html).replace(/<style\b[\s\S]*?<\/style>|<script\b[\s\S]*?<\/script>|<!--(?!\[if)[\s\S]*?-->/gi, (m) => m.replace(/[^\n]/g, ' '));
  }
  function lineAt(html, index) {
    let n = 1;
    for (let i = 0; i < index && i < html.length; i += 1) if (html.charCodeAt(i) === 10) n += 1;
    return n;
  }
  function snippetAt(html, index, len) {
    const a = Math.max(0, index - 40);
    const b = Math.min(html.length, index + len + 40);
    return (a > 0 ? '…' : '') + html.slice(a, b).replace(/\s+/g, ' ') + (b < html.length ? '…' : '');
  }
  function lev(a, b) {
    if (Math.abs(a.length - b.length) > 3) return 9;
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j += 1) d[0][j] = j;
    for (let i = 1; i <= a.length; i += 1) {
      for (let j = 1; j <= b.length; j += 1) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
    }
    return d[a.length][b.length];
  }
  function suggest(key, registry) {
    const keys = Object.keys(registry);
    const lower = keys.find((k) => k.toLowerCase() === String(key).toLowerCase());
    if (lower) return { kind: 'case', to: lower };
    let best = null;
    let bestD = 3;
    for (const k of keys) {
      const d = lev(String(key).toLowerCase(), k.toLowerCase());
      if (d < bestD) { bestD = d; best = k; }
    }
    return best ? { kind: 'typo', to: best } : null;
  }

  /**
   * Разбор письма. Возвращает:
   *   tokens: [{ index, length, raw, kind: 'var'|'open'|'inv'|'close'|'broken', key }]
   *   issues: [{ level: 'error'|'warn', type, message, line, raw, snippet, fix }]
   *   keys:   { level_name: 3, '#level_name': 1, … } — для сравнения локалей
   */
  function analyze(html, registry = DEFAULT_REGISTRY, opts = {}) {
    const contract = opts.contract || null;
    const src = String(html || '');
    const tokens = [];
    const issues = [];
    const keys = {};
    // Комментарии Mustache {{! … }} — не плейсхолдеры: в письмо не попадают.
    const scan = blankNonContent(src).replace(/\{\{![\s\S]*?\}\}/g, (m, i) => {
      tokens.push({ index: i, length: m.length, raw: m, kind: 'comment', key: '' });
      return m.replace(/[^\n]/g, ' ');
    });
    const issue = (level, type, index, raw, message, fix) => issues.push({
      level, type, cat: CAT[type] || 'syntax', message, line: lineAt(src, index), raw, snippet: snippetAt(src, index, raw.length), fix: fix || null, index,
    });

    let m;
    TOKEN_RE.lastIndex = 0;
    while ((m = TOKEN_RE.exec(scan))) {
      const raw = src.slice(m.index, m.index + m[0].length);
      const sigil = m[2];
      const key = m[3];
      if ((m[1] === '{') !== (m[4] === '}')) {
        tokens.push({ index: m.index, length: m[0].length, raw, kind: 'broken', key });
        issue('error', 'braces', m.index, raw, `Скобки не парные: ${raw}`, `{{${sigil}${key}}}`);
        continue;
      }
      if (sigil === '!') continue;
      const kind = sigil === '#' ? 'open' : sigil === '^' ? 'inv' : sigil === '/' ? 'close' : 'var';
      // {{{x}}} и {{&x}} — без экранирования HTML (как в Mustache)
      const spaced = /^\{\{\{?[ \t]|[ \t]\}?\}\}$|[#^\/&][ \t]/.test(raw);
      tokens.push({ index: m.index, length: m[0].length, raw, kind, key, unescaped: m[1] === '{' || sigil === '&', spaced });
      const k = (kind === 'var' ? '' : sigil) + key;
      keys[k] = (keys[k] || 0) + 1;
      if (spaced) {
        // В наших письмах плейсхолдеры пишутся без пробелов; пробел — почти всегда опечатка при правке.
        issue('error', 'spaces', m.index, raw, `Пробел внутри скобок: «${raw}» — так не пишем, исправьте`, `{{${sigil}${key}}}`);
      }
      if (DEPRECATED[key]) {
        issue('error', 'deprecated', m.index, raw, `Устаревший ключ ${raw} — сервис его не передаёт, будет пусто. Нужен {{${DEPRECATED[key]}}}`, raw.replace(key, DEPRECATED[key]));
      } else if (!registry[key]) {
        const s = suggest(key, registry);
        if (s && s.kind === 'case') issue('error', 'case', m.index, raw, `Неправильный регистр: ${raw}`, raw.replace(key, s.to));
        else if (s && s.kind === 'typo') issue('error', 'typo', m.index, raw, `Неизвестный плейсхолдер ${raw} — опечатка? Похоже на {{${s.to}}}`, raw.replace(key, s.to));
        else issue('error', 'unknown', m.index, raw, `Неизвестный плейсхолдер ${raw} — его нет в словаре. Значение для проверки можно вписать во вкладке «Значения»`, null);
      } else if (!isVerified(key, registry)) {
        issue('warn', 'unverified', m.index, raw, `${raw} — добавлен вручную и не сверен с разработкой (не верифицирован)`, null);
        if (contract && !/^embedded\./.test(key) && !contract.keys.includes(key)) issue('error', 'contract', m.index, raw, `${raw} не передаётся в письмо ${contract.name} — будет пусто. Ключи этого письма: ${contract.keys.join(', ')}`, null);
      } else if (contract && !/^embedded\./.test(key) && !contract.keys.includes(key)) {
        issue('error', 'contract', m.index, raw, `${raw} не передаётся в письмо ${contract.name} — будет пусто. Ключи этого письма: ${contract.keys.join(', ')}`, null);
      }
    }

    // Сломанные куски: что осталось от {{ и }} после правильных токенов.
    let rest = scan;
    for (const t of tokens) rest = rest.slice(0, t.index) + ' '.repeat(t.length) + rest.slice(t.index + t.length);
    const brokenRes = [
      { re: /\{\{[ \t]*\}\}/g, why: 'Пустые скобки' },
      { re: /\{\{[ \t]*[#^\/]?[A-Za-z_][\w.]*[ \t]+[A-Za-z_][\w. \t]*\}\}/g, why: 'Пробел внутри имени' },
      { re: /\{\{[ \t]*[#^\/]?[A-Za-z_][\w.]*[ \t]*\}(?!\})/g, why: 'Одна закрывающая скобка вместо двух' },
      { re: /(?<![{\w])\{[ \t]*[#^\/]?[A-Za-z_][\w.]*[ \t]*\}\}/g, why: 'Одна открывающая скобка вместо двух' },
      { re: /(?<![{\w#^\/])[#^\/]?[A-Za-z_][\w.]*[ \t]*\}\}/g, why: 'Нет открывающих скобок' },
      { re: /\{\{[^{}<>\n]{0,60}/g, why: 'Не закрыта скобка' },
      { re: /\}\}/g, why: 'Лишние закрывающие скобки' },
    ];
    const taken = [];
    for (const { re, why } of brokenRes) {
      re.lastIndex = 0;
      let b;
      while ((b = re.exec(rest))) {
        if (!b[0].trim()) { re.lastIndex = b.index + 1; continue; }
        const s = b.index;
        const e = s + b[0].length;
        if (taken.some(([x, y]) => s < y && e > x)) continue;
        taken.push([s, e]);
        const raw = src.slice(s, e);
        const name = (raw.match(/[A-Za-z_][\w.]*/) || [''])[0];
        const fixKey = registry[name] ? name : ((suggest(name, registry) || {}).to || name);
        tokens.push({ index: s, length: e - s, raw, kind: 'broken', key: name });
        issue('error', 'braces', s, raw, `${why}: «${raw.trim()}»`, fixKey ? `{{${(raw.match(/[#^\/]/) || [''])[0]}${fixKey}}}` : null);
      }
    }
    tokens.sort((a, b) => a.index - b.index);

    // Секции: {{#a}} … {{/a}} — парность и вложенность.
    const stack = [];
    for (const t of tokens) {
      if (t.kind === 'open' || t.kind === 'inv') stack.push(t);
      else if (t.kind === 'close') {
        const top = stack[stack.length - 1];
        if (!top) issue('error', 'section', t.index, t.raw, `Закрытие ${t.raw} без открытия`, null);
        else if (top.key !== t.key) {
          issue('error', 'section', t.index, t.raw, `Секции перепутаны: открыта {{${top.kind === 'inv' ? '^' : '#'}${top.key}}} (стр. ${lineAt(src, top.index)}), а закрывается ${t.raw}`, `{{/${top.key}}}`);
          stack.pop();
        } else stack.pop();
      }
    }
    for (const s of stack) issue('error', 'section', s.index, s.raw, `Секция ${s.raw} не закрыта — нет {{/${s.key}}}`, `{{/${s.key}}}`);

    // Необязательный ключ (может прийти пустым) вне своей секции {{#key}}…{{/key}} — текст оборвётся.
    const open = [];
    for (const t of tokens) {
      if (t.kind === 'open' || t.kind === 'inv') open.push(t.key);
      else if (t.kind === 'close') { const i = open.lastIndexOf(t.key); if (i >= 0) open.splice(i, 1); }
      else if (t.kind === 'var' && registry[t.key]?.optional && !open.includes(t.key) && !(contract && !contract.keys.includes(t.key))) {
        // Текст вокруг, как его увидит человек: без тегов и обрывков атрибутов.
        const clean = (x) => x.replace(/&[a-z#0-9]*$/i, '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&raquo;|&laquo;|&zwnj;/g, ' ').replace(/&amp;/g, '&').replace(/\{\{[^}]*\}\}/g, '').replace(/\s+/g, ' ');
        let before = src.slice(Math.max(0, t.index - 400), t.index);
        let after = src.slice(t.index + t.length, t.index + t.length + 400);
        if (before.lastIndexOf('<') > before.lastIndexOf('>')) before = before.slice(0, before.lastIndexOf('<'));
        if (before.indexOf('>') >= 0 && (before.indexOf('<') < 0 || before.indexOf('>') < before.indexOf('<'))) before = before.slice(before.indexOf('>') + 1);
        // до границы блока (</p>, </div>, </td>) — дальше уже другой абзац
        before = before.slice(Math.max(before.search(/<\/(?:p|div|td|h\d|li)>|<(?:p|div|td|h\d|li)\b[^>]*>(?![\s\S]*<(?:p|div|td|h\d|li)\b)/i), 0));
        const endBlock = after.search(/<\/?(?:p|div|td|h\d|li)\b/i);
        if (endBlock >= 0) after = after.slice(0, endBlock);
        const shown = `${clean(before).slice(-40)}${clean(after).slice(0, 40)}`.replace(/\s+([.,!?:;)])/g, '$1').replace(/\s+/g, ' ').trim();
        // Не ошибка: обёртку {{#key}} ставят, только где без значения рвётся текст. Здесь — показать, как прочитается.
        issue('info', 'optional', t.index, t.raw, `Если ${t.raw} придёт пустым: «${shown.slice(0, 70)}»`, null);
      }
    }
    issues.sort((a, b) => a.index - b.index);
    return { tokens, issues, keys, sectionsOk: !issues.some((i) => i.type === 'section') };
  }

  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  /**
   * «Аналог конечного письма».
   *   opts.values    { key: value } — свои тестовые значения (иначе mock из словаря)
   *   opts.mode      'filled' | 'empty' — пустые значения: не останется ли «Welcome to !»
   *   opts.sections  { key: true|false|null } — принудительно включить/выключить {{#key}}
   *   opts.highlight подсветить подставленное (зелёным) и пустое (∅); ошибки всегда красным
   */
  function render(html, opts = {}) {
    const registry = opts.registry || DEFAULT_REGISTRY;
    const src = String(html || '');
    const contract = opts.contract || null;
    const a = opts.analysis || analyze(src, registry, { contract });
    // Ключ, который сервис этому письму не передаёт (или устаревший): в реальном письме — пусто.
    const offContract = (key) => Boolean(DEPRECATED[key]) || Boolean(contract && registry[key] && !/^embedded\./.test(key) && !contract.keys.includes(key));
    const own = (key) => opts.values && Object.prototype.hasOwnProperty.call(opts.values, key);
    const valueOf = (key) => {
      if (opts.mode === 'empty') return '';
      if (own(key)) return opts.values[key];
      if (offContract(key)) return '';
      return registry[key] ? registry[key].mock : undefined;
    };
    // Истинность — как в Mustache (mustache.js): ложь только false, 0, '', null, undefined, [].
    // Строки "0" и "false" — истина.
    const truthy = (key) => {
      if (opts.sections && opts.sections[key] != null) return Boolean(opts.sections[key]);
      const v = valueOf(key);
      return !(v === undefined || v === null || v === '' || v === false || v === 0 || (Array.isArray(v) && !v.length));
    };
    const table = [];
    const S = (entry) => { table.push(entry); return `\u0000${table.length - 1}\u0000`; };
    let out = '';
    let pos = 0;
    const hide = [];
    const visible = () => hide.every((x) => !x);
    for (const t of a.tokens) {
      if (visible()) out += src.slice(pos, t.index);
      pos = t.index + t.length;
      if (t.kind === 'comment') continue;
      if (t.kind === 'broken') { if (visible()) out += S({ kind: 'broken', raw: t.raw }); continue; }
      if (t.kind === 'var') {
        // Отправка через UCC: футер {{embedded.*}} подставит сам UCC — оставляем как есть.
        if (opts.keepEmbedded && /^embedded\./.test(t.key) && !t.spaced) { if (visible()) out += t.raw; continue; }
        // Неизвестный: без значения — красный токен; с вписанным значением — значение в красной рамке
        // (видно, как ляжет, и видно, что ключ не наш). Пробел в скобках — красный токен.
        const kind = t.spaced ? 'broken'
          : !registry[t.key] ? (own(t.key) && opts.values[t.key] !== '' ? 'unknownVal' : 'unknown')
          : offContract(t.key) && !own(t.key) ? 'off'
          : isVerified(t.key, registry) ? 'var' : 'unverified';
        if (visible()) out += S({ kind, raw: t.raw, key: t.key, value: valueOf(t.key), unescaped: t.unescaped });
        continue;
      }
      // Секции сломаны — не прячем ничего, показываем метки секций жёлтым.
      if (!a.sectionsOk) { if (visible()) out += S({ kind: 'sec', raw: t.raw }); continue; }
      if (t.kind === 'open') hide.push(!truthy(t.key));
      else if (t.kind === 'inv') hide.push(truthy(t.key));
      else if (t.kind === 'close') hide.pop();
    }
    if (visible()) out += src.slice(pos);
    // Внутри тегов (атрибуты, href) — просто значение; в тексте — с подсветкой.
    const val = (e) => (e.unescaped ? String(e.value == null ? '' : e.value) : esc(e.value));
    const plain = (e) => (e.kind === 'var' || e.kind === 'unverified' || e.kind === 'unknownVal' ? val(e) : e.kind === 'off' ? '' : e.raw);
    const mark = (e) => {
      if (e.kind === 'unknownVal') {
        return `<span style="background:#fee2e2 !important;color:#b91c1c !important;outline:2px solid #dc2626;border-radius:3px" title="${esc(e.raw)} — неизвестный плейсхолдер, значение вписано для проверки">${val(e)}</span>`;
      }
      if (e.kind === 'unverified') {
        const v = val(e);
        return `<span style="background:#fef3c7 !important;outline:2px dashed #d97706;border-radius:3px" title="${esc(e.raw)} — не верифицирован (добавлен вручную)">${v || (opts.highlight ? '∅' : '')}</span>`;
      }
      if (e.kind === 'off') {
        return `<span style="outline:2px dashed #dc2626;color:#b91c1c !important;font:700 11px monospace !important;border-radius:3px" title="${esc(e.raw)} не передаётся в это письмо — у пользователя здесь будет пусто">∅${opts.highlight ? esc(e.raw) : ''}</span>`;
      }
      if (e.kind === 'broken' || e.kind === 'unknown') {
        return `<span style="background:#fee2e2 !important;color:#b91c1c !important;outline:2px solid #dc2626;border-radius:3px;font-weight:700 !important;font-family:monospace !important" title="Ошибка плейсхолдера">${esc(e.raw)}</span>`;
      }
      if (e.kind === 'sec') return `<span style="background:#fef3c7 !important;color:#92400e !important;font:11px monospace !important">${esc(e.raw)}</span>`;
      const v = e.value;
      if (v === '' || v == null || v === false) {
        return opts.highlight ? `<span style="outline:1px dashed #f59e0b;color:#b45309 !important;font:11px monospace !important" title="${esc(e.raw)} — пусто">∅</span>` : '';
      }
      return opts.highlight ? `<span style="background:rgba(34,197,94,.25) !important;outline:1px solid #16a34a;border-radius:3px" title="${esc(e.raw)}">${val(e)}</span>` : val(e);
    };
    return out.replace(/(<[^>]*>)|\u0000(\d+)\u0000/g, (all, tag, n) => {
      if (tag) return tag.replace(/\u0000(\d+)\u0000/g, (_m, i) => plain(table[i]));
      return mark(table[n]);
    });
  }

  /** Subject и прехедер — те же правила, без HTML. */
  function renderText(text, opts = {}) {
    return render(esc(text), { ...opts, analysis: undefined, highlight: true });
  }

  /**
   * Сравнение локалей. Эталона-локали нет: EN тоже может быть сломан. Для каждого
   * плейсхолдера «норма» — сколько раз он встречается у большинства локалей;
   * отличие от большинства — предупреждение (грамматика бывает разной).
   */
  function compareLocales(list, registry = DEFAULT_REGISTRY) {
    const by = list.map((l) => ({ code: l.code, keys: analyze(l.html, registry).keys }));
    const all = [...new Set(by.flatMap((x) => Object.keys(x.keys)))]
      .sort((a, b) => a.replace(/^[#^\/]/, '').localeCompare(b.replace(/^[#^\/]/, '')) || a.localeCompare(b));
    // Норма — число, которое у строгого большинства локалей (больше половины). Нет большинства — не судим.
    const mode = (k) => {
      const c = {};
      for (const x of by) { const n = x.keys[k] || 0; c[n] = (c[n] || 0) + 1; }
      const [n, votes] = Object.entries(c).sort((a, b) => b[1] - a[1] || Number(b[0]) - Number(a[0]))[0];
      return votes * 2 > by.length ? Number(n) : null;
    };
    const rows = all.map((k) => ({ key: k, counts: Object.fromEntries(by.map((x) => [x.code, x.keys[k] || 0])), ref: mode(k) }));
    const diffs = {};
    for (const x of by) {
      const d = rows.filter((r) => r.ref != null && (x.keys[r.key] || 0) !== r.ref).map((r) => ({ key: r.key, have: x.keys[r.key] || 0, ref: r.ref }));
      if (d.length && by.length > 2) diffs[x.code] = d;
    }
    return { ref: 'большинство', rows, diffs };
  }

  const baseKeys = (keys) => new Set(Object.keys(keys).filter((k) => keys[k] > 0).map((k) => k.replace(/^[#^\/]/, '')));
  const isEn = (code) => /^en(\b|[-_]|$)/i.test(String(code || ''));

  /**
   * Проверки уровня локали (не синтаксис):
   *   empty   — пустой HTML или пустой Subject;
   *   subject — пробел в начале/конце темы, двойной пробел, тема как в EN (не переведена);
   *   missing — плейсхолдер есть у строгого большинства локалей, а в этой пропал
   *             (в теле и в Subject отдельно). Пустые локали в большинство не считаются.
   * list: [{ code, html, subject }] → { [code]: issues[] }
   */
  function localeChecks(list, registry = DEFAULT_REGISTRY) {
    const mk = (level, type, line, message, raw = '', fix = null) => ({ level, type, cat: CAT[type], message, line, raw, snippet: raw, fix, index: line === 'Subject' ? -1 : -2 });
    const out = Object.fromEntries(list.map((l) => [l.code, []]));
    const filled = list.filter((l) => String(l.html || '').trim());
    for (const l of list) {
      const iss = out[l.code];
      if (!String(l.html || '').trim()) iss.push(mk('error', 'empty', 'HTML', 'Локаль пустая — пользователь с этим языком получит пустое письмо (или его не отправят).'));
      else iss.push(...linkChecks(l.html));
      const s = String(l.subject == null ? '' : l.subject);
      if (!s.trim()) iss.push(mk('error', 'subject', 'Subject', 'Пустой Subject.'));
      else {
        if (/^\s|\s$/.test(s)) iss.push(mk('warn', 'subject', 'Subject', `Пробел в ${/^\s/.test(s) ? 'начале' : 'конце'} темы — в инбоксе виден как отступ.`, `«${s}»`, s.trim()));
        if (/\S {2,}\S/.test(s)) iss.push(mk('warn', 'subject', 'Subject', 'Двойной пробел в теме.', `«${s}»`, s.replace(/ {2,}/g, ' ')));
      }
    }
    const en = list.find((l) => isEn(l.code) && String(l.subject || '').trim());
    if (en) {
      for (const l of list) {
        const s = String(l.subject || '').trim();
        if (l === en || isEn(l.code) || !/\p{L}{3,}/u.test(s)) continue;
        if (s === String(en.subject).trim()) out[l.code].push(mk('warn', 'subject', 'Subject', `Subject такой же, как в ${en.code.toUpperCase()} — не переведён?`, `«${s}»`));
      }
    }
    if (filled.length > 2) {
      for (const part of ['html', 'subject']) {
        const sets = filled.map((l) => ({ code: l.code, keys: baseKeys(analyze(String(l[part] || ''), registry).keys) }));
        const all = new Set(sets.flatMap((x) => [...x.keys]));
        for (const k of all) {
          const have = sets.filter((x) => x.keys.has(k)).length;
          if (have * 2 <= sets.length) continue;
          for (const x of sets) {
            if (!x.keys.has(k)) out[x.code].push(mk('error', 'missing', part === 'subject' ? 'Subject' : 'HTML', `{{${k}}} есть в ${have} из ${sets.length} локалей, а здесь пропал${part === 'subject' ? ' из темы' : ''} — значение не покажется.`, `{{${k}}}`));
          }
        }
      }
    }
    return out;
  }

  /**
   * Превью без сетевых запросов наружу: CSP запрещает всё, кроме картинок и стилей
   * (картинки можно выключить), пиксели 1×1 и prefetch вырезаются. Открытие окна QA
   * не засчитывается как открытие письма в трекинге.
   */
  function safePreview(html, { images = true, css = '' } = {}) {
    let h = String(html || '')
      .replace(/<img\b[^>]*>/gi, (tag) => (/\b(?:width|height)\s*=\s*["']?[01](?:px)?["'\s/>]|(?:width|height)\s*:\s*[01]px/i.test(tag) ? '<!-- retkit: пиксель удалён -->' : tag))
      .replace(/<link\b[^>]*\brel\s*=\s*["']?(?:dns-prefetch|preconnect|prefetch|preload|prerender)[^>]*>/gi, '')
      .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh[^>]*>/gi, '');
    const img = images ? "https: http: data:" : 'data:';
    const head = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${img}; style-src 'unsafe-inline' https: http:; font-src https: http: data:; media-src 'none'; form-action 'none'"><style>a{pointer-events:none}${images ? '' : 'img{outline:1px dashed #94a3b8}'}${css}</style>`;
    if (/<head\b[^>]*>/i.test(h)) return h.replace(/<head\b[^>]*>/i, (m) => m + head);
    if (/<html\b[^>]*>/i.test(h)) return h.replace(/<html\b[^>]*>/i, (m) => `${m}<head>${head}</head>`);
    return head + h;
  }

  /** Все проверки по всем локалям — общий код окна и агента (MCP). */
  function checkLocales(locales, registry, contract) {
    const results = new Map();
    const extra = localeChecks(locales, registry);
    for (const l of locales) {
      const r = analyze(l.html, registry, { contract });
      // Subject проверяется теми же правилами; его ошибки — в общем списке локали.
      const s = analyze(l.subject, registry, { contract });
      for (const i of s.issues) { i.line = 'Subject'; i.index = -1; }
      r.issues = [...extra[l.code], ...s.issues, ...r.issues];
      r.subjectKeys = s.keys;
      results.set(l.code, r);
    }
    const cmp = compareLocales(locales.filter((l) => String(l.html || '').trim()), registry);
    // «Пропал совсем» уже ошибка missing — в предупреждениях о числе не дублируем.
    for (const c of Object.keys(cmp.diffs)) {
      cmp.diffs[c] = cmp.diffs[c].filter((d) => d.have !== 0);
      if (!cmp.diffs[c].length) delete cmp.diffs[c];
    }
    return { results, cmp };
  }

  /**
   * Отчёт без окна — для агента (Claude через MCP) и тестов.
   * o: { title, template, env, locales:[{code, html, subject, unsaved}], registry, contracts }
   */
  function check(o = {}) {
    const registry = { ...DEFAULT_REGISTRY, ...(o.registry || {}) };
    const contract = o.contract === null ? null : (o.contract || contractFor(o.template || o.title, { ...CONTRACTS, ...(o.contracts || {}) }));
    const locales = (o.locales || []).map((l) => ({ ...l, html: String(l.html || ''), subject: l.subject == null ? '' : String(l.subject) }));
    const { results, cmp } = checkLocales(locales, registry, contract);
    const all = [...results.values()].flatMap((r) => r.issues);
    const count = (cat, level) => all.filter((i) => i.cat === cat && (!level || i.level === level)).length;
    const strip = ({ index, ...x }) => x;
    const byCat = (list) => Object.fromEntries(CATS.map((c) => [c, list.filter((i) => i.cat === c).map(strip)]));
    const warnings = all.filter((i) => i.level === 'warn').length + Object.keys(cmp.diffs).length;
    return {
      title: o.title || o.template || null, template: o.template || null, env: o.env || null, at: new Date().toISOString(),
      // Что реально проверялось: без контракта «контракт» не проверен, а не «ок».
      checked: { syntax: true, contract: contract ? contract.name : false, content: true, links: true, simulation: true },
      contractKeys: contract ? contract.keys : null,
      summary: {
        syntaxErrors: count('syntax', 'error'),
        contractErrors: contract ? count('contract', 'error') : null,
        contentErrors: count('content', 'error'),
        linkErrors: count('links', 'error'),
        warnings,
        simulation: count('sim'),
      },
      locales: locales.map((l) => {
        const r = results.get(l.code);
        return {
          code: l.code, unsaved: Boolean(l.unsaved), empty: !l.html.trim(), subject: l.subject,
          placeholders: Object.keys(r.keys).sort(), issues: byCat(r.issues), diffs: cmp.diffs[l.code] || [],
        };
      }),
    };
  }

  /**
   * Чистый HTML с подставленными значениями — как письмо придёт пользователю:
   * без подсветки и меток; ключи вне контракта и неизвестные без значения — пусто.
   * Для отправки теста и «⬇ HTML с данными». Оригинал в UCC не меняется.
   */
  function renderClean(html, opts = {}) {
    const out = render(html, { ...opts, highlight: false });
    return out.replace(/<span style="[^"]*" title="([^"]*)">([\s\S]*?)<\/span>/g, (m, title, inner) => {
      if (/неизвестный плейсхолдер, значение вписано|не верифицирован/.test(title)) return inner.replace(/^∅$/, '');
      if (/не передаётся в это письмо/.test(title)) return '';
      return /^\{\{/.test(inner) || /Ошибка/.test(title) ? '' : inner;
    });
  }

  /** Subject с данными — простой текст (без HTML-экранирования). */
  function subjectClean(text, opts = {}) {
    return renderClean(String(text || ''), opts)
      .replace(/<[^>]*>/g, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ').trim();
  }

  /** Как письмо прочитается: видимый текст после подстановки (для агента). */
  function previewText(html, opts = {}) {
    const out = render(html, { ...opts, highlight: false });
    return out
      .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      // Ошибочные места — в ⟦…⟧, чтобы агент их видел в тексте.
      .replace(/<span[^>]*title="([^"]*)"[^>]*>([\s\S]*?)<\/span>/gi, (m, t, inner) => (/неизвестный|не передаётся|Ошибка/.test(t) ? `⟦${inner || '∅'}⟧` : inner))
      .replace(/<br\s*\/?>|<\/(p|div|td|tr|h\d|li|table)>/gi, '\n')
      .replace(/<a\b[^>]*href="([^"]*)"[^>]*>/gi, ' [$1] ')
      .replace(/<img\b[^>]*alt="([^"]*)"[^>]*>/gi, ' [img: $1] ')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;|&#160;|&zwnj;|&#8203;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{2,}/g, '\n').trim();
  }

  // ─── Окно ────────────────────────────────────────────────────────────────
  /**
   * opts: { title, template, env, locales: [{ code, html, subject, unsaved }],
   *         registry, contracts — свои дополнения словаря и контрактов (из хранилища),
   *         onSaveRegistry(added), onSaveContracts(all), onExport(report),
   *         previewCss — добавить CSS в превью }
   * Пустые локали не выкидываются: это ошибка «пустая локаль».
   */
  function openInspector(o) {
    const doc = root.document;
    const ID = 'retkit-qa';
    const old = doc.getElementById(ID);
    if (old) old.remove();
    const registry = { ...DEFAULT_REGISTRY, ...(o.registry || {}) };
    const contracts = { ...CONTRACTS, ...(o.contracts || {}) };
    const templateName = String(o.template || o.title || '').replace(/\.email$/i, '');
    let contract = null;
    const pickContract = () => { contract = o.contract === null ? null : (o.contract || contractFor(o.template || o.title, contracts)); };
    pickContract();
    const locales = (o.locales || []).map((l) => ({ ...l, html: String(l.html || ''), subject: l.subject == null ? '' : String(l.subject) }));
    if (!locales.length) { if (root.alert) root.alert('В письме нет локалей'); return null; }
    const filled = () => locales.filter((l) => l.html.trim());
    const first = locales.find((l) => isEn(l.code) && l.html.trim()) || filled()[0] || locales[0];
    const state = { code: first.code, mode: 'filled', highlight: true, images: true, width: 640, sections: {}, values: {}, tab: 'issues' };
    const results = new Map();
    let cmp = null;
    const runAll = () => {
      results.clear();
      const x = checkLocales(locales, registry, contract);
      for (const [c, r] of x.results) results.set(c, r);
      cmp = x.cmp;
    };
    runAll();

    const h = (tag, css, text) => { const n = doc.createElement(tag); if (css) n.style.cssText = css; if (text != null) n.textContent = text; return n; };
    const btn = (label, on, active) => {
      const b = h('button', `padding:6px 11px;border-radius:8px;border:1px solid ${active ? '#3b82f6' : '#2a3647'};background:${active ? '#1d4ed8' : '#161e2c'};color:#e8eef8;font:600 12px system-ui,sans-serif;cursor:pointer`, label);
      b.type = 'button';
      b.onclick = on;
      return b;
    };
    const wrap = h('div', 'position:fixed;inset:12px;z-index:2147483600;display:flex;flex-direction:column;background:#0b111b;color:#e8eef8;border:1px solid #263246;border-radius:14px;box-shadow:0 30px 80px rgba(0,0,0,.6);font:13px/1.45 system-ui,-apple-system,sans-serif;overflow:hidden;text-align:left');
    wrap.id = ID;
    const head = h('div', 'display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid #1f2a3b;flex-wrap:wrap');
    const body = h('div', 'flex:1;display:flex;min-height:0');
    const side = h('div', 'width:150px;flex:0 0 150px;border-right:1px solid #1f2a3b;overflow:auto;padding:8px');
    const center = h('div', 'flex:1;display:flex;flex-direction:column;min-width:320px;background:#e5e7eb');
    const panel = h('div', 'width:380px;flex:0 0 380px;border-left:1px solid #1f2a3b;overflow:auto;padding:10px 12px');
    // Узкое окно: локали — строкой сверху, ошибки — под письмом.
    const fit = () => {
      const w = root.innerWidth || 1400;
      const narrow = w < 1100;
      body.style.flexDirection = narrow ? 'column' : 'row';
      side.style.cssText = narrow ? 'display:flex;flex-wrap:wrap;gap:4px;padding:6px 8px;border-bottom:1px solid #1f2a3b;flex:0 0 auto' : 'width:150px;flex:0 0 150px;border-right:1px solid #1f2a3b;overflow:auto;padding:8px';
      center.style.minHeight = narrow ? '55%' : '';
      panel.style.cssText = narrow ? 'flex:1 1 40%;border-top:1px solid #1f2a3b;overflow:auto;padding:10px 12px;min-height:0' : 'width:380px;flex:0 0 380px;border-left:1px solid #1f2a3b;overflow:auto;padding:10px 12px';
      for (const b of side.querySelectorAll('button')) b.style.width = narrow ? 'auto' : '100%';
    };
    try { root.addEventListener('resize', fit); } catch {}
    body.append(side, center, panel);
    wrap.append(head, body);
    doc.body.appendChild(wrap);
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    function close() { wrap.remove(); doc.removeEventListener('keydown', onKey, true); try { root.removeEventListener('resize', fit); } catch {} try { o.onClose?.(); } catch {} }
    doc.addEventListener('keydown', onKey, true);

    const meta = h('div', 'display:flex;flex-direction:column;gap:3px;padding:8px 12px;background:#f8fafc;border-bottom:1px solid #cbd5e1;color:#0f172a;font-size:12px');
    const frameBox = h('div', 'flex:1;overflow:auto;display:flex;justify-content:center;padding:14px');
    const frame = h('iframe', 'border:0;background:#fff;box-shadow:0 4px 20px rgba(0,0,0,.15);border-radius:6px;min-height:100%;height:2400px');
    frame.setAttribute('sandbox', ''); // без скриптов, форм и переходов: письмо — аналог, не рассылка
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('title', 'Аналог письма');
    frameBox.append(frame);
    center.append(meta, frameBox);
    const current = () => locales.find((l) => l.code === state.code);
    const errorsOf = (r) => r.issues.filter((i) => i.level === 'error').length;
    const warnsOf = (code) => results.get(code).issues.filter((i) => i.level === 'warn').length + ((cmp.diffs[code] || []).length ? 1 : 0);
    const catCount = (cat, level) => [...results.values()].reduce((s, r) => s + r.issues.filter((i) => i.cat === cat && (!level || i.level === level)).length, 0);

    function paintHead() {
      head.textContent = '';
      const t = h('div', 'flex:1;min-width:260px');
      t.append(h('div', 'font-weight:700;font-size:15px', `🧪 Проверка плейсхолдеров · ${o.title || 'письмо'}`));
      // Сводка по группам. «Всё хорошо» не пишем, если что-то не проверялось (нет контракта).
      const row = h('div', 'display:flex;gap:10px;flex-wrap:wrap;font-size:12px');
      const pill = (label, n, notChecked) => row.append(h('span', `color:${notChecked ? '#fcd34d' : n ? '#fca5a5' : '#86efac'}`, notChecked ? `${label}: не проверен` : `${label}: ${n ? `✕ ${n}` : '✓'}`));
      pill('Синтаксис', catCount('syntax', 'error'));
      pill('Контракт', catCount('contract', 'error'), !contract);
      pill('Локали и Subject', catCount('content', 'error'));
      pill('Ссылки и картинки', catCount('links', 'error'));
      const warns = [...results.keys()].reduce((s, c) => s + warnsOf(c), 0);
      row.append(h('span', `color:${warns ? '#fcd34d' : '#8b97ab'}`, `Предупреждения: ${warns}`));
      row.append(h('span', 'color:#8b97ab', `Симуляция пустых: ${catCount('sim')}`));
      row.append(h('span', 'color:#8b97ab', `${locales.length} лок.${o.env ? ` · ${o.env}` : ''}`));
      t.append(row);
      const ct = h('div', `font-size:11px;color:${contract ? '#93c5fd' : '#fcd34d'}`, contract
        ? `Контракт ${contract.name}: ${contract.keys.length} переменных + embedded.* (наведите — список; править — вкладка «Контракт»)`
        : 'Контракта для этого письма нет — проверены только синтаксис и словарь. Добавьте список переменных во вкладке «Контракт».');
      if (contract) ct.title = contract.keys.join('\n');
      t.append(ct);
      head.append(t);
      head.append(btn('С тестовыми данными', () => { state.mode = 'filled'; paint(); }, state.mode === 'filled'));
      head.append(btn('Пустые значения', () => { state.mode = 'empty'; paint(); }, state.mode === 'empty'));
      head.append(btn(state.highlight ? '◉ Подсветка' : '○ Подсветка', () => { state.highlight = !state.highlight; paint(); }, state.highlight));
      // Компьютер / телефон — один переключатель.
      const sw = h('div', 'display:inline-flex;padding:2px;border-radius:9px;border:1px solid #2a3647;background:#161e2c');
      for (const [icon, w, tip] of [['🖥', 640, 'Компьютер (640 px)'], ['📱', 375, 'Телефон (375 px)']]) {
        const b = h('button', `padding:4px 9px;border-radius:7px;border:0;cursor:pointer;font:14px system-ui,sans-serif;background:${state.width === w ? '#1d4ed8' : 'transparent'}`, icon);
        b.type = 'button'; b.title = tip;
        b.onclick = () => { state.width = w; paint(); };
        sw.append(b);
      }
      head.append(sw);
      if (o.onSendTest) {
        head.append(btn('✉ Отправить тест', () => {
          // Все локали — с текущими значениями и режимом; что отправлять, выбирается в окне отправки.
          // Футер тоже тестовыми значениями: тестовая отправка UCC {{embedded.*}} не подставляет.
          const opts = { registry, contract, mode: state.mode, sections: state.sections, values: state.values };
          o.onSendTest({
            current: state.code,
            mode: state.mode,
            errors: [...results.values()].reduce((s, r) => s + errorsOf(r), 0),
            locales: locales.filter((l) => l.html.trim()).map((l) => ({ code: l.code, subject: subjectClean(l.subject, opts), html: renderClean(l.html, opts), errors: errorsOf(results.get(l.code)) })),
          });
        }));
      }
      if (o.onInboxTest) {
        const ib = btn('📨 Инбокс-тест', () => {
          // Как письмо выглядит в Gmail, Outlook, Apple Mail… Плейсхолдеры — в выбранном режиме (переключается в окне теста).
          const base = { registry, contract, sections: state.sections, values: state.values };
          o.onInboxTest({
            current: state.code,
            mode: state.mode === 'empty' ? 'empty' : 'filled',
            getLocales: (mode) => locales.filter((l) => l.html.trim()).map((l) => (mode === 'raw'
              ? { code: l.code, subject: l.subject, html: l.html }
              : { code: l.code, subject: subjectClean(l.subject, { ...base, mode }), html: renderClean(l.html, { ...base, mode }) })),
          });
        });
        ib.title = 'Скриншоты письма в почтовых клиентах (Mailgun Inspect, ваш вход)';
        head.append(ib);
      }
      head.append(btn('✕', close));
    }
    function paintSide() {
      side.textContent = '';
      side.append(h('div', 'color:#8b97ab;font-size:11px;text-transform:uppercase;margin:2px 4px 6px', 'Локали'));
      for (const l of locales) {
        const r = results.get(l.code);
        const err = errorsOf(r);
        const warn = warnsOf(l.code);
        const on = l.code === state.code;
        const b = h('button', `display:flex;justify-content:space-between;align-items:center;width:100%;margin-bottom:3px;padding:6px 8px;border-radius:7px;border:1px solid ${on ? '#3b82f6' : 'transparent'};background:${on ? '#172a45' : 'transparent'};color:#e8eef8;cursor:pointer;font:600 12px system-ui,sans-serif`);
        b.type = 'button';
        const lab = h('span', '', l.code.toUpperCase());
        if (l.unsaved) { lab.append(h('span', 'color:#f87171;margin-left:4px', '●')); lab.title = 'Не сохранено в UCC — проверяется то, что сейчас в редакторе'; }
        if (!l.html.trim()) lab.append(h('span', 'color:#fca5a5;margin-left:4px;font-weight:400', 'пусто'));
        b.append(lab);
        b.append(h('span', `font-size:11px;padding:1px 6px;border-radius:9px;background:${err ? '#b91c1c' : warn ? '#b45309' : '#15803d'};color:#fff`, err ? `✕ ${err}` : warn ? `⚠ ${warn}` : '✓'));
        b.onclick = () => { state.code = l.code; paint(); };
        side.append(b);
      }
    }
    function paintPreview() {
      const l = current();
      const r = results.get(l.code);
      const opts = { registry, contract, analysis: r, mode: state.mode, highlight: state.highlight, sections: state.sections, values: state.values };
      const html = l.html.trim()
        ? render(l.html, opts)
        : '<div style="font:600 16px system-ui,sans-serif;color:#b91c1c;padding:40px;text-align:center">Локаль пустая — в UCC нет HTML для этого языка</div>';
      frame.style.width = `${state.width}px`;
      frame.srcdoc = safePreview(html, { images: state.images, css: o.previewCss || '' });
      meta.textContent = '';
      if (l.unsaved) meta.append(h('div', 'color:#b91c1c;font-weight:700', '● Не сохранено в UCC — проверяется код из редактора. Сохраните (Save), когда исправите.'));
      const tOpts = { registry, contract, mode: state.mode, sections: state.sections, values: state.values };
      const line = (label, text) => {
        const d = h('div', '');
        d.append(h('b', 'color:#475569;margin-right:6px', label));
        const s = h('span', 'white-space:pre-wrap');
        s.innerHTML = text ? renderText(text, tOpts) : '<i style="color:#b91c1c">нет</i>';
        d.append(s);
        meta.append(d);
      };
      line('Subject:', l.subject);
      const pre = (l.html.match(/<div[^>]*class="[^"]*preheader[^"]*"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || '';
      line('Preheader:', pre.replace(/<[^>]+>/g, '').replace(/&nbsp;|&raquo;|&zwnj;|&#8203;/g, ' ').replace(/[»\s]+$/g, '').replace(/\s+/g, ' ').trim());
    }
    function card(i) {
      const color = i.level === 'error' ? ['#2a1215', '#7f1d1d', '#fca5a5', '✕'] : i.level === 'warn' ? ['#2a2010', '#78350f', '#fcd34d', '⚠'] : ['#111a28', '#263246', '#93c5fd', 'ℹ'];
      const c = h('div', `margin-bottom:8px;padding:8px 9px;border-radius:9px;background:${color[0]};border:1px solid ${color[1]}`);
      const where = typeof i.line === 'number' ? `стр. ${i.line}: ` : i.line ? `${i.line}: ` : '';
      c.append(h('div', `font-weight:700;color:${color[2]}`, `${color[3]} ${where}${i.message}`));
      if (i.snippet) c.append(h('div', 'margin-top:4px;font:11px/1.4 ui-monospace,Menlo,monospace;color:#cbd5e1;word-break:break-all;white-space:pre-wrap', i.snippet));
      if (i.fix) c.append(h('div', 'margin-top:4px;font:11px ui-monospace,Menlo,monospace;color:#86efac;white-space:pre-wrap', `Исправить на: ${i.fix}`));
      if (i.type === 'unknown') {
        const add = btn('+ Это правильный плейсхолдер — в словарь', () => {
          const key = (i.raw.match(/[A-Za-z_][\w.]*/) || [''])[0];
          const v = root.prompt ? root.prompt(`Тестовое значение для {{${key}}}`, 'test') : 'test';
          if (v == null) return;
          registry[key] = { mock: v, note: 'добавлено вручную', verified: false };
          if (o.onSaveRegistry) o.onSaveRegistry({ [key]: registry[key] });
          runAll();
          paint();
        });
        add.style.marginTop = '6px';
        c.append(add);
      }
      return c;
    }
    function paintIssues(l, r) {
      const d = cmp.diffs[l.code] || [];
      const real = r.issues.filter((i) => i.level !== 'info');
      if (!real.length && !d.length) {
        panel.append(h('div', 'color:#86efac;font-weight:600', `✓ ${l.code.toUpperCase()}: ошибок и предупреждений нет`));
        if (!contract) panel.append(h('div', 'color:#fcd34d;font-size:12px;margin-top:2px', 'Контракт не проверен — для этого письма нет списка переменных.'));
      }
      for (const cat of CATS) {
        const list = r.issues.filter((i) => i.cat === cat);
        if (!list.length) continue;
        panel.append(h('div', 'margin:10px 0 5px;color:#8b97ab;font-size:11px;text-transform:uppercase;letter-spacing:.03em', `${CAT_TITLE[cat]} · ${list.length}`));
        if (cat === 'sim') panel.append(h('div', 'color:#8b97ab;font-size:11px;margin-bottom:5px', 'Как прочитается текст без значения. Обёртка {{#…}} нужна, только если фраза ломается; где остаётся лишь пробел — можно оставить.'));
        for (const i of list) panel.append(card(i));
      }
      if (d.length) {
        panel.append(h('div', 'margin:10px 0 4px;color:#fcd34d;font-weight:700', '⚠ Число повторов не как у большинства локалей:'));
        for (const x of d) panel.append(h('div', 'font:12px ui-monospace,Menlo,monospace;color:#e5e7eb;margin-bottom:2px', `{{${x.key}}}: здесь ${x.have}, у большинства ${x.ref}`));
        panel.append(h('div', 'color:#8b97ab;font-size:11px;margin-top:4px', 'Разное число — не всегда ошибка (грамматика языка), но посмотрите глазами.'));
      }
    }
    function paintValues(r) {
      // Неизвестные — первыми: под ними пустое поле, впишите значение и посмотрите, как ляжет.
      const rank = (k) => (!registry[k] ? 0 : isVerified(k, registry) ? 2 : 1);
      const keys = [...new Set(r.tokens.filter((t) => t.kind !== 'broken' && t.kind !== 'comment').map((t) => t.key))].sort((a, b) => rank(a) - rank(b));
      const secs = [...new Set(r.tokens.filter((t) => t.kind === 'open' || t.kind === 'inv').map((t) => t.key))];
      if (secs.length) {
        panel.append(h('div', 'color:#8b97ab;font-size:11px;text-transform:uppercase;margin:4px 0', 'Секции {{#…}} — показать / спрятать'));
        for (const k of secs) {
          const row = h('div', 'display:flex;align-items:center;gap:6px;margin-bottom:4px');
          row.append(h('code', 'flex:1;font-size:12px', `#${k}`));
          for (const [lab, val] of [['авто', null], ['вкл', true], ['выкл', false]]) {
            row.append(btn(lab, () => { state.sections[k] = val; paint(); }, (state.sections[k] == null ? null : state.sections[k]) === val));
          }
          panel.append(row);
        }
      }
      panel.append(h('div', 'color:#8b97ab;font-size:11px;text-transform:uppercase;margin:10px 0 4px', 'Тестовые значения'));
      for (const k of keys) {
        const reg = registry[k];
        const off = reg && contract && !/^embedded\./.test(k) && !contract.keys.includes(k);
        const verified = isVerified(k, registry);
        const row = h('label', `display:block;margin-bottom:6px;${!reg ? 'padding:6px;border-radius:8px;border:1px solid #7f1d1d;background:#2a1215' : !verified ? 'padding:6px;border-radius:8px;border:1px dashed #b45309' : ''}`);
        const tag = !reg ? ' ✕ неизвестный — не из словаря, впишите значение для проверки'
          : off ? ' — не передаётся в это письмо, у пользователя пусто'
          : !verified ? ' ⚠ не верифицирован' : ' ✓';
        row.append(h('div', `font:11px ui-monospace,Menlo,monospace;color:${!reg || off ? '#fca5a5' : !verified ? '#fcd34d' : '#93c5fd'}`, `{{${k}}}${tag}`));
        const has = Object.prototype.hasOwnProperty.call(state.values, k);
        const cur = has ? state.values[k] : (off || !reg ? '' : reg.mock);
        let inp;
        if (reg && reg.type === 'bool') {
          // Логические — выбором: строка "false" в Mustache — это истина.
          inp = h('select', 'width:100%;box-sizing:border-box;padding:6px 8px;border-radius:7px;border:1px solid #2a3647;background:#0a0f18;color:#e8eef8;font:12px system-ui,sans-serif');
          for (const [lab, v] of [['true — показать', 'true'], ['false — спрятать', 'false']]) { const op = h('option', '', lab); op.value = v; inp.append(op); }
          inp.value = cur ? 'true' : 'false';
          inp.onchange = () => { state.values[k] = inp.value === 'true'; paintPreview(); };
        } else {
          inp = h('input', 'width:100%;box-sizing:border-box;padding:6px 8px;border-radius:7px;border:1px solid #2a3647;background:#0a0f18;color:#e8eef8;font:12px system-ui,sans-serif');
          inp.value = String(cur == null ? '' : cur);
          if (!reg) inp.placeholder = 'пусто — впишите тестовое значение';
          inp.oninput = () => { state.values[k] = inp.value; paintPreview(); };
        }
        row.append(inp);
        if (reg && !verified) {
          const ok = btn('✓ Сверено с разработкой', () => {
            registry[k] = { ...reg, verified: true };
            if (o.onSaveRegistry) o.onSaveRegistry({ [k]: registry[k] });
            runAll();
            paint();
          });
          ok.style.marginTop = '4px';
          row.append(ok);
        }
        panel.append(row);
      }
      panel.append(h('div', 'color:#8b97ab;font-size:11px;margin-top:6px', 'Значения — только для этой проверки. Попробуйте длинное имя, ноль, пусто — как ляжет вёрстка. Секции считаются по правилам Mustache: пусто, false и 0 — ложь; строки "0" и "false" — истина.'));
    }
    function paintCompare() {
      panel.append(h('div', 'color:#8b97ab;margin-bottom:6px', 'Сколько раз плейсхолдер встречается в каждой локали (пустые локали не считаются). Жёлтое — не как у большинства локалей (если большинство есть: с 3 локалей). Красный ключ — нет в словаре.'));
      const box = h('div', 'overflow:auto');
      const tbl = h('table', 'border-collapse:collapse;font:11px ui-monospace,Menlo,monospace');
      const hr = h('tr', '');
      hr.append(h('th', 'text-align:left;padding:3px 6px;color:#8b97ab;position:sticky;left:0;background:#0b111b', 'плейсхолдер'));
      const cols = filled();
      for (const x of cols) hr.append(h('th', 'padding:3px 5px;color:#8b97ab', x.code.toUpperCase()));
      tbl.append(hr);
      for (const row of cmp.rows) {
        const tr = h('tr', 'border-top:1px solid #1f2a3b');
        tr.append(h('td', `padding:3px 6px;white-space:nowrap;position:sticky;left:0;background:#0b111b;color:${registry[row.key.replace(/^[#^\/]/, '')] ? '#e8eef8' : '#fca5a5'}`, row.key));
        for (const x of cols) {
          const n = row.counts[x.code];
          const okN = row.ref == null ? null : n === row.ref;
          tr.append(h('td', `padding:3px 5px;text-align:center;color:${okN == null ? '#cbd5e1' : okN ? '#86efac' : '#fcd34d'};font-weight:${okN === false ? 700 : 400}`, String(n)));
        }
        tbl.append(tr);
      }
      box.append(tbl);
      panel.append(box);
      // Subject всех локалей рядом — видно непереведённое и чужую тему.
      panel.append(h('div', 'color:#8b97ab;font-size:11px;text-transform:uppercase;margin:12px 0 4px', 'Subject по локалям'));
      for (const l of locales) {
        const r = h('div', 'display:flex;gap:6px;margin-bottom:3px;font-size:12px');
        r.append(h('b', 'flex:0 0 28px;color:#8b97ab', l.code.toUpperCase()));
        r.append(h('span', `white-space:pre-wrap;color:${l.subject.trim() ? '#e8eef8' : '#fca5a5'}`, l.subject.trim() ? `«${l.subject}»` : 'нет'));
        panel.append(r);
      }
    }
    function paintContract() {
      const ta = 'width:100%;box-sizing:border-box;padding:8px;border-radius:8px;border:1px solid #2a3647;background:#0a0f18;color:#e8eef8;font:12px/1.5 ui-monospace,Menlo,monospace';
      const name = contract ? contract.name : templateName;
      panel.append(h('div', 'color:#8b97ab;font-size:12px;margin-bottom:6px', `Какие переменные сервис передаёт письму ${name || '(без имени)'}. По одной в строке, без скобок; embedded.* разрешены всегда. Ключ не из списка — ошибка «не передаётся», в превью ∅.`));
      const area = h('textarea', `${ta};height:170px`);
      area.value = contract ? contract.keys.join('\n') : '';
      panel.append(area);
      const row = h('div', 'display:flex;gap:6px;margin:6px 0 14px;flex-wrap:wrap');
      row.append(btn('Сохранить контракт', () => {
        const keys = [...new Set(area.value.split(/[\s,;]+/).map((x) => x.replace(/[{}#^\/]/g, '').trim()).filter(Boolean))];
        if (!name) return;
        if (!keys.length) { if (root.alert) root.alert('Список пуст — контракт не сохранён'); return; }
        const unknown = keys.filter((k) => !registry[k]);
        if (unknown.length && root.confirm && !root.confirm(`Этих ключей нет в словаре: ${unknown.join(', ')}. Всё равно сохранить? (Добавьте их в словарь через «+ в словарь» или импорт.)`)) return;
        contracts[name] = keys;
        if (o.onSaveContracts) o.onSaveContracts({ [name]: keys });
        pickContract();
        runAll();
        paint();
      }));
      panel.append(row);
      panel.append(h('div', 'color:#8b97ab;font-size:11px;text-transform:uppercase;margin-bottom:4px', 'Словарь и контракты — экспорт / импорт'));
      panel.append(h('div', 'color:#8b97ab;font-size:12px;margin-bottom:6px', 'JSON { registry, contracts } — чтобы передать коллеге или сохранить. Импорт добавляет к своему, встроенное не удаляет.'));
      const io = h('textarea', `${ta};height:120px`);
      io.placeholder = '{"registry":{"new_key":{"mock":"test"}},"contracts":{"namespace.template":["new_key"]}}';
      panel.append(io);
      const row2 = h('div', 'display:flex;gap:6px;margin-top:6px;flex-wrap:wrap');
      row2.append(btn('⬆ Экспорт в поле', () => {
        const own = Object.fromEntries(Object.entries(registry).filter(([k]) => !DEFAULT_REGISTRY[k] || (o.registry || {})[k]));
        const ownC = Object.fromEntries(Object.entries(contracts).filter(([k, v]) => !CONTRACTS[k] || CONTRACTS[k] !== v));
        io.value = JSON.stringify({ registry: own, contracts: ownC }, null, 2);
        io.select();
      }));
      row2.append(btn('⬇ Импорт из поля', () => {
        let data;
        try { data = JSON.parse(io.value); } catch (e) { if (root.alert) root.alert(`Не JSON: ${e.message}`); return; }
        const reg = data && typeof data.registry === 'object' && data.registry ? data.registry : {};
        const con = data && typeof data.contracts === 'object' && data.contracts ? data.contracts : {};
        const badC = Object.entries(con).filter(([, v]) => !Array.isArray(v) || v.some((x) => typeof x !== 'string'));
        if (badC.length) { if (root.alert) root.alert(`Контракт должен быть списком строк: ${badC.map(([k]) => k).join(', ')}`); return; }
        const cleanReg = {};
        for (const [k, v] of Object.entries(reg)) if (/^[A-Za-z_][\w.\-]*$/.test(k) && v && typeof v === 'object') cleanReg[k] = { mock: v.mock == null ? '' : v.mock, ...(v.type ? { type: String(v.type) } : {}), ...(v.optional ? { optional: true } : {}), verified: v.verified === true, note: v.note ? String(v.note) : 'импорт' };
        Object.assign(registry, cleanReg);
        Object.assign(contracts, con);
        if (o.onSaveRegistry && Object.keys(cleanReg).length) o.onSaveRegistry(cleanReg);
        if (o.onSaveContracts && Object.keys(con).length) o.onSaveContracts(con);
        pickContract();
        runAll();
        paint();
        if (root.alert) root.alert(`Импортировано: ключей ${Object.keys(cleanReg).length}, контрактов ${Object.keys(con).length}`);
      }));
      panel.append(row2);
    }
    function paintPanel() {
      panel.textContent = '';
      const l = current();
      const r = results.get(l.code);
      const tabs = h('div', 'display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap');
      const n = r.issues.filter((i) => i.level !== 'info').length + ((cmp.diffs[l.code] || []).length ? 1 : 0);
      tabs.append(btn(`Ошибки ${l.code.toUpperCase()} (${n})`, () => { state.tab = 'issues'; paintPanel(); }, state.tab === 'issues'));
      tabs.append(btn('Значения', () => { state.tab = 'values'; paintPanel(); }, state.tab === 'values'));
      tabs.append(btn('Все локали', () => { state.tab = 'compare'; paintPanel(); }, state.tab === 'compare'));
      tabs.append(btn('Контракт', () => { state.tab = 'contract'; paintPanel(); }, state.tab === 'contract'));
      panel.append(tabs);
      if (state.tab === 'issues') paintIssues(l, r);
      else if (state.tab === 'values') paintValues(r);
      else if (state.tab === 'contract') paintContract();
      else paintCompare();
    }
    function report() {
      const strip = ({ index, ...x }) => x;
      const byCat = (list) => Object.fromEntries(CATS.map((c) => [c, list.filter((i) => i.cat === c).map(strip)]));
      return {
        title: o.title, template: o.template || null, env: o.env, at: new Date().toISOString(),
        // Что реально проверялось: без контракта «контракт» не проверен, а не «ок».
        checked: { syntax: true, contract: contract ? contract.name : false, content: true, links: true, simulation: true },
        summary: {
          syntaxErrors: catCount('syntax', 'error'),
          contractErrors: contract ? catCount('contract', 'error') : null,
          contentErrors: catCount('content', 'error'),
          linkErrors: catCount('links', 'error'),
          warnings: [...results.keys()].reduce((s, c) => s + warnsOf(c), 0),
          simulation: catCount('sim'),
        },
        locales: locales.map((l) => ({ code: l.code, unsaved: Boolean(l.unsaved), empty: !l.html.trim(), subject: l.subject, issues: byCat(results.get(l.code).issues), diffs: cmp.diffs[l.code] || [] })),
      };
    }
    function paint() { paintHead(); paintSide(); paintPreview(); paintPanel(); fit(); }
    paint();
    return { close, report, results };
  }

  root.RetKitPlaceholderQA = { DEFAULT_REGISTRY, DEPRECATED, CONTRACTS, CAT, CATS, linkChecks, isVerified, contractFor, analyze, check, previewText, renderClean, subjectClean, render, renderText, compareLocales, localeChecks, safePreview, openInspector };
})(typeof window !== 'undefined' ? window : globalThis);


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

