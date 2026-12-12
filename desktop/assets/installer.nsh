; The NSIS installer's hooks (electron-builder.cjs, nsis.include): each of
; electron-builder's macros defined once, here. What Gamma registers in File
; Explorer is generated, openwith.nsh beside this file (scripts/openwith.cjs,
; `npm run openwith`); the uninstaller's question about Gamma's data is
; below (desktop/docs/architecture.md "Shell state").

!include "${__FILEDIR__}\openwith.nsh"

; The install folder's longest path. Windows reaches no path longer than
; 259 characters while long paths are off, as they are by default: the
; installer's copy skips a file past that, and the frozen server cannot load
; one (a server that cannot find pydantic_core's extension is the symptom).
; The app's deepest file sits about 120 characters below the folder, so the
; folder's own path is held to this; the build fails when the app outgrows
; it (scripts/install-depth.cjs, run by afterPack). gammaInstallFolderLimit
; turns the directory page's Next off past it.
!define GAMMA_INSTDIR_MAX 120

; Beside the downloaded installer, between it and the Gamma that hands an
; update to it (lib/updater.js): the version folder that Gamma ran from,
; which the installer keeps, and, when the installer could not put its
; version in, "<version> <code>" for the Gamma it starts again.
!define GAMMA_RAN_FROM "gamma-ran-from"
!define GAMMA_UPDATE_FAILED "gamma-update-failed"

; The directory page's check: $INSTDIR as typed, plus the \Gamma that
; electron-builder's instFilesPre adds to a path not naming it. Past the
; limit, Next is off and the page's top text (IDC_INTROTEXT, 1006) says why,
; in Chinese for a Simplified Chinese install (LANGID 2052) and English
; otherwise; the page's own words, in the installer's language, come back
; once the folder fits. An update or a silent install (/D=) keeps the
; folder it is given. Inserted from customPageAfterChangeDir, after
; electron-builder includes StrContains.nsh.
!macro gammaInstallFolderLimit
  Var gammaDirTop
  Function .onVerifyInstDir
    ${If} ${Silent}
    ${OrIf} ${isUpdated}
      Return
    ${EndIf}
    Push $0
    Push $1
    StrLen $0 $INSTDIR
    ${StrContains} $1 "${APP_FILENAME}" $INSTDIR
    ${If} $1 == ""
      StrLen $1 "\${APP_FILENAME}"
      IntOp $0 $0 + $1
    ${EndIf}
    FindWindow $1 "#32770" "" $HWNDPARENT
    GetDlgItem $1 $1 1006
    ${If} $0 > ${GAMMA_INSTDIR_MAX}
      ${If} $gammaDirTop == ""
        System::Call 'user32::GetWindowText(p r1, t .s, i ${NSIS_MAX_STRLEN})'
        Pop $gammaDirTop
      ${EndIf}
      ${If} $LANGUAGE == 2052
        SendMessage $1 ${WM_SETTEXT} 0 "STR:请选择路径更短的文件夹。Gamma 的安装路径最多 ${GAMMA_INSTDIR_MAX} 个字符，其中的文件才不会超出 Windows 260 个字符的路径长度限制；当前为 $0 个字符。"
      ${Else}
        SendMessage $1 ${WM_SETTEXT} 0 "STR:Choose a folder with a shorter path. Gamma's folder can have at most ${GAMMA_INSTDIR_MAX} characters, so that its files stay within Windows' 260-character path limit; this one would have $0."
      ${EndIf}
      Pop $1
      Pop $0
      Abort
    ${EndIf}
    ${If} $gammaDirTop != ""
      SendMessage $1 ${WM_SETTEXT} 0 "STR:$gammaDirTop"
      StrCpy $gammaDirTop ""
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd
!macroend

; The install folder's check, and the File Explorer page after the
; directory page.
!macro customPageAfterChangeDir
  !insertmacro gammaInstallFolderLimit
  !insertmacro gammaOpenWithPage
!macroend

; The app's two version folders behind the launcher (lib/stage.js,
; desktop/docs/architecture.md "In-app updates"):
;   $INSTDIR\Gamma.exe     the launcher (resources\launcher.exe of every
;                          version), which every shortcut, file type and
;                          folder verb names; it starts the folder `current`
;                          names
;   $INSTDIR\current       "app-a" or "app-b"
;   $INSTDIR\app-a, app-b  a whole version each
; A version is unpacked into the folder `current` does not name, and only
; once it is all there does its own Gamma.exe, run with --gamma-commit,
; check it, flush it and name it (lib/stage.js commitSelf), then put the
; launcher in place and remove a flat install's files. So a shutdown at any
; point leaves a version that starts. An install folder too deep for the
; extra folder level stays flat, as installs did before.

