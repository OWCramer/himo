; The two installers beside this file, for tests/patch-installer.test.ts: made-up text files laid
; out the way real visual novel patches' installers are. Himo only ever unpacks them.
;   makensis patch.nsi                       -> patch.exe      (signatures for files beside it)
;   makensis -DWHOLE patch.nsi               -> whole.exe      (the whole patch is inside)
Unicode true
SetCompressor zlib
RequestExecutionLevel user
Name "Test patch"
InstallDir "$TEMP\himo-test-patch"
!ifdef WHOLE
  OutFile "whole.exe"
!else
  OutFile "patch.exe"
!endif
; The game's folder within $INSTDIR, and a prefix: both empty, and only set while it runs.
Var SUB
Var PREFIX
Section
  InitPluginsDir
  File "/oname=$PLUGINSDIR\modern-wizard.bmp" wizard.txt
  System::Call "kernel32::GetTickCount()i.r0"
  SetOutPath "$INSTDIR$SUB"
!ifdef WHOLE
  File "/oname=patch3.xp3" patch3.txt
  File "/oname=patch3.xp3.sig" sig.txt
  SetOutPath "$INSTDIR\plugin"
  File "/oname=extra.dll" patch3.txt
  WriteUninstaller "$INSTDIR\uninst.exe"
!else
  File "/oname=$PREFIXadult.xp3.sig" sig.txt
  File "/oname=$PREFIXadult2.xp3.sig" sig2.txt
!endif
SectionEnd
!ifdef WHOLE
Section Uninstall
SectionEnd
!endif
