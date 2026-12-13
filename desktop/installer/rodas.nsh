!include nsDialogs.nsh
!include WinMessages.nsh

!define MUI_BGCOLOR "191B1D"
!define MUI_TEXTCOLOR "E3E8E5"
!define MUI_INSTFILESPAGE_COLORS "E3E8E5 191B1D"
!ifdef BUILD_UNINSTALLER
  !define MUI_CUSTOMFUNCTION_UNGUIINIT un.RodasGuiInit
!else
  !define MUI_CUSTOMFUNCTION_GUIINIT RodasGuiInit
!endif
!searchreplace RODAS_DISPLAY_VERSION "${VERSION}" "-" "."

!ifndef BUILD_UNINSTALLER
Var RodasTitleFont
Var RodasBrandFont
Var RodasBodyFont
Var RodasPage
Var RodasControl
Var RodasPath
Var RodasShortcut
Var RodasShortcutValue
Var RodasLaunch
Var RodasValidation
Var RodasSetupShown
!endif

!macro customHeader
  Caption "Rodas Desktop Setup"
  UninstallCaption "Rodas Desktop Uninstall"
  BrandingText "Rodas Industries"
  SetFont "Segoe UI" 9
  !ifdef BUILD_UNINSTALLER
    !insertmacro RodasFunctions "un."
  !else
    !insertmacro RodasFunctions ""
    !insertmacro RodasInstallerFunctions
  !endif
!macroend

!macro customInstallMode
  ${If} $hasPerMachineInstallation != "1"
  ${AndIfNot} ${isForAllUsers}
    StrCpy $isForceCurrentInstall "1"
  ${EndIf}
!macroend

!macro customPageAfterChangeDir
  !insertmacro MUI_PAGE_INIT
  !insertmacro MUI_PAGE_FUNCTION_FULLWINDOW
  Page custom RodasSetup RodasSetupLeave
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW RodasProgress
!macroend

!macro customFinishPage
  Page custom RodasFinish RodasFinishLeave
!macroend

!macro RodasLabel X Y W H TEXT COLOR FONT
  Push $0
  StrCpy $0 "${TEXT}"
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w r0, i 0x50000000, i 0, i 0, i 0, i 0, p $RodasPage, p 0, p 0, p 0) p.s'
  Pop $RodasControl
  Pop $0
  !insertmacro RodasMoveIn $RodasPage $RodasControl ${X} ${Y} ${W} ${H}
  SetCtlColors $RodasControl "${COLOR}" "191B1D"
  SendMessage $RodasControl ${WM_SETFONT} ${FONT} 1
!macroend

!macro RodasMove HWND X Y W H
  !insertmacro RodasMoveIn $mui.InstFilesPage ${HWND} ${X} ${Y} ${W} ${H}
!macroend

!macro RodasMoveIn PARENT HWND X Y W H
  Push $4
  Push $5
  Push $6
  Push $7
  Push $9
  System::Call '*(i ${X}, i ${Y}, i ${W}, i ${H}) p.r9'
  System::Call 'user32::MapDialogRect(p ${PARENT}, p r9)'
  System::Call '*$9(i .r4, i .r5, i .r6, i .r7)'
  System::Call 'user32::SetWindowPos(p ${HWND}, p 0, i r4, i r5, i r6, i r7, i 0x14)'
  System::Free $9
  Pop $9
  Pop $7
  Pop $6
  Pop $5
  Pop $4
!macroend

!macro RodasProgressLabel X Y W H TEXT COLOR FONT
  Push $0
  StrCpy $0 "${TEXT}"
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w r0, i 0x50000000, i 0, i 0, i 0, i 0, p $mui.InstFilesPage, p 0, p 0, p 0) p.s'
  Pop $RodasControl
  Pop $0
  !insertmacro RodasMove $RodasControl ${X} ${Y} ${W} ${H}
  SetCtlColors $RodasControl "${COLOR}" "191B1D"
  SendMessage $RodasControl ${WM_SETFONT} ${FONT} 1
