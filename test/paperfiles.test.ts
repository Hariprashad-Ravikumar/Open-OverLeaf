/** Which files somebody with a link may change, and which leave a shared project for a folder. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPaperFile, isPaperFolder, notWithALink } from '../shared/paperfiles.js';
import { conflictName } from '../shared/foldersync.js';

test('what papers are made of passes', () => {
  const list = [
    ...[
      'main.tex',
      'Main.TEX',
      'chapters/01 intro.tex',
      'paper.v2.tex',
      '_draft.tex',
      '(old)/main.ltx',
      '[2026]/main.tex',
      "l'article.tex",
      'latexmkrc-notes.tex',
    ],
    ...['Überblick/Größe.tex', 'u\u0308ber.tex', '論文/本文.tex', 'статья.tex', 'مقاله.tex', 'भाग.tex', 'ﬁgures.tex', 'a+b=c, d@2x.tex'],
    ...[
      'revtex4-2.cls',
      'elsarticle.cls',
      'my.sty',
      'size10.clo',
      't1cmr.fd',
      'pdftex.def',
      'biblatex.cfg',
      'hyperref.cfg',
      'letter.lco',
      'xkcd.dtx',
      'xkcd.ins',
    ],
    ...['refs.bib', 'apsrev4-2.bst', 'numeric.bbx', 'numeric.cbx', 'english.lbx', 'main.bbl', 'style.ist'],
    ...['fig/plot.pdf', 'fig/plot.pdf_tex', 'fig/a.eps', 'fig/a.PNG', 'fig/a.jpeg', 'fig/a.svg', 'fig/a.tikz', 'fig/a.pgf', 'fig/a.tif', 'fig/plot.ps'],
    ...['data/run 1.csv', 'data/a.tsv', 'data/a.dat', 'data/a.txt', 'fonts/Inter.otf', 'fonts/x.pfb', 'fonts/x.tfm', 'fonts/x.map'],
    // What Macs, word processors and people write.
    ...['Hari’s paper.tex', '‘q’.tex', 'Hari’s figures/a.pdf', 'Smith – 2020.pdf', 'a—b.tex', 'non‑breaking.tex', 'fig#1.pdf', 'at 25°C.csv'],
    ...['Screenshot 2026-12-30 at 4.05.12\u202fPM.png', 'Capture d’écran 2026-12-30 à 10\u00a0h\u200905.png'],
    ...['README', 'README.md', 'notes.md', 'LICENSE', 'TODO.md', 'new/.gitkeep', conflictName('main.tex', new Date(), 2)],
  ];
  assert.deepEqual(
    list.filter((f) => !isPaperFile(f)),
    [],
  );
});

test('what a program could take commands from does not, whatever it is called and however it is written', () => {
  const list = [
    ...[
      'latexmkrc',
      '.latexmkrc',
      'LatexMk',
      'ch/.LatexmkRC',
      'latexm\u212arc',
      'texmf.cnf',
      'dvipdfmx.cfg',
      'config.ps',
      'CONFIG.PS',
      'sub/con\ufb01g.ps',
      'main.fdb_latexmk',
    ],
    ...[
      'auto/main.el',
      'style/main.el',
      '.dir-locals.el',
      '_vimrc',
      '_exrc',
      '.gvimrc',
      '.nvimrc',
      '.vim/x.vim',
      '.lvimrc',
      '.helix/languages.toml',
      '.zed/tasks.json',
    ],
    ...[
      '.vscode/tasks.json',
      '.v\u017fcode/tasks.json',
      '.vscode./tasks.json',
      '.vscode\u00ad/x.tex',
      '.vscode\u034f/x.tex',
      'VSCODE~1/x.tex',
      '.theia/x.tex',
      '.vs/x.tex',
    ],
    ...[
      'paper.code-workspace',
      'x.sublime-project',
      '.idea/workspace.xml',
      '.fleet/run.json',
      '.devcontainer/devcontainer.json',
      '.envrc',
      '.env',
      'mise.toml',
    ],
    ...[
      '.claude/settings.json',
      '.cursor/mcp.json',
      '.mcp.json',
      'CLAUDE.md',
      'AGENTS.md',
      'skill.md',
      '.Rprofile',
      '.octaverc',
      'startup.m',
      '.gdbinit',
      'conftest.py',
    ],
    ...[
      'figures/HEAD',
      'figures/config',
      'figures/index',
      'figures/objects/x',
      'figures/head',
      '.hg/hgrc',
      '.gitattributes',
      '.gitmodules',
      '.gitignore',
      '.githooks/pre-commit',
    ],
    ...[
      '.github/workflows/x.yml',
      '.gitlab-ci.yml',
      '.circleci/config.yml',
      '.travis.yml',
      'azure-pipelines.yml',
      'Jenkinsfile',
      '.drone.yml',
      '.appveyor.yml',
    ],
    ...['bitbucket-pipelines.yml', '.cirrus.yml', '.builds/x.yml', '.pre-commit-config.yaml', '.woodpecker/x.yml'],
    ...[
      'Makefile',
      'CMakeLists.txt',
      'cmakelists.TXT',
      'cma\u212aeLi\u017ft\u017f.txt',
      'package.json',
      'setup.cfg',
      'ansible.cfg',
      'arararc.yaml',
      'main.lua',
      'run.sh',
      'a.py',
    ],
    ...['x.desktop', 'x.lnk', 'x.command', 'autorun.inf', 'desktop.ini', 'a.html', 'a.fig', 'a.lyx', 'a.Rnw'],
    // Endings that a disk or a program would read in another way.
    ...[
      'x.bat ',
      'x.bat.',
      'a.tex.',
      'a.tex ',
      'tasks.json::$DATA',
      'a.tex:x.bat',
      'a.\u017fty',
      'a.te\u200bx',
      'x\u202exet.bat',
      'a\\b.tex',
      'a.tex\u0301',
      'a\uff0e.tex',
      'x.bat\uff0etex',
    ],
    // Names that a careless script could take for something else.
    ...[
      '-shell-escape.tex',
      '–shell-escape.tex',
      '‑shell-escape.tex',
      '#main.tex',
      '\u202fa.tex',
      'a.tex\u202f',
      'ch\u00a0/a.tex',
      '$(id).tex',
      '`id`.tex',
      'a;b.tex',
      'a|b.tex',
      'a&b.tex',
      '%PATH%.tex',
      'a\nb.tex',
      '"a".tex',
      '~.tex',
      '',
      '/a.tex',
      'a//b.tex',
      '../a.tex',
    ],
  ];
  assert.deepEqual(list.filter(isPaperFile), []);
});

test('folders of a paper', () => {
  for (const good of ['figures', 'ch 1/a', 'Größe', '_build']) assert.ok(isPaperFolder(good), good);
  for (const bad of ['.vscode', 'a/.git', '.hg', 'a ', 'a.', 'VSCODE~1', '', 'a//b', '..', '-x']) assert.ok(!isPaperFolder(bad), bad);
});

test('whoever cannot change a file with a link hears which one, and the true reason', () => {
  for (const [file, why] of [
    ['R&D.tex', /^With a link you cannot change R&D\.tex, because there is “&” in its name,/],
    ['50%/fig.pdf', /because there is “%” in the name of the folder/],
    ['-x.tex', /because its name starts with “-”/],
    ['ch./a.tex', /the name of the folder ends with a dot or a space/],
    ['a\u200b.tex', /a sign in its name that cannot be seen/],
    // Another name would change nothing about these.
    ['plot.py', /change the files of a paper: .*left to the people with an account.* plot\.py is one of those\.$/],
    ['R&D.py', /change the files of a paper: /],
    ['.vscode/a.tex', /hidden names are left to .*\.vscode\/a\.tex is one of those\.$/],
  ] as const)
    assert.match(notWithALink(file, false), why);
  assert.match(notWithALink('a&b', false, true), /there is “&” in the name of the folder/);
  assert.match(notWithALink('plot.py', true), /left to whoever shared the project/);
});
