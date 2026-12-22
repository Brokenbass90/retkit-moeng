// Мост UCC → MoEngage: скрипт RetKit UCC Export на двух «вкладках» с общим хранилищем
// Tampermonkey + модуль ucc-import в RetKit for MoEngage (на фейках MoEngage).
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const uccSrc = fs.readFileSync(new URL('../src/ucc/retkit-ucc-export.user.js', import.meta.url), 'utf8');
const importSrc = fs.readFileSync(new URL('../src/moengage/ucc-import.js', import.meta.url), 'utf8');
const mapFile = JSON.parse(fs.readFileSync(new URL('../tools/ucc-footer-map.json', import.meta.url), 'utf8'));
const tick = () => new Promise((r) => setTimeout(r, 0));

// Общее хранилище GM: слушатели получают remote=true, если писала другая вкладка.
const store = {};
const listeners = [];
function gmFor(tab) {
  return {
    GM_getValue: (k, d) => (k in store ? JSON.parse(JSON.stringify(store[k])) : d),
    GM_setValue: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); for (const l of listeners) if (l.k === k) setTimeout(() => l.fn(k, null, JSON.parse(JSON.stringify(v)), l.tab !== tab), 0); },
    GM_addValueChangeListener: (k, fn) => { listeners.push({ k, fn, tab }); },
    GM_listValues: () => Object.keys(store),
    GM_deleteValue: (k) => { delete store[k]; },
  };
}
function fakeDom() {
  const nodes = [];
  const make = (tag) => {
    const n = { tag, style: {}, dataset: {}, children: [], textContent: '', id: '', listeners: {}, isConnected: true,
      appendChild(c) { this.children.push(c); return c; }, append(...c) { this.children.push(...c); }, insertBefore(c) { this.children.push(c); },
      addEventListener(t, f) { this.listeners[t] = f; }, remove() { this.removed = true; this.isConnected = false; }, click() {},
      contains(x) { return x === this || this.children.some((c) => c && typeof c.contains === 'function' && c.contains(x)); } };
    nodes.push(n); return n;
  };
  const docListeners = {};
  return { nodes, document: { docListeners, addEventListener: (t, f) => { docListeners[t] = f; }, getElementById: (id) => nodes.find((n) => n.id === id && !n.removed) || null, createElement: make, createTextNode: (t) => ({ t }), body: make('body') } };
}
function tab(host, pathname, extra = {}) {
  const dom = fakeDom();
  const timers = [];
  const fastTimeout = (fn, ms = 0, ...args) => {
    const delay = Number(ms) || 0;
    // Long safety guards (e.g. 90s/180s Promise.race timeouts) keep their real duration
    // so they never fire early, while .unref() stops orphaned guards from blocking exit.
    if (delay >= 10000) {
      const t = setTimeout(fn, delay, ...args);
      t.unref?.();
      return t;
    }
    return setTimeout(fn, 0, ...args);
  };
  const sandbox = {
    location: { host, pathname }, ...dom, ...gmFor(host),
    setInterval: (f) => { timers.push(f); return timers.length; }, setTimeout: fastTimeout, clearTimeout, console, Promise, JSON, Date, Math,
    TextEncoder, Blob, URL, Uint8Array, Uint32Array, DataView, ArrayBuffer, alert: () => {},
    CustomEvent: class { constructor(t) { this.type = t; } }, dispatchEvent() {}, addEventListener() {},
    ...extra,
  };
  sandbox.window = sandbox; sandbox.unsafeWindow = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(uccSrc, sandbox);
  return { sandbox, dom, timers };
}

const tpl = {
  id: 15928, name: '2fa-code', email_sender_id: 1, email_category_id: 3, microservice_name: 'auth',
  microservice: { Name: 'auth', JWT: 'SECRET.JWT' },
  locales: [
    { locale: { short_name: 'en' }, subject: 'Your code', html_body: '<a href="{{embedded.domain}}/traderoom/">l</a><p>{{code}}</p>{{embedded.risk_warning}}{{embedded.company_address}}<a href="{{embedded.company_terms_link}}">T</a>' },
    { locale: { short_name: 'pt' }, subject: 'Seu código', html_body: '<p>{{code}}</p>{{embedded.risk_warning}}' },
    { locale: { short_name: 'ru' }, subject: 'Ваш код', html_body: '<p>{{code}}</p>' },
    { locale: { short_name: 'fr' }, subject: 'Code', html_body: ' ' },
  ],
};
const calls = [];
const responses = { '/api/email/templates/15928': tpl, '/api/email/senders/': [{ id: 1, email: 'noreply@iqoption.com', name: 'IQ Option' }], '/api/email/categories': [] };
const fetch = async (url, opts) => { calls.push(opts?.method || 'GET'); return { ok: url in responses, status: 200, json: async () => JSON.parse(JSON.stringify(responses[url])) }; };

// 1. Вкладка UCC: кнопки, присутствие, карта = tools/ucc-footer-map.json
const ucc = tab('ucc.int.iqoption.com', '/email-templates/15928/edit', { fetch });
const exp = ucc.sandbox.__retkitUccExport;
assert.deepEqual(JSON.parse(JSON.stringify(exp.MAP)), { replace: mapFile.replace, attributes: mapFile.attributes, moengageLocales: mapFile.moengageLocales, managePrefAttr: mapFile.managePrefAttr });
assert.ok(ucc.dom.nodes.find((n) => n.id === 'retkit-ucc-pill'), 'одна кнопка RetKit');
assert.ok(!ucc.dom.nodes.find((n) => n.id === 'retkit-ucc-export' && !n.removed), 'отдельной кнопки ZIP больше нет');
await tick(); await tick();
for (const f of ucc.timers) await f();
const presence = Object.entries(store).filter(([k]) => k.startsWith('retkit.ucc.presence.')).map(([, v]) => v);
assert.equal(presence.length, 1);
assert.equal(presence[0].name, '2fa-code');
assert.equal(presence[0].microservice, 'auth');

