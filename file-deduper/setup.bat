@echo off
setlocal
title Duplicate File Finder Setup
rem One-step setup for the current user. No admin rights needed.
rem 1. Copies DuplicateFileFinder.exe to %LOCALAPPDATA%\Programs\DuplicateFileFinder.
rem 2. Creates a Desktop shortcut and a Send to shortcut ("Duplicate File Finder").
rem Put this file next to DuplicateFileFinder.exe (folder dist) or in the app folder.

set "SRC="
if exist "%~dp0DuplicateFileFinder.exe" set "SRC=%~dp0DuplicateFileFinder.exe"
if not defined SRC if exist "%~dp0dist\DuplicateFileFinder.exe" set "SRC=%~dp0dist\DuplicateFileFinder.exe"

if not defined SRC (
  echo DuplicateFileFinder.exe was not found next to this script.
  echo Put setup.bat in the same folder as DuplicateFileFinder.exe and run it again.
  pause
  exit /b 1
)

set "DEST=%LOCALAPPDATA%\Programs\DuplicateFileFinder"
set "EXE=%DEST%\DuplicateFileFinder.exe"

if /i "%SRC%"=="%EXE%" goto shortcuts

echo Copying the app to:
echo   %DEST%
if not exist "%DEST%" mkdir "%DEST%"
if errorlevel 1 (
  echo Could not make the folder %DEST%
  pause
  exit /b 1
)
copy /y "%SRC%" "%EXE%" >nul
if errorlevel 1 (
  echo Could not copy the app. Close Duplicate File Finder and run setup again.
  pause
  exit /b 1
)

:shortcuts
echo Creating shortcuts...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $exe=$env:EXE; $sh=New-Object -ComObject WScript.Shell; $desk=[Environment]::GetFolderPath('Desktop'); $sendto=[Environment]::GetFolderPath('ApplicationData')+'\Microsoft\Windows\SendTo'; $items=@(@{Dir=$desk; Desc='Find and remove duplicate files'}, @{Dir=$sendto; Desc='Add this folder to Duplicate File Finder'}); foreach($it in $items){ $lnk=Join-Path $it.Dir 'Duplicate File Finder.lnk'; $sc=$sh.CreateShortcut($lnk); $sc.TargetPath=$exe; $sc.WorkingDirectory=Split-Path $exe; $sc.Description=$it.Desc; $sc.IconLocation=$exe+',0'; $sc.Save(); Write-Host ('Created: '+$lnk) }; $startup=[Environment]::GetFolderPath('Startup'); $lnk=Join-Path $startup 'Duplicate File Finder Background.lnk'; $sc=$sh.CreateShortcut($lnk); $sc.TargetPath=$exe; $sc.Arguments='--background'; $sc.WindowStyle=7; $sc.WorkingDirectory=Split-Path $exe; $sc.Description='Run scheduled scans with no app window'; $sc.IconLocation=$exe+',0'; $sc.Save(); Write-Host ('Created: '+$lnk); $key='HKCU:\Software\Classes\Directory\shell\DuplicateFileFinder'; New-Item -Path $key -Force | Out-Null; Set-ItemProperty -Path $key -Name '(default)' -Value 'Find duplicates with Duplicate File Finder'; Set-ItemProperty -Path $key -Name 'Icon' -Value ($exe+',0'); New-Item -Path ($key+'\command') -Force | Out-Null; Set-ItemProperty -Path ($key+'\command') -Name '(default)' -Value ('\"'+$exe+'\" \"%%1\"'); Write-Host 'Added the Explorer folder menu and the Startup (background) shortcut.'"
if errorlevel 1 (
  echo Could not create the shortcuts.
  pause
  exit /b 1
)

echo.
echo Done.
echo - Start the app from the Desktop shortcut "Duplicate File Finder".
echo - Right-click a folder in Explorer and choose 'Find duplicates with Duplicate File Finder', or Send to ^> Duplicate File Finder.
echo - Logs are in: %DEST%\logs
echo - The Startup shortcut starts the app with --background, so scheduled scans run when no app window is open.
echo To remove the app, delete the shortcuts, the Explorer menu key HKCU\Software\Classes\Directory\shell\DuplicateFileFinder, and the folder %DEST%.
pause
