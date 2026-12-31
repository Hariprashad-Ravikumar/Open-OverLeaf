/** The PDF and the Markdown with everybody's remarks, read back with pdf.js. */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { markNote } from '../shared/notelist.js';
import type { Note, NotesAnswer } from '../shared/notes.js';
import { client, signedIn, startServer, type Client } from './helpers.js';
import { dragged, wordsOf, type Word } from './paper.js';

/** Without such a font the list names the letters by their numbers. */
const hasChinese = !!spawnSync('fc-list', [':lang=zh-cn', 'family']).stdout?.toString().trim();

let srv: Awaited<ReturnType<typeof startServer>>;
let ada: Client;
let emmy: Client;

before(async () => {
  // Some machines keep poppler in a box of its own, which can't stand inside the sandbox. GitHub's don't.
  srv = await startServer(process.env.CI ? {} : { sandbox: 'off' });
  ada = await signedIn(srv.base, 'ada');
});
after(() => srv.stop());

interface Annotation {
  subtype: string;
  quadPoints: number[] | null;
  rect: number[];
  contentsObj: { str: string };
  titleObj: { str: string };
}
async function look(data: Uint8Array) {
  const keep = process.env.KEEP_PDF;
  if (keep) fs.writeFileSync(path.join(keep, `notes-${Date.now()}.pdf`), data);
  const doc = await getDocument({ data: new Uint8Array(data), verbosity: 0 }).promise;
  const pages: { view: number[]; text: string; notes: Annotation[]; at: (a: Annotation) => string }[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const { items } = (await page.getTextContent()) as { items: { str: string; transform: number[]; width: number; height: number }[] };
    pages.push({
      view: page.view,
      text: items
        .map((i) => i.str)
        .join(' ')
        .replace(/\s+/g, ' '),
      notes: ((await page.getAnnotations()) as Annotation[]).filter((a) => a.subtype !== 'Link'),
      // The letters whose middle a highlight covers, taking the letters of a piece of text as equally wide.
      at: (a) => {
        const q = a.quadPoints!;
        let out = '';
        for (const i of items) {
          const c = [...i.str];
          const [x, y] = [i.transform[4], i.transform[5] + i.height * 0.3];
          let some = '';
          c.forEach((ch, k) => {
            const mid = x + (i.width * (k + 0.5)) / c.length;
            for (let j = 0; j < q.length; j += 8) if (mid > q[j] && mid < q[j + 2] && y < q[j + 1] && y > q[j + 5]) some += ch;
          });
          if (some) out += `${some} `;
        }
        return out.replace(/\s+/g, ' ').trim();
      },
    });
  }
  const marks = await doc.getOutline();
  return { pages, marks };
}

async function project(files: Record<string, string>, compiler = 'pdflatex') {
  const { id } = await ada.call('POST', '/api/projects', { name: 'Paper & co', template: 'blank' });
  const url = (p = '') => `/api/projects/${id}${p}`;
  for (const [f, text] of Object.entries(files)) await ada.call('PUT', url(`/upload?path=${encodeURIComponent(f)}`), Buffer.from(text), true);
  await ada.call('PATCH', url(), { compiler });
  const { token } = await ada.call('POST', url('/share-links'), { role: 'reviewer', guests: true });
  emmy = client(srv.base);
  await emmy.call('POST', `/api/join/${token}/guest`, { name: 'Émilie 陈' });
  const compile = async () => {
    const r = await ada.call('POST', url('/compile'), {});
    assert.equal(r.pdf, true, JSON.stringify(r.entries));
    return wordsOf(path.join(srv.dataDir, 'builds', id, 'served', 'main.pdf'));
  };
  const remark = async (page: Word[], body: string, from: string, to = from, nth = 1) =>
    (await emmy.call<{ note: Note; exact: boolean }>('POST', url('/notes'), { ...dragged(page, from, to, nth), body })).note;
  const pdf = async () => {
    const r = await ada.fetchRaw(url('/notes.pdf'));
    const data = Buffer.from(await r.arrayBuffer());
    assert.equal(r.status, 200, data.toString('utf8', 0, 500));
    assert.match(r.headers.get('content-disposition')!, /notes\.pdf$/);
    return look(data);
  };
  return { id, url, compile, remark, pdf };
}

