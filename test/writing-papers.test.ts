/** What the writing checker must not say about a real paper, and what it still has to find. The sentences are from papers that people published. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Desk, type FromWorker, type PaperMark } from '../client/src/editor/prose/lint.js';
import { linter, readPaper } from './harper.js';

const doc = (body: string, before = '') => `\\documentclass{article}\n${before}\n\\begin{document}\n${body}\n\\end{document}\n`;
const read = async (body: string, options = {}, before = ''): Promise<PaperMark[]> => {
  const { marks, said } = await readPaper({ 'main.tex': doc(body, before) }, { language: 'en-US', ...options });
  assert.deepEqual(
    said.filter((m) => m.type === 'failed'),
    [],
  );
  return marks['main.tex'] ?? [];
};
const brief = (marks: PaperMark[]) => marks.map((m) => `${m.said} > ${m.fixes[0] ?? '?'}`);
const quiet = async (lines: string[], options = {}) => {
  for (const line of lines) assert.deepEqual(brief(await read(line, options)), [], line);
};

test('no rude word is ever offered, and no harmless one is called offensive', async () => {
  const [asses] = await read('A similar test in mice could asses the importance of it.');
  assert.equal(asses.area, 'spelling');
  assert.deepEqual(asses.fixes, ['could assess']);
  await quiet(['Great tits (Parus major) breed here.', 'Wild asses graze in the Gobi.', 'A tit-for-tat strategy wins.']);
  // Slips that are one letter away from a word that nobody wants to see.
  const rude =
    'the slitless spectrum, breats, brests, bots, buts, asssess, assses, titts, tites, shiit, shits, cockk, dik, pennis, analy, annal, cun, sexs, rapped, horney, craped, pubic, pubicly';
  for (const m of await read(`We see ${rude} here. The ${rude.split(', ').join(' and the ')} are here.`))
    for (const fix of m.fixes)
      assert.doesNotMatch(
        fix,
        /\b(?:tits?|titties|boobs?|breasts?|butts?|ass|asses|arse|shit\w*|cocks?|dicks?|penis|anal|anus|cunts?|sex\w*|rape\w*|horny|crap\w*)\b|\*/i,
        m.said,
      );
});

test('both spellings of a word that has two are left alone', async () => {
  for (const language of ['en-US', 'en-GB', null])
    for (const word of ['Acknowledgments', 'Acknowledgements']) await quiet([`\\section*{${word}} We thank them.`], { language });
});

test('nothing is said about numbers that the paper does not have', async () => {
  await quiet([
    'We use 10,000 samples and ZIP 90210 and serial 1234567.',
    'He lives in Boston, MA 02131, and we use 10,000 samples and 20,000 more samples.',
    'It lies at positions 36806, 139565 and 1987131 of the genome, and 10,000 reads cover it.',
    'Grant 9550013 paid for 12,000 samples.',
  ]);
  const [m] = await read('We take 10,000 samples, 30,000 samples and 20000 samples.');
  assert.equal(m.message, 'Elsewhere the paper writes large numbers with a comma, as in “10,000”.');
  const [n] = await read('We take 10000 samples, 30000 samples and 20,000 samples.');
  assert.equal(n.message, 'Elsewhere the paper writes large numbers without a comma, as in “10000”.');
});

test('whatever a message quotes as written elsewhere stands in the paper', async () => {
  const body = String.raw`We use a data set and a dataset, and one more data set. We see it in Fig.~\ref{a}, in Fig.~\ref{b} and in Figure~\ref{c}.
We move towards it, towards that and toward this. The data are new, the data are small and the data is here. A low-cost sensor and a low cost sensor.
The non-linear and non-linear and the nonlinear one. We take 10,000 samples and 20000 samples and 30,000 samples. It is a bayesian model, a Bayesian fit and one more Bayesian fit.`;
  const quoted = (await read(body)).filter((m) => /^Elsewhere/.test(m.message));
  assert.ok(quoted.length >= 6, `${quoted.length}`);
  const text = body.replace(/\\ref\{.\}/g, '1');
  for (const m of quoted) for (const [, words] of m.message.matchAll(/“([^”]+)”/g)) assert.ok(text.includes(words), m.message);
});

