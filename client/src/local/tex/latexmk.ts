import { chapterOf, NO_PICTURES } from '../../../../shared/project';
import { numbersMoved } from '../../../../shared/logparser';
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
  /** Empty boxes in place of the pictures. */
  draft?: boolean;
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
/** Files that a compile writes next to the document. */
const GENERATED =
  /\.(aux|toc|lof|lot|loa|lol|out|nav|snm|vrb|bbl|blg|bcf|run\.xml|idx|ind|ilg|glo|gls|glg|acn|acr|alg|nlo|nls|nlg|ist|log|pdf|synctex\.gz|fls|fdb_latexmk)$/;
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
  const first = `${job.draft ? NO_PICTURES : ''}${part ? `\\includeonly{${part}}` : ''}`;
  const target = first ? `${first}\\input{${job.main}}` : job.main;
  const args = ['-fmt=pdflatex', '-interaction=nonstopmode', '-file-line-error', '-synctex=1', `-jobname=${name}`];
  if (job.stopOnError) args.push('-halt-on-error');
  args.push(target);

  // A zipped working folder brings its own old main.aux, main.toc and so on. What the last compile here made is newer.
  const generated = (p: string) => p.startsWith(`${name}.`) && GENERATED.test(p);
  let state: Files = new Map([...[...job.files].filter(([p]) => !generated(p)), ...job.aux]);
  for (const [p, data] of job.files) if (!generated(p)) state.set(p, data);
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
    aux: new Map([...state].filter(([p]) => (!job.files.has(p) || generated(p)) && !/\.(pdf|log|synctex\.gz)$/.test(p))),
    read: [...read],
    part,
  });

  /** What the document asks of BibTeX, from its .aux file and those of its chapters. */
  const question = () => {
    const lines: string[] = [];
    const seen = new Set<string>();
    const visit = (aux: string) => {
      if (seen.has(aux) || !state.has(aux)) return;
      seen.add(aux);
      for (const m of decode(state.get(aux)!).matchAll(/^\\(citation|bibdata|bibstyle|@input)\{(.*)\}\s*$/gm)) {
        if (m[1] === '@input') visit(m[2]);
        else lines.push(m[0]);
      }
    };
    visit(`${name}.aux`);
    return lines.join('\n');
  };
  const own = (rel: string) => job.files.get(near ? `${near}/${rel}` : rel) ?? job.files.get(rel);
  const stampFile = `${name}.bibstamp`;
  /** Runs BibTeX when the document asks something new. Answers whether the list of references changed. */
  const bibliography = async (): Promise<boolean> => {
    const asked = question();
    const databases = [...asked.matchAll(/^\\bibdata\{(.*)\}/gm)].flatMap((m) => m[1].split(',')).map((d) => d.trim().replace(/(\.bib)?$/, '.bib'));
    const bbl = `${name}.bbl`;
    const theirs = own(bbl);
    // Papers from arXiv come with the finished list and without the database behind it.
    const lost = databases.some((d) => !own(d) && !state.has(d) && !engine.has(d));
    if (!databases.length || (lost && theirs)) {
      const before = state.get(bbl);
      for (const f of [bbl, `${name}.blg`, stampFile]) state.delete(f);
      if (theirs) state.set(bbl, theirs);
      return !same(before, state.get(bbl));
    }
    const stamp = `${asked}\n${[...job.files].filter(([p]) => /\.(bib|bst)$/i.test(p)).map(([p, d]) => `${p} ${d.length} ${sum(d)}`)}`;
    if (stamp === text(state.get(stampFile)) && state.has(bbl)) return false;
    await step('bibtex', [name]);
    state.set(stampFile, new TextEncoder().encode(stamp));
    return true;
  };
  // The first page of a first compile should already have its references, if the project came with them.
  if (!state.has(`${name}.bbl`) && own(`${name}.bbl`)) state.set(`${name}.bbl`, own(`${name}.bbl`)!);

  for (let run = 0; run < MAX_RUNS; run++) {
    const before = state;
    for (const ext of ['pdf', 'log', 'synctex.gz', 'bcf']) state.delete(`${name}.${ext}`);
    await step('pdftex', args);
    if (!state.has(`${name}.pdf`) || (part && run === 1)) break;
    // biblatex also asks for another run after Biber, which would never end here.
    let again = /Rerun to get|Rerun LaTeX\./i.test(text(state.get(`${name}.log`)));
    for (const [p, data] of state)
      if (/\.(aux|toc|lof|lot|loa|lol|out|nav|snm|thm)$/.test(p) && (!job.files.has(p) || generated(p)) && !same(before.get(p), data)) again = true;
    // The contents and bookmarks of one chapter are never those of the whole paper, so for a preview only its numbers count.
    if (part) again = numbersMoved(text(state.get(`${name}.log`)));
    if (run === 0 && again) job.onPartial?.(built());
    if (!part) {
      if (await bibliography()) again = true;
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
