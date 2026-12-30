@echo off
chcp 65001 >nul
cd /d "%~dp0"
if "%~1"=="" (echo Drag NPC_ai.md onto this file & pause & exit /b)
node tools\import-cards.mjs "%~1"
pause
