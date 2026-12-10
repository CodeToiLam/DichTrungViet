@echo off
cd /d "%~dp0vietlens-overlay-dec-9-2026-7-00-36-pm"
set NODE_ENV=production
if not exist ".env" (
  echo [Thong bao] Chua co file .env chua GEMINI_API_KEY. Ban co the tao file .env tu .env.example neu muon dung AI Vision.
)
start "" http://localhost:3000
node server.ts
pause
