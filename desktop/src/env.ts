import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setupEnvironment } from 'dugite/build/lib/git-environment.js';
import { cleaned, texFolders } from './find.js';

/** The PATH that a terminal has. Someone may have put LaTeX in a folder that only their shell knows. */
function shellPath(env: NodeJS.ProcessEnv): Promise<string[]> {
  const shell = env.SHELL;
  if (process.platform === 'win32' || !shell || !path.isAbsolute(shell)) return Promise.resolve([]);
  return new Promise((resolve) => {
    const child = execFile(shell, ['-ilc', 'printf "%s" "<<<$PATH>>>"'], { env, timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 1_000_000 }, (_e, out) => {
      const found = /<<<(.*)>>>/s.exec(out ?? '')?.[1] ?? '';
      resolve(found.split(':').filter((dir) => path.isAbsolute(dir)));
    });
    // A shell that asks something gets no answer.
    child.stdin?.end();
  });
}

/** What the server and the programs it starts get to know: where LaTeX is, and the git that comes with the app. */
export async function serverEnv(gitDir: string): Promise<Record<string, string>> {
  const system = cleaned(process.env);
  const given = Object.entries(system).find(([name]) => name.toUpperCase() === 'PATH')?.[1] ?? '';
  const [own, shell] = [given.split(path.delimiter), await shellPath(system)];
  const base: NodeJS.ProcessEnv = {};
  // Only the app decides how its server runs.
  for (const [name, value] of Object.entries(system))
    if (name.toUpperCase() !== 'PATH' && !/^OPEN_OVERLEAF_|^ELECTRON_|^NODE_OPTIONS$/i.test(name)) base[name] = value;
  // On a Mac without developer tools, the system's own git is a stub that only offers to install them. So the app's git comes first.
  const gitBin = path.join(gitDir, process.platform === 'win32' ? 'cmd' : 'bin');
  base.PATH = [...new Set([gitBin, ...shell, ...own, ...texFolders(process.platform, system)])].filter(Boolean).join(path.delimiter);
  const { env } = setupEnvironment({ LOCAL_GIT_DIRECTORY: gitDir }, base);
  const authorities = path.join(gitDir, 'ssl', 'cacert.pem');
  if (!env.GIT_SSL_CAINFO && fs.existsSync(authorities)) env.GIT_SSL_CAINFO = authorities;
  return Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined));
}