test('right sentences of real papers stay as they are', async () => {
  await quiet([
    'It is also quite difficult to do.',
    'For this there needs to be a path between them.',
    'We repeat it for every one of our data sets.',
    'Studying too short a timescale hides it.',
    'The agent goes there in training.',
    'We add it to the re-ranking framework.',
    'We ask when will learned models be optimizers.',
    'It is hard, though not impossible, to see.',
    'This is not unreasonable for hundreds of cells.',
    'It is only bright in relation to others.',
    'We were able to achieve 19.8 with it.',
    'Whether future systems might is unknown.',
    'The WHO estimates national rates.',
    'Zone I corresponds to the innermost radii.',
    'We propose a DF-SLAM system.',
    'There is a danger that it may spread.',
    'It is said to be a split and its left child is small.',
    'We thank C. He and He He for their help.',
    'Among these is a gene that matters.',
    'We tune various image, speech and video models.',
    'Evolutionary feedbacks are strong.',
    'The feedback effect that this has is small.',
    'We place a Gaussian prior to the left of it.',
    'Whether or not it holds, we go on.',
    'We hosted Salmonella spp. in both groups.',
    'We use a formula to compute it, and the code uses fat, rat and mat as names.',
  ]);
});

test('what is wrong in them is still found', async () => {
  const wrong: Record<string, string> = {
    'We went to the the store.': 'the the > the',
    'The code was wrote in C.': 'wrote > written',
    'We used less readings than before.': 'less > fewer',
    'One node lost it’s calibration.': 'it’s > its',
    'The heat effects the reading.': 'effects > affects',
    'It is less then ten.': 'then > than',
    'The principle is inspired from nature.': 'inspired from > inspired by',
    'It is explained bellow.': 'explained bellow > explained below',
    'It can used to study them.': 'can > can be',
    'It is a hyperplane and an hyperplane.': 'an > a',
    'It allows us too see it.': 'too > to',
    'The definately new model is here.': 'definately > definitely',
  };
  for (const [line, mark] of Object.entries(wrong)) assert.deepEqual(brief(await read(line)), [mark], line);
});

test('a reference is told from a formula', async () => {
  await quiet([String.raw`See Eq.~\ref{a}, Eq.~\ref{b} and Eq.~\ref{c}. We solve the equation $x+y=1$, and the equation $H = 2$ defines it.`]);
  const s = String.raw`See Fig.~\ref{a}, Fig.~\ref{b} and Figure~\ref{c}.`;
  assert.deepEqual(brief(await read(s)), ['Figure > Fig.']);
  assert.deepEqual(
    brief(await read(String.raw`We see it in Figure~\ref{a} and in Figure~\ref{b}. Fig.~\ref{c} has more.`)),
    ['Fig. > Figure'],
    'short at the start',
  );
});

test('tables and code of any package are left out', async () => {
  const envs =
    `tabular tabular* tabularx xltabular supertabular NiceTabular pNiceArray longtabu longtblr tabbing deluxetable sageblock pythoncode pycode tcblisting
    circuitikz pspicture tikzpicture groupplot semilogyaxis lstlisting minted spverbatim Highlighting Sinput mytable mycode`.split(/\s+/);
  const before = '\\newenvironment{mytable}{\\begin{tabular}{l}}{\\end{tabular}}\n\\newtcblisting{mycode}{}';
  for (const e of envs) {
    const found = await read(`We definately start.\n\\begin{${e}}{l}\nrecieve the the odd\n\\end{${e}}\nIt occured here.`, {}, before);
    assert.deepEqual(brief(found), ['definately > definitely', 'occured > occurred'], e);
  }
  const nested = '\\begin{tabular}{l} \\begin{tabular}{l} recieve \\end{tabular} recieve the the \\end{tabular} It occured.';
  assert.deepEqual(brief(await read(nested)), ['occured > occurred'], 'a table in a table');
  await quiet([
    ...[
      '\\special{psfile=recieve.ps hoffset=3}', '\\epsfig{file=recieve,width=3cm}', '\\psfig{figure=recieve}', '\\epsfbox{recieve}', '\\verbatiminput{recieve}', '\\inputminted{python}{recieve}',
      '\\fontfamily{recieve}', '\\colorlet{recieve}{definately}', '\\rowcolor{recieve}', '\\pdfbookmark[1]{recieve}{definately}', '\\externaldocument{recieve}', '\\newthing{a = recieve, b = 3}',
    ].map((c) => `We start here ${c} and go on.`), // prettier-ignore
  ]);
  assert.deepEqual(
    brief(await read('We \\newthing{recieve} it, and \\emph{occured}.')),
    ['recieve > receive', 'occured > occurred'],
    'an argument that is text is read',
  );
});

