import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../../shared/errors.js';
import { plainTex } from '../../shared/letter.js';
import { annotatedTex, LIST_STYLE, listBody, markNote, onPages, turned, turnedSpot, type Marked, type PdfInput } from '../../shared/notelist.js';
import type { Note } from '../../shared/notes.js';
import type { OutlineEntry } from '../../shared/outline.js';
import type { PdfBox } from '../../shared/synctex.js';
import { compile, servedDir, type Engine } from './compile.js';
import { writeFileAtomic } from './fsutil.js';
import { inTurns, pause } from './turns.js';
import { pageShapes, pageWords } from './pdfinfo.js';

export interface AnnotateInput {
  name: string;
  notes: { note: Note; guess: PdfBox[] }[];
  outline: OutlineEntry[];
  /** How many pages there are, if nothing can read the PDF. */
  pages: number;
  /** Only these pages, and the notes on them. */
  range?: { from: number; to: number };
}

function grouped<T, K>(list: T[], key: (x: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const x of list) {
    const k = key(x);
    const own = out.get(k);
    if (own) own.push(x);
    else out.set(k, [x]);
  }
  return out;
}

/** Puts notes on the pages of a finished PDF. pdfTeX does it whatever made the paper, in the sandbox like any compile. */
export async function annotate(work: string, pdf: Buffer, input: AnnotateInput, timeoutSec: number, signal?: AbortSignal): Promise<Buffer> {
  const src = path.join(work, 'src');
  writeFileAtomic(path.join(src, 'paper.pdf'), pdf);
  const shapes = await pageShapes(src, 'paper.pdf', signal);
  const on = input.notes.flatMap((n) => n.note.boxes.map((b) => b.page));
  const words = on.length ? await pageWords(src, 'paper.pdf', Math.min(...on), Math.max(...on), signal) : [];
  await pause();
  const byPage = grouped(words, (w) => w.page);
  const marking = function* () {
    const marked: Marked[] = [];
    for (const { note, guess } of input.notes) {
      const place = (list: PdfBox[]) => list.map((b) => turned(b, shapes?.[b.page - 1]));
      const boxes = place(note.boxes);
      const near = [...new Set(boxes.map((b) => b.page))].flatMap((p) => byPage.get(p) ?? []);
      marked.push(markNote(note, near, boxes, place(guess), turnedSpot(note.spot, shapes?.[(note.spot?.page ?? 1) - 1])));
      yield;
    }
    return marked;
  };
  const all = await inTurns(marking());
  const pages = shapes?.length ?? input.pages;
  const range = input.range && { from: Math.min(input.range.from, pages), to: Math.min(input.range.to, pages) };
  const marked = range ? onPages(all, range) : all;
  const base: PdfInput = {
    name: input.name,
    pdf: 'paper.pdf',
    pages,
    range,
    width: shapes?.[0].width ?? 595,
    a4: !shapes || Math.max(shapes[0].width, shapes[0].height) > 800,
    marked,
    outline: input.outline,
    at: Date.now(),
  };
  if (!base.pages) throw new HttpError(400, 'The pages of this PDF could not be read. Compile again and try once more.');
  const run = async (name: string, text: string, engine: Engine) => {
    writeFileAtomic(path.join(src, `${name}.tex`), text);
    const buildDir = path.join(work, name);
    const r = await compile({ projectDir: src, buildDir, mainFile: `${name}.tex`, engine, timeoutSec, shellEscape: false, once: true }, signal);
    const file = path.join(servedDir(buildDir), `${name}.pdf`);
    return { file: r.pdf && fs.existsSync(file) ? file : null, pages: r.pages ?? 0, error: r.entries.find((e) => e.severity === 'error')?.message };
  };
  const other = listBody(base, false, (s) => s);
  const fonts = /[^\0-\u024f]/.test(other) ? await fontsFor(other) : new Map<string, string>();
  if (fonts.size) {
    const list = await run('list', wideList(base, fonts), 'xelatex');
    if (list.file && list.pages) {
      fs.copyFileSync(list.file, path.join(src, 'list.pdf'));
      base.list = { pdf: 'list.pdf', pages: list.pages };
    }
  }
  await pause();
  const text = annotatedTex(base);
  await pause();
  const done = await run('notes', text, 'pdflatex');
  if (!done.file) throw new HttpError(400, `The PDF with the notes could not be made. ${done.error ?? 'TeX gave no reason.'}`);
  return fs.readFileSync(done.file);
}