; Unpacks the app (the same payload the install section unpacks; NSIS
; stores it once) and the uninstaller into the folder in $R1.
!macro gammaUnpack
  InitPluginsDir
  CreateDirectory "$R1"
  StrCpy $R2 ""
  SetCompress off
  !ifdef APP_ARM64
    ${If} ${IsNativeARM64}
      File /oname=$PLUGINSDIR\app-arm64.${COMPRESSION_METHOD} "${APP_ARM64}"
      StrCpy $R2 "$PLUGINSDIR\app-arm64.${COMPRESSION_METHOD}"
    ${EndIf}
  !endif
  !ifdef APP_64
    ${If} $R2 == ""
      File /oname=$PLUGINSDIR\app-64.${COMPRESSION_METHOD} "${APP_64}"
      StrCpy $R2 "$PLUGINSDIR\app-64.${COMPRESSION_METHOD}"
    ${EndIf}
  !endif
  !ifdef COMPRESS
    SetCompress "${COMPRESS}"
  !endif
  SetOutPath "$R1"
  Nsis7z::Extract "$R2"
  File "/oname=$R1\${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"
  SetOutPath "$TEMP"
  Delete "$R2"
!macroend

; The installer as an update's unpacker for a running Gamma (lib/stage.js
; stage): `/S --gamma-extract`, the folder in GAMMA_EXTRACT_DIR (the
; environment, which no command-line quoting cuts short), unpacks the
; version there and exits, from preInit: before the installer's
; single-instance mutex and the install section, so no process is stopped,
; no uninstaller runs, nothing is registered. The running Gamma checks
; what lands and names it. A folder that is not a version folder ends the
; run with exit code 2; never the install.
!macro gammaExtractOnly
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--gamma-extract" $R1
  ${IfNot} ${Errors}
    ReadEnvStr $R1 GAMMA_EXTRACT_DIR
    StrCpy $R3 $R1 "" -6
    ${If} $R3 != "\app-a"
    ${AndIf} $R3 != "\app-b"
      SetErrorLevel 2
      Quit
    ${EndIf}
    !insertmacro gammaUnpack
    SetErrorLevel 0
    Quit
  ${EndIf}
!macroend

