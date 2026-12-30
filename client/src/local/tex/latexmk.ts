import { chapterOf } from '../../../../shared/project';
import type { Engine, Files } from './engine';

export interface Job {
  /** The project's own files. */
  files: Files;
  main: string;
  /** What the last compile left behind: references, contents, the bibliography. */
  aux: Files;
  stopOnError?: boolean;
  /** Set only the chapter this file belongs to. */
  only?: string;
  /** The first run is done and references are being settled. */
  onPartial?(built: Built): void;
}

export interface Built {
  pdf: Uint8Array | null;
  synctex: Uint8Array | null;
  log: string;
  /** The log of BibTeX, if it ran now or before. */
  blg: string;
  output: string;
  aux: Files;
  /** Files of the project that TeX read. */
  read: string[];
  part: string | null;
}

const MAX_RUNS = 6;
const text = (b?: Uint8Array) => (b ? decode(b) : '');
const same = (a?: Uint8Array, b?: Uint8Array) => a === b || (!!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]));

/** A log can hold bytes that are not UTF-8. They should only affect their own line. */
export function decode(b: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    const latin = new TextDecoder('latin1').decode(b).split('\n');
    const strict = new TextDecoder('utf-8', { fatal: true });
    return latin
      .map((l) => {
        try {
          return strict.decode(Uint8Array.from(l, (c) => c.charCodeAt(0)));
        } catch {
          return l;
        }
      })
      .join('\n');
  }
}

/** Index files that makeindex sorts: what it reads, what it writes, its log and its style. */
const INDEXES: [string, string, string, string][] = [
  ['idx', 'ind', 'ilg', ''],
  ['glo', 'gls', 'glg', 'ist'],
  ['acn', 'acr', 'alg', 'ist'],
  ['nlo', 'nls', 'nlg', 'nomencl.ist'],
];

/** Runs TeX, and BibTeX and makeindex where the document needs them, until references stop moving. */
export async function latexmk(engine: Engine, job: Job): Promise<Built> {
  const name = job.main
    .split('/')
    .pop()!
    .replace(/\.(tex|ltx)$/i, '');
  const near = job.main.includes('/') ? job.main.slice(0, job.main.lastIndexOf('/')) : '';
  const enc = new TextDecoder();
  const readText = (rel: string) => (job.files.has(rel) ? enc.decode(job.files.get(rel)) : null);
  const part = job.only ? chapterOf(job.main, job.only, readText) : null;
  const target = part ? `\\includeonly{${part}}\\input{${job.main}}` : job.main;
  const args = ['-fmt=pdflatex', '-interaction=nonstopmode', '-file-line-error', '-synctex=1', `-jobname=${name}`];
  if (job.stopOnError) args.push('-halt-on-error');
  args.push(target);

  let state: Files = new Map([...job.aux, ...job.files]);
  const read = new Set<string>();
  let output = '';
  const step = async (program: 'pdftex' | 'bibtex' | 'makeindex', a: string[], dir = near) => {
    output += `$ ${program === 'pdftex' ? 'pdflatex' : program} ${a.join(' ')}\n`;
    const r = await engine.run(program, a, state, dir);
    output += `${r.out}\n`;
    state = r.files;
    for (const f of r.read) if (job.files.has(f)) read.add(f);
    return r;
  };
  const built = (): Built => ({
    pdf: state.get(`${name}.pdf`) ?? null,
    synctex: state.get(`${name}.synctex.gz`) ?? null,
    log: text(state.get(`${name}.log`)),
    blg: text(state.get(`${name}.blg`)),
    output,
    aux: new Map([...state].filter(([p]) => !job.files.has(p) && !/\.(pdf|log|synctex\.gz)$/.test(p))),
    read: [...read],
    part,
  });

  /** What BibTeX was last asked, so that it only runs again for a new question. */
  const question = () => {
    const lines: string[] = [];
    for (const [p, data] of state) if (p.endsWith('.aux')) lines.push(...(decode(data).match(/^\\(citation|bibdata|bibstyle)\{.*$/gm) ?? []));
    return lines.join('\n');
  };
  const bibStamp = () => {
    const q = question();
    if (!q.includes('\\bibdata')) return '';
    return `${q}\n${[...job.files].filter(([p]) => /\.(bib|bst)$/i.test(p)).map(([p, d]) => `${p} ${d.length} ${sum(d)}`)}`;
  };
  const stampFile = `${name}.bibstamp`;

  for (let run = 0; run < MAX_RUNS; run++) {
    const before = state;
    for (const ext of ['pdf', 'log', 'synctex.gz']) state.delete(`${name}.${ext}`);
    await step('pdftex', args);
    if (!state.has(`${name}.pdf`) || job.stopOnError || (part && run === 1)) break;
    let again = /Rerun to get|Rerun LaTeX|\(re\)run/i.test(text(state.get(`${name}.log`)));
    for (const [p, data] of state) if (/\.(aux|toc|lof|lot|loa|lol|out|nav|snm|thm)$/.test(p) && !job.files.has(p) && !same(before.get(p), data)) again = true;
    if (run === 0 && again) job.onPartial?.(built());
    if (!part) {
      const stamp = bibStamp();
      if (stamp && (stamp !== text(state.get(stampFile)) || !state.has(`${name}.bbl`))) {
        await step('bibtex', [name]);
        state.set(stampFile, new TextEncoder().encode(stamp));
        again = true;
      }
      for (const [from, to, log, style] of INDEXES) {
        const now = state.get(`${name}.${from}`);
        if (!now?.length || (same(before.get(`${name}.${from}`), now) && state.has(`${name}.${to}`))) continue;
        const styled = style === 'ist' ? `${name}.ist` : style;
        await step('makeindex', [...(styled ? ['-s', styled] : []), '-t', `${name}.${log}`, '-o', `${name}.${to}`, `${name}.${from}`]);
        again = true;
      }
    }
    if (!again) break;
  }
  return built();
}

function sum(b: Uint8Array): number {
  let h = 2166136261;
  for (const x of b) h = Math.imul(h ^ x, 16777619);
  return h >>> 0;
}
