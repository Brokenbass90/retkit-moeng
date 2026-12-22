/**
 * src/diagnostics/dom-fixture.js — обезличенный слепок DOM страницы MoEngage для автотестов.
 *
 * Кнопка Diagnostics → «Слепок для тестов» скачивает HTML, в котором сохранена только
 * разметка: теги, классы, id, role, aria-*, data-testid и короткие подписи (вкладки локалей,
 * кнопки). Всё остальное вычищено: тексты длиннее 40 символов, ссылки, картинки, значения полей,
 * содержимое редактора и превью письма, скрипты и стили. Такой слепок можно класть в
 * tests/fixtures/moengage/ — на нём тесты проверяют поиск вкладок и окна «+ Locale».
 */
(function retkitDomFixture(root) {
  const KEEP_ATTR = /^(id|class|role|type|name|disabled|checked|tabindex|for|aria-[\w-]+|data-testid|data-test|data-selected|data-active|data-state|placeholder)$/i;
  const SECRET = /eyJ[\w-]{10,}|Bearer\s+\S+|[\w.+-]+@[\w-]+\.[\w.]+/g;
  const MAX_TEXT = 40;

  function clean(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) return '';
    if (t.length > MAX_TEXT) return `<text len=${t.length}>`;
    return t.replace(SECRET, '<hidden>');
  }

  function sanitize(source) {
    const clone = source.cloneNode(true);
    clone.querySelectorAll('script,style,link,noscript,iframe,img,video,canvas,svg,object,embed').forEach((el) => {
      if (el.matches('svg')) el.replaceChildren(); else el.remove();
    });
    // Редактор и превью письма — только метка, без HTML письма.
    clone.querySelectorAll('textarea,.CodeMirror,.cm-editor,.fr-element,[contenteditable="true"]').forEach((el) => {
      el.replaceChildren(el.ownerDocument.createTextNode('<EDITOR_CONTENT>'));
    });
    const walker = clone.ownerDocument.createTreeWalker(clone, 1 | 4);
    const texts = [];
    for (let n = walker.currentNode; n; n = walker.nextNode()) {
      if (n.nodeType === 3) { texts.push(n); continue; }
      for (const attr of [...(n.attributes || [])]) {
        if (!KEEP_ATTR.test(attr.name)) { n.removeAttribute(attr.name); continue; }
        const v = attr.value.replace(SECRET, '<hidden>');
        if (/^(placeholder|aria-label|aria-description)$/i.test(attr.name)) n.setAttribute(attr.name, clean(v));
        else if (v !== attr.value) n.setAttribute(attr.name, v);
      }
      if (/^input$/i.test(n.tagName) && !/^(checkbox|radio)$/i.test(n.getAttribute('type') || '')) n.removeAttribute('value');
    }
    for (const t of texts) {
      if (t.nodeValue === '<EDITOR_CONTENT>') continue;
      const v = clean(t.nodeValue);
      if (v) t.nodeValue = v; else t.remove();
    }
    return clone;
  }

  /** Обезличенный HTML документа (или узла) — строка. */
  function capture(source = root.document?.body) {
    if (!source) return '';
    const cleanBody = sanitize(source);
    const page = String(root.location?.pathname || '').replace(/[0-9a-f]{24}/gi, ':id').replace(/\d{3,}/g, ':n');
    return `<!-- RetKit DOM fixture · ${page} · ${new Date().toISOString().slice(0, 10)} · обезличено: тексты >${MAX_TEXT} симв., ссылки, картинки, редактор -->\n<!DOCTYPE html>\n<html><body>${cleanBody.innerHTML}</body></html>\n`;
  }

  function download(name = 'moengage-fixture') {
    const html = capture();
    const blob = new root.Blob([html], { type: 'text/html' });
    const a = root.document.createElement('a');
    a.href = root.URL.createObjectURL(blob);
    a.download = `${name}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.html`;
    a.click();
    setTimeout(() => root.URL.revokeObjectURL(a.href), 3000);
    return html.length;
  }

  root.__RetKitDomFixture = { capture, sanitize, download, clean };
})(typeof window !== 'undefined' ? window : globalThis);