// 2. Задание: футер, локали, Default из EN, пропуски, без JWT
const mail = await exp.collect(15928);
const t = exp.transferFor(mail);
assert.deepEqual([...t.locales.map((l) => l.mo)], ['Default', 'en_US', 'pt_PT']);
assert.deepEqual([...t.skipped], ['RU']);
assert.deepEqual([...t.empty], ['FR']);
assert.match(t.locales[1].html, /iq_risk_warning_noreg_EN.*ContentBlock\['address'\]/s);
assert.match(t.locales[1].html, /iqbroker\.co\/lp\/multilink/);
assert.doesNotMatch(t.locales[1].html, /data-msys-unsubscribe/, 'скрытой глобальной отписки нет');
{
  // Видимая отписка → блок iq_unsubscribe + data-msys-managepref; скрытая глобальная — тоже есть; universal → universal-link.
  const f = exp.applyFooter('<a href="https://x.com" universal="true">A</a><a href="{{embedded.company_terms_link}}">T</a><a style="color:red" href="{{embedded.unsubscribe_link}}">Unsub</a></body>', 'en');
  assert.match(f, /<a data-msys-managepref="1" style="color:red" href="\{\{ContentBlock\['iq_unsubscribe'\]\}\}">Unsub<\/a>/);
  assert.doesNotMatch(f, /data-msys-unsubscribe/, 'скрытой глобальной отписки нет');
  assert.equal(exp.applyFooter(f, 'en'), f, 'повторный прогон ничего не меняет');
  assert.match(f, /universal-link="true"/);
  assert.doesNotMatch(f, / universal="true"/);
}
assert.match(t.locales[2].html, /iq_risk_warning_noreg_PT/);
assert.equal(t.footerLeftovers.length, 0);
assert.equal(t.senderEmail, 'noreply@iqoption.com');
assert.ok(!JSON.stringify(t).includes('SECRET'), 'JWT не попадает в задание');

// 3. Вкладка MoEngage: RetKit (фейк API) + мост; кнопка ⇄ UCC забирает письмо и переносит
let active = 'EN'; let locales = ['EN', 'EN_US']; const htmls = {}; const subjects = {}; let addCalls = 0;
const bridgeApi = {
  listLocales: async () => [...locales],
  addLocales: async () => { addCalls += 1; return { ok: true }; },
  getActiveLocale: () => active,
  switchLocale: async (l) => { active = /^default$/i.test(l) ? 'EN' : l.toUpperCase(); return true; },
  setLocaleHtmlStable: async (l, html) => { htmls[active] = html; return { ok: true }; },
  setSubject: (s) => { subjects[active] = s; return true; },
  getSubject: () => subjects[active] || '',
  readSender: () => ({ found: true, fromEmail: 'promo@iqoption.com', senderName: 'IQ' }),
};
const mo = tab('dashboard-02.moengage.com', '/v4/campaigns/x', { __RetKitMoEngageBridgeApi: bridgeApi, __RetKitMoEngageCore: { flushBeforeLocaleSwitch: () => ({ ok: true }), setMultiLocaleBusy() {} } });
vm.runInContext(importSrc, mo.sandbox);
const imp = mo.sandbox.__RetKitUccImport;
const st = imp.status();
assert.equal(st.ready, true, st.line);
assert.match(st.line, /2fa-code · auth · INT/);

const planned = await imp.agent({});
assert.deepEqual([...planned.plan.missing], ['pt_PT']);
assert.deepEqual(locales, ['EN', 'EN_US'], 'план ничего не меняет');

// Вторая вкладка UCC с другим письмом: агенту предлагают выбрать, по id берётся нужное.
responses['/api/email/templates/777'] = { ...tpl, id: 777, name: 'mail-changing_email', microservice_name: 'core' };
const ucc2 = tab('ucc.int.iqoption.com', '/email-templates/777/edit', { fetch });
await tick(); await tick();
for (const f of ucc2.timers) await f();
const two = imp.status();
assert.equal(two.tabs.length, 2, two.line);
assert.match(two.line, /открыто писем 2/);
const choose = await imp.agent({});
assert.equal(choose.choose.length, 2);
const picked = await imp.agent({ id: 777 });
assert.equal(picked.plan.name, 'mail-changing_email');

// pt_PT нет в письме: мост локали НЕ создаёт, пишет только в существующие
const done = await imp.agent({ apply: true, id: 15928 });
assert.equal(addCalls, 1, '0.13.6: недостающие локали RetKit создаёт сам через «+ Locale» (один вызов)');
assert.equal(done.written, 2, done.lines.join('\n'));
assert.equal(done.failed, 1);
assert.ok(done.results.some((r) => r.locale === 'pt_PT' && !r.ok));
assert.deepEqual(locales, ['EN', 'EN_US']);
assert.match(htmls.EN, /noreg_EN/);
assert.doesNotMatch(htmls.EN, /data-msys-unsubscribe/, 'скрытой глобальной отписки нет');
assert.equal(subjects.EN_US, 'Your code');
assert.equal(active, 'EN', 'вернулись на исходную локаль');
assert.ok(calls.every((m) => m === 'GET'), 'в UCC только GET');

