; Jiv Browser - per-user NSIS installer (built with native makensis by scripts/build-installer.js).
; Re-running a newer (or the same) installer over an existing install replaces the program files only.
; User data lives in %APPDATA%\Jiv Browser (profile, settings, encrypted keys) and is never touched on install.
Unicode true
ManifestDPIAware true
SetCompressor /SOLID lzma
RequestExecutionLevel user

!ifndef VERSION
  !error "VERSION not defined"
!endif
!ifndef SRCDIR
  !error "SRCDIR not defined"
!endif
!ifndef OUTFILE
  !define OUTFILE "Jiv-Browser-Setup-${VERSION}.exe"
!endif

!define PRODUCT "Jiv Browser"
!define EXE "Jiv Browser.exe"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.jivbrowser.app"

Name "${PRODUCT}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\${PRODUCT}"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"
BrandingText "${PRODUCT} ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${PRODUCT}"
VIAddVersionKey "FileDescription" "${PRODUCT} Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "Jiv Browser project"
VIAddVersionKey "LegalCopyright" "Jiv Browser project"

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "This will install ${PRODUCT} ${VERSION} for your Windows account (no administrator rights needed).$\r$\n$\r$\nIf ${PRODUCT} is already installed it is updated in place. Your profile, settings and AI keys in %APPDATA%\${PRODUCT} are kept.$\r$\n$\r$\nClose ${PRODUCT} before continuing."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Start ${PRODUCT}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var ForceRun

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "${PRODUCT} needs 64-bit Windows 10 or 11." /SD IDOK
    Abort
  ${EndIf}
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "--force-run" $1
  ${IfNot} ${Errors}
    StrCpy $ForceRun "1"
  ${EndIf}
FunctionEnd

; Wait (up to ~15 s) for a running copy to exit so its files can be replaced.
Function WaitForAppExit
  StrCpy $R0 0
  ${DoWhile} ${FileExists} "$INSTDIR\${EXE}"
    ClearErrors
    Delete "$INSTDIR\${EXE}"
    ${IfNot} ${Errors}
      ${Break}
    ${EndIf}
    IntOp $R0 $R0 + 1
    ${If} $R0 > 30
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${PRODUCT} is still running. Close it, then click Retry." /SD IDCANCEL IDRETRY retry
      Abort "${PRODUCT} is still running."
      retry:
      StrCpy $R0 0
    ${EndIf}
    Sleep 500
  ${Loop}
FunctionEnd

Section "Install"
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  Call WaitForAppExit
  ; Remove the previous program files (NOT user data, which is in %APPDATA%).
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  File /r "${SRCDIR}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall ${PRODUCT}.exe"

  CreateShortCut "$SMPROGRAMS\${PRODUCT}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\${EXE}" 0
  CreateShortCut "$DESKTOP\${PRODUCT}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\${EXE}" 0

  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "Jiv Browser project"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${EXE},0"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall ${PRODUCT}.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall ${PRODUCT}.exe" /S'
  ; Register as a web browser so it appears in Windows Settings > Default apps.
  ; (Windows still requires the user to choose it there; we never change the default ourselves.)
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\JivBrowser" "" "${PRODUCT}"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\JivBrowser\DefaultIcon" "" "$INSTDIR\${EXE},0"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\JivBrowser\shell\open\command" "" '"$INSTDIR\${EXE}"'
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\JivBrowser\Capabilities" "ApplicationName" "${PRODUCT}"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\JivBrowser\Capabilities" "ApplicationDescription" "Jiv Browser - everyday browser with a visa-form assistant"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\JivBrowser\Capabilities" "ApplicationIcon" "$INSTDIR\${EXE},0"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\JivBrowser\Capabilities\URLAssociations" "http" "JivBrowserURL"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\JivBrowser\Capabilities\URLAssociations" "https" "JivBrowserURL"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\JivBrowser\Capabilities\FileAssociations" ".htm" "JivBrowserHTML"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\JivBrowser\Capabilities\FileAssociations" ".html" "JivBrowserHTML"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\JivBrowser\Capabilities\FileAssociations" ".pdf" "JivBrowserHTML"
  WriteRegStr HKCU "Software\RegisteredApplications" "JivBrowser" "Software\Clients\StartMenuInternet\JivBrowser\Capabilities"
  WriteRegStr HKCU "Software\Classes\JivBrowserURL" "" "Jiv Browser URL"
  WriteRegStr HKCU "Software\Classes\JivBrowserURL" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\JivBrowserURL\DefaultIcon" "" "$INSTDIR\${EXE},0"
  WriteRegStr HKCU "Software\Classes\JivBrowserURL\shell\open\command" "" '"$INSTDIR\${EXE}" "%1"'
  WriteRegStr HKCU "Software\Classes\JivBrowserHTML" "" "Jiv Browser HTML Document"
  WriteRegStr HKCU "Software\Classes\JivBrowserHTML\DefaultIcon" "" "$INSTDIR\${EXE},0"
  WriteRegStr HKCU "Software\Classes\JivBrowserHTML\shell\open\command" "" '"$INSTDIR\${EXE}" "%1"'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" "$0"

  ${If} $ForceRun == "1"
    Exec '"$INSTDIR\${EXE}"'
  ${EndIf}
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\${PRODUCT}.lnk"
  Delete "$DESKTOP\${PRODUCT}.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "Software\Clients\StartMenuInternet\JivBrowser"
  DeleteRegValue HKCU "Software\RegisteredApplications" "JivBrowser"
  DeleteRegKey HKCU "Software\Classes\JivBrowserURL"
  DeleteRegKey HKCU "Software\Classes\JivBrowserHTML"
  ; User data is kept unless the user explicitly asks (default: keep; silent uninstall always keeps it).
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete your Jiv Browser profile, settings and saved AI keys from this PC?$\r$\n($APPDATA\${PRODUCT})" /SD IDNO IDNO keep
    RMDir /r "$APPDATA\${PRODUCT}"
  keep:
SectionEnd
