Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = scriptDir

' Launch Node.js addon completely hidden in background (window style 0 = hidden)
' Single-instance check inside bin/addon.js prevents duplicates if already running.
cmd = "cmd.exe /c node ""bin\addon.js"" --log ""addon.log"""
shell.Run cmd, 0, False