const long = 'This sentence is said again and again to see whether a long remark stays whole. '.repeat(60).trim();
const main = `\\documentclass{article}
\\usepackage{amsmath}
\\begin{document}
\\section{Introduction}
The energy density of a field is what we measure, and the energy density of the difficult
vacuum is $u = \\frac{1}{2} E^2$ in every office.

\\section{Results on $x^2$}
Nothing here is wrong, but something is missing from this sentence.
\\end{document}
`;

test('remarks and suggestions are highlights on their words, with names and text in any language, and a list follows', async () => {
  const p = await project({ 'main.tex': main });
  assert.equal((await ada.fetchRaw(p.url('/notes.pdf'))).status, 404);
  const page = await p.compile();
  const plain = await p.pdf();
  assert.deepEqual([plain.pages.length, plain.pages[0].notes.length], [1, 0]);
  await p.remark(page, 'Which one? 这里的“能量”是什么意思？\n\nПочему?', 'energy', 'density', 2);
  await p.remark(page, long, 'difficult', 'vacuum');
  await emmy.call('POST', p.url('/notes'), { body: 'A fine paper (with a paren \\ and $).' });
  const q = await emmy.call('GET', p.url('/paragraph?file=main.tex&line=9'));
  await emmy.call('POST', p.url('/paragraph'), { ...q, old: q.text, text: q.text.replace('wrong', 'false').replace(' from this sentence', '') });
  const now = await p.compile();
  const { notes } = await ada.call<NotesAnswer>('GET', p.url('/notes'));
  await ada.call('POST', p.url('/comments'), { threadId: notes[1].id, body: 'The second one.' });
  const { pages, marks } = await p.pdf();
  const [first, ...list] = pages;
  assert.deepEqual(first.view, plain.pages[0].view);
  const says = (part: string) => first.notes.find((a) => a.contentsObj.str.includes(part))!;
  assert.equal(first.notes.length, 5);
  assert.ok(
    first.notes.every((a) => a.titleObj.str === 'Émilie 陈'),
    first.notes[0].titleObj.str,
  );
  const one = says('Which one?');
  assert.match(one.contentsObj.str, /^Which one\? 这里的“能量”是什么意思？\s+Почему\?\s+ADA, \d+ \w+ \d{4}:\s+The second one\.$/);
  assert.equal(one.subtype, 'Highlight');
  assert.equal(first.at(one), 'energy density');
  assert.ok(one.rect[0] > 380, 'the second one of the line, not the first');
  assert.equal(says('This sentence is said').contentsObj.str, long);
  assert.equal(first.at(says('This sentence is said')).replace(/ |-/g, ''), 'difficultvacuum');
  assert.match(says('With: false').contentsObj.str, /^Replace: wrong\s+With: false$/);
  assert.equal(first.at(says('With: false')), 'false');
  assert.match(says('Take out').contentsObj.str, /^Take out: from this sentence$/);
  // Nothing that stays is colored: the mark is a stroke between two words, in the middle of their space.
  const cut = says('Take out');
  assert.equal(first.at(cut), '');
  const [left, right] = ['missing', '.'].map((w) => now.find((x) => x.text.includes(w) && x.page === 1 && x.y > 200)!);
  assert.ok(cut.rect[2] - cut.rect[0] < 4 && cut.rect[0] > left.x && left && right, `${cut.rect}`);
  assert.equal(says('A fine paper').subtype, 'Text');
  assert.equal(says('A fine paper').contentsObj.str, 'A fine paper (with a paren \\ and $).');
  // The list holds everything, also what pdfTeX has no letters for.
  const text = list.map((l) => l.text).join(' ');
  for (const s of [
    'Notes on Paper & co',
    'The number in the margin is the number in this list.',
    '1 Émilie',
    '5 Émilie',
    'The whole paper',
    'Page 1',
    '2 Results on x^2',
    'The second one.',
    ...(hasChinese ? ['这里的'] : []),
    'Почему',
    'Take out: from this sentence',
    'stays whole.',
  ])
    assert.ok(text.includes(s), `${s} in ${text.slice(0, 1500)}`);
  assert.deepEqual(
    marks.map((m: any) => m.title),
    ['1 Introduction', '2 Results on x^2'],
  );
});

