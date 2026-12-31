// The git of dugite-native comes with two helpers: git-credential-manager, a .NET program that signs in with a window, and git-lfs.
// The app signs in with tokens and calls neither, so they stay out with everything that belongs to them.
import fs from 'node:fs';
import path from 'node:path';

/** On macOS and Linux, git is one program without libraries of its own beside it, so each of these is the helper's. */
const UNIX = /\.(dll|dylib|so)$|^(createdump|uninstall\.sh|NOTICE)$/i;
/** On Windows git has libraries too, such as libcurl-4.dll. These are the helper's. */
const WINDOWS =
  /^((Atlassian|Avalonia|HarfBuzzSharp|libHarfBuzzSharp|SkiaSharp|libSkiaSharp|MicroCom|Microsoft|System)(\..*)?\.dll|(GitHub|GitLab|gcmcore|av_libglesv2|msalruntime.*)\.dll)$/i;
const BOTH = /^git-(credential-manager|lfs)(\..*)?$/i;

/** Whether a file or folder of the package stays out of the app. */
export function leftOut(file, windows) {
  const name = path.basename(file);
  return BOTH.test(name) || (windows ? WINDOWS : UNIX).test(name);
}

/** Whether a file is a .NET program or library, by what is in it and not by its name. */
export function isDotNet(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(4096);
    if (fs.readSync(fd, head) < 512 || head.toString('latin1', 0, 2) !== 'MZ') return false;
    const pe = head.readUInt32LE(0x3c);
    if (pe > 3500 || head.toString('latin1', pe, pe + 4) !== 'PE\0\0') return false;
    // The header for .NET is the 15th entry of a list whose place depends on 32 or 64 bits.
    const entry = pe + 24 + (head.readUInt16LE(pe + 24) === 0x20b ? 112 : 96) + 14 * 8;
    return head.readUInt32LE(entry) !== 0;
  } finally {
    fs.closeSync(fd);
  }
}
