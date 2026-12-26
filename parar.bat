@echo off
title DiretoFlix BR - Parar
powershell -NoProfile -ExecutionPolicy Bypass -Command "$c = Get-NetTCPConnection -LocalPort 7000 -State Listen -ErrorAction SilentlyContinue; if ($c) { $c | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }; Write-Host 'Servidor do DiretoFlix BR parado.' } else { Write-Host 'Nenhum servidor rodando na porta 7000.' }"
echo.
pause
