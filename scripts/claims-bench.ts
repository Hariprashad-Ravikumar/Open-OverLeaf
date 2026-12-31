// Changes one number at a time in the abstracts of published papers and counts how often Claims shows it.
// The papers are those of the AI Research Auditor, already read into sentences and table rows, so this says
// nothing about reading LaTeX, and none of their tables counts as a simple one, because nothing says how its heads stood.
// They were used while Claims was built.
//   git clone https://github.com/Hariprashad-Ravikumar/AI-Research-Auditor
//   npx tsx scripts/claims-bench.ts AI-Research-Auditor/data/corpus
import fs from 'node:fs';
import path from 'node:path';
import { checkOwn } from '../shared/claims/own.js';
import { sentenceSpans, type Claim } from '../shared/claims/sentences.js';

const folder = process.argv[2];

function claimsIn(file: string): Claim[] {
  const out: Claim[] = [];
  JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8')).passages.forEach((p: any, part: number) => {
    const text: string = p.segs.map((s: string[]) => s.at(-1)).join('');
    const title: string = p.section_title ?? '';
    const add = (from: number, to: number, claim: Partial<Claim>) =>
      out.push({ file: p.id, from, to, text: text.slice(from, to), lead: 0, cites: [], where: 'text', part, ...claim });
    const rows: [number, number][] = (p.row_spans ?? []).filter(([a, b]: number[]) => b > a);
    if (p.kind === 'table' && rows.length) {
      const caption = text.slice(0, rows[0][0]);
      for (const [a, b] of rows) add(a, b, { text: caption + text.slice(a, b), lead: caption.length, where: 'table' });
      return;
    }
    const ends = /conclu|summary|summari|discussion|outlook/i.test(title) && !/result|analys|method|data/i.test(title);
    const where = p.kind === 'abstract' ? 'abstract' : ends ? 'conclusion' : p.kind === 'text' ? 'text' : 'caption';
    const open = where === 'conclusion' && !/conclu|summar|outlook/i.test(title);
    for (const [a, b] of sentenceSpans(text.replace(/[{}$\\]/g, ' '), 0, text.length))
      add(a, b, { where, cites: /\[\d|et al/.test(text.slice(a, b)) ? ['x'] : [], ...(open && { open }) });
  });
  return out;
}

type Change = (n: string) => string | null;
const at = (n: string, re: RegExp, by: (...m: string[]) => string): string | null => (re.test(n) ? n.replace(re, by) : null);
const other = (d: string, by: number, of = 10) => String((Number(d) + by) % of);
const WRONG: Record<string, Change> = {
  'another error': (n) =>
    at(n, /\((\d)(\d)\)/, (_, a, b) => (a === b ? `(${(Number(a) % 9) + 1}${b})` : `(${b}${a})`)) ?? at(n, /\((\d)\)/, (_, a) => `(${(Number(a) % 9) + 1})`),
  'the other sign': (n) => (/^[-−]/.test(n) ? n.slice(1) : `-${n}`),
  'two digits swapped': (n) => at(n, /\.(\d*?)(\d)(\d)(?=\(|\D|$)/, (_, a, b, c) => `.${a}${c}${b}`),
  'another digit': (n) => at(n, /\.(\d)/, (_, a) => `.${other(a, 3)}`),
  'the point moved': (n) => at(n, /(\d)\.(\d)(?=\d)/, (_, a, b) => `${a}${b}.`),
  'another unit': (n) => at(n, /MeV/, () => 'GeV') ?? at(n, /GeV/, () => 'MeV') ?? at(n, /fm\^2/, () => 'fm') ?? at(n, /fm/, () => 'fm^2'),
};
const HARMLESS: Record<string, Change> = {
  'one digit less': (n) => {
    const m = /^([-−]?\d+\.\d+)(\d)\((\d)(\d)\)( .*)?$/.exec(n);
    if (!m) return null;
    const digits = m[1].split('.')[1].length;
    return `${Number((m[1] + m[2]).replace('−', '-')).toFixed(digits)}(${Math.max(1, Math.round(Number(m[3] + m[4]) / 10))})${m[5] ?? ''}`;
  },
  'without its error': (n) => at(n, /\([^A-Z]*\)(_\w+)?/, () => ''),
  'with ±': (n) => at(n, /^([-−]?\d+)\.(\d+)\((\d+)\)( .*)?$/, (_, a, b, e, u) => `(${a}.${b} ± 0.${e.padStart(b.length, '0')})${u ?? ''}`),
  'in GeV': (n) => at(n, /^(\d+)\((\d+)\) MeV$/, (_, a, e) => `${(Number(a) / 1000).toFixed(3)}(${e}) GeV`),
};

const unchanged = { fine: 0, look: 0, differs: 0 };
const table: Record<string, { all: number; differs: number; look: number; listed: number; missed: number }> = {};
for (const file of fs.readdirSync(folder).filter((f) => f.endsWith('.json'))) {
  const claims = claimsIn(file);
  const before = checkOwn(claims).filter((x) => x.claim.where === 'abstract');
  for (const f of before) unchanged[f.level]++;
  for (const f of before) {
    const start = Number(f.id.split(':').at(-1));
    const i = claims.indexOf(f.claim);
    const kind = /\(\d|±|\^\{?\+/.test(f.number) ? 'with an error' : 'with a unit';
    for (const [wrong, list] of [[true, WRONG] as const, [false, HARMLESS] as const])
      for (const [name, change] of Object.entries(list)) {
        const now = change(f.number);
        if (!now || now === f.number || /^[-−]?(0\d|\d+\.(\D|$))/.test(now)) continue;
        const { text } = f.claim;
        const claim = { ...f.claim, text: text.slice(0, start) + now + text.slice(start + f.number.length) };
        const found = checkOwn(claims.with(i, claim)).find((x) => x.claim === claim && Math.abs(Number(x.id.split(':').at(-1)) - start) <= 2);
        const row = (table[`${wrong ? 'mistake' : 'harmless'}, ${kind}: ${name}`] ??= { all: 0, differs: 0, look: 0, listed: 0, missed: 0 });
        row.all++;
        // It was on the list before anything was changed.
        const listed = f.level !== 'fine';
        if (listed) row.listed++;
        if (found?.level === 'differs' || found?.level === 'look') row[found.level]++;
        else if (!listed) row.missed++;
      }
  }
}
console.log('numbers in the abstracts as they were published:', unchanged);
console.table(table);
const sum = (start: string) => {
  const rows = Object.entries(table).filter(([k]) => k.startsWith(start));
  const of = (k: 'all' | 'differs' | 'look' | 'listed' | 'missed') => rows.reduce((n, [, r]) => n + r[k], 0);
  return `${start}: ${of('differs') + of('look')} of ${of('all')} shown, ${of('differs')} of them as a difference. ${of('listed')} were on the list before the change, and of the others ${of('missed')} were not shown`;
};
for (const start of ['mistake, with an error', 'mistake, with a unit', 'harmless']) console.log(sum(start));
