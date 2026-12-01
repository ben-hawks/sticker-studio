; Sticker Studio Windows installer (per-user, no admin rights needed). Built with makensis on any OS.
Unicode true
!include "MUI2.nsh"
!define APP "Sticker Studio"
!define REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\StickerStudio"

Name "${APP}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\Sticker Studio"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\StickerStudio.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start Sticker Studio"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "${LICENSE}"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APP}"
VIAddVersionKey "FileDescription" "${APP} installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Copyright (c) 2026 Ben Hawks. MIT License."

Section "Install"
  ; stop a running copy so the exe can be replaced
  nsExec::Exec 'taskkill /F /IM StickerStudio.exe'
  SetOutPath "$INSTDIR"
  File "/oname=StickerStudio.exe" "${EXE}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Sticker Studio.lnk" "$INSTDIR\StickerStudio.exe"
  CreateShortcut "$DESKTOP\Sticker Studio.lnk" "$INSTDIR\StickerStudio.exe"
  WriteRegStr HKCU "${REGKEY}" "DisplayName" "${APP}"
  WriteRegStr HKCU "${REGKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${REGKEY}" "Publisher" "Sticker Studio"
  WriteRegStr HKCU "${REGKEY}" "DisplayIcon" "$INSTDIR\StickerStudio.exe"
  WriteRegStr HKCU "${REGKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${REGKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${REGKEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /F /IM StickerStudio.exe'
  Delete "$INSTDIR\StickerStudio.exe"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\Sticker Studio.lnk"
  Delete "$DESKTOP\Sticker Studio.lnk"
  DeleteRegKey HKCU "${REGKEY}"
SectionEnd
