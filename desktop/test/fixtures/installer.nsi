Unicode true
RequestExecutionLevel user
AutoCloseWindow true
!include LogicLib.nsh
!include FileFunc.nsh
!define APP_FILENAME "Rodas Installer Smoke"
!define SHORTCUT_NAME "Rodas Installer Smoke"
!define isNoDesktopShortcut '0 = 1'
!define isUpdated '0 = 1'
!define StdUtils.ExecShellAsUser '!insertmacro FixtureLaunch'
!include "${RODAS_INCLUDE}"
!include MUI2.nsh
Name "Rodas Installer Smoke"
OutFile "${RODAS_FIXTURE_OUT}"
InstallDir "$TEMP\rodas-installer-smoke"
Var hasPerUserInstallation
Var hasPerMachineInstallation
Var launchLink

!macro FixtureLaunch RESULT FILE VERB ARGS
  FileOpen $0 "$INSTDIR\launch-requested" w
  FileClose $0
!macroend

!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro customFinishPage
!insertmacro MUI_LANGUAGE "English"
!insertmacro customHeader

Function .onInit
  StrCpy $launchLink "fixture"
  StrCpy $hasPerUserInstallation "0"
  StrCpy $hasPerMachineInstallation "0"
FunctionEnd

Section
  SetOutPath "$INSTDIR"
  Sleep 1500
  FileOpen $0 "$INSTDIR\installed" w
  FileWrite $0 "$RodasShortcutValue"
  FileClose $0
SectionEnd
