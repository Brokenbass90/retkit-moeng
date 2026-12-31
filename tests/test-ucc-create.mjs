// Создание писем в UCC пакетом: копия образца → локали; имя уже есть → обновление; окно подтверждения.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = { console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('../src/ucc/ucc-create.js', import.meta.url), 'utf8'), ctx);
const { make, hostOf } = ctx.RetKitUccCreate;

function fakeUcc({ copyFails = false } = {}) {
  const db = new Map([[10, { id: 10, name: 'donor-welcome', brand_id: 1, company_id: 5, microservice_name: 'Retention', email_category_id: 3, email_sender_id: 7, email_preset_id: 42, locales: [{ locale_id: 1, locale: { short_name: 'EN' } }] }],
    [11, { id: 11, name: 'already-there', brand_id: 1, company_id: 5, microservice_name: 'Retention', locales: [] }]]);
  let next = 100;
  const calls = [];
  const api = {
    async get(path) {
      calls.push(['GET', path]);
      const m = path.match(/^\/api\/email\/templates\/(\d+)$/);
      if (m) { if (!db.has(Number(m[1]))) throw new Error('404'); return db.get(Number(m[1])); }
      if (path.startsWith('/api/email/templates?')) return { data: [...db.values()] };
      if (path.startsWith('/api/email/categories')) return [{ id: 3, name: 'System' }];
      if (path.startsWith('/api/email/presets')) return [{ id: 42, name: 'IQ preset' }];
      if (path.startsWith('/api/email/senders')) return [{ id: 7, email: 'no-reply@iq' }];
      return [];
    },
    async send(method, path, body) {
      calls.push([method, path, body]);
      if (/\/copy$/.test(path) && copyFails) throw new Error('UCC POST copy: 422');
      const id = next++;
      db.set(id, { id, ...body, locales: [] });
      return { id };
    },
  };
  return { api, db, calls };
}

const pushed = [];
function build(fake, confirm = true) {
  return make({
    uccApi: () => fake.api,
    getLocaleCatalog: async () => ({ en: 1, pt: 2, es: 3 }),
    pushInner: async (target, locales) => { pushed.push({ target, locales: locales.map((l) => l.code) }); return { ok: locales.map((l) => l.code), failed: [], skipped: [], warn: [] }; },
    asList: (v) => (Array.isArray(v) ? v : v?.data || []),
    uccUrl: (host, kind, id) => `https://${host}/email-templates/${id}/edit`,
    envName: (h) => (/\.int\./.test(h) ? 'INT' : 'PROD'),
    confirmPlan: async () => confirm,
  });
}
const items = [
  { name: 'kyc approved', locales: [{ code: 'EN', subject: 'Hi', html: '<p>en</p>' }, { code: 'pt', subject: 'Oi', html: '<p>pt</p>' }, { code: 'xx', html: '<p>?</p>' }] },
  { name: 'already-there', locales: [{ code: 'en', subject: 'A', html: '<p>a</p>' }] },
];

assert.equal(hostOf('prod'), 'ucc.iqoption.com');
assert.equal(hostOf(), 'ucc.int.iqoption.com');

