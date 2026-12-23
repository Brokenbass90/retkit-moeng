/*
 * dock.js — свернуть кнопки RetKit, чтобы не перекрывали страницу.
 *
 * На маленьких экранах кнопки RetKit в левом нижнем углу закрывают пункты меню
 * MoEngage/UCC. Маленький «×» над кнопками прячет их все разом; вместо них у
 * левого края остаётся узкий язычок «RK» — клик возвращает кнопки. Состояние
 * запоминается для сайта (localStorage), окна RetKit при сворачивании закрываются.
 *
 *   RetKitDock.mount({ ids: ['…', …], anchor: { left: 10, bottom: 54 } })
 * ids — плавающие элементы RetKit на этой странице. Пока ни одного нет на
 * странице, ни «×», ни язычка тоже нет.
 */
var RetKitDock = (function () {
  'use strict';
  const KEY = 'retkit.dock.collapsed';
  const CLS = 'rk-dock-off';
  const X_ID = 'retkit-dock-x';
  const TAB_ID = 'retkit-dock-tab';
  const STYLE_ID = 'retkit-dock-style';
  let opts = null;
  let timer = 0;

  const isOff = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
  const setOff = (v) => { try { v ? localStorage.setItem(KEY, '1') : localStorage.removeItem(KEY); } catch {} };

  function style() {
    if (document.getElementById(STYLE_ID)) return;
    const s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = `${opts.ids.map((id) => `html.${CLS} #${id}`).join(',')}{display:none!important}
      #${X_ID}{position:fixed;z-index:2147483647;width:18px;height:18px;border-radius:50%;border:1px solid #334155;background:#0f1722;color:#a9b6c8;
        font:700 11px/16px system-ui,sans-serif;text-align:center;cursor:pointer;padding:0;box-shadow:0 2px 6px rgba(0,0,0,.35);opacity:.85}
      #${X_ID}:hover{opacity:1;color:#fff;border-color:#64748b}
      #${TAB_ID}{position:fixed;left:0;bottom:24px;z-index:2147483647;width:20px;height:44px;border:0;border-radius:0 9px 9px 0;
        background:#3b5bfd;color:#fff;font:700 10px/1 system-ui,sans-serif;cursor:pointer;padding:0;opacity:.75;writing-mode:vertical-rl;letter-spacing:1px;
        box-shadow:0 2px 8px rgba(0,0,0,.3)}
      #${TAB_ID}:hover{opacity:1;width:24px}
      html:not(.${CLS}) #${TAB_ID}{display:none}
      html.${CLS} #${X_ID}{display:none}`;
    (document.head || document.documentElement).appendChild(s);
  }

  function apply() {
    document.documentElement.classList.toggle(CLS, isOff());
  }

  function sync() {
    if (!opts || !document.body) return;
    const present = opts.ids.some((id) => document.getElementById(id));
    let x = document.getElementById(X_ID);
    let tab = document.getElementById(TAB_ID);
    // Свёрнуто — язычок нужен, даже если кнопки скрыты (они на странице, просто display:none).
    if (!present) { x?.remove(); tab?.remove(); return; }
    style();
    apply();
    if (!x) {
      x = document.createElement('button');
      x.id = X_ID; x.type = 'button'; x.textContent = '×';
      x.title = 'Свернуть кнопки RetKit (вернуть — язычок «RK» у левого края)';
      x.style.left = `${opts.anchor.left}px`; x.style.bottom = `${opts.anchor.bottom}px`;
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        setOff(true); apply();
        try { opts.onCollapse?.(); } catch {}
      });
      document.body.appendChild(x);
    }
    if (!tab) {
      tab = document.createElement('button');
      tab.id = TAB_ID; tab.type = 'button'; tab.textContent = 'RK';
      tab.title = 'Показать кнопки RetKit';
      tab.addEventListener('click', (e) => { e.stopPropagation(); setOff(false); apply(); });
      document.body.appendChild(tab);
    }
  }

  function mount(options) {
    opts = { ids: [], anchor: { left: 10, bottom: 54 }, ...options };
    sync();
    if (!timer) timer = setInterval(sync, 1500);
    try { window.addEventListener('storage', (e) => { if (e.key === KEY) apply(); }); } catch {}
  }

  return { mount, sync, isOff, KEY };
})();