// Есть все локали → всё переносится
locales.push('PT_PT');
const full = await imp.agent({ apply: true, id: 15928 });
assert.equal(full.ok, true, full.lines.join('\n'));
assert.equal(full.written, 3);
assert.match(htmls.PT_PT, /noreg_PT/);
assert.equal(subjects.PT_PT, 'Seu código');

// Вкладка не переключилась → в чужую локаль не пишем
const before = htmls.EN;
bridgeApi.switchLocale = async () => true; // «переключилась», но active остаётся
active = 'EN';
const guard = await imp.agent({ apply: true, id: 15928 });
assert.ok(guard.results.some((r) => r.locale === 'pt_PT' && !r.ok && /не открыл вкладку/.test(r.reason)));
bridgeApi.switchLocale = async (l) => { active = /^default$/i.test(l) ? 'EN' : l.toUpperCase(); return true; };

// MoEngage переключил вкладку, но switch вернул false (как в живом пилоте 23.11) → пишем, вкладка верная
bridgeApi.switchLocale = async (l) => { active = /^default$/i.test(l) ? 'EN' : l.toUpperCase(); return false; };
const falsy = await imp.agent({ apply: true, id: 15928 });
assert.equal(falsy.ok, true, falsy.lines.join('\n'));
bridgeApi.switchLocale = async (l) => { active = /^default$/i.test(l) ? 'EN' : l.toUpperCase(); return true; };

// 4. Ошибка одной локали не останавливает остальные
bridgeApi.setLocaleHtmlStable = async () => (active === 'PT_PT' ? { ok: false, reason: 'MoEngage did not keep the HTML' } : { ok: true });
const partial = await imp.agent({ apply: true, id: 15928 });
assert.equal(partial.written, 2);
assert.equal(partial.failed, 1);
assert.ok(partial.lines.some((l) => l.includes('pt_PT') && l.includes('did not keep')));

// 5. Агент через agent-relay: ucc_status в статусе
// 6. UCC INT → UCC PROD: окно переноса (откуда → куда, локали), задание, помощник в PROD
{
  const ed = { v: 'old', setValue(v) { this.v = v; }, getValue() { return this.v; } };
  const subj = { value: 'old subj', events: [], closest: () => ({ innerText: 'Subject' }), dispatchEvent(e) { this.events.push(e.type); } };
  class HTMLInputElement {}
  Object.defineProperty(HTMLInputElement.prototype, 'value', { set(v) { this._v = v; }, get() { return this._v; }, configurable: true });
  Object.setPrototypeOf(subj, HTMLInputElement.prototype);
  const prodTpl = { ...tpl, id: 4097, locales: tpl.locales.filter((l) => l.locale.short_name !== 'ru') };
  const prodResponses = { ...responses, '/api/email/templates/4097': prodTpl };
  const prodFetch = async (url, opts) => { calls.push(opts?.method || 'GET'); return { ok: url in prodResponses, status: 200, json: async () => JSON.parse(JSON.stringify(prodResponses[url])) }; };
  const confirms = [];
  const prod = tab('ucc.iqoption.com', '/email-templates/4097/edit', {
    fetch: prodFetch, ace: { edit: () => ed }, HTMLInputElement, Event: class { constructor(t) { this.type = t; } },
    confirm: (m) => { confirms.push(m); return true; },
  });
  let active = 'pt';
  const tabsEl = ['en', 'pt', 'fr'].map((c) => ({ innerText: c.toUpperCase(), click() { active = c; } }));
  prod.sandbox.document.querySelector = (q) => (q === '.ant-tabs-tab-active' ? { innerText: active.toUpperCase() } : q === '.ace_editor' ? {} : null);
  prod.sandbox.document.querySelectorAll = (q) => (q === 'input' ? [subj] : q === '.ant-tabs-tab' ? tabsEl : []);
  for (const f of prod.timers) await f();
  await tick(); await tick();
  for (const f of prod.timers) await f(); // второй сигнал — уже с именем письма

  // INT читает PROD через GM_xmlhttpRequest (другой сайт), только GET
  const xhrCalls = [];
  ucc.sandbox.GM_xmlhttpRequest = (o) => { xhrCalls.push(o); setTimeout(() => o.onload({ status: 200, responseText: JSON.stringify(prodTpl) }), 0); };
  const opened = [];
  ucc.sandbox.open = (u) => opened.push(u);
  for (const f of ucc.timers) await f();
  await tick(); await tick();
  ucc.dom.nodes.find((n) => n.id === 'retkit-ucc-pill' && !n.removed).onclick();
  const transferBtn = ucc.dom.nodes.filter((n) => typeof n.onclick === 'function').find((n) => n.children.some((c) => /Перенести в UCC PROD/.test(c.textContent || '')));
  assert.ok(transferBtn, 'в меню INT есть «⇄ Перенести в UCC PROD»');
  transferBtn.onclick();
  const input = ucc.dom.nodes.find((n) => n.tag === 'input' && !n.removed);
  assert.match(input.value, /ucc\.iqoption\.com\/email-templates\/4097\/edit/, 'цель подставилась из открытой вкладки PROD');
  for (let i = 0; i < 6; i += 1) await tick();
  assert.equal(xhrCalls[0].method, 'GET');
  const texts = ucc.dom.nodes.filter((n) => !n.removed).map((n) => n.textContent || '');
  assert.ok(texts.some((t) => /Без изменений \(3\)/.test(t)), 'EN/PT/FR в PROD такие же');
  assert.ok(texts.some((t) => /Создастся в PROD \(1\)/.test(t)), 'RU в PROD создастся');
  assert.ok(texts.some((t) => /Залить в письмо PROD/.test(t)), 'главная кнопка — залить сразу');
  const go = ucc.dom.nodes.find((n) => !n.removed && typeof n.onclick === 'function' && /открыть письмо PROD и вставлять по локали/.test(n.textContent || ''));
  go.onclick();
  assert.equal(opened.length, 0, 'PROD уже открыт — новую вкладку не открываем');
  await tick(); await tick();

  // PROD: помощник
  for (const f of prod.timers) await f();
  const guide = () => prod.dom.nodes.find((n) => n.id === 'retkit-ucc-guide' && !n.removed);
  assert.ok(guide(), 'в PROD появился помощник переноса');
  const findBtn = (re) => prod.dom.nodes.filter((n) => !n.removed && typeof n.onclick === 'function').find((n) => re.test(n.textContent || ''));
  const before = calls.length;
  findBtn(/^1\. Вставить PT/).onclick();
  assert.equal(ed.v, tpl.locales[1].html_body, 'HTML PT вставлен как есть');
  assert.equal(subj._v, 'Seu código', 'Subject PT вставлен');
  assert.ok(subj.events.includes('input'));
  assert.equal(confirms.length, 1, 'PROD: одно подтверждение на весь перенос');
  findBtn(/^3\. Дальше: EN/).onclick();
  assert.equal(active, 'en', '«Дальше» переключает вкладку локали');
  await new Promise((r) => setTimeout(r, 450));
  findBtn(/^1\. Вставить EN/).onclick();
  assert.equal(confirms.length, 1, 'второй раз не спрашивает');
  assert.ok(calls.slice(before).every((m) => m === 'GET'), 'в UCC ничего не сохраняется');
}

