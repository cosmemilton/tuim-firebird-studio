Unicode true
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /SOLID zlib
CRCCheck on
!define Product "Tuim Firebird Studio"
Name "${Product}"
OutFile "${Installer}"
!define DefaultDir "$LOCALAPPDATA\FBC"
InstallDir "${DefaultDir}"
VIProductVersion "${AppVersion}.${Revision}"
VIAddVersionKey "ProductName" "${Product}"
VIAddVersionKey "ProductVersion" "${AppVersion}"
VIAddVersionKey "FileDescription" "Instalador do ${Product} para Windows x64"
VIAddVersionKey "FileVersion" "${AppVersion}.${Revision}"
VIAddVersionKey "LegalCopyright" "${Product}"
ShowInstDetails nevershow
ShowUninstDetails nevershow

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"
!include "Win\COM.nsh"
!include "${Manifest}"

; Keep the existing installation identity, executable, profile and ownership marker for R3 upgrades.
!define UninstallKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\FirebirdConsoleDesktop"
!define ProductExe "Firebird Console.exe"
!define LegacyName "Firebird Console"
!define MUI_ICON "${ProductIcon}"
!define MUI_UNICON "${ProductIcon}"
!define MUI_WELCOMEPAGE_TITLE "Instalar ${Product}"
!define MUI_WELCOMEPAGE_TEXT "O aplicativo será instalado apenas para a sua conta do Windows.$\r$\n$\r$\nNa primeira abertura, defina a senha do Administrator. Feche o aplicativo antes de atualizar uma instalação existente."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${ProductExe}"
!define MUI_FINISHPAGE_RUN_TEXT "Abrir o ${Product}"
!define MUI_FINISHPAGE_TEXT "A instalação foi concluída. Na primeira abertura, defina a senha do Administrator e guarde-a em local seguro."
!insertmacro MUI_PAGE_WELCOME
!define MUI_DIRECTORYPAGE_TEXT_TOP "Use uma pasta local gravável, com até ${MaxDirectory} caracteres no caminho completo. Para atualizar, mantenha a pasta da instalação anterior."
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckDirectoryPage
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchConsole
!define MUI_PAGE_CUSTOMFUNCTION_SHOW ShowFinish
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "O ${Product} será removido. A senha e os dados do seu perfil serão preservados."
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "PortugueseBR"

Var Isolated
Var Marker
Var DestinationEdit

!macro Fail reason
  MessageBox MB_OK|MB_ICONSTOP "${reason}" /SD IDOK
  ${If} $DestinationEdit != ""
    System::Call 'user32::SetFocus(p $DestinationEdit)'
    SendMessage $DestinationEdit ${EM_SETSEL} 0 -1
  ${Else}
    SetErrorLevel 2
  ${EndIf}
  Abort
!macroend

!macro Common prefix
Function ${prefix}Initialize
  SetShellVarContext current
  SetRegView 64
  ${IfNot} ${IsNativeAMD64}
    !insertmacro Fail "Esta edição requer o Windows x64."
  ${EndIf}
  System::Call 'advapi32::OpenProcessToken(p -1, i 8, *p .r0) i.r1'
  ${If} $1 != 1
    !insertmacro Fail "Não foi possível confirmar a conta do Windows."
  ${EndIf}
  System::Call 'advapi32::GetTokenInformation(p r0, i 20, *i .r1, i 4, *i .r2) i.r3'
  System::Call 'kernel32::CloseHandle(p r0)'
  ${If} $3 != 1
  ${OrIf} $1 != 0
    !insertmacro Fail "Execute com a conta normal do Windows, sem elevação."
  ${EndIf}

  StrCpy $Isolated 0
  StrCpy $Marker ".firebird-console-install"
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/TESTISOLADO" $1
  ${IfNot} ${Errors}
    StrCpy $Isolated 1
    StrCpy $Marker ".test-isolated"
  ${EndIf}
FunctionEnd

; Never traverse a directory junction when updating or removing known files.
Function ${prefix}ValidateEntry
  Pop $0
  System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
  ${If} $1 != -1
    IntOp $1 $1 & 0x400
    ${If} $1 != 0
      !insertmacro Fail "A pasta está redirecionada. Escolha uma pasta local sem links."
    ${EndIf}
  ${EndIf}
FunctionEnd

