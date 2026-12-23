// Проверка плейсхолдеров (src/ucc/placeholder-qa.js): ловит поломки, подставляет значения, сравнивает локали.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../src/ucc/placeholder-qa.js', import.meta.url), 'utf8');
const ctx = {}; ctx.globalThis = ctx; vm.createContext(ctx); vm.runInContext(src, ctx);
const Q = ctx.RetKitPlaceholderQA;

// Чистое письмо — без ошибок; CSS в <style> не путается с плейсхолдерами.
const ok = '<html><head><style>.a{padding:0}@media (max-width:600px){.b{color:red}}</style></head><body><p>Welcome{{#level_name}} to {{level_name}}{{/level_name}}!</p><a href="{{embedded.company_terms_link}}">T</a> {{level_number}}</body></html>';
assert.equal(Q.analyze(ok).issues.length, 0);

// Все типы поломок.
const bad = '<p>{{level_number} · {{Expires_at}} · {{levl_name}} · {level_name}} · level_number}} · {{ level_name }} · {{#cashback_visible}}x{{/level_number}} · {{}} · {{brand_new_key}}</p>';
const types = Q.analyze(bad).issues.map((i) => `${i.type}:${i.raw.trim()}`);
for (const want of ['braces:{{level_number}', 'case:{{Expires_at}}', 'typo:{{levl_name}}', 'braces:{level_name}}', 'braces:level_number}}', 'spaces:{{ level_name }}', 'section:{{/level_number}}', 'braces:{{}}', 'unknown:{{brand_new_key}}']) {
  assert.ok(types.includes(want), `ловит ${want}; нашлось: ${types.join(' | ')}`);
}
assert.equal(Q.analyze(bad).issues.find((i) => i.type === 'case').fix, '{{expires_at}}');

