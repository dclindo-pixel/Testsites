@echo off
setlocal
title Duplicate File Finder - Desktop shortcut
rem Puts a shortcut "Duplicate File Finder" on your Desktop that starts the app.
rem It uses the exe next to this script (or in the dist folder). No admin rights needed.
rem This does not copy the app and does not add a Send to shortcut.

set "SRC="
if exist "%~dp0DuplicateFileFinder.exe" set "SRC=%~dp0DuplicateFileFinder.exe"
if not defined SRC if exist "%~dp0dist\DuplicateFileFinder.exe" set "SRC=%~dp0dist\DuplicateFileFinder.exe"

if not defined SRC (
  echo DuplicateFileFinder.exe was not found next to this script or in the dist folder.
  echo Put this script in the same folder as DuplicateFileFinder.exe and run it again.
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $exe=$env:SRC; $desk=[Environment]::GetFolderPath('Desktop'); $lnk=Join-Path $desk 'Duplicate File Finder.lnk'; $sh=New-Object -ComObject WScript.Shell; $sc=$sh.CreateShortcut($lnk); $sc.TargetPath=$exe; $sc.WorkingDirectory=Split-Path $exe; $sc.Description='Find and remove duplicate files'; $sc.IconLocation=$exe+',0'; $sc.Save(); Write-Host ('Created: ' + $lnk)"
if errorlevel 1 (
  echo Could not create the Desktop shortcut.
  pause
  exit /b 1
)

echo.
echo Done. Start the app from the new Desktop shortcut "Duplicate File Finder".
echo The shortcut starts: %SRC%
echo To remove it, delete "Duplicate File Finder.lnk" from your Desktop.
pause
