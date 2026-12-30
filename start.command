#!/bin/bash
# Запуск на macOS: двойной клик по этому файлу.
cd "$(dirname "$0")" || exit 1
# При запуске из Finder PATH короткий: добавляем обычные места Node.js (установщик, Homebrew, nvm).
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"
if ! command -v node >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh"; fi
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js не найден. Установите его с https://nodejs.org и запустите снова."
else
  OPEN=1 node server.mjs
fi
read -r -p "Нажмите Enter, чтобы закрыть..."