test('a tab stop is no accent', async () => {
  const body = '\\begin{tabbing}\nTo \\= induce a split \\\\\n\\> recieve\n\\end{tabbing}\nIt occured.';
  assert.deepEqual(brief(await read(body)), ['occured > occurred']);
});

test('a word of thousands of letters stops nothing', async () => {
  for (const long of ['ACGTTGCA'.repeat(800), 'ab'.repeat(2500), 'A'.repeat(20_000), 'a-b-'.repeat(3000), '9'.repeat(9000)])
    assert.deepEqual(brief(await read(`The gene is ${long} in full. It occured.\n\nIt was definately here.`)), [
      'occured > occurred',
      'definately > definitely',
    ]);
});

test('text that Harper stops at is passed over, and the rest is read', async () => {
  const said: FromWorker[] = [];
  let end = () => {};
  const over = new Promise<void>((done) => (end = done));
  let loads = 0;
  const desk = new Desk(
    async () => {
      const real = await linter();
      loads++;
      return new Proxy(real, {
        get: (l, key) => {
          if (key === 'organizedLints')
            return (text: string, o: any) => {
              if (/stumble/.test(text)) throw new WebAssembly.RuntimeError('unreachable');
              return l.organizedLints(text, o);
            };
          const v = (l as any)[key];
          return typeof v === 'function' ? v.bind(l) : v;
        },
      });
    },
    (m) => {
      said.push(m);
      if (m.type === 'failed' || (m.type === 'progress' && m.done === 1)) end();
    },
    async () => {},
  );
  desk.hear({ type: 'options', options: { language: 'en-US', passive: false, long: true } });
  desk.hear({ type: 'files', files: [['main.tex', 'We stumble here.\n\nIt occured.']], names: [] });
  desk.hear({ type: 'start', url: '' });
  await over;
  assert.ok(!said.some((m) => m.type === 'failed'));
  assert.equal(loads, 2);
  const last = said.filter((m) => m.type === 'marks').at(-1)!;
  assert.deepEqual(brief(last.marks), ['occured > occurred']);
});

test('when the checker has to stop it says so in words that help', async (t) => {
  t.mock.method(console, 'error', () => {});
  const said: FromWorker[] = [];
  let end = () => {};
  const over = new Promise<void>((done) => (end = done));
  const desk = new Desk(
    async () => {
      const real = await linter();
      return new Proxy(real, {
        get: (l, k) =>
          k === 'organizedLints' ? () => Promise.reject(new Error('unreachable')) : typeof (l as any)[k] === 'function' ? (l as any)[k].bind(l) : (l as any)[k],
      });
    },
    (m) => (said.push(m), m.type === 'failed' && end()),
    async () => {},
  );
  desk.hear({ type: 'options', options: { language: 'en-US', passive: false, long: true } });
  desk.hear({ type: 'files', files: [['main.tex', Array.from({ length: 40 }, (_, i) => `Line number ${i} is here.`).join('\n\n')]], names: [] });
  desk.hear({ type: 'start', url: '' });
  await over;
  const m = said.find((x) => x.type === 'failed') as { message: string };
  assert.match(m.message, /^The writing checker stopped while it was reading\. Your text is as it was\./);
});

