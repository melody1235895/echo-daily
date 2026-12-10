@echo off
chcp 65001 >nul
echo ============================================
echo   EchoDaily 一键启动 (后端 8000 + Expo 8081)
echo ============================================

start "EchoDaily Backend (8000)" cmd /k "cd /d D:\Antigravity_Workspace\02_开发项目与脚本\echo-daily\backend && .venv\Scripts\uvicorn.exe app.main:app --host 0.0.0.0 --port 8000"

start "EchoDaily Expo Metro (8081)" cmd /k "set REACT_NATIVE_PACKAGER_HOSTNAME=192.168.1.191 && cd /d D:\Antigravity_Workspace\echo-daily-mobile && npx expo start --lan"

echo.
echo 已在两个独立窗口中启动后端和 Expo，关闭本窗口不影响运行。
echo iPhone Expo Go 打开地址: exp://192.168.1.191:8081
pause
