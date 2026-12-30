@echo off
set "APPDIR=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$d=$env:APPDIR; $s=(New-Object -ComObject WScript.Shell).CreateShortcut([IO.Path]::Combine([Environment]::GetFolderPath('Desktop'),'Tavern Engine.lnk')); $s.TargetPath=$d+'start.bat'; $s.WorkingDirectory=$d; $s.IconLocation=$d+'tavern.ico'; $s.Save()"
if errorlevel 1 (echo Shortcut was not created.) else (echo Shortcut "Tavern Engine" is on your Desktop.)
pause