test('the same as Markdown, by file and section', async () => {
  const p = await project({
    'main.tex': main.replace('\\end{document}', '\\input{ch/b}\n\\end{document}'),
    'ch/b.tex': '\\section{Last *one*}\nThe end of it.\n',
  });
  const page = await p.compile();
  await emmy.call('POST', p.url('/notes'), { body: '# Fine\n\n- a paper' });
  await p.remark(page, 'Which <b>one</b>?', 'energy', 'density', 2);
  await p.remark(page, 'Of what?', 'end', 'it.');
  const q = await emmy.call('GET', p.url('/paragraph?file=main.tex&line=9'));
  await emmy.call('POST', p.url('/paragraph'), { ...q, old: q.text, text: q.text.replace('wrong', 'false') });
  const text = String(await ada.call('GET', p.url('/notes.md'))).replace(/\d+ \w+ 20\d\d/g, 'TODAY');
  assert.equal(
    text,
    `# Notes on Paper & co

3 comments and 1 suggestion

## The whole paper

**Émilie 陈 (guest)**, TODAY

\\# Fine

\\- a paper

## main.tex

### 1 Introduction

**Émilie 陈 (guest)**, TODAY, page 1, line 5

> energy density

Which &lt;b>one&lt;/b>?

### 2 Results on $x^2$

**Émilie 陈 (guest)**, TODAY, page 1, line 9

Replace

\`\`\`latex
wrong
\`\`\`

with

\`\`\`latex
false
\`\`\`

## ch/b.tex

### 3 Last \\*one\\*

**Émilie 陈 (guest)**, TODAY, page 1, line 2

> end of it.

Of what?
`,
  );
});

for (const compiler of ['xelatex', 'lualatex'])
  test(
    `${compiler}: turned pages, pages of another size and a remark over two pages`,
    { skip: compiler === 'lualatex' && process.platform !== 'linux' && 'there is no sandbox here' },
    async () => {
      const words = Array.from({ length: 700 }, (_, i) => `word${i}`).join(' ');
      const p = await project(
        {
          'main.tex': `\\documentclass{article}
\\usepackage[a5paper,margin=15mm]{geometry}
\\usepackage{pdflscape}
\\begin{document}
Before it. ${words}

\\begin{landscape}
A table that is wide lies on its side.
\\end{landscape}
After it.
\\end{document}
`,
        },
        compiler,
      );
      const page = await p.compile();
      await p.remark(page, 'Sideways', 'wide');
      const last = page.filter((w) => w.page === 1 && w.text.startsWith('word')).at(-1)!.text;
      const next = `word${Number(last.slice(4)) + 1}`;
      const over = await p.remark(page, 'Two pages', last, next);
      assert.deepEqual([...new Set(over.boxes.map((b) => b.page))], [1, 2]);
      const { pages } = await p.pdf();
      assert.deepEqual(pages[0].view.map(Math.round), [0, 0, 420, 595]);
      const side = pages.find((x) => x.text.includes('on its side'))!;
      assert.deepEqual(side.view.map(Math.round), [0, 0, 595, 420]);
      assert.deepEqual(
        side.notes.map((a) => [a.contentsObj.str, side.at(a).replace(/^w?i/, 'wi')]),
        [['Sideways', 'wide']],
      );
      assert.deepEqual([pages[0].at(pages[0].notes[0]), pages[0].notes[0].contentsObj.str], [last, 'Two pages']);
      assert.deepEqual([pages[1].at(pages[1].notes[0]), pages[1].notes[0].contentsObj.str], [next, 'Goes on from the page before.']);
    },
  );

test('each mark has its number beside it in the margin, in two columns too', async () => {
  const words = Array.from({ length: 900 }, (_, i) => `word${i}`).join(' ');
  const p = await project({ 'main.tex': `\\documentclass[twocolumn]{article}\n\\begin{document}\n${words}\n\\end{document}\n` });
  const page = await p.compile();
  const spot = (w: string) => page.find((x) => x.text === w)!;
  const far = page.filter((w) => w.page === 1 && w.x > 400)[40].text;
  for (const w of ['word20', 'word21', 'word100', far]) await p.remark(page, `About ${w}`, w);
  const r = await ada.fetchRaw(p.url('/notes.pdf'));
  const file = path.join(srv.dataDir, 'numbers.pdf');
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  const on = wordsOf(file).filter((w) => w.page === 1);
  const near = (text: string, w: string) => on.find((x) => x.text === text && Math.abs(x.y - spot(w).y) < 6);
  assert.ok(near('2', 'word20'), 'two on one line share a place');
  assert.ok(near('1,', 'word20')!.x < Math.min(...page.map((w) => w.x)), 'left of the text');
  assert.ok(near('3', 'word100')!.x < spot('word100').x);
  assert.ok(near('4', far)!.x > spot(far).x, 'right of the second column');
  const list = wordsOf(file).filter((w) => w.page > 1);
  assert.ok(['1', '2', '3', '4'].every((n) => list.some((w) => w.text === n)));
});

