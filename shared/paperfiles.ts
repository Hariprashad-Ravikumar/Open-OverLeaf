/**
 * What a paper is made of. Whoever has a link to edit can put any file into a project, and a synced folder or git brings it to
 * the disk of somebody else, where editors, shells, git, build tools and TeX's helpers read many files by themselves and
 * run what is in them. Nobody can list all of those. So this says what may pass, and everything else stays behind.
 */
const KINDS = new Set(
  [
    // Text, and what classes, styles and languages come with.
    'tex ltx sty cls clo def dtx ins fd ldf lco inc tikz pgf pdf_tex eps_tex ps_tex pdf_t pstex_t pdftex_t xmpdata',
    // References, and lists that journals want beside the text.
    'bib bst bbx cbx dbx lbx bbl ist ind gls acr nls',
    // Data that a plot or a table reads.
    'txt csv tsv dat',
    'pdf png jpg jpeg jp2 gif webp bmp tif tiff svg eps ps mps',
    'otf ttf ttc pfb pfm afm tfm vf enc map mf icc',
  ]
    .join(' ')
    .split(' '),
);

/** Settings that TeX packages read as TeX. Others are read by programs: a dvipdfmx.cfg names commands to run. */
const TEX_SETTINGS =
  /^(achemso|biblatex|bm|caption3?|cleveref|color|csquotes|endfloat|fancyvrb|fontspec|geometry|glossaries|graphics|hyperref|hyphenat|listings|ltxdoc|microtype|natbib|ntheorem|pstricks|siunitx|subfig|textcomp|tikz|xcolor)\.cfg$/;

/** Written by people for people. Assistants take orders from others, like AGENTS.md. */
const NOTES = /^(readme|notes?|todo|changelog|changes|licen[cs]e|copying)(\.(md|markdown))?$/;

/** Of a good kind, and still read by a program: CMake runs the one, dvips the other. */
const NOT_THESE = /^(cmakelists\.txt|config\.ps)$/;

/**
 * Letters of any language, digits and a few signs, also those that systems put into the names of pictures and that word
 * processors make of an apostrophe or a hyphen. A letter, a digit, `_` or a bracket comes first, and no dot or space at the
 * end. So no hidden files, no short names or streams of Windows, no options for a command line, and no letters that can't
 * be seen or that some disks leave out when they compare names.
 */
const FIRST = String.raw`\p{L}\p{N}_([‘’`;
const SIGNS = String.raw`${FIRST}\p{M} \u00a0\u2009\u202f._+,=@'‐-—#°)\]-`;
const HIDDEN_SIGN = /\p{Default_Ignorable_Code_Point}/u;
const NAME = new RegExp(String.raw`^(?!.*[.\p{Zs}]$)(?!.*\p{Default_Ignorable_Code_Point})[${FIRST}][${SIGNS}]*$`, 'u');
const SIGN = new RegExp(`[${SIGNS}]`, 'u');

const names = (rel: string) => rel.split('/').every((part) => NAME.test(part));

/** Whether this can be a folder of a paper. */
export const isPaperFolder = (rel: string) => names(rel);

/** Whether a file of this name is of a kind that a paper needs, whatever signs are in the name. */
function kindPasses(name: string): boolean {
  // Some disks take an ſ for an s and a K for the sign of kelvin.
  const plain = name.normalize('NFKC').toLowerCase();
  if (NOT_THESE.test(plain)) return false;
  // The ending has to be in plain letters as it stands.
  const kind = /\.([a-z\d_]+)$/.exec(name.replace(/[A-Z]/g, (c) => c.toLowerCase()))?.[1];
  return (!!kind && KINDS.has(kind)) || TEX_SETTINGS.test(plain) || NOTES.test(plain);
}

/** Whether this is a file that a paper needs and that nothing outside TeX and viewers reads by itself. */
export function isPaperFile(rel: string): boolean {
  const slash = rel.lastIndexOf('/');
  if (slash >= 0 && !names(rel.slice(0, slash))) return false;
  const name = rel.slice(slash + 1);
  // Keeps an empty folder, and is empty itself.
  return name === '.gitkeep' || (NAME.test(name) && kindPasses(name));
}

/** What is wrong with the name of a file that is of a good kind otherwise, or with the name of a folder. Null when that isn't why it stays out. */
export function nameTrouble(rel: string, folder = false): string | null {
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  if (!folder && (name === '.gitkeep' || !kindPasses(name))) return null;
  const bad = rel.split('/').find((part) => !NAME.test(part));
  if (!bad || bad.startsWith('.')) return null;
  const its = folder || !name.includes(bad) ? 'the name of the folder' : 'its name';
  if (HIDDEN_SIGN.test(bad)) return `there is a sign in ${its} that cannot be seen`;
  const sign = [...bad].find((c) => !SIGN.test(c));
  if (sign) return `there is “${sign}” in ${its}`;
  return /[.\p{Zs}]$/u.test(bad) ? `${its} ends with a dot or a space` : `${its} starts with “${[...bad][0]}”`;
}

const KEPT = 'With a link you can change the files of a paper: text, styles, references, figures, fonts and data. Other files and hidden names are left to';

/** Why somebody who came with a link can't change this file. In the browser edition nobody has an account. */
export function notWithALink(rel: string, noAccounts: boolean, folder = false): string {
  const why = nameTrouble(rel, folder);
  if (why) return `With a link you cannot change ${rel}, because ${why}, and a name like that can make trouble in other programs. With another name it works.`;
  const others = noAccounts ? 'whoever shared the project' : 'the people with an account';
  return `${KEPT} ${others}, because programs may run what is in them. ${rel} is one of those.`;
}
