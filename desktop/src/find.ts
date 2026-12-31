import fs from 'node:fs';
import path from 'node:path';

type List = (dir: string) => string[] | null;
const listed: List = (dir) => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return null;
  }
};

/** Folders where installers put LaTeX and its helpers. An app that is opened from the Finder or the Start menu isn't told about them. */
export function texFolders(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, list: List = listed): string[] {
  const { join } = platform === 'win32' ? path.win32 : path.posix;
  /** TeX Live has a folder for each year, and the newest comes first. */
  const years = (root: string, systems: RegExp) =>
    (list(root) ?? [])
      .filter((year) => /^20\d\d$/.test(year))
      .sort()
      .reverse()
      .flatMap((year) => (list(join(root, year, 'bin')) ?? []).filter((s) => systems.test(s)).map((s) => join(root, year, 'bin', s)));
  const windows = () => {
    const drive = `${env.SystemDrive ?? 'C:'}\\`;
    const inTiny = env.APPDATA ? ['windows', 'win32'].map((s) => join(env.APPDATA!, 'TinyTeX', 'bin', s)) : [];
    return [
      ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Programs', 'MiKTeX', 'miktex', 'bin', 'x64')] : []),
      join(env.ProgramFiles ?? `${drive}Program Files`, 'MiKTeX', 'miktex', 'bin', 'x64'),
      ...years(join(drive, 'texlive'), /^win/),
      ...inTiny,
    ];
  };
  /** TinyTeX, a small TeX Live in somebody's own folder. */
  const tiny = (...at: string[]) => (env.HOME ? (list(join(env.HOME, ...at, 'bin')) ?? []).map((s) => join(env.HOME!, ...at, 'bin', s)) : []);
  const mac = () => ['/Library/TeX/texbin', '/opt/homebrew/bin', '/usr/local/bin', ...years('/usr/local/texlive', /darwin/), ...tiny('Library', 'TinyTeX')];
  const linux = () => [
    '/usr/local/bin',
    ...years('/usr/local/texlive', /linux/),
    ...(env.HOME ? [join(env.HOME, '.local', 'bin'), join(env.HOME, 'bin')] : []),
    ...tiny('.TinyTeX'),
  ];
  return (platform === 'win32' ? windows() : platform === 'darwin' ? mac() : linux()).filter((dir) => list(dir));
}

/** The variables of the system, without what an AppImage sets for itself. LaTeX and git would load the wrong libraries with those. */
export function cleaned(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const own = env.APPDIR;
  if (!own) return env;
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (/^(APPDIR|APPIMAGE|ARGV0|OWD)$/.test(name) || !value) continue;
    if (!value.includes(own)) out[name] = value;
    else {
      const rest = value
        .split(':')
        .filter((part) => part && !part.startsWith(own))
        .join(':');
      if (rest) out[name] = rest;
    }
  }
  return out;
}

/** The version of a release, when it is a finished one and newer than this app. */
export function newer(tag: unknown, version: string): string | null {
  const found = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(tag ?? ''));
  if (!found) return null;
  const [there, here] = [found.slice(1).map(Number), version.split('.').map(Number)];
  const at = there.findIndex((n, i) => n !== here[i]);
  return at >= 0 && there[at] > here[at] ? there.join('.') : null;
}
