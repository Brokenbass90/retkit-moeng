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