// ---------------------------------------------------------------- letters that pdfTeX has no fonts for
const SCRIPTS =
  'Han Hiragana Katakana Hangul Cyrillic Greek Arabic Hebrew Devanagari Bengali Tamil Telugu Kannada Malayalam Gujarati Gurmukhi Sinhala Thai Lao Khmer Myanmar Tibetan Georgian Armenian Ethiopic'.split(
    ' ',
  );
const scriptOf = (c: string) => SCRIPTS.find((s) => new RegExp(`\\p{Script=${s}}`, 'u').test(c)) ?? 'Other';
const missing = (c: string) => /^\[U\+/.test(plainTex(c));

const fcList = (args: string[]) =>
  new Promise<string>((resolve) => {
    const child = spawn('fc-list', args, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, windowsHide: true });
    let out = '';
    child.stdout.on('data', (d: Buffer) => out.length < 2e6 && (out += d.toString('utf8')));
    child.on('error', () => resolve(''));
    child.on('close', () => resolve(out));
  });

/** A font on this machine for each script in the text that pdfTeX can't set. */
async function fontsFor(text: string): Promise<Map<string, string>> {
  const chars = [...new Set(text.normalize('NFC'))].filter((c) => c > '\u024f' && missing(c));
  const out = new Map<string, string>();
  for (const [script, list] of grouped(chars, scriptOf)) {
    const hex = (cs: string[]) => cs.slice(0, 400).map((c) => c.codePointAt(0)!.toString(16));
    // One with all the letters, or else one with the first.
    for (const want of [hex(list), hex(list.slice(0, 1))]) {
      const families = (await fcList([`:charset=${want.join(' ')}`, 'family']))
        .split('\n')
        .map((l) => l.split(',')[0].replace(/\\/g, '').trim())
        .filter((l) => /^[\w .-]{2,60}$/.test(l))
        .sort();
      const best = families.find((f) => /serif/i.test(f) && !/mono/i.test(f)) ?? families.find((f) => !/mono|unifont|sample/i.test(f)) ?? families[0];
      if (best) {
        out.set(script, best);
        break;
      }
    }
  }
  return out;
}

function wideList(input: PdfInput, fonts: Map<string, string>): string {
  const names = [...fonts.keys()];
  const command = (s: string) => `\\script${String.fromCharCode(97 + names.indexOf(s))}`;
  const tex = (s: string) => {
    let out = '';
    let run = '';
    let script = '';
    const close = () => {
      const right = /^(Arabic|Hebrew)$/.test(script);
      if (run) out += `{${command(script)}{}${right ? '\\beginR ' : ''}${run}${right ? '\\endR ' : ''}}`;
      run = script = '';
    };
    for (const c of s.normalize('NFC')) {
      const own = c > '\u024f' && missing(c) ? scriptOf(c) : '';
      // Marks and spaces between two words of a script stay with it, or words from the right would come out in the wrong order.
      if (run && !own && /^(Arabic|Hebrew)$/.test(script) && /[\s\p{M}]/u.test(c)) run += c;
      else if (run && /\p{M}/u.test(c)) run += c;
      else if (own && fonts.has(own)) {
        if (own !== script) close();
        script = own;
        run += c;
      } else {
        close();
        out += plainTex(c);
      }
    }
    close();
    return out;
  };
  return `\\documentclass[10pt]{article}
\\usepackage[${input.a4 ? 'a4paper' : 'letterpaper'},margin=54bp]{geometry}
\\usepackage{amssymb}
\\usepackage{fontspec}
\\XeTeXlinebreaklocale "zh"
\\XeTeXlinebreakskip=0pt plus 1pt
\\TeXXeTstate=1
${names.map((s) => `\\newfontfamily${command(s)}{${fonts.get(s)}}`).join('\n')}
${LIST_STYLE}
\\begin{document}
${listBody(input, false, tex)}
\\end{document}
`;
}