!macroend

!macro RodasFont TARGET SIZE WEIGHT
  System::Call 'user32::GetDC(p $HWNDPARENT) p.r0'
  System::Call 'gdi32::GetDeviceCaps(p r0, i 90) i.r1'
  System::Call 'user32::ReleaseDC(p $HWNDPARENT, p r0)'
  System::Call 'kernel32::MulDiv(i ${SIZE}, i r1, i 72) i.r1'
  IntOp $1 0 - $1
  System::Call 'gdi32::CreateFontW(i r1, i 0, i 0, i 0, i ${WEIGHT}, i 0, i 0, i 0, i 1, i 0, i 0, i 5, i 0, w "Segoe UI") p.s'
  Pop ${TARGET}
!macroend

!macro RodasFunctions PREFIX
  Function ${PREFIX}RodasGuiInit
    SetCtlColors $HWNDPARENT "E3E8E5" "191B1D"
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4)'
    System::Call 'uxtheme::SetWindowTheme(p $mui.Button.Next, w "DarkMode_Explorer", p 0)'
    System::Call 'uxtheme::SetWindowTheme(p $mui.Button.Cancel, w "DarkMode_Explorer", p 0)'
    System::Call 'uxtheme::SetWindowTheme(p $mui.Button.Back, w "DarkMode_Explorer", p 0)'
    SetCtlColors $mui.Branding.Text "8A9891" "191B1D"
    SetCtlColors $mui.Branding.Background "8A9891" "191B1D"
  FunctionEnd
!macroend

