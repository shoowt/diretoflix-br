@echo off
title DiretoFlix BR - Autostart
set "VBS=%~dp0iniciar-oculto.vbs"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws = New-Object -ComObject WScript.Shell; $lnk = $ws.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'DiretoFlix BR.lnk')); $lnk.TargetPath = 'wscript.exe'; $lnk.Arguments = '\"' + $env:VBS + '\"'; $lnk.WorkingDirectory = Split-Path $env:VBS; $lnk.WindowStyle = 7; $lnk.Save()"
if errorlevel 1 (
  echo Falha ao criar o atalho de inicializacao.
) else (
  echo OK! O DiretoFlix BR vai iniciar sozinho com o Windows (oculto).
  echo Para remover: apague o atalho "DiretoFlix BR" da pasta Inicializar (shell:startup).
)
echo.
pause