test('words of the life sciences and names are no slips', async () => {
  await quiet([
    'A microfluidic chip and neurovascular coupling shape speciation in mutualistic, methanogenic and commensal clades.',
    'The unidentifiability of the Gini index was shown by Salzberg.',
    'Phylogenomic data show homoplasies in monophyletic lineages with an operon, a regulon and frameshifts.',
    'We gave isoniazid, rifampicin and moxifloxacin, and saw acetyltransferase and histidinol.',
    'The Kullback-Leibler divergence and the Wasserstein distance are entropic functionals with a minimizer.',
    'Crickets (Teleogryllus oceanicus) and T. commodus sing, and so does Melospiza melodia.',
    'The lengthscale and the timestep are set by the soundspeed of a magnetohydrodynamic jet.',
    'We oversegmented the volume, and agglomerative clustering is decorrelated.',
    'Females covary in it, and the trait covaries with age.',
  ]);
});
test('a word with a hyphen is judged as a whole', () =>
  quiet([
    'We use mis-classified data, a socio-technical view, an electro-optic cell and an acousto-optic one.',
    'A spatio-temporal field and vis-à-vis talks.',
  ]));
test('a term that stands there again and again is left alone, and a slip in a word of the paper is not', async () => {
  await quiet(['The snerble is new. We take a snerble. Each snerble is small.']);
  const found = brief(await read('The calibraton is new. We take a calibraton and a calibraton, and then the calibration is done.'));
  assert.deepEqual(found, Array(3).fill('calibraton > calibration'));
  for (const [slip, word] of [
    ['recieved', 'received'],
    ['occured', 'occurred'],
    ['seperate', 'separate'],
    ['definately', 'definitely'],
  ])
    assert.deepEqual(brief(await read(`It is ${slip} now. It was ${slip} then. Both are ${slip} here.`)), Array(3).fill(`${slip} > ${word}`));
});

test('names and addresses on a title page without \\author are no sentences', async () => {
  await quiet([
    `\\title{A study}

Tim C.D. Lucas, Elizabeth A. Moorcroft and Robin Freeman

1 CoMPLEX, University College London, Physics Building, Gower Street, London, WC1E 6BT, UK. 2 Department of Statistical Science, University College London, Gower Street, London, WC1E 6BT, UK. 3 Institute of Zoology, Zoological Society of London, Regents Park, London, NW1 4RY, UK. 4 Centre for Mathematics, University College London, Gower Street, London, WC1E 6BT, UK

We measure it. The text goes on here.`,
    '\\section*{Author contributions} EMW and BIC did it. EMW wrote it with BIC.',
  ]);
});
test('an abbreviation with a long explanation is explained, and a product number is none', async () => {
  await quiet([
    'We use NDCG (the normalized discounted cumulative gain, a measure of the quality of a ranking that people use for search engines and for systems that recommend things to buy) and NDCG.',
    'It has a controller (LDC205C, Thorlabs), and a second controller (LDC205C, Thorlabs).',
    'Sorting Intolerant From Tolerant, or SIFT, is old. We use SIFT.',
    'The STATIC group and the STATIC group are small.',
  ]);
  const [m] = await read('We use PIV here. Then PIV again.');
  assert.match(m.message, /^No explanation of “PIV” was found\./);
});
test('a hyphen before a noun is used in one way', async () => {
  assert.deepEqual(brief(await read('We build low-cost sensors. The low cost nodes work, and they come at a low cost.')), ['low cost > low-cost']);
});

