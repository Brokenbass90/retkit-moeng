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
  assert.match(monthly.issues[0].message, /получится «based on your status\.»/);
  assert.equal(monthly.issues[0].level, 'warn', 'пустой level_name — предупреждение, не ошибка');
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
console.log('✓ placeholder QA: поломки, регистр, опечатки, секции, подстановка, пустые значения, сравнение локалей');
