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
      #${FAB_ID}{position:fixed;right:18px;bottom:18px;z-index:2147483646;height:42px;padding:0 16px 0 12px;border-radius:21px;border:1px solid #2a3647;
        background:#0f1722;color:#e6edf7;font:600 13px/1 Inter,ui-sans-serif,-apple-system,sans-serif;display:flex;align-items:center;gap:8px;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.35)}
      #${FAB_ID}.ready{background:#15803d;border-color:#16a34a;color:#fff}
      #${POP_ID}{position:fixed;right:18px;bottom:70px;z-index:2147483646;width:380px;max-height:70vh;overflow:auto;background:#0f1722;color:#e6edf7;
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