Function ${prefix}ValidatePath
  ; Reject a relative or network path before Windows can expand it.
  StrCpy $0 $INSTDIR 2 1
  ${If} $0 != ":\"
    !insertmacro Fail "Escolha uma pasta local com a letra da unidade. Caminhos relativos e de rede não são aceitos."
  ${EndIf}
  StrLen $1 $INSTDIR
  ${If} $1 > ${MaxDirectory}
    !insertmacro Fail "O caminho tem $1 caracteres. Escolha um caminho mais curto, com até ${MaxDirectory} caracteres."
  ${EndIf}
  ; NSIS GetFullPathName can fail for a folder that has not been created yet.
  ; Normalize the absolute name lexically, without opening or creating it.
  System::Call 'kernel32::GetFullPathNameW(w "$INSTDIR", i ${NSIS_MAX_STRLEN}, w .r0, p 0) i.r1'
  ${If} $1 == 0
  ${OrIf} $1 >= ${NSIS_MAX_STRLEN}
  ${OrIf} $0 == ""
    !insertmacro Fail "Confira o nome da pasta e escolha um caminho local válido."
  ${EndIf}
  StrLen $1 $0
  ${If} $1 <= 3
    !insertmacro Fail "Selecione uma subpasta. A instalação não pode usar a raiz da unidade."
  ${ElseIf} $1 > ${MaxDirectory}
    !insertmacro Fail "O caminho completo tem $1 caracteres. Escolha um caminho mais curto, com até ${MaxDirectory} caracteres."
  ${EndIf}
  StrCpy $INSTDIR "$0"
  StrCpy $0 $INSTDIR 3
  System::Call 'kernel32::GetDriveTypeW(w r0) i.r1'
  ${If} $1 != 3
    !insertmacro Fail "Escolha uma unidade local fixa. Unidades de rede e removíveis não são aceitas."
  ${EndIf}

  ${If} $Isolated == 1
    System::Call 'kernel32::GetFullPathNameW(w "$TEMP", i ${NSIS_MAX_STRLEN}, w .r0, p 0) i.r1'
    ${If} $1 == 0
    ${OrIf} $1 >= ${NSIS_MAX_STRLEN}
      !insertmacro Fail "Pasta temporária de teste inválida."
    ${EndIf}
    StrCpy $0 "$0\"
    StrLen $1 $0
    StrCpy $2 $INSTDIR $1
    ${If} $2 != $0
      !insertmacro Fail "O teste isolado só pode usar uma subpasta temporária."
    ${EndIf}
  ${EndIf}
  StrCpy $2 $INSTDIR
  ${Do}
    Push "$2"
    Call ${prefix}ValidateEntry
    ; Expand existing short aliases as well as checking the requested name.
    GetFullPathName $4 "$2"
    ${If} $2 == "$APPDATA\Firebird Console"
    ${OrIf} $4 == "$APPDATA\Firebird Console"
      !insertmacro Fail "Escolha uma pasta fora do perfil de dados do ${Product}."
    ${EndIf}
    ${GetParent} "$2" $2
    StrLen $3 $2
  ${LoopWhile} $3 > 3
FunctionEnd

Function ${prefix}CheckOwnership
  Push "$INSTDIR\$Marker"
  Call ${prefix}ValidateEntry
  ClearErrors
  FileOpen $0 "$INSTDIR\$Marker" r
  IfErrors InvalidMarker
  FileReadUTF16LE $0 $1
  FileClose $0
  StrCmp $1 "Firebird Console x64|$INSTDIR" 0 InvalidMarker
  !insertmacro CheckPayload "${prefix}"
  Return
  InvalidMarker:
    !insertmacro Fail "Selecione uma pasta vazia ou uma instalação válida do ${Product}."
FunctionEnd

; The name alone is not proof of ownership. Read only the stored target, never
; resolve a link. Preserve custom arguments, custom icons and unrelated files.
Function ${prefix}CheckShortcut
  Pop $0
  StrCpy $R0 0
  System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
  IntOp $1 $1 & 0x410
  ${If} $1 <> 0
    Return
  ${EndIf}
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r1 ""
  ${If} $1 P<> 0
    ${IUnknown::QueryInterface} $1 '("${IID_IPersistFile}",.r2)'
    ${If} $2 P<> 0
      ${IPersistFile::Load} $2 '(r0,0).r3'
      ${If} $3 = 0
        ${IShellLink::GetPath} $1 '(.r4,${NSIS_MAX_STRLEN},0,4).r3'
        ${IShellLink::GetArguments} $1 '(.r5,${NSIS_MAX_STRLEN}).r6'
        ${IShellLink::GetIconLocation} $1 '(.r7,${NSIS_MAX_STRLEN},.r8).r9'
        ; Windows expands 8.3 aliases in the executable path but can keep
        ; the original (short) path for the icon. Expand only our own path.
        System::Call 'kernel32::GetLongPathNameW(w "$INSTDIR", w .R1, i ${NSIS_MAX_STRLEN}) i.R2'
        ${If} $R2 > 0
        ${AndIf} $R2 < ${NSIS_MAX_STRLEN}
          ${If} $4 == "$R1\${ProductExe}"
            StrCpy $4 "$INSTDIR\${ProductExe}"
          ${EndIf}
          ${If} $7 == "$R1\resources\app\icon.ico"
            StrCpy $7 "$INSTDIR\resources\app\icon.ico"
          ${EndIf}
        ${EndIf}
        ${If} $3 = 0
        ${AndIf} $4 == "$INSTDIR\${ProductExe}"
        ${AndIf} $6 = 0
        ${AndIf} $5 == ""
        ${AndIf} $9 = 0
        ${AndIf} $8 = 0
        ${AndIf} $7 == "$INSTDIR\resources\app\icon.ico"
          StrCpy $R0 1
        ${EndIf}
      ${EndIf}
      ${IUnknown::Release} $2 ""
    ${EndIf}
    ${IUnknown::Release} $1 ""
  ${EndIf}
