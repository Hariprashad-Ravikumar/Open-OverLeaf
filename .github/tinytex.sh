#!/usr/bin/env bash
# Puts TinyTeX, a small TeX Live, where its own installer would. For test machines only. First argument: TinyTeX-1 for the usual packages, TinyTeX for more. The rest: packages to add.
set -euo pipefail
repo=rstudio/tinytex-releases
gh release view -R $repo --json tagName,assets --jq '.tagName, (.assets[] | "  \(.name) \(.size)")' | tee assets.txt
case "$RUNNER_OS" in
  Windows) system='windows' to=$(cygpath -u "$APPDATA") ;;
  macOS) system='darwin' to="$HOME/Library" ;;
  *) system=$([ "$(uname -m)" = aarch64 ] && echo 'linux-(arm64|aarch64)' || echo 'linux-(x86_64|amd64|x64)') to="$HOME" ;;
esac
file=$(awk '{print $1}' assets.txt | grep -E "^$1-($system).*\.(zip|exe|tgz|tar\.gz|tar\.xz)$" | head -1)
echo "Taking $file"
gh release download -R $repo -p "$file" -D tinytex-file
mkdir -p "$to"
case "$file" in
  *.zip) unzip -q "tinytex-file/$file" -d "$to" ;;
  *.exe) 7z x -y "-o$(cygpath -w "$to")" "$(cygpath -w "tinytex-file/$file")" > /dev/null ;;
  *) tar xf "tinytex-file/$file" -C "$to" ;;
esac
ls -a "$to" | grep -i tinytex
rm -rf tinytex-file assets.txt
bin=$(find "$to" -maxdepth 3 -type d -path '*TinyTeX/bin/*' 2> /dev/null | head -1)
export PATH="$bin:$PATH"
if [ $# -gt 1 ]; then
  tlmgr="$bin/tlmgr"
  [ "$RUNNER_OS" = Windows ] && tlmgr="$bin/tlmgr.bat"
  "$tlmgr" option repository ctan
  # The archive changes every day, and tlmgr has to be as new as it.
  "$tlmgr" update --self || true
  # Each try gets another mirror, and some of them fail. On Windows tlmgr doesn't say so with its exit code.
  for try in 1 2 3 4 5; do
    "$tlmgr" install "${@:2}" 2>&1 | tee tlmgr.txt || true
    # What a try before this one got is "already present". When fetching ahead fails, it fetches the usual way.
    grep -qE 'package log updated|already present' tlmgr.txt && ! grep -v 'prefetching failed' tlmgr.txt | grep -qiE 'could not|cannot|failed' && break
    [ $try = 5 ] && echo "tlmgr did not get the packages" && exit 1
    sleep 10
  done
  rm -f tlmgr.txt
fi
# Its installer makes the formats on Windows, and here nobody ran that.
[ "$RUNNER_OS" != Windows ] || fmtutil-sys.exe --all > fmtutil.txt 2>&1 || tail -20 fmtutil.txt
rm -f fmtutil.txt
"$bin/pdflatex" --version | head -1