// 7. Клик мимо окна закрывает его, клик внутри — нет
{
  const t2 = tab('ucc.int.iqoption.com', '/email-templates/15928/edit', { fetch });
  for (const f of t2.timers) await f();
  const pill = t2.dom.nodes.find((n) => n.id === 'retkit-ucc-pill' && !n.removed);
  pill.onclick();
  const menu = () => t2.dom.nodes.find((n) => n.id === 'retkit-ucc-menu' && !n.removed);
  const down = t2.dom.document.docListeners.mousedown;
  assert.ok(menu() && down, 'окно открыто, слушатель стоит');
  down({ target: menu().children[0] });
  assert.ok(menu(), 'клик внутри окна — не закрывает');
  down({ target: { outside: true } });
  assert.ok(!menu(), 'клик мимо окна — закрывает');
}

// 8. «⚡ Перенести всё»: создаёт недостающие локали (POST [{locale_id}]) и сохраняет код+тему (PUT), без register
{
  const db = { id: 777, name: 'fraud-2', locales: [{ id: 5001, locale_id: 2, locale: { short_name: 'en' }, subject: 'Old EN', html_body: '' }] };
  const reqs = [];
  const f = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    reqs.push({ method, url, body: opts.body ? JSON.parse(opts.body) : undefined });
    if (url === '/api/init') return { ok: true, status: 200, json: async () => ({ locales: [{ id: 2, short_name: 'en' }, { id: 7, short_name: 'pt' }, { id: 9, short_name: 'de' }] }) };
    if (url === '/api/email/templates/777' && method === 'GET') return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(db)) };
    if (url === '/api/email/templates/777/locales' && method === 'POST') {
      for (const x of JSON.parse(opts.body)) db.locales.push({ id: 6000 + x.locale_id, locale_id: x.locale_id, locale: { short_name: x.locale_id === 7 ? 'pt' : 'de' }, subject: '', html_body: '' });
      return { ok: true, status: 200, json: async () => ({}) };
    }
    const m = url.match(/^\/api\/email\/templates\/777\/locales\/(\d+)$/);
    if (m && method === 'PUT') { const rec = db.locales.find((l) => String(l.id) === m[1]); Object.assign(rec, JSON.parse(opts.body)); return { ok: true, status: 204, json: async () => ({}) }; }
    return { ok: false, status: 404, json: async () => ({ error: 'nf' }) };
  };
  const alerts = [];
  const t3 = tab('ucc.int.iqoption.com', '/email-templates/777/edit', { fetch: f, confirm: () => true, alert: (m) => alerts.push(m), location: { host: 'ucc.int.iqoption.com', pathname: '/email-templates/777/edit', reload() {} } });
  t3.sandbox.document.querySelector = () => null;
  t3.sandbox.document.querySelectorAll = () => [];
  store['retkit.ucc.u2u.jobs'] = { 'ucc.int.iqoption.com:777': { ts: Date.now(), from: { host: 'studio', label: 'студии', name: 'fraud-2' }, to: { host: 'ucc.int.iqoption.com', id: '777' }, done: {},
    locales: [{ code: 'en', subject: 'Contract terminated', html: '<p>EN</p>' }, { code: 'pt', subject: 'Seu contrato foi rescindido', html: '<p>PT</p>' }, { code: 'de', subject: '', html: '<p>DE</p>' }] } };
  for (const fn of t3.timers) await fn();
  const all = t3.dom.nodes.find((n) => !n.removed && typeof n.onclick === 'function' && /Перенести всё сразу/.test(n.textContent || ''));
  assert.ok(all, 'в помощнике есть «⚡ Перенести всё сразу»');
  await all.onclick();
  const post = reqs.find((r) => r.method === 'POST');
  assert.deepEqual(post.body, [{ locale_id: 7 }, { locale_id: 9 }], 'создаёт только недостающие PT и DE');
  const puts = reqs.filter((r) => r.method === 'PUT');
  assert.equal(puts.length, 3);
  assert.equal(db.locales.find((l) => l.locale.short_name === 'pt').subject, 'Seu contrato foi rescindido');
  assert.equal(db.locales.find((l) => l.locale.short_name === 'pt').html_body, '<p>PT</p>');
  assert.equal(db.locales.find((l) => l.locale.short_name === 'en').subject, 'Contract terminated');
  assert.ok(!reqs.some((r) => /register|status/.test(r.url)), 'Set as Ready не нажимает');
  assert.match(alerts.at(-1), /Сохранено: 3/);
}

