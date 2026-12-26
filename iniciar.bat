@echo off
title DiretoFlix BR - Servidor
cd /d "%~dp0"
echo Iniciando DiretoFlix BR em http://localhost:7000 ...
echo Para parar, feche esta janela (ou Ctrl+C).
echo.
node server.js
pause
