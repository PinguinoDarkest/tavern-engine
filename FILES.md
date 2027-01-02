# 0.5
Дополнения 0.5.1–0.5.2: public/js/pipeline/{notes,card-editor}.js, tests/cards.test.js, эндпоинт /api/cards в server.mjs, data/npcs-user.json (появляется после первой правки).
Новое: public/js/pipeline/{pipeline,roles,schemas,resolve,world,cards,verify,ui}.js, public/data/npcs.json, tools/import-cards.mjs, import-cards.bat, compare.bat, tests/{pipeline.test.js,fake-roles.mjs,compare.mjs}.
Изменено: app.js, chat.js, game-state.js, prompt.js, test-scene.js, tool-handler.js, index.html, main.css, mock-lmstudio.mjs, package.json.

# Изменения относительно 0.2

## Новые
- public/assets/avatars/master-placeholder.png
- public/assets/avatars/master.png
- public/assets/avatars/npc-placeholder.png
- public/assets/avatars/npcs/README.txt
- public/assets/avatars/player-placeholder.png
- public/js/avatar-manager.js
- public/js/character-registry.js
- public/js/dialogue-parser.js
- public/js/dialogue-renderer.js
- public/js/markdown.js
- public/js/turn-guard.js — ход как транзакция: откат при сбое, сохранённые броски
- public/js/names.js — сопоставление имён из текста с персонажами, переименование
- public/js/context-fit.js — запрос роли умещается в контекст модели
- public/js/pipeline/clock.js — время: длительности, очередь событий, расписания, задачи
- public/js/world/rules.js — состояния, модификаторы бросков, защита
- public/js/world/items.js — типы предметов, инвентарь, хранилища
- public/js/world/map.js — граф мест, маршруты, события в пути
- public/js/world/actions.js — переход и действия с вещами
- public/js/world/describe.js — текст о месте для промптов
- public/js/world/ui.js — место и вещи на вкладке «Мастер»
- public/js/campaign/character.js — файлы персонажа и кампании
- public/js/campaign/ledger.js — общий мир между кампаниями
- public/js/campaign/npcs.js — придуманные мастером NPC
- public/js/campaign/ui.js, ids.js — интерфейс и ID
- public/js/turns.js
- tests/dialogue.test.js
- tests/turns.test.js
- FILES.md

## Изменённые
- CHANGELOG.md
- KNOWN_LIMITATIONS.md
- README.md
- TEST_RESULTS.md
- package.json
- public/css/main.css
- public/index.html
- public/js/app.js
- public/js/chat.js
- public/js/game-state.js
- public/js/storage.js
- public/js/tool-handler.js
- server.mjs
- tests/integration.test.js
- tests/mock-lmstudio.mjs
- tests/protocol.test.js
0.6.0: этапы мастера игры и фоновой жизни — в public/js/pipeline/{pipeline,roles,schemas,ui}.js; новых файлов нет.
0.7.0: api.mjs, public/js/{card-io,scene-panel,undo,connection}.js, packs/, tavern.ico, start-lan.bat, create-shortcut.bat, tests/{api,pack-undo}.test.js.

- public/js/hero.js, public/js/hero-ui.js — лист персонажа; tests/hero.test.js

- start.command, start-lan.command — запуск на macOS

- public/js/budget.js — расчёт токенов; tests/scene-control.test.js

- gigachat.mjs, certs/README.txt, tests/gigachat.test.js — провайдер GigaChat

- docs/GUIDE.md — гайд для игрока
