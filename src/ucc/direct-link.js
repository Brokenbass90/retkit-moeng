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
