#!/usr/bin/env bash
# Builds pdfTeX, BibTeX and makeindex as WebAssembly from the TeX Live source that Ubuntu ships.
#
#   browser/engine/build.sh <work folder> <output folder>
#
# Needs Ubuntu 24.04 with deb-src lines in the apt sources, and these packages:
#   build-essential dpkg-dev pkg-config emscripten zlib1g-dev libpng-dev flex bison
# It takes about ten minutes. Nothing is installed outside the work folder.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(realpath -m "$1")
OUT=$(realpath -m "$2")
TEXLIVE=2023.20230311.66589
PNG=1.6.43
JOBS=$(nproc)
mkdir -p "$WORK/src" "$WORK/prefix" "$WORK/obj" "$OUT"

step() { echo "== $*"; }
quiet() { "$@" > "$WORK/last.log" 2>&1 || { tail -40 "$WORK/last.log"; exit 1; }; }

cd "$WORK/src"
step "Getting the sources"
[ -d tl ] || {
  quiet apt-get source --download-only "texlive-bin" "zlib" "libpng1.6"
  mkdir tl zlib png
  tar xf "texlive-bin_$TEXLIVE.orig.tar.xz" -C tl --strip-components=1
  tar xf zlib_*.orig.tar.* -C zlib --strip-components=1
  tar xf "libpng1.6_$PNG.orig.tar.gz" -C png --strip-components=1
  patch -d tl -p1 < "$HERE/find-files-in-js.patch"
}
TL="$WORK/src/tl"

# pdfTeX and BibTeX are written in WEB. A native build turns them into C.
OFF="--without-x --disable-tex --disable-etex --disable-mf --disable-mf-nowin --disable-luatex --disable-luahbtex --disable-luajittex
  --disable-luajithbtex --disable-mflua --disable-mfluajit --disable-xetex --disable-mp --disable-pmp --disable-upmp --disable-ptex
  --disable-eptex --disable-uptex --disable-euptex --disable-aleph --disable-web-progs"
step "Turning WEB into C"
[ -f "$WORK/native/texk/web2c/bibtex.c" ] || {
  mkdir -p "$WORK/native" && cd "$WORK/native"
  # shellcheck disable=SC2086
  quiet "$TL/configure" --disable-all-pkgs --enable-web2c --enable-pdftex --enable-makeindexk --disable-shared --enable-static \
    --disable-native-texlive-build $OFF
  quiet make -j"$JOBS"
  quiet make -C texk/web2c bibtex
}
N="$WORK/native/texk"

