// Прямая связь агента с RetKit (без окна связи): ссылка запоминается, одна ведущая вкладка опрашивает студию.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../src/ucc/direct-link.js', import.meta.url), 'utf8');
const D = new Function(`${src}\nreturn RetKitDirect;`)();
const store = new Map();
const gm = { get: (k, d) => (store.has(k) ? store.get(k) : d), set: (k, v) => store.set(k, v), del: (k) => store.delete(k) };

const key = 'ab'.repeat(24);
assert.deepEqual(D.parse(`URL: https://retention-tool-kit-1.herokuapp.com/mcp/${key}\n`), { origin: 'https://retention-tool-kit-1.herokuapp.com', key });
assert.equal(D.parse('нет ссылки'), null);
assert.equal(D.save(gm, D.parse(`https://studio.example/mcp/${key}`)), true);
assert.equal(D.save(gm, D.parse(`http://localhost:3000/mcp/${'cd'.repeat(24)}`)), false, 'локальная студия не вытесняет облачную');

// одна итерация: опрос → команда → ответ
const calls = [];
const xhr = (o) => {
  calls.push({ url: o.url, body: JSON.parse(o.data) });
  const reply = o.url.endsWith('/poll') ? { ok: true, command: { id: 'c1', tool: 'read_email', args: { id: 5 } } } : { ok: true };
  setTimeout(() => o.onload({ status: 200, responseText: JSON.stringify(reply) }), 1);
};
const ran = [];
await new Promise((resolve) => {
  D.start({ gm, channel: 'ucc', tab: 't1', xhr, once: true, visible: () => true, sleep: async () => {},
    run: async (tool, args) => { ran.push([tool, args]); return { done: 1 }; },
    status: () => ({ page: 'ucc' }), onState: () => {} });
  setTimeout(resolve, 50);
});
assert.equal(calls[0].url, `https://studio.example/mcp/${key}/relay/poll`);
assert.equal(calls[0].body.channel, 'ucc');
assert.deepEqual(ran, [['read_email', { id: 5 }]]);
assert.equal(calls[1].url, `https://studio.example/mcp/${key}/relay/result`);
assert.deepEqual({ id: calls[1].body.id, ok: calls[1].body.ok, result: calls[1].body.result }, { id: 'c1', ok: true, result: { done: 1 } });

// студия просит подтвердить получение: взяли — выполняем, уже взяла другая вкладка — нет
for (const [granted, expected] of [[true, 1], [false, 0]]) {
  let n = 0; const urls = [];
  const claimXhr = (o) => { const body = JSON.parse(o.data); urls.push(body); const r = o.url.endsWith('/poll') ? { ok: true, command: { id: 'c2', tool: 'create_templates', args: {}, claim: true } } : { ok: body.claim ? granted : true }; setTimeout(() => o.onload({ status: 200, responseText: JSON.stringify(r) }), 1); };
  await new Promise((resolve) => { D.start({ gm, channel: 'ucc', tab: 't1', xhr: claimXhr, once: true, visible: () => true, sleep: async () => {}, run: async () => { n += 1; return 1; }, status: () => null }); setTimeout(resolve, 40); });
  assert.equal(n, expected);
  assert.equal(urls[0].claims, true);
  assert.equal(urls[1].claim, true);
}

// вторая вкладка при живой ведущей не опрашивает
const before = calls.length;
await new Promise((resolve) => { D.start({ gm, channel: 'ucc', tab: 't2', xhr, once: true, visible: () => false, sleep: async () => {}, run: async () => 1, status: () => null }); setTimeout(resolve, 30); });
assert.equal(calls.length, before, 'фоновая вторая вкладка молчит');
console.log('✓ direct link: ссылка запоминается, ведущая вкладка опрашивает и отвечает агенту');