// 9. Студия → MoEngage: окно показывает, что перенесётся и что сделать человеку; задание уходит во вкладку MoEngage
{
  store['retkit.mo.presence.motab1'] = { ts: Date.now(), tab: 'motab1', title: 'Fraud-2 (TEST)', campaign: 'abc123', locales: ['Default', 'EN_US', 'PT_PT'], editor: true };
  const studio = tab('localhost:3000', '/constructor', {
    RetKitStudioExport: {
      info: () => ({ mode: 'constructor', name: 'fraud-2', locales: ['en', 'pt', 'es', 'ru'] }),
      allLocales: async () => ({ name: 'fraud-2', locales: [
        { code: 'en', subject: 'Termination', html: '<p>{{code}}</p>{{embedded.risk_warning}}' },
        { code: 'pt', subject: 'Rescisão', html: '<p>PT</p>' },
        { code: 'es', subject: 'Rescisión', html: '<p>ES</p>' },
        { code: 'ru', subject: 'Расторжение', html: '<p>RU</p>' },
      ] }),
    },
  });
  for (const f of studio.timers) await f();
  assert.equal(typeof studio.sandbox.__retkitUccBridge.openMoFromStudio, 'function', 'мост студии умеет MoEngage');
  studio.sandbox.__retkitUccBridge.openMoFromStudio();
  for (let i = 0; i < 6; i += 1) await tick();
  const texts = studio.dom.nodes.filter((n) => !n.removed).map((n) => n.textContent || '');
  assert.ok(texts.some((t) => /Перенесётся \(3\)/.test(t)), 'Default+EN_US+PT_PT перенесутся');
  assert.ok(texts.some((t) => /Нет в этом письме MoEngage \(1\)/.test(t)) && texts.includes('es_ES'), 'ES: добавьте «+ Locale» в MoEngage');
  assert.ok(texts.some((t) => /пока нет \(1\)/.test(t)) && texts.includes('RU'), 'RU: в MoEngage такой локали нет — попросить завести');
  assert.ok(texts.some((t) => /не знает \(1\)/.test(t)), '{{code}} — плейсхолдер, который MoEngage не знает');
  const go = studio.dom.nodes.find((n) => !n.removed && typeof n.onclick === 'function' && /Залить в MoEngage/.test(n.textContent || ''));
  go.onclick();
  const pushed = store['retkit.ucc.push'];
  assert.equal(pushed.targetTab, 'motab1');
  assert.ok(pushed.transfer.locales.some((l) => l.mo === 'pt_PT' && l.subject === 'Rescisão'), 'тема локали едет в MoEngage');
  assert.ok(pushed.transfer.locales.find((l) => l.mo === 'en_US').html.includes("iq_risk_warning_noreg_EN"), 'футер — блоками MoEngage');
}

