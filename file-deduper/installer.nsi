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
!define APP_VERSION "1.6.14.0"
!define APP_KEY "DuplicateFileFinder"

Name "${APP_NAME} Setup"
OutFile "dist\DuplicateFileFinderSetup.exe"
InstallDir "$LOCALAPPDATA\Programs\DuplicateFileFinder"
InstallDirRegKey HKCU "Software\${APP_KEY}" "InstallDir"
RequestExecutionLevel user
ShowInstDetails show
ShowUninstDetails show

!include "MUI2.nsh"
!include "LogicLib.nsh"

VIProductVersion "${APP_VERSION}"
VIAddVersionKey "ProductName" "${APP_NAME}"
VIAddVersionKey "FileDescription" "${APP_NAME} Setup"
VIAddVersionKey "FileVersion" "1.6.14"
VIAddVersionKey "ProductVersion" "1.6.14"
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
!insertmacro MUI_UNPAGE_COMPONENTS
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

LangString DESC_SecUnRemoveData ${LANG_ENGLISH} "Deletes the logs folder and the .cache folder (settings, saved scans, hash cache, downloaded updates) and any quarantine folder inside the app folder. Leave this unticked to keep them."

; Stop a running DuplicateFileFinder.exe, so the setup can replace it.
; A background copy (scheduled scans) has the same name and is stopped too.
Function StopRunningApp
  ; taskkill exit code: 0 = stopped a process, 128 = no such process.
  DetailPrint "Stopping a running ${APP_NAME}..."
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXE}"'
  Pop $0
  Pop $1
  Sleep 700
  ; Check again. If the app still runs, ask the user to close it.
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXE}"'
  Pop $0
  Pop $1
  ${If} $0 != 0
  ${AndIf} $0 != 128
    retry_stop:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${APP_NAME} is still running and cannot be closed.$\r$\n$\r$\nClose it, then click Retry." /SD IDCANCEL IDRETRY retry_stop
    Abort "Installation stopped: ${APP_NAME} is still running. Close it and run the setup again."
  ${EndIf}
FunctionEnd

Section "Install" SecInstall
  SetShellVarContext current
  Call StopRunningApp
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

  ; Explorer folder menu: right-click a folder > Find duplicates with Duplicate File Finder.
  WriteRegStr HKCU "Software\Classes\Directory\shell\DuplicateFileFinder" "" "Find duplicates with ${APP_NAME}"
  WriteRegStr HKCU "Software\Classes\Directory\shell\DuplicateFileFinder" "Icon" "$INSTDIR\${APP_EXE},0"
  WriteRegStr HKCU "Software\Classes\Directory\shell\DuplicateFileFinder\command" "" '"$INSTDIR\${APP_EXE}" "%1"'

  ; Startup shortcut (minimized, background): scheduled scans run with no app window.
  CreateShortCut "$APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\${APP_NAME} Background.lnk" "$INSTDIR\${APP_EXE}" "--background" "$INSTDIR\${APP_EXE}" 0 SW_SHOWMINIMIZED "" "Run scheduled scans with no app window"

  ; Entry in Settings > Apps (Installed apps) for uninstall.
  WriteRegStr HKCU "Software\${APP_KEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_KEY}" "DisplayVersion" "1.6.14"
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
  Delete "$APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\${APP_NAME} Background.lnk"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\DuplicateFileFinder"
  ; Remove the app itself. The logs folder and the .cache folder stay,
  ; unless the user ticks the box in the optional section below.
  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\uninstall.exe"
  ; Remove the folder only when it is empty (all files are kept).
  RMDir "$INSTDIR"
SectionEnd

Section /o "un.Also remove logs, settings and quarantine files in the app folder" SecUnRemoveData
  ; Look for a quarantine folder inside the app folder.
  StrCpy $R9 0
  StrCpy $R0 "$INSTDIR"
  Call un.FindQuarantineFolder
  ; Also look for a logged file path inside the app folder, for a quarantine
  ; folder with another name (for example a folder the user picked).
  ${If} $R9 != 1
    nsExec::ExecToStack '"$SYSDIR\findstr.exe" /I /C:"$INSTDIR" "$INSTDIR\logs\action-log.csv"'
    Pop $0
    Pop $1
    ${If} $0 == 0
      StrCpy $R9 1
    ${EndIf}
  ${EndIf}
  ${If} $R9 == 1
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "Warning: a quarantine folder is inside the app folder:$\r$\n$INSTDIR$\r$\n$\r$\nIt can hold files that you want to restore. If you continue, Windows deletes every file in the app folder for good, also the quarantine files.$\r$\n$\r$\nClick OK to delete the app folder with its logs, settings and quarantine files.$\r$\nClick Cancel to keep the logs, settings and quarantine files. Only the app is removed." /SD IDCANCEL IDOK remove_data
    DetailPrint "Logs, settings and quarantine files are kept."
    Goto data_done
  ${EndIf}
  remove_data:
  RMDir /r "$INSTDIR"
  data_done:
SectionEnd

; Look for a folder named _quarantine below the folder in $R0.
; Sets $R9 to 1 when one is found.
Function un.FindQuarantineFolder
  Push $R0
  Push $R1
  Push $R2
  FindFirst $R1 $R2 "$R0\*.*"
  find_loop:
    StrCmp $R2 "" find_done
    StrCmp $R2 "." find_next
    StrCmp $R2 ".." find_next
    IfFileExists "$R0\$R2\*.*" 0 find_next
      StrCmp $R2 "_quarantine" 0 find_sub
        StrCpy $R9 1
        Goto find_done
      find_sub:
        Push $R0
        StrCpy $R0 "$R0\$R2"
        Call un.FindQuarantineFolder
        Pop $R0
        StrCmp $R9 1 find_done
    find_next:
    FindNext $R1 $R2
    Goto find_loop
  find_done:
  FindClose $R1
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

!insertmacro MUI_UNFUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecUnRemoveData} $(DESC_SecUnRemoveData)
!insertmacro MUI_UNFUNCTION_DESCRIPTION_END
