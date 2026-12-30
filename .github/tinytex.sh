#!/usr/bin/env bash
# Puts TinyTeX, a small TeX Live, where its own installer would. For test machines only. First argument: 1 for the usual packages, 2 for all.
set -euo pipefail
repo=rstudio/tinytex-releases
gh release view -R $repo --json tagName,assets --jq '.tagName, (.assets[] | "  \(.name) \(.size)")' | tee assets.txt
case "$RUNNER_OS" in
  Windows) system='windows' to="$APPDATA" ;;
  macOS) system='darwin|macos' to="$HOME/Library" ;;
  *) system=$([ "$(uname -m)" = aarch64 ] && echo 'linux-(arm64|aarch64)' || echo 'linux-(x86_64|amd64|x64)') to="$HOME" ;;
esac
file=$(awk '{print $1}' assets.txt | grep -E "^TinyTeX-$1-($system).*\.(zip|exe|tgz|tar\.gz|tar\.xz)$" | head -1)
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
