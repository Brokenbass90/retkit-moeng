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
      box.style.cssText = 'position:fixed;right:24px;bottom:90px;z-index:2147483646;width:min(420px,92vw);background:#0f1724;color:#e6edf6;border:1px solid #3b5ea8;border-radius:14px;box-shadow:0 18px 50px rgba(0,0,0,.45);padding:16px 18px;font:14px/1.45 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif';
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
