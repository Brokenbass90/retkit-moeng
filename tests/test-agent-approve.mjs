// Агент через коннектор: всё, что меняет письмо, сначала «Разрешить / Отклонить» у человека.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseHTML } from 'linkedom';

const src = fs.readFileSync(new URL('../src/ai/client/agent-relay.js', import.meta.url), 'utf8');
const { window, document } = parseHTML('<html><body><div id="retkit-mo-workspace"></div></body></html>');
let subject = 'Old subject'; let html = '<html><body><p>old</p></body></html>'; const writes = [];
window.__RetKitAiWorkspaceApi = {
  getCurrentHtml: () => html, setHtml: async (v) => { writes.push(v); html = v; return true; },
  getActiveLocale: () => 'vi_vn', listLocales: async () => ['EN', 'VI_VN'], getSubject: () => subject,
};
window.__RetKitMoEngageBridgeApi = { getSubject: () => subject, setSubject: (v) => { subject = v; return true; }, switchLocale: async () => true };
window.__RetKitMoEngageCore = { isMultiLocaleBusy: () => false };
window.setTimeout = setTimeout; window.clearTimeout = clearTimeout;
new Function('window', 'globalThis', src)(window, window);
const relay = window.__RetKitAgentRelay;
const box = () => document.getElementById('retkit-agent-approve');
const click = (label) => [...box().querySelectorAll('button')].find((b) => b.textContent === label).click();
const tick = () => new Promise((r) => setTimeout(r, 10));

// Отклонил — тема не изменилась.
let p = relay.run('set_subject', { subject: 'Cấp độ mới' });
await tick(); assert.ok(box(), 'окно разрешения показано'); assert.match(box().textContent, /станет: Cấp độ mới/);
click('Отклонить');
await assert.rejects(p, /не разрешил/); assert.equal(subject, 'Old subject');

// Разрешил — тема записана.
p = relay.run('set_subject', { subject: 'Digest Dec 21–27' });
await tick(); click('Разрешить');
const r = await p; assert.equal(r.changed, true); assert.equal(subject, 'Digest Dec 21–27');

// HTML: без разрешения не пишется; с разрешением — пишется.
const hash = (await relay.run('read_email', {})).hash;
p = relay.run('write_email', { html: '<html><body><p>new</p></body></html>', based_on_hash: hash });
await tick(); click('Отклонить'); await assert.rejects(p, /не разрешил/); assert.equal(writes.length, 0);
p = relay.run('write_email', { html: '<html><body><p>new</p></body></html>', based_on_hash: hash });
await tick(); click('Разрешить'); assert.equal((await p).changed, true); assert.equal(writes.length, 1);
console.log('✓ agent approve: тема и HTML пишутся только после «Разрешить», «Отклонить» ничего не меняет');