// Подстановка: значения в тексте и в href, секции, пустой режим.
const out = Q.render(ok);
assert.match(out, /Welcome to Gold!/);
assert.match(out, /href="https:\/\/iqoption\.com\/terms"/);
const empty = Q.render(ok, { mode: 'empty' });
assert.match(empty, /Welcome!/, 'пустое level_name прячет секцию');
assert.match(Q.render(ok, { sections: { level_name: false } }), /Welcome!/);
assert.match(Q.render(ok, { values: { level_name: 'Platinum' } }), /Welcome to Platinum!/);
// Сломанное — красным, в тексте как есть.
assert.match(Q.render('<p>x {{levl_name}} y</p>'), /#fee2e2[^>]*>\{\{levl_name\}\}<\/span>/);

// Сравнение локалей.
const cmp = Q.compareLocales([{ code: 'en', html: ok }, { code: 'es', html: ok }, { code: 'ar', html: ok.replace('{{level_number}}', '') }]);
assert.deepEqual(JSON.parse(JSON.stringify(cmp.diffs.ar)), [{ key: 'level_number', have: 0, ref: 1 }], 'AR потерял плейсхолдер');
assert.deepEqual(Object.keys(Q.compareLocales([{ code: 'en', html: ok }, { code: 'ar', html: '' }]).diffs), [], 'две локали — большинства нет, не судим');

// Баги из ревью 08.12 (тред с разработкой): контракт письма, устаревший ключ, регистр, необязательный ключ вне секции.
{
  const welcome = Q.analyze('<div class="preheader">You\'re now {{Level_Name}. </div><p>Level {{Level_Number}}{{#level_name}} — you\'re now {{level_name}}{{/level_name}}.</p>', Q.DEFAULT_REGISTRY, { contract: Q.contractFor('loyalty-program.welcome.email') });
  const w = welcome.issues.map((i) => `${i.type}:${i.raw}`);
  assert.ok(w.includes('braces:{{Level_Name}') && w.includes('case:{{Level_Number}}'), w.join(' | '));
  const levelUp = Q.analyze('<p>Gift boxes received: {{boxes_count}}</p>', Q.DEFAULT_REGISTRY, { contract: Q.contractFor('loyalty-program.gift-box-level-up.email') });
  assert.equal(levelUp.issues[0].type, 'deprecated');
  assert.equal(levelUp.issues[0].fix, '{{level_gift_boxes_quantity}}');
  const credited = Q.analyze('<p>As a {{level_name}} trader you get {{cashback_rate_percent}}%</p>', Q.DEFAULT_REGISTRY, { contract: Q.contractFor('cashback.cashback-credited.email') });
  assert.ok(credited.issues.some((i) => i.type === 'contract' && i.raw === '{{level_name}}'), 'level_name не передаётся в cashback-credited');
  const monthly = Q.analyze('<p>based on your <b>{{level_name}}</b> status.</p>', Q.DEFAULT_REGISTRY, { contract: Q.contractFor('loyalty-program.gift-box-monthly') });
  assert.match(monthly.issues[0].message, /пустым: «based on your status\.»/);
  assert.equal(monthly.issues[0].level, 'info', 'пустой level_name без обёртки — симуляция, не ошибка и не предупреждение');
  assert.equal(monthly.issues[0].cat, 'sim');
  // Без контракта — общий словарь; эталона-локали нет: «норма» — большинство локалей.
  const cmp3 = Q.compareLocales([{ code: 'en', html: '{{level_name}}' }, { code: 'ar', html: '{{level_name}}{{level_name}}' }, { code: 'es', html: '{{level_name}}{{level_name}}' }]);
  assert.deepEqual(Object.keys(cmp3.diffs), ['en'], 'сломанный EN не становится эталоном');
}

// Userscript: модуль вставлен сборкой, пункт меню есть.
const dist = fs.readFileSync(new URL('../dist/retkit-ucc-export.user.js', import.meta.url), 'utf8');
assert.match(dist, /root\.RetKitPlaceholderQA = /, 'сборка вставила модуль в userscript');
assert.match(dist, /🧪 Проверить плейсхолдеры/);
assert.match(dist, /const html = aceEditor\(\)\.getValue\(\);[\s\S]*unsaved: true/, 'открытая локаль — из редактора, с несохранёнными правками');
// Ошибка из живого UCC 08.12: {{#level_name} — одна скобка.
const live = Q.analyze('<p>Welcome{{#level_name} to {{level_name}}{{/level_name}}!</p>').issues.map((i) => i.type);
assert.ok(live.includes('braces') && live.includes('section'), live.join(','));
// ─── Ревью 08.12 (внешний осмотр) ───────────────────────────────────────
{
  const C = Q.contractFor('cashback.cashback-credited.email');
  // 1. Превью по контракту: ключ, который письму не передают, не получает mock — ∅ красным.
  const r1 = Q.render('<p>As a {{level_name}} trader: {{cashback_amount}}</p>', { contract: C });
  assert.doesNotMatch(r1, /Gold/, 'level_name не передаётся в credited — Gold не подставляется');
  assert.match(r1, /∅/);
  assert.match(r1, /\$25\.00/);
  assert.doesNotMatch(Q.render('<a href="x?l={{level_name}}">a</a>', { contract: C }), /Gold/, 'и в атрибуте пусто');
  assert.match(Q.render('<p>{{#level_name}}X{{/level_name}}Y</p>', { contract: C }), /<p>Y<\/p>/, 'секция по ключу вне контракта — ложь');
  assert.match(Q.render('<p>{{boxes_count}}</p>'), /#fee2e2/, 'устаревший ключ красным');
  // 2. Пропавший плейсхолдер: есть у большинства, нет в этой локали — ошибка контракта.
  const lc = Q.localeChecks([
    { code: 'en', html: '<p>{{cashback_amount}} {{period_end}}</p>', subject: 'Your {{cashback_amount}}' },
    { code: 'es', html: '<p>{{cashback_amount}} {{period_end}}</p>', subject: 'Tu {{cashback_amount}}' },
    { code: 'fr', html: '<p>{{cashback_amount}}</p>', subject: 'Votre cashback' },
    { code: 'de', html: '', subject: 'Ihr' },
  ]);
  const fr = lc.fr.map((i) => `${i.type}:${i.line}:${i.raw}`);
  assert.ok(fr.includes('missing:HTML:{{period_end}}') && fr.includes('missing:Subject:{{cashback_amount}}'), fr.join(' | '));
  assert.equal(lc.fr.find((i) => i.type === 'missing').cat, 'contract');
  // 4. Пустая локаль — ошибка, а не тихо выкинута; в большинство не считается.
  assert.ok(lc.de.some((i) => i.type === 'empty' && i.level === 'error'));
  assert.ok(!lc.de.some((i) => i.type === 'missing'), 'пустой локали не пишем ещё и «пропал»');
  // 6. Subject: пробелы по краям, не переведён, пусто.
  const sc = Q.localeChecks([
    { code: 'en', html: 'x', subject: 'Your cashback is waiting for you' },
    { code: 'es', html: 'x', subject: 'Your cashback is waiting for you' },
    { code: 'ar', html: 'x', subject: ' استردادك النقدي' },
    { code: 'th', html: 'x', subject: '' },
  ]);
  assert.match(sc.es[0].message, /как в EN/);
  assert.match(sc.ar[0].message, /Пробел в начале/);
  assert.equal(sc.ar[0].fix, 'استردادك النقدي');
  assert.ok(sc.th.some((i) => i.type === 'subject' && i.level === 'error'));
  assert.equal(sc.en.length, 0);
  // 3. Mustache: "0"/"false" — истина; false/0/''/[] — ложь; {{{x}}}, {{&x}} без экранирования; комментарии.
  const sec = '{{#cashback_visible}}ON{{/cashback_visible}}';
  assert.match(Q.render(sec, { values: { cashback_visible: 'false' } }), /ON/, 'строка "false" — истина, как в Mustache');
  assert.match(Q.render(sec, { values: { cashback_visible: '0' } }), /ON/);
  for (const v of [false, 0, '', []]) assert.doesNotMatch(Q.render(sec, { values: { cashback_visible: v } }), /ON/, `ложь: ${JSON.stringify(v)}`);
  assert.match(Q.render('<p>{{{code}}}|{{&code}}|{{code}}</p>', { values: { code: '<b>1</b>' } }), /<b>1<\/b>\|<b>1<\/b>\|&lt;b&gt;1&lt;\/b&gt;/);
  const cm = Q.analyze('<p>{{! это комментарий, не {{плейсхолдер }}A{{level_number}}</p>');
  assert.equal(cm.issues.length, 0, cm.issues.map((i) => i.message).join(' | '));
  assert.doesNotMatch(Q.render('<p>{{! заметка }}A</p>'), /заметка/);
  // 7. Превью без запросов наружу.
  const sp = Q.safePreview('<html><head><title>t</title></head><body><img src="https://t.example/open.gif" width="1" height="1"><img src="https://cdn.example/hero.png" width="600"><link rel="dns-prefetch" href="//x.example"></body></html>');
  assert.match(sp, /Content-Security-Policy" content="default-src 'none'; img-src https: http: data:/);
  assert.doesNotMatch(sp, /open\.gif|dns-prefetch/, 'пиксель и prefetch вырезаны');
  assert.match(sp, /hero\.png/, 'обычные картинки остаются');
  assert.match(Q.safePreview('<p>x</p>', { images: false }), /img-src data:;/, 'картинки можно выключить');
  // 10. Группы в отчёте.
  const g = Q.analyze('<p>{{levl_name}} {{boxes_count}} {{level_name}}</p>', Q.DEFAULT_REGISTRY, { contract: Q.contractFor('loyalty-program.gift-box-level-up') });
  assert.deepEqual(JSON.parse(JSON.stringify(g.issues.map((i) => i.cat))), ['syntax', 'contract', 'sim']);
}

// 4/5/8/10. Окно на фейковом DOM: пустая локаль остаётся, контракт сохраняется, отчёт по группам, без контракта — «не проверен».
{
  const mkNode = (tag) => {
    const n = { tagName: tag, style: {}, children: [], attrs: {}, textContent: '', innerHTML: '', value: '', select() {},
      append(...c) { this.children.push(...c); }, appendChild(c) { this.children.push(c); return c; },
      setAttribute(k, v) { this.attrs[k] = v; }, remove() {}, querySelectorAll() { return []; } };
    Object.defineProperty(n.style, 'cssText', { set() {}, get() { return ''; } });
    return n;
  };
  const doc = { body: mkNode('body'), createElement: mkNode, getElementById: () => null, addEventListener() {}, removeEventListener() {} };
  const saved = {};
  const w = { document: doc, innerWidth: 1400, addEventListener() {}, removeEventListener() {}, alert() {}, confirm: () => true };
  const ctx2 = {}; ctx2.window = w; Object.assign(w, {}); vm.createContext(ctx2); vm.runInContext(src.replace(/typeof window !== 'undefined' \? window : globalThis/, 'window'), ctx2);
  const Q2 = w.RetKitPlaceholderQA;
  const ui = Q2.openInspector({ title: 'x', template: 'cashback.cashback-credited.email', locales: [
    { code: 'en', html: '<p>{{cashback_amount}} {{period_end}}</p>', subject: 'A' },
    { code: 'es', html: '<p>{{cashback_amount}} {{period_end}}</p>', subject: 'B' },
    { code: 'pt', html: '<p>{{cashback_amount}}</p>', subject: 'C ' },
    { code: 'ar', html: '   ', subject: 'D' },
  ], onSaveContracts: (c) => Object.assign(saved, c) });
  const rep = ui.report();
  assert.deepEqual(JSON.parse(JSON.stringify(rep.locales.map((l) => l.code))), ['en', 'es', 'pt', 'ar'], 'пустая AR не выкинута');
  assert.equal(rep.locales[3].issues.content[0].type, 'empty');
  assert.equal(rep.locales[2].issues.contract[0].type, 'missing');
  assert.equal(rep.checked.contract, 'cashback.cashback-credited');
  assert.equal(rep.summary.contentErrors, 1);
  const none = Q2.openInspector({ title: 'y', template: 'some.unknown.email', locales: [{ code: 'en', html: '<p>{{level_name}}</p>', subject: 'S' }] }).report();
  assert.equal(none.checked.contract, false, 'без контракта — не проверен, а не «ок»');
  assert.equal(none.summary.contractErrors, null);
}
const ucc = fs.readFileSync(new URL('../src/ucc/retkit-ucc-export.user.js', import.meta.url), 'utf8');
assert.match(ucc, /onSaveContracts: \(changed\) => gm\.set\(QA_CONTRACTS/, 'свои контракты хранятся в Tampermonkey');
// ─── 08.12, 2-й заход: неизвестные, не верифицированные, пробелы — явно; отчёт для агента ──
{
  // Неизвестный без значения — красный токен; с вписанным значением — значение в красной рамке.
  assert.match(Q.render('<p>{{promo_code}}</p>'), /#fee2e2[^>]*>\{\{promo_code\}\}<\/span>/);
  const withVal = Q.render('<p>Code: {{promo_code}}</p>', { values: { promo_code: 'SALE10' } });
  assert.match(withVal, /outline:2px solid #dc2626[^>]*title="\{\{promo_code\}\} — неизвестный[^>]*>SALE10<\/span>/);
  assert.match(Q.render('<a href="x?c={{promo_code}}">a</a>', { values: { promo_code: 'SALE10' } }), /href="x\?c=SALE10"/);
  // Пробел в скобках — ошибка и красный токен, значение не подставляется.
  const sp = Q.analyze('<p>{{ level_name }}</p>').issues;
  assert.equal(sp[0].type, 'spaces'); assert.equal(sp[0].level, 'error');
  assert.match(Q.render('<p>{{ level_name }}</p>'), /#fee2e2[^>]*>\{\{ level_name \}\}<\/span>/);
  // Не верифицирован: добавлен вручную → жёлтое предупреждение, в превью жёлтая пунктирная рамка.
  const reg = { ...Q.DEFAULT_REGISTRY, promo_code: { mock: 'SALE10', verified: false } };
  const un = Q.analyze('<p>{{promo_code}}</p>', reg).issues;
  assert.equal(un.length, 1); assert.equal(un[0].type, 'unverified'); assert.equal(un[0].level, 'warn');
  assert.match(Q.render('<p>{{promo_code}}</p>', { registry: reg, highlight: true }), /dashed #d97706[^>]*>SALE10</);
  assert.equal(Q.isVerified('level_name'), true);
  assert.equal(Q.isVerified('promo_code', { ...reg, promo_code: { mock: 'x', verified: true } }), true);
  assert.equal(Q.analyze('<p>{{promo_code}}</p>', { ...reg, promo_code: { mock: 'x', verified: true } }).issues.length, 0);
  // Без окна (для агента): отчёт и «как прочитается».
  const rep = Q.check({ template: 'cashback.cashback-credited.email', locales: [
    { code: 'en', html: '<p>{{cashback_amount}} {{period_end}}</p>', subject: 'Hi' },
    { code: 'es', html: '<p>{{cashback_amount}} {{period_end}}</p>', subject: ' Hola' },
    { code: 'pt', html: '<p>{{cashback_amount}} {{ period_end }}</p>', subject: 'Oi' },
  ] });
  assert.equal(rep.checked.contract, 'cashback.cashback-credited');
  assert.equal(rep.summary.syntaxErrors, 1);
  assert.equal(rep.locales[1].issues.content[0].type, 'subject');
  const txt = Q.previewText('<html><head><style>p{}</style></head><body><p>Hi {{levl_name}}, {{level_name}} got {{cashback_amount}}!</p><a href="{{embedded.unsubscribe_link}}">Unsub</a></body></html>', { contract: Q.contractFor('cashback.cashback-credited') });
  assert.equal(txt, 'Hi ⟦{{levl_name}}⟧, ⟦∅⟧ got $25.00!\n[https://iqoption.com/unsubscribe] Unsub');
  assert.match(Q.previewText('<p>Welcome{{#level_name}} to {{level_name}}{{/level_name}}!</p>', { mode: 'empty' }), /^Welcome!$/);
}
// Userscript: связь с агентом — только чтение.
{
  const us = fs.readFileSync(new URL('../src/ucc/retkit-ucc-export.user.js', import.meta.url), 'utf8');
  const tools = us.match(/const AI_TOOLS = \{([\s\S]*?)\n    \};/)[1];
  const names = [...tools.matchAll(/\n      async (\w+)\(/g)].map((m) => m[1]);
  assert.deepEqual(names, ['status', 'options', 'create_templates', 'read_email', 'check_placeholders', 'preview_text', 'open_check', 'list_templates']);
  assert.doesNotMatch(tools, /pushToUcc|putJson|method: 'PUT'|method: 'POST'|\/status\/3|setSubject|setValue/, 'агент в UCC ничего не пишет');
  assert.match(us, /event\.origin !== AI\.origin \|\| event\.source !== AI\.win/, 'команды принимаются только от своего окна связи');
  assert.match(us, /🤖 Подключить AI/);
}
// Ссылки и картинки; чистый HTML для отправки.
{
  assert.equal(Q.linkChecks('<a href="#" target="_blank"> <img src="https://cdn/h.png" alt=""> </a>').length, 0, 'href="#" вокруг картинки — не ошибка');
  const L = Q.linkChecks('<a href="">a</a><a href="#">b</a><a href="javascript:x()">c</a><a href="http://x.com">d</a><a href="/promo">e</a><a href="https://x.com/a b">f</a><a href="{{embedded.unsubscribe_link}}">ok</a><a href="mailto:a@b.c">ok</a><a name="top">ok</a><img src="https://cdn/x.png" alt=""><img src="http://cdn/y.png" alt="y"><img src="img/z.png" alt="z"><img src="https://cdn/w.png"><img alt="n">');
  const got = L.map((i) => `${i.type}:${i.level}`);
  assert.deepEqual(JSON.parse(JSON.stringify(got)), ['link:error', 'link:error', 'link:error', 'link:warn', 'link:error', 'link:error', 'image:warn', 'image:error', 'image:error', 'image:info'], got.join(' '));
  assert.equal(L[3].fix, 'https://x.com');
  assert.match(L[L.length - 1].message, /без alt: 1/);
  assert.equal(L.every((i) => i.cat === 'links'), true);
  const rep2 = Q.check({ template: 'cashback.cashback-reminder.email', locales: [{ code: 'en', html: '<a href="#">x</a> {{cashback_amount}}', subject: 'S' }] });
  assert.equal(rep2.summary.linkErrors, 1);
  assert.equal(rep2.checked.links, true);
  const clean = Q.renderClean('<p>{{#level_name}}Hi {{level_name}}, {{/level_name}}{{promo_code}} {{cashback_amount}} {{levl_name}}</p>', { contract: Q.contractFor('cashback.cashback-credited'), values: { promo_code: 'SALE10' } });
  assert.equal(clean, '<p>SALE10 $25.00 </p>', 'чистый HTML: без меток; вне контракта — пусто; сломанный — пусто');
  assert.doesNotMatch(Q.renderClean('<p>{{level_name}}</p>'), /<span/);
}
// Отправка теста через UCC: значения подставлены, футер {{embedded.*}} оставлен UCC.
{
  const html = '<p>Hi {{level_name}}, {{cashback_amount}}</p><a href="{{embedded.unsubscribe_link}}">u</a> {{embedded.company_address}}';
  const out = Q.renderClean(html, { contract: Q.contractFor('cashback.cashback-credited'), keepEmbedded: true });
  assert.equal(out, '<p>Hi , $25.00</p><a href="{{embedded.unsubscribe_link}}">u</a> {{embedded.company_address}}');
  assert.equal(Q.subjectClean('Your {{cashback_amount}} & more', {}), 'Your $25.00 & more');
  assert.equal(Q.subjectClean('{{#level_name}}{{level_name}}: {{/level_name}}gift', { mode: 'empty' }), 'gift');
}
console.log('✓ placeholder QA: поломки, регистр, опечатки, секции, подстановка, пустые значения, сравнение локалей');
