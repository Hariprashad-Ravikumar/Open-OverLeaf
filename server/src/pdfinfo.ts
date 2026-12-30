import { parseFonts, parseImages, type FontInfo, type ImageInfo } from '../../shared/limits.js';
import type { PageShape, PageWord } from '../../shared/notelist.js';
import { endTree, spawnTex, texEnv } from './sandbox.js';

/** Runs one of poppler's tools on a finished PDF, in the sandbox, since pictures in it come from anywhere. Null when it is not there or fails. */
function poppler(cmd: string, args: string[], dir: string, signal?: AbortSignal, most = 20e6): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawnTex(cmd, args, { read: [dir], write: [] }, { cwd: dir, env: texEnv({}), signal });
    const parts: Buffer[] = [];
    let size = 0;
    child.stdout!.on('data', (d: Buffer) => (size += d.length) < most && parts.push(d));
    child.stderr!.resume();
    const timer = setTimeout(() => endTree(child), 20_000);
    child.on('error', () => (clearTimeout(timer), resolve(null)));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? Buffer.concat(parts).toString('utf8') : null);
    });
  });
}

/** Fonts, pictures and the text of each page. Whatever can't be read is left out. */
export async function lookInside(dir: string, pdf: string, signal?: AbortSignal): Promise<{ fonts?: FontInfo[]; images?: ImageInfo[]; texts?: string[] }> {
  const [fonts, images, text] = await Promise.all([
    poppler('pdffonts', [pdf], dir, signal),
    poppler('pdfimages', ['-list', pdf], dir, signal),
    poppler('pdftotext', ['-enc', 'UTF-8', pdf, '-'], dir, signal),
  ]);
  return {
    fonts: fonts === null ? undefined : parseFonts(fonts),
    images: images === null ? undefined : parseImages(images),
    texts: text === null ? undefined : text.replace(/\f$/, '').split('\f'),
  };
}

/** The size of every page and how far viewers turn it. Null when that can't be read. */
export async function pageShapes(dir: string, pdf: string, signal?: AbortSignal): Promise<PageShape[] | null> {
  const out = await poppler('pdfinfo', ['-f', '1', '-l', '100000', pdf], dir, signal);
  if (!out) return null;
  const shapes: PageShape[] = [];
  for (const m of out.matchAll(/^Page\s+(\d+) (size|rot):\s+(.*)$/gm)) {
    const s = (shapes[Number(m[1]) - 1] ??= { width: 0, height: 0, turn: 0 });
    if (m[2] === 'rot') s.turn = ((Number(m[3]) % 360) + 360) % 360;
    else [s.width, s.height] = m[3].split(' x ').map(parseFloat);
  }
  return shapes.length ? shapes : null;
}

/** The words of some pages with their boxes, the page turned the way it is shown. */
export async function pageWords(dir: string, pdf: string, first: number, last: number, signal?: AbortSignal): Promise<PageWord[]> {
  const out = await poppler('pdftotext', ['-bbox', '-enc', 'UTF-8', '-f', String(first), '-l', String(last), pdf, '-'], dir, signal, 150e6);
  const words: PageWord[] = [];
  let page = first - 1;
  for (const m of (out ?? '').matchAll(/<page |<word xMin="([-\d.]+)" yMin="([-\d.]+)" xMax="([-\d.]+)" yMax="([-\d.]+)">([^<]*)</g)) {
    if (m[1] === undefined) page++;
    else {
      const text = m[5].replace(/&(amp|lt|gt|quot|apos);/g, (_, n: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[n]!);
      words.push({ page, text, x0: Number(m[1]), y0: Number(m[2]), x1: Number(m[3]), y1: Number(m[4]) });
    }
  }
  return words;
}
