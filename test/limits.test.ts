/** Page and word limits, fonts and pictures: what the check before submitting reads out of a finished PDF. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abstractWords, checkLimits, layoutFindings, parseFonts, parseImages, pictureSize, printedPictures, referencesStart } from '../shared/limits.js';

test('the references are found by their heading, a list without one, the contents or the log', () => {
  const words = 'word '.repeat(100);
  const at = (pages: string[] | null, toc = '', log = '') => referencesStart(pages, toc, log);
  assert.deepEqual(at([words, `${words}\nReferences\n[1] A.`]), { page: 2, alone: false });
  assert.deepEqual(at([words, words, 'Running head 3\n7 References\n[1] A.', words]), { page: 3, alone: true });
  assert.deepEqual(at([`Contents\n1 Introduction 2\nReferences 9`, words, `${words}\nBIBLIOGRAPHY\nA. Author`]), { page: 3, alone: false });
  assert.deepEqual(at([words, `${words}\nLiteraturverzeichnis\n`]), { page: 2, alone: false });
  assert.deepEqual(at([`Contents\nReferences\n9`, words, `${words}\nReferences\nA. Author`]), { page: 3, alone: false });
  // Short letters in physics have no heading at all.
  assert.deepEqual(at([`We cite [1] and [2]. ${words}`, `${words}\n[1] A. Bee, J. X 1 (2000).\n[2] C. Dee.`]), { page: 2, alone: false });
  // The heading of the paper's own list, not of the supplement that follows.
  assert.deepEqual(at([words, `${words}\nReferences\n[1] A.`, words, `Supplement\n${words}\nReferences\n[1] B.`]), { page: 2, alone: false });
  assert.equal(at([words, words]), null);
  assert.deepEqual(at(null, '\\contentsline {section}{\\numberline {1}One}{1}{}%\n\\contentsline {section}{References}{9}{}%'), { page: 9, alone: false });
  const log = '(./main.aux) [1{/usr/share/pdftex.map}] [2 <./a.png>] [3]\n(./main.bbl [4] [5]) (./main.aux) )';
  assert.deepEqual(at(null, '', log), { page: 4, alone: false });
  assert.equal(at(null, '', '(./main.bbl) (./main.aux) [1] [2]'), null, 'biblatex reads it before the first page');
  assert.equal(at(null), null);
});

test('words in the abstract are counted as people count them', () => {
  assert.equal(abstractWords('\\begin{abstract}\nWe show that $x = 1$ holds. % not this\n\\end{abstract} More text.'), 5);
  assert.equal(abstractWords('\\abstract{Five words \\emph{in this} one}'), 5);
  assert.equal(abstractWords('% \\begin{abstract}No\\end{abstract}\n\\begin{document}Text'), null);
  assert.equal(abstractWords('\\begin{abstract}\\end{abstract}'), 0);
});

test('limits are compared with what the paper has', () => {
  const m = { pages: 11, refs: { page: 10, alone: false }, abstract: 180 };
  const say = (want: Parameters<typeof checkLimits>[1], has = m) => checkLimits(has, want).map((f) => `${f.level}: ${f.title}`);
  assert.deepEqual(say({ pages: 10, countRefs: false, abstract: 200 }), ['ok: 10 pages before the references, of 10', 'ok: 180 words in the abstract, of 200']);
  assert.deepEqual(say({ pages: 10, countRefs: true }), ['problem: 11 pages, and the limit is 10']);
  assert.deepEqual(say({ pages: 9, countRefs: false, abstract: 150 }), [
    'problem: 10 pages before the references, and the limit is 9',
    'problem: 180 words in the abstract, and the limit is 150',
  ]);
  assert.deepEqual(say({ pages: 9, countRefs: false }, { ...m, refs: { page: 10, alone: true } }), ['ok: 9 pages before the references, of 9']);
  assert.deepEqual(say({ pages: 10, countRefs: false }, { ...m, refs: null as never }), ['advice: 11 pages, and the limit is 10']);
  assert.deepEqual(say({ pages: 12, countRefs: false }, { ...m, refs: null as never }), ['ok: 11 pages, of 12']);
  assert.deepEqual(say({ abstract: 200, countRefs: true }, { ...m, abstract: null as never }), ['advice: No abstract was found']);
  assert.deepEqual(say({ countRefs: true }), []);
  assert.deepEqual(say({ pages: 1, countRefs: true }, { ...m, pages: 1 }), ['ok: 1 page, of 1']);
});

const FONTS = `name                                 type              encoding         emb sub uni object ID
------------------------------------ ----------------- ---------------- --- --- --- ---------
EUWOLL+CMBX9                         Type 1            Builtin          yes yes yes     12  0
ABCDEF+LMRoman9-Bold-Identity-H      CID Type 0C       Identity-H       yes yes yes      4  0
Helvetica                            Type 1            WinAnsi          no  no  no      31  0
ArialMT                              TrueType          WinAnsi          no  no  no      33  0
[none]                               Type 3            Custom           yes no  yes     40  0
A name that is much too long for the column TrueType   WinAnsi          no  no  no      35  0
`;
const IMAGES = `page   num  type   width height color comp bpc  enc interp  object ID x-ppi y-ppi size ratio
--------------------------------------------------------------------------------------------
   1     0 image     200   100  rgb     3   8  image  no         5  0    40    40 16.0K  27%
   1     1 image    2000  1000  rgb     3   8  image  no         6  0   400   400  189K 3.2%
   2     2 smask     200   100  gray    1   8  image  no         7  0    40    40 16.0K  27%
   3     3 image     200   100  rgb     3   8  image  no         5  0    40    40 16.0K  27%
   3     4 image      12    12  rgb     3   8  image  no         9  0    96    96  1.0K  27%
`;

test('fonts that are not in the file and pictures that print coarsely are read from what the tools say', () => {
  const fonts = parseFonts(FONTS);
  assert.deepEqual(
    fonts.map((f) => [f.name, f.embedded]),
    [
      ['CMBX9', true],
      ['LMRoman9-Bold-Identity-H', true],
      ['Helvetica', false],
      ['ArialMT', false],
      ['[none]', true],
      ['A name that is much too long for the column', false],
    ],
  );
  assert.equal(fonts[4].type, 'Type 3');
  const images = parseImages(IMAGES);
  assert.equal(images.length, 4);
  assert.deepEqual(images[0], { page: 1, width: 200, height: 100, dpi: 40, object: '5 0' });
  assert.deepEqual(parseFonts('Syntax Error: nothing'), []);
  assert.deepEqual(parseImages(''), []);
});

const LOG = `<low.png, id=5, 200.75pt x 100.375pt>
File: low.png Graphic file (type png)
<use low.png>
Package pdftex.def Info: low.png  used on input line 4.
(pdftex.def)             Requested size: 361.34999pt x 180.70241pt.
(pdftex.def)             Requested size: 361.34999pt x 180.70241pt.
<figs/plot.pdf, id=6, 2007.5pt x 1003.75pt>
File: figs/plot.pdf Graphic file (type pdf)
Package pdftex.def Info: figs/plot.pdf  used on input line 5.
(pdftex.def)             Requested size: 361.34999pt x 180.6672pt.
`;

test('TeX says how large it set each picture', () => {
  assert.deepEqual(printedPictures(LOG), [
    { name: 'low.png', line: 4, width: 361.34999, height: 180.70241 },
    { name: 'figs/plot.pdf', line: 5, width: 361.34999, height: 180.6672 },
  ]);
  const png = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]).copy(png);
  png.writeUInt32BE(200, 16);
  png.writeUInt32BE(100, 20);
  assert.deepEqual(pictureSize(png), { width: 200, height: 100 });
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc2, 0, 11, 8, 0, 100, 0, 200, 3, 1, 1, 1]);
  assert.deepEqual(pictureSize(jpg), { width: 200, height: 100 });
  assert.equal(pictureSize(Buffer.from('nothing like a picture')), null);
});

test('the look of the pages becomes a short list of things to look at', () => {
  const list = layoutFindings({
    entries: [
      { severity: 'typesetting', message: 'Overfull \\hbox (43.05836pt too wide) in paragraph at lines 4--6', file: 'main.tex', line: 4 },
      { severity: 'typesetting', message: 'Overfull \\hbox (1.2pt too wide) in paragraph at lines 9--9', file: 'main.tex', line: 9 },
      { severity: 'typesetting', message: 'Underfull \\hbox (badness 10000) in paragraph', file: 'main.tex', line: 12 },
    ],
    fonts: parseFonts(FONTS),
    images: parseImages(IMAGES),
    printed: printedPictures(LOG),
    sizes: new Map([['low.png', { width: 200, height: 100 }]]),
  });
  const by = (re: RegExp) => list.find((f) => re.test(f.title))!;
  assert.deepEqual(by(/too wide|margin/).places, [{ file: 'main.tex', line: 4 }]);
  assert.match(by(/margin/).detail, /15 mm/);
  assert.equal(by(/fonts? (is|are) not in the PDF/).level, 'problem');
  assert.deepEqual(by(/not in the PDF/).names, ['Helvetica', 'ArialMT', 'A name that is much too long for the column']);
  assert.match(by(/bitmap font/i).detail, /IEEE/);
  // One picture used twice is one picture, and an icon is too small to matter.
  assert.deepEqual(by(/dpi/).names, ['low.png, 40 dpi']);
});

test('without the tools, TeX and the picture itself are enough for the resolution', () => {
  const list = layoutFindings({ entries: [], printed: printedPictures(LOG), sizes: new Map([['low.png', { width: 200, height: 100 }]]) });
  assert.deepEqual(list.find((f) => /dpi/.test(f.title))!.names, ['low.png, 40 dpi']);
  assert.equal(
    list.find((f) => /font/i.test(f.title)),
    undefined,
    'nothing is said about what was not looked at',
  );
  assert.deepEqual(
    layoutFindings({ entries: [], fonts: [{ name: 'CMR10', type: 'Type 1', embedded: true }], printed: [], sizes: new Map() }).map((f) => f.level),
    ['ok', 'ok'],
  );
});
