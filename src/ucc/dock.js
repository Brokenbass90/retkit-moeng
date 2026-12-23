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
