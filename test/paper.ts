/** Sets small papers with real TeX, for tests that need to know where things end up on the page. */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseSync, type Sync } from '../shared/synctex.js';
import { tempDir } from './helpers.js';

export interface Word {
  page: number;
  text: string;
  x: number;
  y: number;
}
export interface Paper {
  dir: string;
  files: Record<string, string>;
  sync: Sync;
  words: Word[];
  aux: string[];
}

export async function paper(files: Record<string, string>, engine = 'pdflatex', runs = 2): Promise<Paper> {
  const dir = await tempDir('ool-paper-');
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  for (let i = 0; i < runs; i++) spawnSync(engine, ['-interaction=nonstopmode', '-synctex=1', 'main.tex'], { cwd: dir, stdio: 'ignore' });
  const sync = parseSync(gunzipSync(fs.readFileSync(path.join(dir, 'main.synctex.gz'))).toString('utf8'), dir);
  const aux = fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.aux'))
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
  return { dir, files, sync, words: wordsOf(path.join(dir, 'main.pdf')), aux };
}

/** Every word of a PDF with the middle of its box, as poppler reads it. */
export function wordsOf(pdf: string): Word[] {
  const html = execFileSync('pdftotext', ['-bbox', pdf, '-'], { encoding: 'utf8', maxBuffer: 1e9 });
  const out: Word[] = [];
  let page = 0;
  for (const m of html.matchAll(/<page |<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)</g)) {
    if (!m[1]) page++;
    else
      out.push({ page, x: (Number(m[1]) + Number(m[3])) / 2, y: (Number(m[2]) + Number(m[4])) / 2, text: m[5].replace(/&amp;/g, '&').replace(/&lt;/g, '<') });
  }
  return out;
}

/** What someone gets who drags over the page from the nth time these words stand there: the text, a point in it, and what is around it. */
export const drag = (p: Paper, from: string, to = from, nth = 1) => dragged(p.words, from, to, nth);
export function dragged(words: Word[], from: string, to = from, nth = 1) {
  let seen = 0;
  const a = words.findIndex((w) => w.text.normalize('NFKC').includes(from) && ++seen === nth);
  if (a < 0) throw new Error(`${from} is not on the page ${nth} times`);
  const b = from === to ? a : words.findIndex((w, i) => i >= a && w.text.normalize('NFKC').includes(to));
  const text = (list: Word[]) => list.map((w) => w.text).join(' ');
  return {
    page: words[a].page,
    x: words[a].x,
    y: words[a].y,
    quote: text(words.slice(a, b + 1)),
    before: text(words.slice(Math.max(0, a - 6), a)),
    after: text(words.slice(b + 1, b + 7)),
  };
}
