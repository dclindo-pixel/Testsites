; NSIS installer script for Duplicate File Finder (Windows 10/11, 64-bit).
; Build it with build-windows.mjs, or directly:
;   makensis installer.nsi
; The result is dist\DuplicateFileFinderSetup.exe.
;
; What the installer does (for the current user only, no admin rights):
;   - Copies DuplicateFileFinder.exe to %LOCALAPPDATA%\Programs\DuplicateFileFinder
;   - Makes a Desktop shortcut "Duplicate File Finder"
;   - Makes a Send to shortcut "Duplicate File Finder"
;   - Adds an entry in Settings > Apps so the user can uninstall it later

Unicode true
SetCompressor /SOLID lzma

!define APP_NAME "Duplicate File Finder"
!define APP_EXE "DuplicateFileFinder.exe"
!define APP_VERSION "1.0.0.0"
!define APP_KEY "DuplicateFileFinder"

Name "${APP_NAME} Setup"
OutFile "dist\DuplicateFileFinderSetup.exe"
InstallDir "$LOCALAPPDATA\Programs\DuplicateFileFinder"
InstallDirRegKey HKCU "Software\${APP_KEY}" "InstallDir"
RequestExecutionLevel user
ShowInstDetails show
ShowUninstDetails show

!include "MUI2.nsh"

VIProductVersion "${APP_VERSION}"
VIAddVersionKey "ProductName" "${APP_NAME}"
VIAddVersionKey "FileDescription" "${APP_NAME} Setup"
VIAddVersionKey "FileVersion" "1.0.0"
VIAddVersionKey "ProductVersion" "1.0.0"
VIAddVersionKey "LegalCopyright" ""

!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_TITLE "${APP_NAME} is installed"
!define MUI_FINISHPAGE_TEXT "${APP_NAME} is ready.$\r$\n$\r$\n- Start it from the new Desktop shortcut.$\r$\n- Right-click a folder, choose Show more options (Windows 11), then Send to > ${APP_NAME}.$\r$\n- Logs are saved in the logs folder next to the app.$\r$\n$\r$\nYou can remove the app in Settings > Apps > Installed apps."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Start ${APP_NAME} now"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Section "Install" SecInstall
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File "dist\DuplicateFileFinder.exe"
  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; Start menu entry, so the app is easy to find.
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0 SW_SHOWNORMAL "" "Find and remove duplicate files"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\Uninstall ${APP_NAME}.lnk" "$INSTDIR\uninstall.exe" "" "$INSTDIR\uninstall.exe" 0 SW_SHOWNORMAL "" "Remove ${APP_NAME}"

  ; Desktop shortcut.
  CreateShortCut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0 SW_SHOWNORMAL "" "Find and remove duplicate files"

  ; Send to shortcut: right-click a folder > Show more options > Send to > Duplicate File Finder.
  CreateShortCut "$APPDATA\Microsoft\Windows\SendTo\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0 SW_SHOWNORMAL "" "Add this folder to ${APP_NAME}"

  ; Entry in Settings > Apps (Installed apps) for uninstall.
  WriteRegStr HKCU "Software\${APP_KEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_KEY}" "DisplayVersion" "1.0.0"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_KEY}" "Publisher" "${APP_NAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$DESKTOP\${APP_NAME}.lnk"
  Delete "$APPDATA\Microsoft\Windows\SendTo\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\Uninstall ${APP_NAME}.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_KEY}"
  DeleteRegKey HKCU "Software\${APP_KEY}"
  ; Removes the app, the logs folder and the uninstaller itself.
  RMDir /r "$INSTDIR"
SectionEnd
