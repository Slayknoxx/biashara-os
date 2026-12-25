@echo off
setlocal
cd /d "%~dp0"

echo ============================================
echo   Starting BiasharaOS
echo ============================================
echo.

echo [1/2] Starting Docker services...
docker compose up -d
if errorlevel 1 (
  echo.
  echo ERROR: Failed to start Docker services.
  echo Make sure Docker Desktop is running and try again.
  pause
  exit /b 1
)

echo [2/3] Waiting for API to be ready...
powershell -NoProfile -Command "$deadline=(Get-Date).AddSeconds(90); while((Get-Date) -lt $deadline){ try { $r=Invoke-WebRequest -UseBasicParsing -Uri 'http://localhost:3001/health' -TimeoutSec 3; if($r.StatusCode -eq 200){ Write-Host 'API is ready.'; exit 0 } } catch {}; Start-Sleep -Seconds 2 }; Write-Host 'API did not become ready in time - starting frontend anyway.'; exit 0"

echo.
echo [3/3] Starting frontend dev server...
echo Frontend will be available at http://localhost:5173
echo Press Ctrl+C to stop the frontend.
echo.
cd /d "%~dp0frontend"
call npm run dev

echo.
echo Frontend dev server stopped.
pause
