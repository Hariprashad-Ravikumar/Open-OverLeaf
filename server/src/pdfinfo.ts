import { parseFonts, parseImages, type FontInfo, type ImageInfo } from '../../shared/limits.js';
import { spawnTex, texEnv } from './sandbox.js';

/** Runs one of poppler's tools on a finished PDF, in the sandbox, since pictures in it come from anywhere. Null when it is not there or fails. */
function poppler(cmd: string, args: string[], dir: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawnTex(cmd, args, { read: [dir], write: [] }, { cwd: dir, env: texEnv({}) });
    const parts: Buffer[] = [];
    let size = 0;
    child.stdout!.on('data', (d: Buffer) => (size += d.length) < 20e6 && parts.push(d));
    child.stderr!.resume();
    const timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }, 20_000);
    child.on('error', () => (clearTimeout(timer), resolve(null)));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? Buffer.concat(parts).toString('utf8') : null);
    });
  });
}

/** Fonts, pictures and the text of each page. Whatever can't be read is left out. */
export async function lookInside(dir: string, pdf: string): Promise<{ fonts?: FontInfo[]; images?: ImageInfo[]; texts?: string[] }> {
  const [fonts, images, text] = await Promise.all([
    poppler('pdffonts', [pdf], dir),
    poppler('pdfimages', ['-list', pdf], dir),
    poppler('pdftotext', ['-enc', 'UTF-8', pdf, '-'], dir),
  ]);
  return {
    fonts: fonts === null ? undefined : parseFonts(fonts),
    images: images === null ? undefined : parseImages(images),
    texts: text === null ? undefined : text.replace(/\f$/, '').split('\f'),
  };
}