// 10. Пресеты UCC: студия → пресет INT одной кнопкой (GM_xmlhttpRequest → /api/email/presets), повторная заливка
{
  const db = { id: 121, name: 'fraud', locales: [{ id: 901, locale_id: 2, locale: { short_name: 'en' }, subject: '', html_body: '<p>old</p>' }] };
  const reqs = [];
  const handle = (method, url, body) => {
    reqs.push({ method, url });
    if (url === '/api/init') return [200, { locales: [{ id: 2, short_name: 'en' }, { id: 7, short_name: 'pt' }] }];
    if (url === '/api/email/presets/121' && method === 'GET') return [200, db];
    if (url === '/api/email/presets/121/locales' && method === 'POST') { for (const x of body) db.locales.push({ id: 950 + x.locale_id, locale_id: x.locale_id, locale: { short_name: 'pt' }, subject: '', html_body: '' }); return [200, {}]; }
    const m = url.match(/^\/api\/email\/presets\/121\/locales\/(\d+)$/);
    if (m && method === 'PUT') { Object.assign(db.locales.find((l) => String(l.id) === m[1]), body); return [204, null]; }
    return [404, { error: 'nf' }];
  };
  let studioLocales = [{ code: 'en', subject: 'Hold', html: '<p>EN</p>' }, { code: 'pt', subject: 'Retido', html: '<p>PT</p>' }];
  const confirms = [];
  const studio = tab('localhost:3000', '/workbench', {
    confirm: (m) => { confirms.push(m); return true; },
    RetKitStudioExport: { info: () => ({ mode: 'code', name: 'fraud', locales: ['en', 'pt'] }), allLocales: async () => ({ name: 'fraud', locales: JSON.parse(JSON.stringify(studioLocales)) }) },
  });
  studio.sandbox.GM_xmlhttpRequest = (o) => {
    const path = o.url.replace(/^https:\/\/ucc\.int\.iqoption\.com/, '');
    assert.ok(o.url.startsWith('https://ucc.int.iqoption.com/'), 'пишем только в INT');
    const [status, data] = handle(o.method, path, o.data ? JSON.parse(o.data) : undefined);
    setTimeout(() => o.onload({ status, responseText: data == null ? '' : JSON.stringify(data) }), 0);
  };
  for (const f of studio.timers) await f();
  studio.sandbox.__retkitUccBridge.openFromStudio();
  const input = studio.dom.nodes.find((n) => n.tag === 'input' && !n.removed);
  input.value = 'https://ucc.int.iqoption.com/presets/121/edit';
  studio.dom.nodes.find((n) => !n.removed && typeof n.onclick === 'function' && n.textContent === 'INT').onclick();
  for (let i = 0; i < 6; i += 1) await tick();
  assert.equal(reqs[0].url, '/api/email/presets/121', 'пресет читается через /api/email/presets');
  let texts = studio.dom.nodes.filter((n) => !n.removed).map((n) => n.textContent || '');
  assert.ok(texts.includes('пресет') && texts.includes('«fraud»'), 'окно понимает, что цель — пресет');
  assert.ok(texts.some((t) => /Перезапишется \(1\)/.test(t)) && texts.some((t) => /Создастся в INT \(1\)/.test(t)));
  const go = () => studio.dom.nodes.find((n) => !n.removed && typeof n.onclick === 'function' && /Залить/.test(n.textContent || ''));
  assert.match(go().textContent, /Залить в пресет INT · 2 лок/);
  await go().onclick();
  for (let i = 0; i < 6; i += 1) await tick();
  assert.equal(db.locales.find((l) => l.locale.short_name === 'pt').html_body, '<p>PT</p>');
  assert.equal(db.locales.find((l) => l.locale.short_name === 'en').subject, 'Hold');
  assert.ok(!reqs.some((r) => /templates/.test(r.url) && r.method !== 'GET'), 'в письма не пишет — только в пресет');
  assert.ok(!reqs.some((r) => /status|register/.test(r.url)), 'Set as Ready не нажимает');
  texts = studio.dom.nodes.filter((n) => !n.removed).map((n) => n.textContent || '');
  assert.ok(texts.some((t) => /Сохранено: 2/.test(t)), 'итог в окне');
  assert.ok(texts.some((t) => /Без изменений \(2\)/.test(t)), 'после заливки окно показывает свежее состояние');
  // Нашли ошибку → поправили в студии → залили снова: перезаписывается только изменённое
  studioLocales[1].html = '<p>PT fixed</p>';
  input.value = 'https://ucc.int.iqoption.com/presets/121/edit';
  const putsBefore = reqs.filter((r) => r.method === 'PUT').length;
  await go().onclick();
  for (let i = 0; i < 6; i += 1) await tick();
  assert.equal(db.locales.find((l) => l.locale.short_name === 'pt').html_body, '<p>PT fixed</p>', 'повторная заливка работает');
  assert.ok(reqs.filter((r) => r.method === 'PUT').length > putsBefore);
  assert.match(confirms.at(-1), /перезаписать изменённые \(1\): PT/);
  assert.ok(store['retkit.ucc.updated']?.id === '121', 'открытые вкладки пресета узнают об обновлении');

  // Помощник во вкладке пресета (путь «вставлять по локали» / «⚡ Перенести всё» там)
  const f = async (url, opts = {}) => { const [status, data] = handle(opts.method || 'GET', url, opts.body ? JSON.parse(opts.body) : undefined); return { ok: status < 300, status, text: async () => (data == null ? '' : JSON.stringify(data)), json: async () => JSON.parse(JSON.stringify(data)) }; };
  const alerts = [];
  const p = tab('ucc.int.iqoption.com', '/presets/121/edit', { fetch: f, confirm: () => true, alert: (m) => alerts.push(m), location: { host: 'ucc.int.iqoption.com', pathname: '/presets/121/edit', reload() {} } });
  p.sandbox.document.querySelector = () => null;
  p.sandbox.document.querySelectorAll = () => [];
  store['retkit.ucc.u2u.jobs'] = { 'ucc.int.iqoption.com:preset:121': { ts: Date.now(), from: { host: 'studio', label: 'студии', name: 'fraud' }, to: { host: 'ucc.int.iqoption.com', id: '121', kind: 'preset' }, done: {}, locales: [{ code: 'en', subject: 'Hold 2', html: '<p>EN2</p>' }] } };
  for (const fn of p.timers) await fn();
  const all = p.dom.nodes.find((n) => !n.removed && typeof n.onclick === 'function' && /Перенести всё сразу/.test(n.textContent || ''));
  assert.ok(all, 'в пресете появился помощник переноса');
  await all.onclick();
  assert.equal(db.locales.find((l) => l.locale.short_name === 'en').html_body, '<p>EN2</p>');
  assert.match(alerts.at(-1), /Сохранено: 1/);

  // 0.22: перед перезаписью — резервная копия; «↶ Откатить последнюю заливку» возвращает как было.
  const key = 'retkit.ucc.backup.ucc.int.iqoption.com|preset|121';
  assert.ok(Array.isArray(store[key]) && store[key].length >= 2, 'копии перед каждой перезаписью');
  assert.ok(store[key].length <= 3, 'хранится не больше 3 копий');
  assert.equal(store[key][0].locales[0].html, '<p>EN</p>', 'последняя копия — то, что было до заливки EN2');
  assert.ok(store[key].some((b) => b.locales.some((l) => l.code === 'pt' && l.html === '<p>PT</p>')), 'копия до «PT fixed»');
  const last = p.sandbox.__retkitUccBackup.last();
  assert.equal(last.locales[0].subject, 'Hold');
  await p.sandbox.__retkitUccBackup.rollback();
  const en = db.locales.find((l) => l.locale.short_name === 'en');
  assert.equal(en.html_body, '<p>EN</p>', 'откат вернул код');
  assert.equal(en.subject, 'Hold', 'и тему');
  assert.ok(!store[key].some((b) => b.ts === last.ts), 'использованная копия убрана');
  assert.ok(!store[key].some((b) => /^копия от /.test(b.from)), 'копия самого отката не копится');
}

