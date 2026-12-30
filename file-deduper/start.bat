@echo off
title Duplicate File Finder
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed.
  echo Install Node.js LTS from https://nodejs.org, then run this file again.
  pause
  exit /b 1
)

echo Starting Duplicate File Finder...
echo Keep this window open while you use the app.
echo Close the app window to stop the app. This window closes too.
node server.mjs --open