!ifndef BUILD_UNINSTALLER
  !macro customInstall
    ${If} $RodasSetupShown == "1"
      ${If} $RodasShortcutValue == ${BST_UNCHECKED}
        Delete "$newDesktopLink"
      ${ElseIfNot} ${isNoDesktopShortcut}
        CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
        WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
      ${EndIf}
    ${EndIf}
  !macroend

  !macro RodasInstallerFunctions
  Function RodasFonts
    ${If} $RodasTitleFont != ""
      Return
    ${EndIf}
    !insertmacro RodasFont $RodasTitleFont 20 600
    !insertmacro RodasFont $RodasBrandFont 10 600
    !insertmacro RodasFont $RodasBodyFont 9 400
  FunctionEnd

  Function .onGUIEnd
    System::Call 'gdi32::DeleteObject(p $RodasTitleFont)'
    System::Call 'gdi32::DeleteObject(p $RodasBrandFont)'
    System::Call 'gdi32::DeleteObject(p $RodasBodyFont)'
  FunctionEnd

  Function RodasSetup
    nsDialogs::Create 1044
    Pop $RodasPage
    Call RodasFonts
    SetCtlColors $RodasPage "E3E8E5" "191B1D"
    !insertmacro RodasLabel 20 16 210 18 "◇  R O D A S" "9ED6BD" $RodasBrandFont
    !insertmacro RodasLabel 254 17 55 14 "${RODAS_DISPLAY_VERSION}" "91A198" $RodasBodyFont
    !insertmacro RodasLabel 20 45 292 30 "Make room for your next idea." "E3E8E5" $RodasTitleFont
    !insertmacro RodasLabel 20 81 292 25 "Your models. Your tools. One workspace." "9DAAA3" $RodasBodyFont
    !insertmacro RodasLabel 20 110 292 13 "INSTALL LOCATION" "9DAAA3" $RodasBodyFont
    ${NSD_CreateText} 20u 126u 232u 15u "$INSTDIR"
    Pop $RodasPath
    SetCtlColors $RodasPath "E3E8E5" "272C2A"
    ${NSD_CreateBrowseButton} 259u 125u 47u 17u "&Browse"
    Pop $RodasControl
    ${NSD_OnClick} $RodasControl RodasBrowse
    System::Call 'uxtheme::SetWindowTheme(p $RodasControl, w "DarkMode_Explorer", p 0)'
    ${NSD_CreateCheckbox} 20u 151u 286u 14u "Create a &desktop shortcut"
    Pop $RodasShortcut
    System::Call 'uxtheme::SetWindowTheme(p $RodasShortcut, w "", w "")'
    SetCtlColors $RodasShortcut "D8E2DC" "191B1D"
    ${NSD_Check} $RodasShortcut
    ${If} $hasPerUserInstallation == "1"
    ${OrIf} $hasPerMachineInstallation == "1"
      IfFileExists "$DESKTOP\${SHORTCUT_NAME}.lnk" +2 0
        ${NSD_Uncheck} $RodasShortcut
    ${EndIf}
    ${If} ${isNoDesktopShortcut}
      ${NSD_Uncheck} $RodasShortcut
      EnableWindow $RodasShortcut 0
    ${EndIf}
    ${NSD_CreateLabel} 20u 174u 286u 16u "Settings and conversations are preserved when updating."
    Pop $RodasValidation
    SetCtlColors $RodasValidation "91A198" "191B1D"
    SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:&Install Rodas"
    ShowWindow $mui.Button.Back ${SW_HIDE}
    Call muiPageLoadFullWindow
    ShowWindow $mui.Line.FullWindow ${SW_HIDE}
    nsDialogs::Show
    Call muiPageUnloadFullWindow
  FunctionEnd

  Function RodasBrowse
    Pop $RodasControl
    ${NSD_GetText} $RodasPath $0
    nsDialogs::SelectFolderDialog "Choose where to install Rodas Desktop" "$0"
    Pop $0
    ${If} $0 != "error"
      ${NSD_SetText} $RodasPath "$0"
    ${EndIf}
  FunctionEnd

  Function RodasSetupLeave
    ${NSD_GetText} $RodasPath $0
    ${If} $0 == ""
      Goto invalidPath
    ${EndIf}
    ExpandEnvStrings $0 "$0"
    StrCpy $1 $0 2
    ${If} $1 != "\\"
      StrCpy $1 $0 2 1
      ${If} $1 != ":\"
        Goto invalidPath
      ${EndIf}
    ${EndIf}
    System::Call 'kernel32::GetFullPathNameW(w r0, i ${NSIS_MAX_STRLEN}, w .r2, p 0) i.r1'
    ${If} $1 == 0
    ${OrIf} $1 >= ${NSIS_MAX_STRLEN}
      Goto invalidPath
    ${EndIf}
    StrCpy $0 $2
    ${GetFileName} "$0" $1
    ${If} $1 != "${APP_FILENAME}"
      StrCpy $0 "$0\${APP_FILENAME}"
    ${EndIf}
    StrCpy $INSTDIR $0
    ${NSD_GetState} $RodasShortcut $RodasShortcutValue
    StrCpy $RodasSetupShown "1"
    Return
    invalidPath:
      SetCtlColors $RodasValidation "F0A99C" "191B1D"
      ${NSD_SetText} $RodasValidation "Choose a full folder path, such as C:\Apps\Rodas Desktop."
      Abort
  FunctionEnd

  Function RodasProgress
    Call RodasFonts
    Call muiPageLoadFullWindow
    ShowWindow $mui.Line.Standard ${SW_HIDE}
    ShowWindow $mui.Line.FullWindow ${SW_HIDE}
    SetCtlColors $mui.InstFilesPage "E3E8E5" "191B1D"
    SetCtlColors $mui.InstFilesPage.Text "9DAAA3" "191B1D"
    SetCtlColors $mui.InstFilesPage.Log "C6D6CD" "191B1D"
    GetDlgItem $0 $HWNDPARENT 1044
    System::Call '*(i 0, i 0, i 0, i 0) p.r9'
    System::Call 'user32::GetWindowRect(p r0, p r9)'
    System::Call 'user32::MapWindowPoints(p 0, p $HWNDPARENT, p r9, i 2)'
    System::Call '*$9(i .r4, i .r5, i .r6, i .r7)'
    IntOp $6 $6 - $4
    IntOp $7 $7 - $5
    System::Call 'user32::SetWindowPos(p $mui.InstFilesPage, p 0, i r4, i r5, i r6, i r7, i 0x14)'
    System::Free $9
    !insertmacro RodasProgressLabel 20 16 210 18 "◇  R O D A S" "9ED6BD" $RodasBrandFont
    !insertmacro RodasProgressLabel 254 17 55 14 "${RODAS_DISPLAY_VERSION}" "91A198" $RodasBodyFont
    !insertmacro RodasProgressLabel 20 52 286 30 "Preparing your workspace." "E3E8E5" $RodasTitleFont
    !insertmacro RodasProgressLabel 20 91 286 25 "Installing Rodas Desktop and connecting your shortcuts." "9DAAA3" $RodasBodyFont
    !insertmacro RodasMove $mui.InstFilesPage.ProgressBar 20 127 286 6
    !insertmacro RodasMove $mui.InstFilesPage.Text 20 145 286 18
    !insertmacro RodasMove $mui.InstFilesPage.ShowLogButton 20 170 70 16
    !insertmacro RodasMove $mui.InstFilesPage.Log 20 145 286 42
    System::Call 'uxtheme::SetWindowTheme(p $mui.InstFilesPage.ShowLogButton, w "DarkMode_Explorer", p 0)'
    System::Call 'uxtheme::SetWindowTheme(p $mui.InstFilesPage.ProgressBar, w "", w "")'
    SendMessage $mui.InstFilesPage.ProgressBar 0x409 0 0x00BDD69E
    SendMessage $mui.InstFilesPage.ProgressBar 0x2001 0 0x002A2C27
    ShowWindow $mui.Button.Back ${SW_HIDE}
    SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:Installing..."
  FunctionEnd

  Function RodasFinish
    nsDialogs::Create 1044
    Pop $RodasPage
    Call RodasFonts
    SetCtlColors $RodasPage "E3E8E5" "191B1D"
    !insertmacro RodasLabel 20 16 220 18 "◇  R O D A S" "9ED6BD" $RodasBrandFont
    !insertmacro RodasLabel 254 17 55 14 "${RODAS_DISPLAY_VERSION}" "91A198" $RodasBodyFont
    !insertmacro RodasLabel 20 52 286 30 "Ready to build." "E3E8E5" $RodasTitleFont
    !insertmacro RodasLabel 20 91 286 25 "Rodas Desktop is installed. Open a project, choose a model, and make something yours." "9DAAA3" $RodasBodyFont
    !insertmacro RodasLabel 20 124 286 25 "$INSTDIR" "91A198" $RodasBodyFont
    ${NSD_CreateCheckbox} 20u 157u 286u 16u "&Open Rodas Desktop"
    Pop $RodasLaunch
    System::Call 'uxtheme::SetWindowTheme(p $RodasLaunch, w "", w "")'
    SetCtlColors $RodasLaunch "D8E2DC" "191B1D"
    ${NSD_Check} $RodasLaunch
    ${NSD_OnClick} $RodasLaunch RodasLaunchChanged
    SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:&Launch Rodas"
    ShowWindow $mui.Button.Back ${SW_HIDE}
    ShowWindow $mui.Button.Cancel ${SW_HIDE}
    Call muiPageLoadFullWindow
    ShowWindow $mui.Line.FullWindow ${SW_HIDE}
    nsDialogs::Show
    Call muiPageUnloadFullWindow
  FunctionEnd

  Function RodasLaunchChanged
    Pop $RodasControl
    ${NSD_GetState} $RodasLaunch $0
    ${If} $0 == ${BST_CHECKED}
      SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:&Launch Rodas"
    ${Else}
      SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:&Done"
    ${EndIf}
  FunctionEnd

  Function RodasFinishLeave
    ${NSD_GetState} $RodasLaunch $0
    ${If} $0 == ${BST_CHECKED}
      ${If} ${isUpdated}
        StrCpy $1 "--updated"
      ${Else}
        StrCpy $1 ""
      ${EndIf}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    ${EndIf}
  FunctionEnd
  !macroend
!endif
