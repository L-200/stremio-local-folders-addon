@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERRO] Node.js nao encontrado no PATH.
    echo Baixe e instale a versao LTS em https://nodejs.org/ e tente novamente.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo Instalando dependencias pela primeira vez...
    call npm install
    if %errorlevel% neq 0 (
        echo [ERRO] Falha ao instalar dependencias.
        pause
        exit /b 1
    )
)

echo Configurando inicializacao automatica silenciosa no Windows 11...
set "STARTUP_LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\StremioLocalFolders.lnk"
set "VBS_TARGET=%~dp0start-background-windows.vbs"

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$s = (New-Object -ComObject WScript.Shell).CreateShortcut('%STARTUP_LNK%');" ^
  "$s.TargetPath = 'wscript.exe';" ^
  "$s.Arguments = '\"%VBS_TARGET%\"';" ^
  "$s.WorkingDirectory = '%~dp0';" ^
  "$s.Description = 'Stremio Local Folders Addon (Segundo Plano)';" ^
  "$s.Save()"

if %errorlevel% neq 0 (
    echo [ERRO] Nao foi possivel criar o atalho de inicializacao.
    pause
    exit /b 1
)

echo Verificando se ha uma instancia antiga rodando para reiniciar...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "try { Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:1222/api/shutdown' -TimeoutSec 2 | Out-Null; for ($i=0; $i -lt 20; $i++) { try { Invoke-RestMethod -Uri 'http://127.0.0.1:1222/api/health' -TimeoutSec 1 | Out-Null; Start-Sleep -Milliseconds 150 } catch { break } } } catch {}"

echo Iniciando o Stremio Local Folders em segundo plano...
start "" wscript.exe "%VBS_TARGET%"

echo Aguardando o servidor local iniciar em http://127.0.0.1:1222 ...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "for ($i=0; $i -lt 30; $i++) { try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:1222/api/health' -TimeoutSec 1; if ($r.ok) { exit 0 } } catch {}; Start-Sleep -Milliseconds 300 }; exit 1"

if %errorlevel% neq 0 (
    echo [AVISO] O servidor demorou mais que o esperado para responder. Verifique %~dp0addon.log
)

echo.
echo ========================================================================
echo   PRONTO! Stremio Local Folders instalado em segundo plano!
echo ========================================================================
echo   - Ele agora inicia automaticamente e sem janela preta quando o Windows liga.
echo   - Para mudar pastas a qualquer hora: http://127.0.0.1:1222/configure
echo   - Logs salvos em: %~dp0addon.log
echo   - Para desativar/parar: execute uninstall-autostart-windows.bat
echo ========================================================================
echo.
start "" "http://127.0.0.1:1222/configure"
pause