FunctionEnd
!macroend

!insertmacro Common ""
!insertmacro Common "un."

!macro CheckShortcutName folder
  ${If} ${FileExists} "${folder}\${Product}.lnk"
    Push "${folder}\${Product}.lnk"
    Call CheckShortcut
    ${If} $R0 != 1
      !insertmacro Fail "Já existe outro atalho com o nome ${Product}. Renomeie-o antes de continuar."
    ${EndIf}
  ${EndIf}
!macroend

!macro RemoveShortcut prefix folder name
  Push "${folder}\${name}.lnk"
  Call ${prefix}CheckShortcut
  ${If} $R0 == 1
    Delete "${folder}\${name}.lnk"
  ${EndIf}
!macroend

!macro AddShortcut folder
  ; CopyFileW fails if a file appeared after directory validation.
  ${If} ${FileExists} "${folder}\${Product}.lnk"
    !insertmacro CheckShortcutName "${folder}"
  ${Else}
    System::Call 'kernel32::CopyFileW(w "$PLUGINSDIR\${Product}.lnk", w "${folder}\${Product}.lnk", i 1) i.r1'
    ${If} $1 = 0
      Goto InstallFailed
    ${EndIf}
  ${EndIf}
!macroend

Function .onInit
  Call Initialize
  ${If} $Isolated == 1
    ; The wizard test uses a fresh TEMP. Silent tests supply an explicit /D.
    ${IfNot} ${Silent}
      StrCpy $INSTDIR "$TEMP\FBC"
    ${EndIf}
  ${ElseIf} $INSTDIR == "${DefaultDir}"
    ReadRegStr $0 HKCU "${UninstallKey}" "InstallLocation"
    ${If} $0 != ""
      StrCpy $INSTDIR "$0"
    ${Else}
      StrLen $0 $INSTDIR
      ${If} $0 > ${MaxDirectory}
        StrCpy $INSTDIR "$PROFILE\FBC"
      ${EndIf}
    ${EndIf}
  ${EndIf}
FunctionEnd

Function ShowFinish
  ${If} $Isolated == 1
    ${NSD_Uncheck} $mui.FinishPage.Run
    ShowWindow $mui.FinishPage.Run ${SW_HIDE}
  ${EndIf}
FunctionEnd

Function LaunchConsole
  ${If} $Isolated == 0
    Exec '"$INSTDIR\${ProductExe}"'
  ${EndIf}
FunctionEnd

; Check permission to add files in the destination, or to create the first
; missing subdirectory. Do not create anything while the user edits the path.
Function CheckWritable
  StrCpy $0 "$INSTDIR"
  StrCpy $2 6
  ${Do}
    System::Call 'kernel32::GetFileAttributesW(w r0) i.r1 ?e'
    Pop $3
    ${If} $1 != -1
      IntOp $1 $1 & 0x410
      ${If} $1 <> 16
        !insertmacro Fail "O caminho contém um arquivo ou link. Escolha uma pasta local sem links."
      ${EndIf}
      System::Call 'kernel32::CreateFileW(w r0, i r2, i 7, p 0, i 3, i 0x02200000, p 0) p.r1'
      ${If} $1 == -1
        Goto NoAccess
      ${EndIf}
      System::Call 'kernel32::CloseHandle(p r1)'
      Return
    ${EndIf}
    ${If} $3 != 2
    ${AndIf} $3 != 3
      Goto NoAccess
    ${EndIf}
    StrLen $1 $0
    ${If} $1 <= 3
      Goto NoAccess
    ${EndIf}
    StrCpy $2 4
    ${GetParent} "$0" $0
    StrLen $1 $0
    ${If} $1 == 2
      StrCpy $0 "$0\"
    ${EndIf}
  ${Loop}
  NoAccess:
    !insertmacro Fail "Sua conta não pode gravar nesta pasta. Escolha uma pasta local na qual você possa criar arquivos."
FunctionEnd

