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

echo Iniciando Stremio Local Folders Addon (modo terminal com logs ao vivo)...
echo Se ja houver uma instancia em segundo plano, ela sera reiniciada automaticamente.
echo Dica: para rodar silenciosamente em segundo plano ao ligar o Windows,
echo       execute install-autostart-windows.bat uma unica vez!
echo.
node bin/addon.js --restart --open
pause
