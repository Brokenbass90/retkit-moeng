/*
 * RetKit Placeholder QA — проверка плейсхолдеров письма UCC по всем локалям.
 *
 *   analyze(html, registry)   → токены, ошибки (строка, кусок кода, подсказка)
 *   render(html, opts)        → «аналог конечного письма»: плейсхолдеры заменены
 *                               тестовыми значениями, сломанные — красным
 *   compareLocales(locales)   → расхождения плейсхолдеров между локалями
 *   openInspector(opts)       → окно поверх страницы: локали слева, письмо, ошибки
 *
 * Только чтение. Ничего не отправляет наружу, ИИ не нужен: правила + парсер секций.
 * Синтаксис — Mustache, как в UCC: {{var}}, {{#sec}}…{{/sec}}, {{^sec}}…{{/sec}}, {{embedded.x}}.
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
    const scan = blankNonContent(src);
    const tokens = [];
    const issues = [];
    const keys = {};
    const issue = (level, type, index, raw, message, fix) => issues.push({
      level, type, message, line: lineAt(src, index), raw, snippet: snippetAt(src, index, raw.length), fix: fix || null, index,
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
      tokens.push({ index: m.index, length: m[0].length, raw, kind, key });
      const k = (kind === 'var' ? '' : sigil) + key;
      keys[k] = (keys[k] || 0) + 1;
      if (/^\{\{\{?[ \t]|[ \t]\}?\}\}$|[#^\/][ \t]/.test(raw)) {
        issue('warn', 'spaces', m.index, raw, `Пробелы внутри скобок: ${raw} — бэкенд может не узнать`, `{{${sigil}${key}}}`);
      }
      if (DEPRECATED[key]) {
        issue('error', 'deprecated', m.index, raw, `Устаревший ключ ${raw} — сервис его не передаёт, будет пусто. Нужен {{${DEPRECATED[key]}}}`, raw.replace(key, DEPRECATED[key]));
      } else if (!registry[key]) {
        const s = suggest(key, registry);
        if (s && s.kind === 'case') issue('error', 'case', m.index, raw, `Неправильный регистр: ${raw}`, raw.replace(key, s.to));
        else if (s && s.kind === 'typo') issue('error', 'typo', m.index, raw, `Неизвестный плейсхолдер ${raw} — опечатка? Похоже на {{${s.to}}}`, raw.replace(key, s.to));
        else issue('error', 'unknown', m.index, raw, `Неизвестный плейсхолдер ${raw} — его нет в словаре`, null);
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
        issue('warn', 'optional', t.index, t.raw, `${t.raw} может прийти пустым, а он вне секции {{#${t.key}}}…{{/${t.key}}} — получится «${shown.slice(0, 70)}»`, `{{#${t.key}}}…${t.raw}…{{/${t.key}}}`);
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
    const a = opts.analysis || analyze(src, registry);
    const valueOf = (key) => {
      if (opts.mode === 'empty') return '';
      if (opts.values && Object.prototype.hasOwnProperty.call(opts.values, key)) return opts.values[key];
      return registry[key] ? registry[key].mock : undefined;
    };
    const truthy = (key) => {
      if (opts.sections && opts.sections[key] != null) return Boolean(opts.sections[key]);
      const v = valueOf(key);
      return !(v === undefined || v === null || v === '' || v === false || v === 0 || v === '0' || v === 'false');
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
      if (t.kind === 'broken') { if (visible()) out += S({ kind: 'broken', raw: t.raw }); continue; }
      if (t.kind === 'var') {
        if (visible()) out += S({ kind: registry[t.key] ? 'var' : 'unknown', raw: t.raw, key: t.key, value: valueOf(t.key) });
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
    const plain = (e) => (e.kind === 'var' ? esc(e.value) : e.raw);
    const mark = (e) => {
      if (e.kind === 'broken' || e.kind === 'unknown') {
        return `<span style="background:#fee2e2 !important;color:#b91c1c !important;outline:2px solid #dc2626;border-radius:3px;font-weight:700 !important;font-family:monospace !important" title="Ошибка плейсхолдера">${esc(e.raw)}</span>`;
      }
      if (e.kind === 'sec') return `<span style="background:#fef3c7 !important;color:#92400e !important;font:11px monospace !important">${esc(e.raw)}</span>`;
      const v = e.value;
      if (v === '' || v == null || v === false) {
        return opts.highlight ? `<span style="outline:1px dashed #f59e0b;color:#b45309 !important;font:11px monospace !important" title="${esc(e.raw)} — пусто">∅</span>` : '';
      }
      return opts.highlight ? `<span style="background:rgba(34,197,94,.25) !important;outline:1px solid #16a34a;border-radius:3px" title="${esc(e.raw)}">${esc(v)}</span>` : esc(v);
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

  // ─── Окно ────────────────────────────────────────────────────────────────
  /**
   * opts: { title, env, locales: [{ code, html, subject }], registry, onSaveRegistry(added), onExport(report),
   *         previewCss — добавить CSS в превью (например, фон, если картинки не грузятся) }
   */
  function openInspector(o) {
    const doc = root.document;
    const ID = 'retkit-qa';
    const old = doc.getElementById(ID);
    if (old) old.remove();
    const registry = { ...DEFAULT_REGISTRY, ...(o.registry || {}) };
    const contract = o.contract === null ? null : (o.contract || contractFor(o.template || o.title, { ...CONTRACTS, ...(o.contracts || {}) }));
    const locales = (o.locales || []).filter((l) => String(l.html || '').trim());
    if (!locales.length) { if (root.alert) root.alert('В письме нет локалей с HTML'); return null; }
    const state = { code: (locales.find((l) => /^en/i.test(l.code)) || locales[0]).code, mode: 'filled', highlight: true, width: 640, sections: {}, values: {}, tab: 'issues' };
    const results = new Map();
    let cmp = null;
    const runAll = () => {
      results.clear();
      for (const l of locales) {
        const r = analyze(l.html, registry, { contract });
        // Subject проверяется теми же правилами; его ошибки — в общем списке локали.
        const s = analyze(String(l.subject || ''), registry, { contract });
        for (const i of s.issues) { i.line = 'Subject'; i.index = -1; }
        r.issues = [...s.issues, ...r.issues];
        r.subjectKeys = s.keys;
        results.set(l.code, r);
      }
      cmp = compareLocales(locales, registry);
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
    const panel = h('div', 'width:360px;flex:0 0 360px;border-left:1px solid #1f2a3b;overflow:auto;padding:10px 12px');
    // Узкое окно: локали — строкой сверху, ошибки — под письмом.
    const fit = () => {
      const w = root.innerWidth || 1400;
      const narrow = w < 1100;
      body.style.flexDirection = narrow ? 'column' : 'row';
      side.style.cssText = narrow ? 'display:flex;flex-wrap:wrap;gap:4px;padding:6px 8px;border-bottom:1px solid #1f2a3b;flex:0 0 auto' : 'width:150px;flex:0 0 150px;border-right:1px solid #1f2a3b;overflow:auto;padding:8px';
      center.style.minHeight = narrow ? '55%' : '';
      panel.style.cssText = narrow ? 'flex:1 1 40%;border-top:1px solid #1f2a3b;overflow:auto;padding:10px 12px;min-height:0' : 'width:360px;flex:0 0 360px;border-left:1px solid #1f2a3b;overflow:auto;padding:10px 12px';
      for (const b of side.querySelectorAll('button')) b.style.width = narrow ? 'auto' : '100%';
    };
    try { root.addEventListener('resize', fit); } catch {}
    body.append(side, center, panel);
    wrap.append(head, body);
    doc.body.appendChild(wrap);
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    function close() { wrap.remove(); doc.removeEventListener('keydown', onKey, true); try { root.removeEventListener('resize', fit); } catch {} }
    doc.addEventListener('keydown', onKey, true);

    const meta = h('div', 'display:flex;flex-direction:column;gap:3px;padding:8px 12px;background:#f8fafc;border-bottom:1px solid #cbd5e1;color:#0f172a;font-size:12px');
    const frameBox = h('div', 'flex:1;overflow:auto;display:flex;justify-content:center;padding:14px');
    const frame = h('iframe', 'border:0;background:#fff;box-shadow:0 4px 20px rgba(0,0,0,.15);border-radius:6px;min-height:100%;height:2400px');
    frame.setAttribute('sandbox', ''); // без скриптов, форм и переходов: письмо — аналог, не рассылка
    frame.setAttribute('title', 'Аналог письма');
    frameBox.append(frame);
    center.append(meta, frameBox);
    const current = () => locales.find((l) => l.code === state.code);
    const errorsOf = (r) => r.issues.filter((i) => i.level === 'error').length;

    function paintHead() {
      head.textContent = '';
      const total = [...results.values()].reduce((s, r) => s + errorsOf(r), 0);
      const diffN = Object.keys(cmp.diffs).length;
      const t = h('div', 'flex:1;min-width:220px');
      t.append(h('div', 'font-weight:700;font-size:15px', `🧪 Проверка плейсхолдеров · ${o.title || 'письмо'}`));
      t.append(h('div', `font-size:12px;color:${total ? '#fca5a5' : '#86efac'}`,
        `${locales.length} лок. · ${total ? `ошибок: ${total}` : 'ошибок нет'} · ${diffN ? `отличаются от большинства: ${diffN} лок.` : 'плейсхолдеры во всех локалях совпадают'}${o.env ? ` · ${o.env}` : ''}`));
      const ct = h('div', `font-size:11px;color:${contract ? '#93c5fd' : '#fcd34d'}`, contract
        ? `Контракт ${contract.name}: ${contract.keys.length} переменных + embedded.* (наведите — список)`
        : 'Контракта для этого письма нет — проверка по общему словарю. Нужен список переменных от разработки.');
      if (contract) ct.title = contract.keys.join('\n');
      t.append(ct);
      head.append(t);
      head.append(btn('С тестовыми данными', () => { state.mode = 'filled'; paint(); }, state.mode === 'filled'));
      head.append(btn('Пустые значения', () => { state.mode = 'empty'; paint(); }, state.mode === 'empty'));
      head.append(btn(state.highlight ? '◉ Подсветка' : '○ Подсветка', () => { state.highlight = !state.highlight; paint(); }, state.highlight));
      head.append(btn('Desktop', () => { state.width = 640; paint(); }, state.width === 640));
      head.append(btn('Mobile', () => { state.width = 375; paint(); }, state.width === 375));
      if (o.onExport) head.append(btn('⬇ Отчёт', () => o.onExport(report())));
      head.append(btn('✕', close));
    }
    function paintSide() {
      side.textContent = '';
      side.append(h('div', 'color:#8b97ab;font-size:11px;text-transform:uppercase;margin:2px 4px 6px', 'Локали'));
      for (const l of locales) {
        const r = results.get(l.code);
        const err = errorsOf(r);
        const warn = r.issues.length - err + ((cmp.diffs[l.code] || []).length ? 1 : 0);
        const on = l.code === state.code;
        const b = h('button', `display:flex;justify-content:space-between;align-items:center;width:100%;margin-bottom:3px;padding:6px 8px;border-radius:7px;border:1px solid ${on ? '#3b82f6' : 'transparent'};background:${on ? '#172a45' : 'transparent'};color:#e8eef8;cursor:pointer;font:600 12px system-ui,sans-serif`);
        b.type = 'button';
        const lab = h('span', '', l.code.toUpperCase());
        if (l.unsaved) { lab.append(h('span', 'color:#f87171;margin-left:4px', '●')); lab.title = 'Не сохранено в UCC — проверяется то, что сейчас в редакторе'; }
        b.append(lab);
        b.append(h('span', `font-size:11px;padding:1px 6px;border-radius:9px;background:${err ? '#b91c1c' : warn ? '#b45309' : '#15803d'};color:#fff`, err ? `✕ ${err}` : warn ? `⚠ ${warn}` : '✓'));
        b.onclick = () => { state.code = l.code; paint(); };
        side.append(b);
      }
    }
    function paintPreview() {
      const l = current();
      const r = results.get(l.code);
      const opts = { registry, analysis: r, mode: state.mode, highlight: state.highlight, sections: state.sections, values: state.values };
      let html = render(l.html, opts);
      const extra = `<style>a{pointer-events:none}${o.previewCss || ''}</style>`;
      html = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${extra}</head>`) : `${extra}${html}`;
      frame.style.width = `${state.width}px`;
      frame.srcdoc = html;
      meta.textContent = '';
      if (l.unsaved) meta.append(h('div', 'color:#b91c1c;font-weight:700', '● Не сохранено в UCC — проверяется код из редактора. Сохраните (Save), когда исправите.'));
      const tOpts = { registry, mode: state.mode, sections: state.sections, values: state.values };
      const line = (label, text) => {
        const d = h('div', '');
        d.append(h('b', 'color:#475569;margin-right:6px', label));
        const s = h('span', '');
        s.innerHTML = text ? renderText(text, tOpts) : '<i style="color:#94a3b8">нет</i>';
        d.append(s);
        meta.append(d);
      };
      line('Subject:', l.subject || '');
      const pre = (l.html.match(/<div[^>]*class="[^"]*preheader[^"]*"[^>]*>([\s\S]*?)<\/div>/i) || [])[1] || '';
      line('Preheader:', pre.replace(/<[^>]+>/g, '').replace(/&nbsp;|&raquo;|&zwnj;|&#8203;/g, ' ').replace(/[»\s]+$/g, '').replace(/\s+/g, ' ').trim());
    }
    function paintIssues(l, r) {
      const d = cmp.diffs[l.code] || [];
      if (!r.issues.length && !d.length) panel.append(h('div', 'color:#86efac;font-weight:600', `✓ ${l.code.toUpperCase()}: плейсхолдеры в порядке`));
      for (const i of r.issues) {
        const err = i.level === 'error';
        const c = h('div', `margin-bottom:8px;padding:8px 9px;border-radius:9px;background:${err ? '#2a1215' : '#2a2010'};border:1px solid ${err ? '#7f1d1d' : '#78350f'}`);
        c.append(h('div', `font-weight:700;color:${err ? '#fca5a5' : '#fcd34d'}`, `${err ? '✕' : '⚠'} ${typeof i.line === 'number' ? `стр. ${i.line}` : i.line}: ${i.message}`));
        c.append(h('div', 'margin-top:4px;font:11px/1.4 ui-monospace,Menlo,monospace;color:#cbd5e1;word-break:break-all', i.snippet));
        if (i.fix) c.append(h('div', 'margin-top:4px;font:11px ui-monospace,Menlo,monospace;color:#86efac', `Исправить на: ${i.fix}`));
        if (i.type === 'unknown') {
          const add = btn('+ Это правильный плейсхолдер — в словарь', () => {
            const key = (i.raw.match(/[A-Za-z_][\w.]*/) || [''])[0];
            const v = root.prompt ? root.prompt(`Тестовое значение для {{${key}}}`, 'test') : 'test';
            if (v == null) return;
            registry[key] = { mock: v, note: 'добавлено вручную' };
            if (o.onSaveRegistry) o.onSaveRegistry({ [key]: registry[key] });
            runAll();
            paint();
          });
          add.style.marginTop = '6px';
          c.append(add);
        }
        panel.append(c);
      }
      if (d.length) {
        panel.append(h('div', 'margin:10px 0 4px;color:#fcd34d;font-weight:700', '⚠ Отличается от большинства локалей:'));
        for (const x of d) panel.append(h('div', 'font:12px ui-monospace,Menlo,monospace;color:#e5e7eb;margin-bottom:2px', `{{${x.key}}}: здесь ${x.have}, у большинства ${x.ref}`));
        panel.append(h('div', 'color:#8b97ab;font-size:11px;margin-top:4px', 'Разное число — не всегда ошибка (грамматика языка), но посмотрите глазами.'));
      }
    }
    function paintValues(r) {
      const keys = [...new Set(r.tokens.filter((t) => t.kind !== 'broken').map((t) => t.key))];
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
        const row = h('label', 'display:block;margin-bottom:6px');
        row.append(h('div', `font:11px ui-monospace,Menlo,monospace;color:${registry[k] ? '#93c5fd' : '#fca5a5'}`, `{{${k}}}${registry[k] ? '' : ' — неизвестный'}`));
        const inp = h('input', 'width:100%;box-sizing:border-box;padding:6px 8px;border-radius:7px;border:1px solid #2a3647;background:#0a0f18;color:#e8eef8;font:12px system-ui,sans-serif');
        inp.value = String(Object.prototype.hasOwnProperty.call(state.values, k) ? state.values[k] : ((registry[k] || {}).mock == null ? '' : registry[k].mock));
        inp.oninput = () => { state.values[k] = inp.value; paintPreview(); };
        row.append(inp);
        panel.append(row);
      }
      panel.append(h('div', 'color:#8b97ab;font-size:11px;margin-top:6px', 'Значения — только для этой проверки. Попробуйте длинное имя, ноль, пусто — как ляжет вёрстка.'));
    }
    function paintCompare() {
      panel.append(h('div', 'color:#8b97ab;margin-bottom:6px', 'Сколько раз плейсхолдер встречается в каждой локали. Жёлтое — не как у большинства локалей (если большинство есть: с 3 локалей). Красный ключ — нет в словаре.'));
      const box = h('div', 'overflow:auto');
      const tbl = h('table', 'border-collapse:collapse;font:11px ui-monospace,Menlo,monospace');
      const hr = h('tr', '');
      hr.append(h('th', 'text-align:left;padding:3px 6px;color:#8b97ab;position:sticky;left:0;background:#0b111b', 'плейсхолдер'));
      for (const x of locales) hr.append(h('th', 'padding:3px 5px;color:#8b97ab', x.code.toUpperCase()));
      tbl.append(hr);
      for (const row of cmp.rows) {
        const tr = h('tr', 'border-top:1px solid #1f2a3b');
        tr.append(h('td', `padding:3px 6px;white-space:nowrap;position:sticky;left:0;background:#0b111b;color:${registry[row.key.replace(/^[#^\/]/, '')] ? '#e8eef8' : '#fca5a5'}`, row.key));
        for (const x of locales) {
          const n = row.counts[x.code];
          const okN = row.ref == null ? null : n === row.ref;
          tr.append(h('td', `padding:3px 5px;text-align:center;color:${okN == null ? '#cbd5e1' : okN ? '#86efac' : '#fcd34d'};font-weight:${okN === false ? 700 : 400}`, String(n)));
        }
        tbl.append(tr);
      }
      box.append(tbl);
      panel.append(box);
    }
    function paintPanel() {
      panel.textContent = '';
      const l = current();
      const r = results.get(l.code);
      const tabs = h('div', 'display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap');
      tabs.append(btn(`Ошибки ${l.code.toUpperCase()} (${r.issues.length + ((cmp.diffs[l.code] || []).length ? 1 : 0)})`, () => { state.tab = 'issues'; paintPanel(); }, state.tab === 'issues'));
      tabs.append(btn('Значения', () => { state.tab = 'values'; paintPanel(); }, state.tab === 'values'));
      tabs.append(btn('Все локали', () => { state.tab = 'compare'; paintPanel(); }, state.tab === 'compare'));
      panel.append(tabs);
      if (state.tab === 'issues') paintIssues(l, r);
      else if (state.tab === 'values') paintValues(r);
      else paintCompare();
    }
    function report() {
      return {
        title: o.title, env: o.env, at: new Date().toISOString(),
        locales: locales.map((l) => ({ code: l.code, issues: results.get(l.code).issues.map(({ index, ...x }) => x), diffs: cmp.diffs[l.code] || [] })),
      };
    }
    function paint() { paintHead(); paintSide(); paintPreview(); paintPanel(); fit(); }
    paint();
    return { close, report, results };
  }

  root.RetKitPlaceholderQA = { DEFAULT_REGISTRY, DEPRECATED, CONTRACTS, contractFor, analyze, render, renderText, compareLocales, openInspector };
})(typeof window !== 'undefined' ? window : globalThis);