// 0.25.1: плашка «вышла новая версия» — сравнение версий и @connect к GitHub raw.
{
  const src = fs.readFileSync(new URL('../src/ucc/retkit-ucc-export.user.js', import.meta.url), 'utf8');
  assert.match(src, /@connect\s+raw\.githubusercontent\.com/);
  assert.match(src, /retkit-moeng\/main\/dist\//);
  const core = fs.readFileSync(new URL('../src/core/retkit-moengage-core.user.js', import.meta.url), 'utf8');
  assert.match(core, /__RetKitMoEngageVersion = '\d+\.\d+\.\d+'/);
}
// 0.24: «✉ Отправить тест» с данными — служебная копия письма в PROD создаётся сама (Replicate, POST …/copy),
// тест — штатным POST …/test из неё. Само письмо не меняется.
{
  const src = { id: 60324, name: 'cashback.cashback-credited.email', brand_id: 1, company_id: 3, email_sender_id: 5, email_category_id: 2, microservice_name: 'retention', status_id: 2,
    locales: [{ id: 11, locale_id: 2, locale: { short_name: 'en' }, subject: 'S', html_body: '<p>{{cashback_amount}}</p>' }] };
  const srcBefore = JSON.stringify(src);
  let sb = null;
  const reqs = [];
  const f = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    reqs.push({ method, url, body });
    let status = 200; let data = {};
    if (url === '/api/email/templates/60324' && method === 'GET') data = src;
    else if (url.startsWith('/api/email/templates?page=') && method === 'GET') data = { data: sb ? [{ id: sb.id, name: sb.name, brand_id: sb.brand_id }] : [] };
    else if (url === '/api/email/templates/60324/copy' && method === 'POST') { sb = { id: 777, name: body.name, brand_id: body.brand_id, company_id: body.company_id, email_sender_id: body.email_sender_id, locales: body.locales.map((l, i) => ({ id: 71 + i, locale_id: l.locale_id, locale: { short_name: 'en' }, subject: 'S', html_body: '<p>{{cashback_amount}}</p>' })) }; data = { id: 777 }; }
    else if (url === '/api/email/templates/777' && method === 'GET') data = sb;
    else if (url === '/api/init') data = { locales: [{ id: 2, short_name: 'en' }, { id: 9, short_name: 'ar' }, { id: 3, short_name: 'es' }, { id: 4, short_name: 'pt' }, { id: 5, short_name: 'id' }, { id: 6, short_name: 'fr' }, { id: 7, short_name: 'th' }, { id: 8, short_name: 'vi' }, { id: 10, short_name: 'tl' }, { id: 12, short_name: 'hl' }] };
    else if (url === '/api/email/templates/777/locales' && method === 'POST') { for (const x of body) sb.locales.push({ id: 70 + x.locale_id, locale_id: x.locale_id, locale: { short_name: x.locale_id === 9 ? 'ar' : 'xx' }, subject: '', html_body: '' }); }
    else if (/^\/api\/email\/templates\/777\/locales\/\d+$/.test(url) && method === 'PUT') { Object.assign(sb.locales.find((l) => String(l.id) === url.split('/').pop()), body); status = 204; data = null; }
    else if (url === '/api/email/templates/777/test' && method === 'POST') data = {};
    else { status = 404; data = { error: 'nf' }; }
    return { ok: status < 300, status, text: async () => (data == null ? '' : JSON.stringify(data)), json: async () => JSON.parse(JSON.stringify(data)) };
  };
  const pr = tab('ucc.iqoption.com', '/email-templates/60324/edit', { fetch: f, confirm: () => true, location: { host: 'ucc.iqoption.com', pathname: '/email-templates/60324/edit', reload() {} } });
  pr.sandbox.document.querySelector = () => null;
  pr.sandbox.document.querySelectorAll = () => [];
  for (const fn of pr.timers) await fn();
  const S = pr.sandbox.__retkitUccSendTest;
  const mail = { host: 'ucc.iqoption.com', id: 60324, name: 'cashback.cashback-credited.email' };
  const locs = [{ code: 'en', subject: 'Your $25.00', html: '<p>$25.00</p>{{embedded.company_address}}' }, { code: 'ar', subject: 'AR $25.00', html: '<p dir="rtl">$25.00</p>' }];
  const r = await S.sendTestViaSandbox({ mail, emails: ['me@company.com'], locales: locs });
  assert.equal(r.sent, 2);
  const copy = reqs.find((x) => x.url === '/api/email/templates/60324/copy');
  assert.deepEqual(copy.body, { name: 'retkit.test-sandbox', email_category_id: 2, email_sender_id: 5, microservice_name: 'retention', brand_id: 1, company_id: 3, locales: [{ locale_id: 2 }] }, 'копия — штатным Replicate UCC, бренд/отправитель как у письма');
  assert.equal(sb.locales.find((l) => l.id === 71).html_body, '<p>$25.00</p>{{embedded.company_address}}', 'в копии письмо с данными, футер — UCC');
  assert.deepEqual(reqs.find((x) => x.url === '/api/email/templates/777/test').body, { locales: [71, 79], emails: ['me@company.com'] }, 'штатный тест UCC');
  assert.equal(JSON.stringify(src), srcBefore, 'само письмо не изменилось');
  assert.ok(!reqs.some((x) => /\/60324(\/locales|\/register|\/status|$)/.test(x.url) && x.method !== 'GET'), 'в письмо 60324 ничего не пишется');
  assert.ok(!reqs.some((x) => /register|status/.test(x.url)), 'Ready не ставится');
  // Второй раз — та же копия, без новой Replicate.
  const copies = reqs.filter((x) => /\/copy$/.test(x.url)).length;
  await S.sendTestViaSandbox({ mail, emails: ['me@company.com'], locales: locs.slice(0, 1) });
  assert.equal(reqs.filter((x) => /\/copy$/.test(x.url)).length, copies, 'копия создаётся один раз');
}

