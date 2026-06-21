@echo off
"C:\nssm\win64\nssm.exe" stop VOSRA-VOICE
timeout /t 2 >nul
taskkill /F /IM vosra-engine.exe 2>nul
exit /b 0