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
