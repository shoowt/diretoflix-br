Option Explicit
' Inicia o DiretoFlix BR em segundo plano (sem janela) e grava o log em %LOCALAPPDATA%\diretoflix-br.log
Dim sh, fso, dir, logFile
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
logFile = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\diretoflix-br.log"
sh.Run "cmd /c node server.js >> """ & logFile & """ 2>&1", 0, False