test('an abbreviation is explained by the words behind it, in front of it, or beside a source', async () => {
  await quiet([
    'WAMP, the Web Application Messaging Protocol, bears a resemblance. We use WAMP here.',
    '\\title{SAMP, the Simple Application Messaging Protocol: Interoperability} We take SAMP, and SAMP again.',
    'The Web Application Messaging Protocol, WAMP, bears a resemblance. We use WAMP here.',
    'WAMP is the Web Application Messaging Protocol. We use WAMP here.',
    'It becomes the \\emph{partial credit model} \\citep[PCM;][]{a}. The PCM is good.',
    'We call it differential item\nfunctioning \\citep[DIF;][see p.~3]{b, c}. Items with DIF are rare.',
    'It is the partial credit model \\parencite[hereafter PCM;][]{a}. The PCM is good.',
  ]);
  for (const line of [
    'We use WAMP, the old way, and it works. Then WAMP again.',
    'We use WAMP, which people like, and WAMP again.',
    'We use WAMP, and WAMP of another kind.',
    'It is not for the WAMP, but with web apps more people come, and WAMP goes on.',
    'This was found before \\citep[WAMP;][]{a}. The WAMP is good.',
    'It is the old way \\citep[see WAMP][]{a}. The WAMP is good.',
  ])
    assert.deepEqual(
      (await read(line)).map((m) => m.rule),
      ['Unexplained'],
      line,
    );
});
test('units, genes and the initials of an author need no explanation', async () => {
  await quiet([
    'It takes 32 GB of memory and 3 TB on a disk, at 5 AU. We need 512 MB, 64 GB, 14 TB and 2 AU more.',
    'Mutations in EZH2, FOXO1, CREBBP, and CARD11 matter. Both EZH2 and CREBBP and FOXO1 and CARD11 are known.',
    'It ends here.\n\n\\acknowledgments\nMGS acknowledges a grant. MGS and CPD thank the referee, and so does CPD.',
    'We are done. MGS and CPD acknowledge a grant, and MGS and CPD thank the referee.',
    '\\acknowledgements{MGS acknowledges a grant. MGS thanks the referee.}',
  ]);
  const after = await read('\\acknowledgments MGS thanks them.\n\n\\section{More} We use PIV here. Then PIV again.');
  assert.deepEqual(brief(after), ['PIV > ?'], 'a section ends it');
});

test('text in the letters of a typewriter is code, however it is set', async () => {
  await quiet([
    'We take {\\tt samp.mtype} and {\\tt table.load.votable} here.',
    'We take {\\ttfamily samp.mtype} and {\\small\\ttfamily table.load.votable} here.',
    '\\newcommand{\\codefont}{\\small\\ttfamily}We take {\\codefont samp.mtype} here.',
    '\\newcommand{\\mt}[1]{{\\tt #1}}We take \\mt{samp.mtype} here.',
    'We start.\n\n\\begin{center}\\tt recieve \\{ definately\\end{center}\n\nIt ends.',
  ]);
  const found = await read('We take {\\tt recieve \\rm and definately} so. It occured in {\\tt x}, and seperate.');
  assert.deepEqual(brief(found), ['definately > definitely', 'occured > occurred', 'seperate > separate']);
  assert.deepEqual(brief(await read('A \\tt that nobody closes takes nothing with it. It occured.')), ['occured > occurred']);
  assert.deepEqual(brief(await read('We see {\\tt a} definately.')), ['definately > definitely'], 'the text around it is read on');
});

test('the name of a package may start a sentence in small letters', async () => {
  await quiet([
    'It is fine. \\pkg{brms} supports several priors.',
    'It is fine. \\textsf{brms} supports several priors.',
    'It is fine. {\\it brms} supports several priors.',
    'It is fine. \\textit{lavaan}’s models are old.',
    'We take lavaan for it. It is fine. lavaan has several models.',
  ]);
  for (const line of [
    'It is fine. the model has several.',
    'It is fine. \\emph{the model} has several.',
    'We see the model. It is fine. eigenvalues are small, and eigenvalues matter.',
  ])
    assert.equal((await read(line)).find((m) => m.rule === 'Capital')?.fixes.length, 1, line);
});

test('no fix is a slip of its own', async () => {
  const more = 'We maximize it, we minimize it and we normalize it.';
  const [m, ...rest] = await read(`${more} We emphazise it.`, { language: null });
  assert.deepEqual(rest, []);
  assert.equal(m.said, 'emphazise');
  assert.equal(m.fixes[0], 'emphasize');
  assert.deepEqual(brief(await read(`${more} We emphasise it.`, { language: null })), ['emphasise > emphasize']);
  assert.deepEqual(brief(await read('We make a partioning of it.')), ['partioning > partitioning']);
  for (const slip of ['pubilc', 'publc']) {
    const [x] = await read(`It is a ${slip} place.`);
    assert.deepEqual([x.fixes[0], x.fixes.some((f) => /^pubic/i.test(f))], ['public', false]);
  }
});