// 11. MoEngage: перенос по ссылке UCC (вкладка UCC не нужна), каждый раз свежее; провал локали виден сразу и повторяется
{
  let ver = 1;
  const remote = () => ({ ...tpl, id: 5555, name: 'fraud', locales: [
    { locale: { short_name: 'en' }, subject: `Hold v${ver}`, html_body: `<p>EN v${ver}</p>` },
    { locale: { short_name: 'th' }, subject: `TH v${ver}`, html_body: `<p>TH v${ver}</p>` },
  ] });
  const xhrUrls = [];
  let act = 'EN'; const mhtml = {}; const msubj = {};
  let thBroken = true;
  const api2 = {
    listLocales: async () => ['EN', 'EN_US', 'TH_TH'],
    getActiveLocale: () => act, getNativeTabLocale: () => act,
    switchLocale: async (l) => { const want = /^default$/i.test(l) ? 'EN' : l.toUpperCase(); if (want === 'TH_TH' && thBroken) return false; act = want; return true; },
    setLocaleHtmlStable: async (l, html) => { mhtml[act] = html; return { ok: true }; },
    setSubject: (x) => { msubj[act] = x; return true; }, getSubject: () => msubj[act] || '',
  };
  const m2 = tab('dashboard-02.moengage.com', '/v4/email/create/event-trigger/6b0448756ba73a2a764d8d40', {
    __RetKitMoEngageBridgeApi: api2, __RetKitMoEngageCore: { flushBeforeLocaleSwitch: () => ({ ok: true }), setMultiLocaleBusy() {} },
    location: { host: 'dashboard-02.moengage.com', pathname: '/v4/email/create/event-trigger/6b0448756ba73a2a764d8d40', href: 'https://dashboard-02.moengage.com/v4/email/create/event-trigger/6b0448756ba73a2a764d8d40' },
    localStorage: (() => { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } }; })(),
    GM_xmlhttpRequest: (o) => { xhrUrls.push(o.url); const path = o.url.replace(/^https:\/\/[^/]+/, ''); const data = path === '/api/email/templates/5555' ? remote() : (path.startsWith('/api/email/senders') ? [{ id: 1, email: 'noreply@iqoption.com' }] : []); setTimeout(() => o.onload({ status: 200, responseText: JSON.stringify(data) }), 0); },
  });
  m2.sandbox.document.head = m2.sandbox.document.createElement('head');
  vm.runInContext(importSrc, m2.sandbox);
  const imp2 = m2.sandbox.__RetKitUccImport;
  await imp2.open();
  const nodes = () => m2.dom.nodes.filter((n) => !n.removed);
  const input = nodes().find((n) => n.tag === 'input');
  assert.ok(input, 'в окне есть поле для ссылки UCC');
  input.value = 'https://ucc.int.iqoption.com/email-templates/5555/edit';
  await input.listeners.input();
  await new Promise((r) => setTimeout(r, 450));
  for (let i = 0; i < 6; i += 1) await tick();
  assert.ok(xhrUrls.some((u) => u === 'https://ucc.int.iqoption.com/api/email/templates/5555'), 'письмо читается напрямую из UCC по ссылке');
  const goBtn = () => nodes().filter((n) => n.tag === 'button' && typeof n.onclick === 'function' && /Перенести|Повторить|Перелить/.test(n.textContent)).at(-1);
  assert.match(goBtn().textContent, /Перенести 3 лок/);
  ver = 2; // в UCC поправили, пока окно открыто
  await goBtn().onclick();
  for (let i = 0; i < 6; i += 1) await tick();
  assert.match(mhtml.EN_US, /EN v2/, 'ушло свежее из UCC, а не то, что прочитали при открытии окна');
  const texts = () => nodes().map((n) => n.textContent || '');
  assert.ok(texts().some((t) => /^th_TH: MoEngage не открыл вкладку th_TH/.test(t)), 'причина провала видна сразу, без наведения');
  assert.ok(texts().some((t) => /сохраните кампанию в MoEngage/.test(t)), 'напоминание сохранить кампанию');
  assert.match(goBtn().textContent, /Повторить неудавшиеся \(1\)/);
  thBroken = false; ver = 3;
  await goBtn().onclick();
  for (let i = 0; i < 6; i += 1) await tick();
  assert.match(mhtml.TH_TH, /TH v3/, 'повтор неудавшейся локали — свежим кодом');
  assert.match(mhtml.EN_US, /EN v2/, 'повтор трогает только неудавшиеся');
  assert.match(goBtn().textContent, /Перелить ещё раз/);
  ver = 4;
  await goBtn().onclick();
  for (let i = 0; i < 6; i += 1) await tick();
  assert.match(mhtml.EN_US, /EN v4/, 'повторный перелив работает');
  // Открыли окно снова — ссылка запомнена для этой кампании
  await imp2.open(); await imp2.open();
  const input2 = nodes().filter((n) => n.tag === 'input').at(-1);
  assert.equal(input2.value, 'https://ucc.int.iqoption.com/email-templates/5555/edit');
}

console.log('✓ ucc bridge: две вкладки через хранилище TM, присутствие, задание, перенос локалей + Subject + отправитель, ошибки по локали, только GET');
