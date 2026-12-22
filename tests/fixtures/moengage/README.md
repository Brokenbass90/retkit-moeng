# Слепки реального DOM MoEngage для QA-тестов

Папка предназначена для обезличенных слепков реальных страниц MoEngage, чтобы автотесты проверяли поиск вкладок локалей, окно «+ Locale» и перенос UCC → MoEngage **до ручного теста**.

> **Важно про приватность:** перед коммитом проверяйте, что в файлах нет токенов, cookie, email-адресов клиентов, ID продакшн-кампаний и реального HTML писем.

## Какие 4 слепка нужны

| Файл | Состояние страницы | Что проверяем тестом |
|---|---|---|
| `01-campaign-with-locales.html` (+ `.map.json`) | Обычная кампания (шаг Content) с 3+ локалями (`Default`, `en_US`, `es_ES`, …) | Находятся все реальные вкладки локалей; не теряются вкладки с `×` / `close` |
| `02-flow-no-locales.html` (+ `.map.json`) | Flow / триггерное письмо без вкладок локалей (один HTML) | Определяется single-HTML режим; пустой список вкладок даёт понятную подсказку |
| `03-add-locale-modal.html` (+ `.map.json`) | Открыто нативное окно «+ Locale» | Чипы и кнопки модалки **не** принимаются за вкладки локалей; кнопка `Add` ищется только внутри модалки |
| `04-retkit-open-and-closed.html` (+ `.map.json`) | RetKit overlay открыт поверх кампании с локалями (и вариант после закрытия) | Окно переноса, чипы локалей и попапы RetKit **не** принимаются за вкладки локалей MoEngage |

## Как снять каждый слепок

### 1. Карта элементов (`.map.json`) — встроенная кнопка
`RetKit → Diagnostics → Logs → Snapshot screen`  
Автоматически обезличивает значения (`<hidden>`, `<email>`, `<text len=…>`, `<html len=…>`). Сохраняет список элементов управления, экраны и шаблоны запросов.

> Обратите внимание: `Snapshot screen` **не** сохраняет сырое DOM-дерево HTML.

### 2. Обезличенный HTML-фрагмент (`.html`) — через DevTools Console
Вставить в консоль вкладки MoEngage для нужного контейнера (заменив `root` на контейнер шага Content или `document.body`), чтобы убрать текст писем, `href`, `src`, `value` и содержимое `<iframe/script/style>`:

```js
(() => {
  const clone = document.body.cloneNode(true);
  clone.querySelectorAll('script,style,iframe,svg,img,textarea,.fr-element,.CodeMirror').forEach((el) => {
    if (el.matches('script,style,iframe')) el.remove();
    else if (el.matches('textarea,.fr-element,.CodeMirror')) el.textContent = '<EDITOR_CONTENT>';
    else if (el.matches('img')) { el.removeAttribute('src'); el.removeAttribute('srcset'); }
    else if (el.matches('svg')) el.textContent = '';
  });
  clone.querySelectorAll('input').forEach((el) => { if (el.value) el.value = '<VALUE>'; });
  clone.querySelectorAll('a[href]').forEach((el) => el.setAttribute('href', '#'));
  return clone.outerHTML;
})();
```

Перед сохранением в эту папку:
- бегло проверить поиском на `@`, `Bearer`, `eyJ` (JWT), реальные названия кампаний;
- положить файл в `tests/fixtures/moengage/<имя>.html` (и при желании рядом `<имя>.map.json`).

## Как будут использоваться

Тесты в `tests/test-moengage-dom-fixtures.mjs` (следующий шаг после сбора слепков) прогоняют парсер вкладок, поиск модалки `+ Locale` и логику переноса на реальной разметке через `vm` / DOM-эмулятор (без сети и без живого MoEngage).
