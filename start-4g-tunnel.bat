@echo off
chcp 65001 >nul
echo =========================================================
echo   EchoDaily 4G/5G 公网穿透一键启动 (Cloudflare Tunnel)
echo =========================================================
echo.

where cloudflared >nul 2>nul
if %errorlevel% neq 0 (
    echo 未检测到 cloudflared，正在通过 winget 自动安装...
    winget install --id Cloudflare.cloudflared -e --accept-package-agreements --accept-source-agreements
    echo 安装完成后请重新双击本脚本！
    pause
    exit /b
)

echo 1. 正在后台启动 EchoDaily 后端 (127.0.0.1:8000)...
start "EchoDaily Backend (8000)" cmd /k "cd /d D:\Antigravity_Workspace\02_开发项目与脚本\echo-daily\backend && .venv\Scripts\uvicorn.exe app.main:app --host 0.0.0.0 --port 8000"

timeout /t 3 /nobreak >nul

echo.
echo 2. 正在建立公网 HTTPS 隧道...
echo    看到 https://xxxx.trycloudflare.com 后，把它填进 iPhone EchoDaily 的「设置 -> 后端 API 地址」即可在 4G/5G 下使用！
echo.
cloudflared tunnel --url http://127.0.0.1:8000
pause