Function CheckDirectoryPage
  StrCpy $DestinationEdit $mui.DirectoryPage.Directory
  Call CheckDestination
  StrCpy $DestinationEdit ""
FunctionEnd

Function CheckDestination
  Call ValidatePath
  Call CheckWritable
  ${If} $Isolated == 0
    ReadRegStr $0 HKCU "${UninstallKey}" "InstallLocation"
    ${If} $0 != ""
    ${AndIf} $0 != $INSTDIR
      !insertmacro Fail "Atualize o programa na pasta da instalação existente."
    ${EndIf}
    !insertmacro CheckShortcutName "$SMPROGRAMS"
    !insertmacro CheckShortcutName "$DESKTOP"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\*.*"
    FindFirst $0 $1 "$INSTDIR\*.*"
    ${DoWhile} $1 != ""
      ${If} $1 != "."
      ${AndIf} $1 != ".."
        FindClose $0
        Call CheckOwnership
        Goto CheckedFolder
      ${EndIf}
      FindNext $0 $1
    ${Loop}
    FindClose $0
  ${EndIf}

  CheckedFolder:
FunctionEnd

Section "${Product}" SEC_MAIN
  StrCpy $DestinationEdit ""
  Call CheckDestination
  ClearErrors
  SetOutPath "$INSTDIR"
  IfErrors InstallFailed
  ClearErrors
  FileOpen $0 "$INSTDIR\$Marker" w
  IfErrors InstallFailed
  FileWriteUTF16LE $0 "Firebird Console x64|$INSTDIR"
  FileClose $0
  IfErrors InstallFailed
  SetOverwrite on
  !insertmacro InstallPayload
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  IfErrors InstallFailed
  ${If} $Isolated == 0
    InitPluginsDir
    CreateShortcut "$PLUGINSDIR\${Product}.lnk" "$INSTDIR\${ProductExe}" "" "$INSTDIR\resources\app\icon.ico" 0 SW_SHOWNORMAL "" "${Product}"
    IfErrors InstallFailed
    !insertmacro AddShortcut "$SMPROGRAMS"
    !insertmacro AddShortcut "$DESKTOP"
    ReadRegStr $0 HKCU "${UninstallKey}" "InstallLocation"
    ReadRegStr $1 HKCU "${UninstallKey}" "DisplayName"
    ${If} $0 == "$INSTDIR"
    ${AndIf} $1 == "${LegacyName}"
      !insertmacro RemoveShortcut "" "$SMPROGRAMS" "${LegacyName}"
      !insertmacro RemoveShortcut "" "$DESKTOP" "${LegacyName}"
    ${EndIf}
    ClearErrors
    WriteRegStr HKCU "${UninstallKey}" "DisplayName" "${Product}"
    WriteRegStr HKCU "${UninstallKey}" "DisplayVersion" "${AppVersion}"
    WriteRegStr HKCU "${UninstallKey}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${UninstallKey}" "DisplayIcon" "$INSTDIR\resources\app\icon.ico"
    WriteRegStr HKCU "${UninstallKey}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegStr HKCU "${UninstallKey}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
    WriteRegDWORD HKCU "${UninstallKey}" "EstimatedSize" ${SizeKB}
    WriteRegDWORD HKCU "${UninstallKey}" "NoModify" 1
    WriteRegDWORD HKCU "${UninstallKey}" "NoRepair" 1
    IfErrors InstallFailed
  ${EndIf}
  Goto Installed
  InstallFailed:
    !insertmacro Fail "Não foi possível concluir a instalação. Verifique a pasta e tente novamente."
  Installed:
SectionEnd

Function un.onInit
  Call un.Initialize
  IfFileExists "$INSTDIR\.test-isolated" 0 NotTest
    StrCpy $Isolated 1
    StrCpy $Marker ".test-isolated"
  NotTest:
FunctionEnd

Section "Uninstall"
  Call un.ValidatePath
  Call un.CheckOwnership
  SetOutPath "$TEMP"
  ClearErrors
  Delete "$INSTDIR\${ProductExe}"
  IfErrors UninstallFailed
  !insertmacro RemovePayload
  ${If} $Isolated == 0
    ReadRegStr $0 HKCU "${UninstallKey}" "InstallLocation"
    ${If} $0 == $INSTDIR
      !insertmacro RemoveShortcut "un." "$SMPROGRAMS" "${Product}"
      !insertmacro RemoveShortcut "un." "$DESKTOP" "${Product}"
      DeleteRegKey HKCU "${UninstallKey}"
    ${EndIf}
  ${EndIf}
  Delete "$INSTDIR\$Marker"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Goto Removed
  UninstallFailed:
    !insertmacro Fail "Feche o ${Product} e tente novamente."
  Removed:
SectionEnd
