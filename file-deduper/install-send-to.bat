@echo off
setlocal
rem Adds "Duplicate File Finder" to the Windows Explorer right-click menu:
rem right-click a folder > Show more options > Send to > Duplicate File Finder.
rem It creates a shortcut in the SendTo folder of your user account. No admin rights needed.

set "APP=%~dp0"
set "EXE=%APP%dist\DuplicateFileFinder.exe"

if not exist "%EXE%" (
  echo DuplicateFileFinder.exe was not found in:
  echo   %APP%dist
  echo Build the app first: open a terminal in this folder and run "node build-windows.mjs".
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$sendto=[Environment]::GetFolderPath('ApplicationData')+'\Microsoft\Windows\SendTo'; $lnk=Join-Path $sendto 'Duplicate File Finder.lnk'; $sh=New-Object -ComObject WScript.Shell; $sc=$sh.CreateShortcut($lnk); $sc.TargetPath=$env:EXE; $sc.WorkingDirectory=Split-Path $env:EXE; $sc.Description='Add folder to Duplicate File Finder'; $sc.Save(); Write-Host ('Created: ' + $lnk)"
if errorlevel 1 (
  echo Could not create the shortcut.
  pause
  exit /b 1
)

echo.
echo Done. Right-click a folder, choose "Show more options" (Windows 11), then Send to ^> Duplicate File Finder.
echo To remove the shortcut, delete "Duplicate File Finder.lnk" from shell:sendto (type shell:sendto in the address bar of File Explorer).
pause