step "Building zlib and libpng"
[ -f "$WORK/prefix/lib/libpng16.a" ] || {
  cd "$WORK/src/zlib"
  CFLAGS=-O2 quiet emconfigure ./configure --static --prefix="$WORK/prefix"
  quiet emmake make -j"$JOBS" libz.a
  quiet emmake make install
  cd "$WORK/src/png"
  CFLAGS=-O2 CPPFLAGS="-I$WORK/prefix/include" LDFLAGS="-L$WORK/prefix/lib" quiet emconfigure ./configure --host=wasm32-unknown-emscripten --disable-shared --prefix="$WORK/prefix"
  quiet emmake make -j"$JOBS" libpng16.la
  quiet emmake make install-libLTLIBRARIES install-pkgincludeHEADERS install-nodist_pkgincludeHEADERS install-data
  [ -e "$WORK/prefix/include/png.h" ] || cp "$WORK"/prefix/include/libpng16/*.h "$WORK/prefix/include/"
}

cat > "$WORK/pkg-config" <<EOF
#!/bin/sh
PKG_CONFIG_LIBDIR=$WORK/prefix/lib/pkgconfig PKG_CONFIG_PATH=$WORK/prefix/lib/pkgconfig exec /usr/bin/pkg-config "\$@"
EOF
chmod +x "$WORK/pkg-config"

step "Building the file search and PDF reading libraries"
W="$WORK/wasm"
for part in libs/xpdf texk/kpathsea; do
  [ -f "$W/$part/done" ] && continue
  mkdir -p "$W/$part" && cd "$W/$part"
  PKG_CONFIG="$WORK/pkg-config" CPPFLAGS="-I$WORK/prefix/include" LDFLAGS="-L$WORK/prefix/lib" CFLAGS=-O2 CXXFLAGS=-O2 \
    quiet emconfigure "$TL/$part/configure" --host=wasm32-unknown-emscripten --build=x86_64-unknown-linux-gnu --disable-shared \
    --enable-static --enable-texlive-build --with-system-zlib --with-system-libpng
  case $part in
    libs/xpdf) quiet emmake make -j"$JOBS" libxpdf.a ;;
    *) quiet emmake make -j"$JOBS" libkpathsea.la ;;
  esac
  touch done
done

step "Compiling the programs"
T="$TL/texk/web2c"
G="$WORK/gen"
O="$WORK/obj"
mkdir -p "$G/w2c"
cp "$N"/web2c/{pdftex0.c,pdftexini.c,pdftex-pool.c,pdftexd.h,pdftexcoerce.h,bibtex.c,bibtex.h,ff-config.h} "$G/"
# The answers of the native configure hold for the browser too, apart from the size of a pointer.
sed 's/#define SIZEOF_LONG 8/#define SIZEOF_LONG 4/;s/#define SIZEOF_VOID_P 8/#define SIZEOF_VOID_P 4/' "$N/web2c/w2c/c-auto.h" > "$G/w2c/c-auto.h"
CC="emcc -O3 -Wno-everything -Dmain=ool_main -DHAVE_CONFIG_H"
BASE="-I$G -I$G/w2c -I$T -I$W/texk -I$TL/texk -I$WORK/prefix/include"
XPDF="$TL/libs/xpdf"
PDF="$BASE -DPDF_PARSER_ONLY -I$W/libs/xpdf -I$W/libs/xpdf/goo -I$W/libs/xpdf/xpdf -I$XPDF -I$XPDF/xpdf-src -I$XPDF/xpdf-src/goo \
  -I$XPDF/xpdf-src/xpdf -I$XPDF/xpdf-src/fofi -I$T/libmd5 -I$T/pdftexdir -I$T/synctexdir -D__SyncTeX__ -DSYNCTEX_ENGINE_H='\"synctex-pdftex.h\"'"
{
  for f in avl avlstuff epdf mapfile pkin subfont tounicode utils vfpacket writeenc writefont writeimg writejbig2 writejpg writepng writet1 writet3 writettf writezip pdftexextra; do
    echo "$CC $PDF -c $T/pdftexdir/$f.c -o $O/pt-$f.o"
  done
  echo "em++ ${CC#emcc} $PDF -c $T/pdftexdir/pdftoepdf.cc -o $O/pt-pdftoepdf.o"
  echo "$CC $PDF -c $T/synctexdir/synctex.c -o $O/pt-synctex.o"
  for f in pdftex0 pdftexini pdftex-pool; do echo "$CC $PDF -c $G/$f.c -o $O/pt-$f.o"; done
  echo "$CC $BASE -I$T/libmd5 -c $T/libmd5/md5.c -o $O/pt-md5.o"
  for f in "$N"/web2c/lib/*.o; do
    f=$(basename "$f" .o)
    case $f in libp_a-*) ;; main) echo "$CC $BASE -c $T/lib/main.c -o $O/main.o" ;; *) echo "$CC $BASE -c $T/lib/$f.c -o $O/lib-$f.o" ;; esac
  done
  echo "$CC $BASE -c $G/bibtex.c -o $O/bibtex.o"
  for f in genind mkind qsort scanid scanst sortid; do
    echo "$CC -DUNIX -DKPATHSEA -I$N/makeindexk -I$TL/texk/makeindexk -I$W/texk -I$TL/texk -c $TL/texk/makeindexk/$f.c -o $O/mi-$f.o"
  done
} > "$WORK/commands"
xargs -P"$JOBS" -d '\n' -I{} sh -c '{} || { echo "failed: {}"; exit 255; }' < "$WORK/commands"

step "Linking"
FLAGS="-O3 -s MODULARIZE=1 -s EXPORT_ES6=1 -s ENVIRONMENT=worker -s ALLOW_MEMORY_GROWTH=1 -s INITIAL_MEMORY=67108864 -s TOTAL_STACK=1048576
  -s INVOKE_RUN=0 -s EXIT_RUNTIME=1 -s FORCE_FILESYSTEM=1 -s EXPORTED_RUNTIME_METHODS=[FS,ENV,allocateUTF8] -s EXPORTED_FUNCTIONS=[_ool_main,_malloc,_free]"
KPSE="$W/texk/kpathsea/.libs/libkpathsea.a"
# shellcheck disable=SC2086
em++ $FLAGS "$O"/pt-*.o "$O"/lib-*.o "$W/libs/xpdf/libxpdf.a" "$KPSE" "$WORK/prefix/lib/libpng16.a" "$WORK/prefix/lib/libz.a" -o "$OUT/pdftex.mjs"
# shellcheck disable=SC2086
emcc $FLAGS "$O/bibtex.o" "$O/main.o" "$O"/lib-*.o "$KPSE" -o "$OUT/bibtex.mjs"
# shellcheck disable=SC2086
emcc $FLAGS "$O"/mi-*.o "$KPSE" -o "$OUT/makeindex.mjs"
ls -l "$OUT"
