# RetKit × MoEngage + UCC Export

Репозиторий содержит **два Tampermonkey-расширения** для работы с email-письмами:

1. **RetKit for MoEngage** (`dist/retkit-moengage.user.js`) — полноэкранное рабочее пространство поверх редактора MoEngage (код, превью, локали, RTL, поиск/замена, проверки, импорт из UCC).
2. **RetKit UCC Export** (`dist/retkit-ucc-export.user.js`) — экспорт/QA писем из UCC (только чтение), перенос в MoEngage с заменой футера, инбокс-тесты через вход в свой Mailgun, а также **прямая связь расширений с AI-агентом** через Future Retention Studio.

> Оба расширения рекомендуется ставить вместе: у `RetKit for MoEngage` стоит `@grant none`, поэтому кросс-доменные операции (прямой long-poll связи со студией для каналов `ucc` и `moengage`, работа с Mailgun) выполняет `RetKit UCC Export`.

---

## Что умеет RetKit for MoEngage

### HTML workspace
- Полноэкранный HTML-редактор: форматирование, номера строк, Wrap, folding, `Copy HTML`.
- Live preview рядом с кодом; клик по тексту/картинке/ссылке в превью переводит к нужному месту в HTML (`shared/click-to-source.js`).
- **Вес письма** рядом с «HTML» (жёлтый с 90 КБ, красный с 102 КБ — лимит Gmail clip; предупреждение на `<style>` > 16 КБ).
- HTML validator и **Doctor** (`● Doctor | Logs`) — read-only диагностика всех точек DOM MoEngage, на которые опирается RetKit.
- Синхронизация обратно в нативный редактор MoEngage с проверкой, не откатил ли MoEngage HTML и не переключилась ли вкладка локали.

### Локали, Subject и Sender
- Работа с реальными вкладками локалей кампании (`Default`, `en_US`, `es_ES`, `ar_KW`, …), добавление через `+ Locale`, удаление не-default, `Backup ZIP`.
- **Locale lint** (`src/shared/locale-lint.js`, тот же модуль, что в Retention Studio): проверка всех локалей относительно EN (язык/алфавит, непереведённый текст, пропуски, `{{variables}}`, `${{ ns.block_NN }}$`, черновой мусор, кодировка) с цветными точками на вкладках и скрытием ложных срабатываний.
- **RTL Fix** (`src/shared/rtl-core.js`, синхронизируется из `retantion-future/email-base/tools/rtl.js`) с откатом последней правки.
- **Subject, Preheader и Sender**: пресеты, выбор Email Connector, From, имени отправителя и применение по выбранным локалям.
- **↶ Original** — тихое сохранение первой версии письма до первой правки (IndexedDB, до 14 дней / 40 МБ, без засорения `localStorage` MoEngage).
- **Find / Replace Across locales** — поиск и пакетная замена по выбранным локалям с проверкой записи и локальным undo.
- **Send test** — безопасный handoff к родному блоку **Test Campaign** MoEngage.

### Импорт из UCC (`src/moengage/ucc-import.js`)
- Чтение письма напрямую из UCC (HTML + Subject всех локалей + отправитель), перенос в MoEngage.
- Умеет сам открывать RetKit, создавать недостающие локали через `+ Locale`, подставлять футер MoEngage (блок `address`, `data-msys-managepref`, скрытый `data-msys-unsubscribe`), показывать причины ошибок по каждой локали и повторять только неудавшиеся.
- Защита от зависания: лимиты времени на переключение и запись локали, автосброс зависшего переноса, кнопка остановки.

---

## Что умеет RetKit UCC Export

- **Экспорт (только чтение)** из `ucc.iqoption.com` и `ucc.int.iqoption.com`: ZIP письма, JSON для переноса в MoEngage.
- **QA плейсхолдеров** (`src/ucc/placeholder-qa.js`): проверка синтаксиса, регистра, опечаток, секций, контракта, пустых локалей и Subject, симуляция подстановки с тестовыми и пустыми значениями.
- **Инбокс-тесты** (`src/ucc/inbox-window.js`, `src/ucc/mailgun-driver.js`): тот же UI, что в Retention Studio, запуск рендеров через вход в свой Mailgun.
- **Прямая связь с AI-агентом** (`src/ucc/direct-link.js`): один раз запоминает личную ссылку `/mcp/<ключ>` при открытии студии (или окна связи), после чего активная («ведущая») вкладка UCC и MoEngage сама опрашивает `POST <студия>/mcp/<ключ>/relay/poll` и отвечает в `/relay/result`.

---

## AI-подключение

