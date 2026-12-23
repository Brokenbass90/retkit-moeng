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
    [11, { id: 11, name: 'already-there', brand_id: 1, microservice_name: 'Retention', locales: [] }]]);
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
console.log('test-ucc-create: ok');
