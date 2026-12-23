/*
 * dock.js — где на экране стоят кнопки RetKit, решает сам человек.
 *
 * Кнопки RetKit (RK, «Из UCC», «RetKit ▾») на маленьких экранах закрывают меню
 * MoEngage/UCC. Над ними две крошечные кнопки:
 *   ⚙ — клик: меню (четыре угла, свернуть, сбросить); потянуть — передвинуть
 *       все кнопки RetKit разом куда угодно;
 *   × — свернуть в язычок «RK» у ближайшего края экрана; клик по язычку — вернуть.
 * Положение и «свёрнуто» запоминаются для сайта (localStorage этой страницы).
 *
 * Кнопки сдвигаются CSS-свойством translate (не transform — его кнопки используют
 * для своих эффектов). Окна RetKit (ids из opts.windows) сдвигаются только по
 * горизонтали: по вертикали они и так открываются над кнопками.
 *
 *   RetKitDock.mount({ ids: [кнопки], windows: [окна], anchor: { left, bottom } })
 */
var RetKitDock = (function () {
  'use strict';
  const KEY_OFF = 'retkit.dock.collapsed';
  const KEY_POS = 'retkit.dock.pos';
  const OFF = 'rk-dock-off';
  const MOVED = 'rk-dock-moved';
  const BAR_ID = 'retkit-dock-bar';
  const TAB_ID = 'retkit-dock-tab';
  const MENU_ID = 'retkit-dock-menu';
  const STYLE_ID = 'retkit-dock-style';
  const MARGIN = 12;
  let opts = null;
  let timer = 0;

  const read = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
  const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const isOff = () => read(KEY_OFF, false) === true || read(KEY_OFF, false) === 1;
  const root = () => document.documentElement;

  function style() {
    if (document.getElementById(STYLE_ID)) return;
    const btns = opts.ids.map((id) => `#${id}`);
    const wins = opts.windows.map((id) => `#${id}`);
    const s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = `
      html.${OFF} :is(${[...btns, ...wins, `#${BAR_ID}`, `#${MENU_ID}`].join(',')}){display:none!important}
      html.${MOVED} :is(${[...btns, `#${BAR_ID}`].join(',')}){translate:var(--rk-dx,0px) var(--rk-dy,0px)}
      ${wins.length ? `html.${MOVED} :is(${wins.join(',')}){translate:var(--rk-wx,0px) 0px}` : ''}
      #${BAR_ID}{position:fixed;z-index:2147483647;display:flex;gap:4px}
      #${BAR_ID} button{width:18px;height:18px;border-radius:50%;border:1px solid #334155;background:#0f1722;color:#a9b6c8;padding:0;
        font:700 11px/16px system-ui,sans-serif;text-align:center;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,.35);opacity:.85;touch-action:none}
      #${BAR_ID} button:hover{opacity:1;color:#fff;border-color:#64748b}
      #${BAR_ID} [data-a="gear"]{cursor:grab}
      #${MENU_ID}{position:fixed;z-index:2147483647;width:190px;padding:8px;border-radius:10px;background:#0f1722;color:#e6edf7;
        border:1px solid #334155;box-shadow:0 12px 30px rgba(0,0,0,.45);font:12px/1.4 system-ui,sans-serif}
      #${MENU_ID} .t{color:#8b97ab;margin:0 2px 6px}
      #${MENU_ID} .g{display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:6px}
      #${MENU_ID} button{border:1px solid #2a3647;background:#152030;color:#e6edf7;border-radius:7px;padding:6px 4px;cursor:pointer;font:12px system-ui,sans-serif}
      #${MENU_ID} button:hover{border-color:#3b82f6}
      #${MENU_ID} .w{display:block;width:100%;margin-top:4px;text-align:left;padding:6px 8px}
      #${TAB_ID}{position:fixed;bottom:24px;z-index:2147483647;width:20px;height:44px;border:0;background:#3b5bfd;color:#fff;
        font:700 10px/1 system-ui,sans-serif;cursor:pointer;padding:0;opacity:.75;writing-mode:vertical-rl;letter-spacing:1px;box-shadow:0 2px 8px rgba(0,0,0,.3)}
      #${TAB_ID}:hover{opacity:1}
      html:not(.${OFF}) #${TAB_ID}{display:none}`;
    (document.head || root()).appendChild(s);
  }

  /** Габариты кнопок RetKit без сдвига. */
  function baseBox() {
    const prev = root().classList.contains(MOVED);
    root().classList.remove(MOVED);
    let box = null;
    for (const id of opts.ids) {
      const el = document.getElementById(id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      box = box ? { left: Math.min(box.left, r.left), top: Math.min(box.top, r.top), right: Math.max(box.right, r.right), bottom: Math.max(box.bottom, r.bottom) }
        : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    }
    if (prev) root().classList.add(MOVED);
    return box;
  }

  /** Сдвиг: угол пересчитывается под текущий размер окна, ручное положение — зажимается в экран. */
  function offsets() {
    const pos = read(KEY_POS, null);
    if (!pos) return { dx: 0, dy: 0 };
    const box = baseBox();
    if (!box) return { dx: 0, dy: 0 };
    const W = innerWidth; const H = innerHeight;
    let dx = 0; let dy = 0;
    if (pos.corner) {
      const right = /r$/.test(pos.corner); const top = /^t/.test(pos.corner);
      dx = right ? (W - MARGIN) - box.right : MARGIN - box.left;
      dy = top ? (MARGIN + 26) - box.top : (H - MARGIN) - box.bottom;
    } else {
      dx = Number(pos.dx) || 0; dy = Number(pos.dy) || 0;
    }
    dx = Math.max(MARGIN - box.left, Math.min(W - MARGIN - box.right, dx));
    dy = Math.max(MARGIN + 26 - box.top, Math.min(H - MARGIN - box.bottom, dy));
    return { dx, dy };
  }

  function apply() {
    const off = isOff();
    root().classList.toggle(OFF, off);
    const { dx, dy } = offsets();
    const moved = Boolean(dx || dy);
    root().classList.toggle(MOVED, moved);
    root().style.setProperty('--rk-dx', `${dx}px`);
    root().style.setProperty('--rk-dy', `${dy}px`);
    // Окна — по горизонтали вместе с кнопками, но не дальше экрана (их ширина ~460px).
    root().style.setProperty('--rk-wx', `${Math.max(0, Math.min(dx, innerWidth - 480))}px`);
    const tab = document.getElementById(TAB_ID);
    if (tab) {
      const box = baseBox();
      const onRight = box && (box.left + box.right) / 2 + dx > innerWidth / 2;
      tab.style.left = onRight ? 'auto' : '0';
      tab.style.right = onRight ? '0' : 'auto';
      tab.style.borderRadius = onRight ? '9px 0 0 9px' : '0 9px 9px 0';
    }
  }

  function closeMenu() { document.getElementById(MENU_ID)?.remove(); }

  function openMenu(anchorEl) {
    closeMenu();
    const m = document.createElement('div');
    m.id = MENU_ID;
    m.innerHTML = '<div class="t">Кнопки RetKit — где на экране</div><div class="g">'
      + '<button data-c="tl">↖ вверху слева</button><button data-c="tr">↗ вверху справа</button>'
      + '<button data-c="bl">↙ внизу слева</button><button data-c="br">↘ внизу справа</button></div>'
      + '<div class="t" style="margin-top:2px">Или потяните ⚙ — куда угодно.</div>'
      + '<button class="w" data-a="hide">▸ Свернуть в язычок «RK»</button>'
      + '<button class="w" data-a="reset">↺ Как было (внизу слева)</button>';
    document.body.appendChild(m);
    const r = anchorEl.getBoundingClientRect();
    const mw = 206; const mh = m.offsetHeight || 190;
    m.style.left = `${Math.max(8, Math.min(innerWidth - mw - 8, r.left))}px`;
    m.style.top = `${r.top - mh - 8 > 8 ? r.top - mh - 8 : Math.min(innerHeight - mh - 8, r.bottom + 8)}px`;
    m.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      e.stopPropagation();
      if (b.dataset.c) write(KEY_POS, b.dataset.c === 'bl' ? null : { corner: b.dataset.c });
      if (b.dataset.a === 'hide') write(KEY_OFF, true);
      if (b.dataset.a === 'reset') { write(KEY_POS, null); write(KEY_OFF, null); }
      closeMenu(); apply();
    });
    setTimeout(() => document.addEventListener('mousedown', function away(e) {
      if (m.contains(e.target)) return;
      closeMenu(); document.removeEventListener('mousedown', away, true);
    }, true), 0);
  }

  /** ⚙: клик — меню, потянули — двигаем все кнопки разом. */
  function wireGear(gear) {
    gear.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const start = { x: e.clientX, y: e.clientY, ...offsets() };
      let dragging = false;
      gear.setPointerCapture?.(e.pointerId);
      const move = (ev) => {
        const ddx = ev.clientX - start.x; const ddy = ev.clientY - start.y;
        if (!dragging && Math.hypot(ddx, ddy) < 4) return;
        if (!dragging) { dragging = true; closeMenu(); gear.style.cursor = 'grabbing'; }
        write(KEY_POS, { dx: start.dx + ddx, dy: start.dy + ddy });
        apply();
      };
      const up = () => {
        gear.removeEventListener('pointermove', move);
        gear.removeEventListener('pointerup', up);
        gear.removeEventListener('pointercancel', up);
        gear.style.cursor = '';
        if (!dragging) { document.getElementById(MENU_ID) ? closeMenu() : openMenu(gear); return; }
        const p = offsets(); write(KEY_POS, { dx: p.dx, dy: p.dy }); apply();
      };
      gear.addEventListener('pointermove', move);
      gear.addEventListener('pointerup', up);
      gear.addEventListener('pointercancel', up);
    });
  }

  function sync() {
    if (!opts || !document.body) return;
    const present = opts.ids.some((id) => document.getElementById(id));
    let bar = document.getElementById(BAR_ID);
    let tab = document.getElementById(TAB_ID);
    if (!present) { bar?.remove(); tab?.remove(); closeMenu(); return; }
    style();
    if (!bar) {
      bar = document.createElement('div');
      bar.id = BAR_ID;
      bar.style.left = `${opts.anchor.left}px`; bar.style.bottom = `${opts.anchor.bottom}px`;
      bar.innerHTML = '<button type="button" data-a="gear" title="Где на экране: клик — меню, потянуть — передвинуть кнопки RetKit">⚙</button>'
        + '<button type="button" data-a="hide" title="Свернуть кнопки RetKit в язычок у края экрана">×</button>';
      wireGear(bar.querySelector('[data-a="gear"]'));
      bar.querySelector('[data-a="hide"]').addEventListener('click', (e) => { e.stopPropagation(); write(KEY_OFF, true); closeMenu(); apply(); });
      document.body.appendChild(bar);
      if (!opts.ids.includes(BAR_ID)) opts.ids = [...opts.ids, BAR_ID];
    }
    if (!tab) {
      tab = document.createElement('button');
      tab.id = TAB_ID; tab.type = 'button'; tab.textContent = 'RK';
      tab.title = 'Показать кнопки RetKit';
      tab.addEventListener('click', (e) => { e.stopPropagation(); write(KEY_OFF, null); apply(); });
      document.body.appendChild(tab);
    }
    apply();
  }

  function mount(options) {
    opts = { ids: [], windows: [], anchor: { left: 10, bottom: 54 }, ...options };
    sync();
    if (!timer) timer = setInterval(sync, 1500);
    try {
      addEventListener('resize', () => apply());
      addEventListener('storage', (e) => { if (e.key === KEY_OFF || e.key === KEY_POS) apply(); });
    } catch {}
  }

  return { mount, sync, apply, isOff };
})();