// Пробный план: ничего не пишет.
{
  const f = fakeUcc();
  const r = await build(f).create({ env: 'int', like: 10, items, dryRun: true });
  assert.equal(r.dryRun, true);
  assert.equal(r.items[0].name, 'kyc_approved', 'пробелы в имени → _');
  assert.equal(r.items[0].action, 'создать');
  assert.equal(r.items[0].unknown.join(','), 'xx');
  assert.match(r.items[1].action, /обновить #11/);
  assert.equal(r.params.email_preset_id, 42, 'пресет образца');
  assert.equal(f.calls.filter((c) => c[0] !== 'GET').length, 0);
}
// Создание копией образца + переопределение параметра; второе — обновление существующего.
{
  const f = fakeUcc(); pushed.length = 0;
  const r = await build(f).create({ env: 'int', like: 'donor-welcome', params: { email_category_id: 9 }, items });
  const post = f.calls.find((c) => c[0] === 'POST');
  assert.equal(post[1], '/api/email/templates/10/copy');
  assert.equal(post[2].name, 'kyc_approved');
  assert.equal(post[2].email_category_id, 9);
  assert.equal(post[2].company_id, 5);
  assert.equal(post[2].locales.map((l) => l.locale_id).join(','), '1,2', 'неизвестная локаль не уходит в UCC');
  assert.equal(r.results[0].created, true);
  assert.equal(r.results[1].id, 11);
  assert.ok(!r.results[1].created);
  assert.equal(pushed.length, 2);
  assert.match(r.results[0].url, /ucc\.int\.iqoption\.com\/email-templates\/\d+\/edit/);
}
// Копия не прошла → прямое создание.
{
  const f = fakeUcc({ copyFails: true });
  const r = await build(f).create({ env: 'int', like: 10, items: [items[0]] });
  assert.equal(r.results[0].created, true, JSON.stringify(r));
  assert.ok(f.calls.some((c) => c[0] === 'POST' && c[1] === '/api/email/templates'));
}
// Человек нажал «Отмена» — ничего не создаётся.
{
  const f = fakeUcc();
  const r = await build(f, false).create({ env: 'prod', like: 10, items });
  assert.equal(r.cancelled, true);
  assert.equal(r.env, 'PROD');
  assert.equal(f.calls.filter((c) => c[0] !== 'GET').length, 0);
}
// Справочники.
{
  const f = fakeUcc();
  const o = await build(f).options({ env: 'int', brand_id: 1 });
  assert.ok(o.sets.length >= 1 && o.sets[0].like);
  assert.equal(JSON.stringify(o.microservices), '["Retention"]');
  assert.equal(o.presets[0].id, 42);
  assert.equal(o.locales.join(','), 'en,es,pt');
}
// Полные справочники: /api/init (компании внутри бренда) + адреса фильтров самой страницы; письма только дополняют.
{
  const f = fakeUcc();
  const get = f.api.get;
  f.api.get = async (path) => {
    if (path === '/api/init') return { data: { brands: [{ id: 1, name: 'IQ Option', companies: [{ id: 5, name: 'Goshawk' }] }, { id: 2, name: 'IQBroker' }], locales: [{ id: 1, short_name: 'en' }] } };
    if (path === '/api/microservices?x=1') return [{ Name: 'antifraud', Title: 'Antifraud' }, { Name: 'Retention', Title: 'Retention' }];
    if (path === '/api/companies') return { data: [{ id: 6, name: 'IQBroker Europe', brand_id: 2 }] };
    return get(path);
  };
  const ucc = make({ uccApi: () => f.api, getLocaleCatalog: async () => ({ en: 1 }), pushInner: async () => ({}), asList: (v) => (Array.isArray(v) ? v : v?.data || []), uccUrl: () => '', envName: () => 'INT', confirmPlan: async () => true, pageApiUrls: () => ['/api/microservices?x=1', '/api/companies', '/api/users'] });
  const o = await ucc.options({ env: 'int' });
  assert.equal(o.brands.map((b) => b.name).join(), 'IQ Option,IQBroker');
  assert.equal(o.companies.map((c) => `${c.name}:${c.brand_id}`).join(), 'Goshawk:1,IQBroker Europe:2');
  assert.equal(o.microservices.join(), 'Retention,antifraud', 'чаще используемые — выше');
  assert.equal(o.microserviceTitles.antifraud, 'Antifraud');
  assert.equal(o.categories[0].name, 'System');
  assert.ok(!f.calls.some((c) => c[1] === '/api/users'), 'лишние адреса не читаем');
  const only = await ucc.options({ only: 'senders', brand_id: 1 });
  assert.equal(only.senders[0].id, 7);
}
// Другой бренд: компания, отправитель и пресет образца не переезжают; null — «без компании».
{
  const f = fakeUcc();
  const mk = build(f);
  await assert.rejects(() => mk.create({ like: 10, params: { brand_id: 2 }, items: [items[0]], dryRun: true }), /не выбрано: отправитель/);
  const r = await mk.create({ like: 10, params: { brand_id: 2, email_sender_id: 8 }, items: [items[0]], dryRun: true });
  assert.ok(!('company_id' in r.params) && !('email_preset_id' in r.params));
  const text = await mk.create({ like: 10, params: { brand_id: '2', email_sender_id: '8' }, items: [items[0]], dryRun: true });
  assert.deepEqual([text.params.brand_id, text.params.email_sender_id], [2, 8], 'id строкой → число');
  const none = await mk.create({ like: 10, params: { company_id: null }, items: [items[0]], dryRun: true });
  assert.equal(none.params.company_id, null);
  await assert.rejects(() => mk.create({ like: 10, items: [items[0], { ...items[0], name: 'kyc_approved' }], dryRun: true }), /одним именем/);
}
// Итог сверяется с UCC: лишние локали образца и не те параметры видны.
{
  const f = fakeUcc();
  const send = f.api.send;
  f.api.send = async (method, path, body) => { const r = await send(method, path, body); Object.assign(f.db.get(r.id), { status_id: 1, microservice_name: 'other', locales: [{ locale_id: 1, locale: { short_name: 'EN' } }, { locale_id: 3, locale: { short_name: 'ES' } }] }); return r; };
  const r = await build(f).create({ like: 10, items: [items[0]] });
  assert.equal(r.results[0].status, 'Draft');
  assert.equal(r.results[0].extraLocales.join(), 'es');
  assert.match(r.results[0].paramsDiffer.join(), /microservice_name: в UCC other, просили Retention/);
}
// Имя в UCC не уникально: чужое письмо с тем же именем не трогаем; свой микросервис — у каждого письма.
{
  const f = fakeUcc();
  f.db.set(12, { id: 12, name: 'fraud', brand_id: 41, microservice_name: 'Retention', status_id: 3, locales: [] });
  f.db.set(13, { id: 13, name: 'fraud', brand_id: 1, company_id: 5, microservice_name: 'antifraud', status_id: 3, locales: [] });
  const one = (service) => [{ name: 'fraud', params: service ? { microservice_name: service } : undefined, locales: items[0].locales.slice(0, 1) }];
  const other = await build(f).create({ like: 10, items: one(), dryRun: true });
  assert.equal(other.items[0].action, 'создать', 'у другого бренда и микросервиса — другое письмо');
  assert.equal(other.items[0].namesakes, 2);
  const mine = await build(f).create({ like: 10, items: one('antifraud'), dryRun: true });
  assert.match(mine.items[0].action, /обновить #13/);
  assert.equal(mine.items[0].status, 'Ready');
  const r = await build(f).create({ like: 10, params: { microservice_name: 'Retention' }, items: [{ ...items[0], params: { microservice_name: 'billing' } }, { ...items[0], name: 'second' }] });
  const posts = f.calls.filter((c) => c[0] === 'POST').map((c) => c[2].microservice_name);
  assert.deepEqual(posts, ['billing', 'Retention']);
  assert.ok(r.results.every((x) => x.created && !x.paramsDiffer));
  f.db.set(14, { ...f.db.get(13), id: 14 });
  await assert.rejects(() => build(f).create({ like: 10, items: one('antifraud'), dryRun: true }), /несколько: #13, #14/);
}
console.log('test-ucc-create: ok');
