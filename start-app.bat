@echo off
cd /d "%~dp0"
start "Guia de Tonalidades - Servidor" /min python -m http.server 8766
timeout /t 2 /nobreak >nul
start "" "C:\Program Files\Google\Chrome\Application\chrome.exe" --new-window "http://127.0.0.1:8766"
