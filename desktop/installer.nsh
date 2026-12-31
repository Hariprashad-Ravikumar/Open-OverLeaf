; Offers the app under "Open with" for zips. What opens them by a double click stays as it was.
!macro customInstall
  WriteRegStr SHCTX "Software\Classes\OpenOverLeaf.zip\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr SHCTX "Software\Classes\.zip\OpenWithProgids" "OpenOverLeaf.zip" ""
!macroend
!macro customUnInstall
  DeleteRegKey SHCTX "Software\Classes\OpenOverLeaf.zip"
  DeleteRegValue SHCTX "Software\Classes\.zip\OpenWithProgids" "OpenOverLeaf.zip"
!macroend