test('the list says the number that is printed on a page, a chapter prints alone, and a figure gets a dot', async () => {
  const p = await project({
    'main.tex': `\\documentclass{report}
\\usepackage{tikz}
\\begin{document}
\\maketitle
\\begin{titlepage}A cover\\end{titlepage}
\\chapter{One}
Early words stand here.
\\begin{figure}[h]\\centering
\\begin{tikzpicture}\\draw (0,0) -- (5,4);\\end{tikzpicture}
\\caption{The velocity of it.}
\\end{figure}
\\chapter{Two}
The equation of cooling is
\\[ \\frac{dT}{dt} = -k (T - T_0) \\]
and nothing else.
\\end{document}
`,
  });
  const page = await p.compile();
  const last = Math.max(...page.map((w) => w.page));
  const caption = page.find((w) => w.text === 'velocity')!;
  const { note } = await emmy.call('POST', p.url('/notes'), { page: caption.page, x: 300, y: caption.y - 60, body: 'The axis has no label.' });
  assert.deepEqual([note.spot.page, Math.abs(note.spot.x - 300) < 1, Math.abs(note.spot.y - caption.y + 60) < 1], [caption.page, true, true]);
  assert.equal((await p.remark(page, 'Which T?', 'dT')).words, 'dT');
  const printed = page.filter((w) => w.page === last).at(-1)!.text;
  assert.ok(Number(printed) < last, 'the cover has no number');
  const look2 = async (q: string) => look(Buffer.from(await (await ada.fetchRaw(p.url(`/notes.pdf${q}`))).arrayBuffer()));
  const all = await look2('');
  const list = all.pages
    .slice(last)
    .map((x) => x.text)
    .join(' ');
  assert.match(list, new RegExp(`Page ${printed}, sheet ${last} of ${last}`));
  assert.ok(!/guest/.test(list), list);
  const dot = all.pages[caption.page - 1].notes[0];
  assert.ok(Math.abs((dot.rect[0] + dot.rect[2]) / 2 - 300) < 1 && dot.rect[2] - dot.rect[0] < 12, `${dot.rect}`);
  assert.deepEqual(
    [last, (await ada.call<any[]>('GET', p.url('/outline'))).map((o) => [o.title, o.page, o.folio])],
    [
      last,
      [
        ['One', 3, '1'],
        ['The velocity of it.', 3, '1'],
        ['Two', 4, '2'],
      ],
    ],
  );
  const on = all.pages[last - 1];
  assert.equal(on.at(on.notes[0]), 'dT');
  const one = await look2(`?pages=${last}-${last}&inline=1`);
  assert.equal(one.pages.length, 2, 'the chapter and its list');
  assert.match(one.pages[1].text, /Which T\?/);
  assert.ok(!/axis/.test(one.pages[1].text));
  assert.deepEqual(
    one.marks.map((m: any) => m.title),
    ['2 Two'],
  );
  assert.equal((await look2('?pages=1-1')).pages.length, 1, 'pages without notes have no list');
});

test('nobody without a role gets either', async () => {
  const p = await project({ 'main.tex': main });
  for (const f of ['/notes.pdf', '/notes.md']) assert.equal((await client(srv.base).fetchRaw(p.url(f))).status, 401);
  await ada.call('POST', '/api/admin/users', { username: 'bob', name: 'Bob', password: 'correct horse' });
  const bob = await signedIn(srv.base, 'bob', false);
  for (const f of [
    '/notes',
    '/notes.pdf',
    '/notes.md',
    '/paragraph?file=main.tex&line=5',
    '/finished',
    '/outline',
    '/pages',
    '/place?file=main.tex&quote=energy',
    '/since?at=1',
  ])
    assert.equal((await bob.fetchRaw(p.url(f))).status, 404, f);
});

test('where nothing can read the words of a page, a note marks its whole lines and not the words beside it', () => {
  const note = { kind: 'comment', words: 'statistical error', boxes: [] } as unknown as Note;
  const line = { page: 1, h: 100, v: 200, width: 300, height: 10 };
  const { quads } = markNote(note, [], [line], [{ ...line, h: 180, width: 60 }]);
  assert.deepEqual(quads, [{ page: 1, x0: 100, y0: 190, x1: 400, y1: 200 }]);
});