1. **Основной путь (через Future Retention Studio, без локального bridge):**
   - Подключите Claude / Codex к студии по личной ссылке `/mcp/<ключ>` (см. `retantion-future/mcp/README.md`).
   - В панели AI внутри RetKit отображается статус, кнопка копирования инструкции для агента и лента действий в текущей вкладке.
   - Агент работает через MCP-инструменты `moengage_*` и `ucc_*` (сохранение кампании в MoEngage всегда остаётся за человеком).
2. **Альтернативный путь (локальный AI bridge, опционально):**
   - `bridge/` слушает только `127.0.0.1:43118` (Claude Code / Codex на вашем компьютере + скриншоты превью через headless Chrome + локальный mailbox `claude` / `ucc` / `mo`).
   - Запуск: `cd bridge && npm install && npm start`. Автозапуск (LaunchAgent) не используется.

---

## Установка

1. Установите **Tampermonkey** в Chrome / Chromium.
2. Включите **Allow User Scripts** (или Developer Mode) в `chrome://extensions` → Tampermonkey.
3. Установите оба скрипта (или через кнопки установки/обновления в окне инбокс-тестов Retention Studio):
   - **RetKit for MoEngage:**
     `https://raw.githubusercontent.com/Brokenbass90/retkit-moeng/main/dist/retkit-moengage.user.js`
   - **RetKit UCC Export:**
     `https://raw.githubusercontent.com/Brokenbass90/retkit-moeng/main/dist/retkit-ucc-export.user.js`
4. Перезагрузите вкладки MoEngage / UCC / Retention Studio.

Обновления подтягиваются автоматически по `@updateURL` из `main`.

---

## Разработка

Нужен Node.js 20+.

```bash
npm run check         # сборка + тесты расширений + тесты bridge
npm run build         # собрать оба dist/*.user.js и shared/click-to-source.js
npm test              # тесты расширений (перед этим npm run build)
npm test -- locale    # только тесты с "locale" в имени
npm run bridge:test   # тесты локального bridge
```

### Структура

```text
src/
  core/retkit-moengage-core.user.js   редактор, preview, sync, find/replace, validator
  moengage/native-bridge.user.js      мост к DOM MoEngage: локали, Subject, Sender, Doctor, Test handoff
  moengage/ucc-import.js              перенос писем из UCC в MoEngage
  ucc/retkit-ucc-export.user.js       userscript UCC Export + direct-link для UCC и MoEngage
  ucc/direct-link.js                  прямой long-poll связи с Retention Studio (/mcp/<ключ>/relay/*)
  ucc/placeholder-qa.js               QA плейсхолдеров UCC
  ucc/inbox-window.js                 окно инбокс-тестов (общий модуль с public/inbox-test.js студии)
  ucc/mailgun-driver.js               инбокс-тесты через вход в свой Mailgun
  shared/                             общие модули (locale-lint, replace-across, rtl-core)
  ai/                                 панель AI, agent-relay и клиент локального bridge
  backup/original-snapshots.js        хранение оригиналов в IndexedDB
  diagnostics/                        журнал инцидентов (Logs)
bridge/                               опциональный локальный AI bridge (127.0.0.1:43118)
scripts/                              build, test runner, export/sync скрипты, set-version
tests/                                регрессионные тесты и fixtures/
dist/                                 собранные userscript'ы (руками не править)
shared/                               экспортированные копии для Retention Studio
docs/skills/                          скиллы (в т.ч. ucc-to-moengage-migration)
tools/                                вспомогательные утилиты (fake-moengage, recorder, footer map)
```

### Релиз

```bash
npm run version:set -- <X.Y.Z>   # обновляет версию во всех файлах
npm run check
git commit -am "release: v<X.Y.Z>" && git push
```

## Куда развивать дальше

- Вывести `ucc_import` / `ucc_status` из `agent-relay.js` в `RELAY_TOOLS` студии и в MCP-сервер (с подтверждением человека перед записью).
- Добавить автоматическую проверку паритета общих модулей (`locale-lint`, `replace-across`, `click-to-source`, `rtl-core`, `inbox-window`) между `retkit-moengage` и `retantion-future`.
- Заменять хрупкие текстовые/геометрические DOM-селекторы MoEngage на стабильные `data-testid` и расширять DOM-фикстуры для тестов `Test Campaign` и локалей.
- Починить и вернуть в стабильный зелёный прогон `tests/test-ucc-bridge.mjs` (сейчас зависает после вывода `Перенесено 3 из 3`).

## License

MIT. См. [LICENSE](LICENSE).
