// 0.13.5: чипы локалей в окне «Перенос из UCC» (и инбокс-теста) принимались за вкладки MoEngage:
// клики уходили в окно, переключение падало «did not render …». Любой #retkit-* — не MoEngage.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../src/moengage/native-bridge.user.js', import.meta.url), 'utf8');
const a = src.indexOf('  function isRetKitElement(element) {');
const b = src.indexOf('  function limitedElementWalk', a);
// Мини-DOM: closest по префиксу id.
const el = (id, parent = null) => ({ id, parent, nodeType: 1,
  closest(sel) { for (let n = this; n; n = n.parent) if (/^retkit[-_]/.test(n.id || '')) return n; return null; } });
const mo = el('', el('mo'));
const chip = el('', el('', el('retkit-mo-ucc-pop')));
const inbox = el('', el('retkit-inbox'));
const document = { getElementById: () => null, querySelector: (q) => ({ '#mo span': mo, '.u-chip': chip, '#retkit-inbox span': inbox })[q] };
const IDS = { workspace: 'retkit-mo-workspace' };
const isRetKitElement = new Function('document', 'IDS', `${src.slice(a, b)}\nreturn isRetKitElement;`)(document, IDS);
assert.equal(isRetKitElement(document.querySelector('#mo span')), false, 'вкладка MoEngage — не RetKit');
assert.equal(isRetKitElement(document.querySelector('.u-chip')), true, 'чип окна переноса — RetKit');
assert.equal(isRetKitElement(document.querySelector('#retkit-inbox span')), true, 'окно инбокс-теста — RetKit');

const imp = fs.readFileSync(new URL('../src/moengage/ucc-import.js', import.meta.url), 'utf8');
assert.ok(/single: true/.test(imp) && /setSingleHtml/.test(imp), 'перенос в письмо без локалей');
console.log('✓ RetKit popups are not MoEngage locale tabs; single-HTML transfer wired');
