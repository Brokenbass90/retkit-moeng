// Слепок DOM для тестов (Diagnostics → «Слепок для тестов»): разметка остаётся, личное и письма — нет.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseHTML } from 'linkedom';

const src = fs.readFileSync(new URL('../src/diagnostics/dom-fixture.js', import.meta.url), 'utf8');
const { window, document } = parseHTML(`<html><body>
  <ul class="mds-tabs__list"><li class="mds-tabs__li--active"><a role="tab" data-testid="ab-variation-locale-tabs-tab-0" href="https://x"><span>Default</span></a></li>
  <li><a role="tab" data-testid="ab-variation-locale-tabs-tab-1" onclick="x()"><span>es_ES</span> <i class="material-icons">close</i></a></li></ul>
  <input name="subject" value="Секретная тема письма для клиента" placeholder="Subject">
  <p>Очень длинный текст письма, который не должен попасть в слепок ни при каких условиях вообще.</p>
  <span>user@example.com</span><span>eyJhbGciOiJIUzI1NiJ9.abc.def</span>
  <div class="CodeMirror"><pre>&lt;html&gt;секрет письма&lt;/html&gt;</pre></div>
  <img src="https://cdn/x.png"><script>var token = 1</script><iframe srcdoc="<p>preview</p>"></iframe>
</body></html>`);
window.location = { pathname: '/v4/email/create/one-time/6afc572e5fd99e93aaea2791' };
new Function('window', `${src}`)(window);
const html = window.__RetKitDomFixture.capture(document.body);

assert.match(html, /data-testid="ab-variation-locale-tabs-tab-1"/, 'разметка вкладок сохранена');
assert.match(html, /class="mds-tabs__li--active"/);
assert.match(html, />es_ES</);
assert.match(html, />Default</);
assert.doesNotMatch(html, /href=|onclick=|src=|srcdoc/, 'ссылки, обработчики и картинки вычищены');
assert.doesNotMatch(html, /Секретная тема|длинный текст письма|секрет письма/, 'тексты писем вычищены');
assert.doesNotMatch(html, /user@example\.com|eyJhbGci/, 'email и токены скрыты');
assert.doesNotMatch(html, /<script|<iframe|<img/);
assert.match(html, /<EDITOR_CONTENT>|&lt;EDITOR_CONTENT&gt;/, 'редактор заменён меткой');
assert.match(html, /\/v4\/email\/create\/one-time\/:id/, 'id кампании скрыт');
console.log('✓ dom fixture: разметка вкладок есть, тексты писем, ссылки, email и токены — нет');