; Flushes each file of the folder in $R6 to the disk, which the version's
; --gamma-commit cannot do for the files its own Chromium holds open (the
; .pak, .bin and .dll beside Gamma.exe, the language's .pak): opened for
; writing, with every share mode, before anything runs from the folder.
!macro gammaFlushFolder
  FindFirst $R7 $R8 "$R6\*"
  ${DoWhile} $R8 != ""
    ${IfNot} ${FileExists} "$R6\$R8\*.*"
      System::Call 'kernel32::CreateFileW(w "$R6\$R8", i 0x40000000, i 7, p 0, i 3, i 0x80, p 0) p .r9'
      ${If} $9 <> -1
        System::Call 'kernel32::FlushFileBuffers(p r9)'
        System::Call 'kernel32::CloseHandle(p r9)'
      ${EndIf}
    ${EndIf}
    FindNext $R7 $R8
  ${Loop}
  FindClose $R7
!macroend

; Installs this version into the version folder Gamma did not run from
; ($R1) and names it. That is the one `current` does not name, unless the
; Gamma that handed the update over says it ran from the other
; (GAMMA_RAN_FROM, read once): the launcher's fallback, when the version
; named would not start. The programs of $R1 go first: one still running
; (another person's Gamma on an install for all users, a server left
; behind) keeps the folder and `current` as they were. Once they are gone
; the launcher starts the other folder whatever `current` says; `current`
; then names the folder that ran, as lib/stage.js does, before the rest of
; $R1 goes, so no moment leaves it naming a folder being unpacked. $R5: 0
; once named (the version's --gamma-commit's exit code, 1 or 2 when it
; named nothing); 3, a program of $R1 still running; 4, `current` could
; not be written; 5, the new Gamma.exe would not start (an antivirus).
!macro gammaStageInto
  StrCpy $R4 ""
  ClearErrors
  FileOpen $R3 "$INSTDIR\current" r
  ${IfNot} ${Errors}
    FileRead $R3 $R4
    FileClose $R3
    StrCpy $R4 $R4 5
  ${EndIf}
  StrCpy $R6 $R4
  ClearErrors
  FileOpen $R3 "$EXEDIR\${GAMMA_RAN_FROM}" r
  ${IfNot} ${Errors}
    FileRead $R3 $R2
    FileClose $R3
    Delete "$EXEDIR\${GAMMA_RAN_FROM}"
    StrCpy $R2 $R2 5
    ${If} $R2 == "app-a"
    ${OrIf} $R2 == "app-b"
      ${If} ${FileExists} "$INSTDIR\$R2\${APP_EXECUTABLE_FILENAME}"
        StrCpy $R6 $R2
      ${EndIf}
    ${EndIf}
  ${EndIf}
  StrCpy $R1 "$INSTDIR\app-a"
  ${If} $R6 == "app-a"
    StrCpy $R1 "$INSTDIR\app-b"
  ${EndIf}
  ClearErrors
  Delete "$R1\${APP_EXECUTABLE_FILENAME}"
  Delete "$R1\resources\gamma-server\gamma-server.exe"
  ${If} ${Errors}
    StrCpy $R5 3
  ${Else}
    StrCpy $R5 0
    ${If} $R6 != $R4
      FileOpen $R3 "$INSTDIR\current.new" w
      FileWrite $R3 $R6
      System::Call 'kernel32::FlushFileBuffers(p R3)'
      FileClose $R3
      System::Call 'kernel32::MoveFileExW(w "$INSTDIR\current.new", w "$INSTDIR\current", i 9) i .R3'
      ${If} $R3 == 0
        StrCpy $R5 4
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $R5 == 0
    RMDir /r "$R1"
    !insertmacro gammaUnpack
    StrCpy $R6 "$R1"
    !insertmacro gammaFlushFolder
    StrCpy $R6 "$R1\locales"
    !insertmacro gammaFlushFolder
    ClearErrors
    ExecWait '"$R1\${APP_EXECUTABLE_FILENAME}" --gamma-commit' $R5
    ${If} ${Errors}
      StrCpy $R5 5
    ${EndIf}
  ${EndIf}
!macroend

; An update by the installer itself: electron-updater's silent run,
; --updated /S (Update now in an install for all users, and the first
; update of a flat install, by its old version's install on quit). Run
; from customInit, after the install mode and folder are known and before
; the install section, whose uninstall-first steps it replaces: the version
; goes in beside the one there and the installer quits. It brings along
; what a full install would: File Explorer's entries as recorded, and the
; installer, the next update's download base. Fails with `current`
; unchanged (exit 1); an install folder too deep for version folders
; updates flat as before. An install for all users needs an administrator:
; run without one, this waits for the install section, which asks for one
; (UAC_RunElevated) and runs the installer again, elevated, back here.
; --force-run starts Gamma again either way, as the person signed in
; (ExecShellAsUser, as electron-builder's StartApp), never as the
; administrator; after a failure, GAMMA_UPDATE_FAILED tells it why.
; Nothing here is kept in $R9, where electron-builder's flag tests
; (isUpdated, isForceRun) write their answer.
!macro gammaStage
  StrLen $R2 $INSTDIR
  ${If} ${isUpdated}
  ${AndIf} ${Silent}
  ${AndIf} $R2 <= ${GAMMA_INSTDIR_MAX}
    ${If} $installMode != "all"
    ${OrIf} ${UAC_IsAdmin}
      !insertmacro gammaStageInto
      ${If} $R5 != 0
        ClearErrors
        FileOpen $R3 "$EXEDIR\${GAMMA_UPDATE_FAILED}" w
        ${IfNot} ${Errors}
          FileWrite $R3 "${VERSION} $R5"
          FileClose $R3
        ${EndIf}
        ${If} ${isForceRun}
          ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" ""
        ${EndIf}
        SetErrorLevel 1
        Quit
      ${EndIf}
      Delete "$EXEDIR\${GAMMA_UPDATE_FAILED}"
      StrCpy $appExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      !insertmacro gammaOpenWithInstall
      !ifdef APP_INSTALLER_STORE_FILE
        ${If} $installMode == "all"
          SetShellVarContext current
        ${EndIf}
        ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $R3
        CreateDirectory "$R3"
        CopyFiles /SILENT "$EXEPATH" "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
        ${If} $installMode == "all"
          SetShellVarContext all
        ${EndIf}
      !endif
      ${If} ${isForceRun}
        ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" ""
      ${EndIf}
      SetErrorLevel 0
      Quit
    ${EndIf}
  ${EndIf}
!macroend

; A full install: the install section has put the app in $INSTDIR flat;
; it goes in again as app-a, which names itself and replaces the flat files
; (a version folder before, the uninstaller removed). If that fails, the
; flat install stays, which runs and updates as installs did before.
!macro gammaSlotLayout
  StrLen $R2 $INSTDIR
  ${If} $R2 <= ${GAMMA_INSTDIR_MAX}
    RMDir /r "$INSTDIR\app-a"
    RMDir /r "$INSTDIR\app-b"
    Delete "$INSTDIR\current"
    !insertmacro gammaStageInto
    ${If} $R5 != 0
      RMDir /r "$R1"
      Delete "$INSTDIR\current"
    ${EndIf}
  ${EndIf}
!macroend

; preInit also runs in the pass that builds the uninstaller, before there
; is one to unpack.
!macro preInit
  !ifndef BUILD_UNINSTALLER
    !insertmacro gammaExtractOnly
  !endif
!macroend

!macro customInit
  !insertmacro gammaStage
!macroend

!macro customInstall
  !insertmacro gammaSlotLayout
  !insertmacro gammaOpenWithInstall
!macroend

; The uninstaller's page after its welcome: delete Gamma's data too, never
; ticked by itself. Gamma's data is Electron's userData, %APPDATA%\ plus
; package.json's name (APP_PACKAGE_NAME): servers.json, the logs, and every
; local server's library under the default storage folder. A storage folder
; chosen elsewhere (settings.dataRoot) and the synced folders on disk are
; the person's own and stay. An update runs the old uninstaller silently,
; with no page, so nothing is ever ticked there.
!macro customUnWelcomePage
  !insertmacro MUI_UNPAGE_WELCOME
  !include nsDialogs.nsh
  Var gammaDeleteData
  Var gammaDeleteDataBox

  UninstPage custom un.gammaDataShow un.gammaDataLeave

  Function un.gammaDataShow
    !insertmacro MUI_HEADER_TEXT "Gamma's data" "Choose whether your libraries and settings stay on this computer."
    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateCheckbox} 0 0 100% 14u "Also delete Gamma's data from this computer"
    Pop $gammaDeleteDataBox
    ${NSD_CreateLabel} 0 22u 100% 48u "Your settings, the servers you added and the libraries in Gamma's own storage folder (%APPDATA%\${APP_PACKAGE_NAME}) are deleted. Leave this unticked to keep them for a later install. A storage folder you chose elsewhere and your synced folders are never deleted."
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function un.gammaDataLeave
    ${NSD_GetState} $gammaDeleteDataBox $gammaDeleteData
  FunctionEnd
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro gammaOpenWithUnInstall
    ; Gamma's data, when ticked: userData and the updater's downloads
    ; (updaterCacheDirName), per user whatever the install mode.
    ${if} $gammaDeleteData = 1
      SetShellVarContext current
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
      RMDir /r "$LOCALAPPDATA\${APP_PACKAGE_NAME}-updater"
      ${if} $installMode == "all"
        SetShellVarContext all
      ${endIf}
    ${endIf}
  ${endIf}
!macroend
