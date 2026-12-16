// mailgun-driver.js: разбор лимитов, выбор клиентов по умолчанию, мост между вкладками.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'src/ucc/mailgun-driver.js'), 'utf8');

function sandbox(host, { hash = '', bodyText = '', password = false, store = new Map() } = {}) {
  const listeners = new Map();
  const opened = [];
  const win = {
    dispatchEvent() {}, CustomEvent: class { constructor(t) { this.type = t; } }, open() {},
  };
  const ctx = {
    window: win, unsafeWindow: win,
    location: { host, hash, pathname: host === 'app.mailgun.com' ? '/login' : '/', href: '' },
    document: { body: { innerText: bodyText }, querySelector: (s) => (s.includes('password') && password ? {} : null), querySelectorAll: () => [] },
    setTimeout, clearTimeout, setInterval, clearInterval, Date, Math, JSON, Promise, Error, Number, String, Set, RegExp,
    GM_getValue: (k, d) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : d),
    GM_setValue: (k, v) => { store.set(k, v); for (const [id, l] of listeners) if (l.k === k) l.fn(k, null, v, true); },
    GM_deleteValue: (k) => store.delete(k),
    GM_addValueChangeListener: (k, fn) => { const id = listeners.size + 1; listeners.set(id, { k, fn }); return id; },
    GM_removeValueChangeListener: (id) => listeners.delete(id),
    GM_openInTab: (url, o) => { opened.push({ url, o }); return { close() { this.closed = true; }, focus() {} }; },
  };
  vm.runInNewContext(src, ctx);
  return { win, store, opened };
}

// 1. Лимиты из текста страницы Mailgun (с неразрывными пробелами в тысячах).
{
  const { win } = sandbox('localhost:3000');
  const { parseQuota, pickDefaults, clientKey } = win.__retkitMailgunHelpers;
  assert.deepEqual(JSON.parse(JSON.stringify(parseQuota('You have 1 000 email previews remaining for this billing period. Overages are charged at 0,15 $ per email preview.'))), { left: 1000, overage: 0.15 });
  assert.deepEqual(JSON.parse(JSON.stringify(parseQuota("You've used 2 of 1 000 email previews"))), { used: 2, total: 1000, left: 998 });
  const clients = [
    { name: 'Gmail App Pixel 6', os: 'Android 12' }, { name: 'Gmail App Pixel 6', os: 'Android 12 (Dark Mode)' },
    { name: 'Gmail App iPhone 16', os: 'iOS 18' }, { name: 'Outlook Microsoft 365', os: 'Windows' }, { name: 'Apple Mail 16', os: 'macOS' }, { name: 'iPhone 16', os: 'iOS 18' },
  ];
  const d = pickDefaults(clients);
  assert.ok(d.length === 5, `defaults ${d.length}`);
  assert.ok(d.includes(clientKey({ name: 'Gmail App Pixel 6', os: 'Android 12 (Dark Mode)' })), 'есть тёмная тема');
  assert.notEqual(clientKey(clients[0]), clientKey(clients[1]));
  assert.equal(clientKey({ id: 'Android12_GmailApp_Pixel6_DM', name: 'x' }), 'android12_gmailapp_pixel6_dm');
}

// 2. На наших страницах в окне появляется RetKitMailgun; run открывает вкладку Mailgun с job-id и ждёт ответ.
{
  const s = sandbox('localhost:3000');
  assert.equal(typeof s.win.RetKitMailgun?.run, 'function');
  const updates = [];
  const p = s.win.RetKitMailgun.run({ name: 'x', subject: 's', html: '<p>hi</p>', clients: [{ name: 'A', os: 'B' }] }, (r) => updates.push(r.state));
  assert.equal(s.opened.length, 1);
  const id = s.opened[0].url.match(/retkit-mg=(\w+)/)[1];
  assert.equal(s.store.get(`retkit.mg.job.${id}`).html, '<p>hi</p>');
  s.store.set(`retkit.mg.res.${id}`, null);
  // вкладка Mailgun отвечает
  const set = (v) => { s.store.set(`retkit.mg.res.${id}`, v); };
  set({ state: 'running', at: Date.now() });
  set({ state: 'done', at: Date.now(), shots: [{ name: 'A', os: 'B', data: 'data:image/jpeg;base64,xx' }] });
  // слушатель в песочнице вызывается через GM_setValue самого модуля, поэтому дёрнем опрос
  const r = await Promise.race([p, new Promise((res) => setTimeout(() => res('timeout'), 4000))]);
  assert.notEqual(r, 'timeout', 'run завершился');
  assert.equal(r.shots.length, 1);
  assert.ok(!s.store.has(`retkit.mg.job.${id}`), 'задание удалено — у нас ничего не хранится');
}

// 2б. Серия тестов идёт в одной вкладке: свободная живая вкладка получает следующий тест через NEXT, новая не открывается.
{
  const s = sandbox('localhost:3000');
  const p1 = s.win.RetKitMailgun.run({ name: 'a', subject: 's', html: '<p>1</p>', clients: [] });
  const id1 = s.opened[0].url.match(/retkit-mg=(\w+)/)[1];
  s.store.set(`retkit.mg.res.${id1}`, { state: 'done', at: Date.now(), shots: [] });
  await p1;
  s.store.set('retkit.mg.alive', { at: Date.now(), free: true });
  const p2 = s.win.RetKitMailgun.run({ name: 'b', subject: 's', html: '<p>2</p>', clients: [] });
  assert.equal(s.opened.length, 1, 'вторая вкладка не открывалась');
  const nx = s.store.get('retkit.mg.next');
  assert.ok(nx && nx.id, 'тест передан в живую вкладку');
  s.store.set(`retkit.mg.res.${nx.id}`, { state: 'done', at: Date.now(), shots: [] });
  await p2;
}

// 2в. «Остановить»: идущий тест прерывается, вкладка закрывается, задание помечено для вкладки Mailgun.
{
  const s = sandbox('localhost:3000');
  const p = s.win.RetKitMailgun.run({ name: 'c', subject: 's', html: '<p/>', clients: [] });
  const id = s.opened[0].url.match(/retkit-mg=(\w+)/)[1];
  s.win.RetKitMailgun.stop();
  await assert.rejects(p, /остановлено/);
  assert.ok(s.store.get(`retkit.mg.stop.${id}`), 'вкладке Mailgun передан сигнал остановки');
}

// 3. Вкладка Mailgun на странице входа сообщает need_login и ничего не делает.
{
  const store = new Map([['retkit.mg.job.abc', { id: 'abc', kind: 'test', html: '<p/>' }]]);
  sandbox('app.mailgun.com', { hash: '#retkit-mg=abc', password: true, store });
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(store.get('retkit.mg.res.abc')?.state, 'need_login');
}

console.log('test-mailgun-driver: ok');
