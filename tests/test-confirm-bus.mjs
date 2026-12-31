// Окно «Создать письма» — во всех вкладках UCC: ответ в любой, пишет только взявшая команду.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const Bus = new Function(`${fs.readFileSync(new URL('../src/ucc/confirm-bus.js', import.meta.url), 'utf8')}\nreturn RetKitConfirmBus;`)();

const store = new Map(); const tabs = [];
let clock = 1000;
function tab(name) {
  const listeners = []; const seen = { show: 0, wait: 0, open: null, waiting: false };
  const gm = {
    get: (k, d) => (store.has(k) ? store.get(k) : d),
    set: (k, v) => { store.set(k, v); for (const t of tabs) if (t.listeners !== listeners) for (const l of t.listeners) if (l.k === k) l.fn(v, true); },
    on: (k, fn) => listeners.push({ k, fn }),
  };
  const t = { listeners, seen }; tabs.push(t);
  t.bus = Bus.make({ gm, tab: name, now: () => (clock += 1), every: () => 1, stopEvery() {}, later() {},
    show: (sum, answer) => { seen.show += 1; seen.open = answer; return () => { seen.open = null; }; },
    wait: () => { seen.wait += 1; seen.waiting = true; return () => { seen.waiting = false; }; } });
  return t;
}
const a = tab('a'); const b = tab('b');
const stop = a.bus.preparing('готовлю');
assert.ok(a.seen.waiting && b.seen.waiting, 'обе вкладки видят, что команда дошла');
stop();
assert.ok(!a.seen.waiting && !b.seen.waiting);

let answer = a.bus.ask({ items: [] });
assert.ok(a.seen.open && b.seen.open, 'окно в обеих вкладках');
const c = tab('c');
assert.ok(c.seen.open, 'и в только что открытой');
b.seen.open(true);
assert.equal(await answer, true, 'подтвердили во второй вкладке');
assert.ok(!a.seen.open && !b.seen.open && !c.seen.open, 'закрылось везде');

answer = a.bus.ask({ items: [] });
a.seen.open(false);
assert.equal(await answer, false);
assert.ok(!b.seen.open);
answer = a.bus.ask({ items: [] });
a.bus.leave();
assert.equal(await answer, false, 'вкладку с командой закрыли — ничего не создаётся');
assert.ok(!b.seen.open);
const d = tab('d');
assert.ok(!d.seen.open, 'старый вопрос не всплывает');
console.log('✓ confirm bus: окно во всех вкладках UCC, ответ из любой');
