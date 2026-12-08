@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "STARTUP_LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\StremioLocalFolders.lnk"

if exist "%STARTUP_LNK%" (
    del /f /q "%STARTUP_LNK%"
    echo Atalho de inicializacao automatica removido.
) else (
    echo Nenhum atalho de inicializacao automatica encontrado.
)

echo Encerrando processo do Stremio Local Folders (se estiver rodando)...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "try { Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:1222/api/shutdown' -TimeoutSec 2 | Out-Null; Write-Host 'Servidor encerrado com sucesso.' } catch { Write-Host 'Servidor ja estava parado.' }"

echo.
echo Concluido! O addon nao iniciara mais automaticamente com o Windows.
pause
