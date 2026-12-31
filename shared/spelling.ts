import { codeOnly } from './submit.js';

/** The languages a project can be checked in: the code for the browser, the name, and what babel, polyglossia and classes call it. */
const LANGUAGES: [code: string, name: string, tex: string][] = [
  ['en-US', 'English (US)', 'english american usenglish USenglish'],
  ['en-GB', 'English (UK)', 'british ukenglish UKenglish'],
  ['en-AU', 'English (Australia)', 'australian newzealand'],
  ['en-CA', 'English (Canada)', 'canadian'],
  ['de-DE', 'German', 'german ngerman'],
  ['de-AT', 'German (Austria)', 'austrian naustrian'],
  ['de-CH', 'German (Switzerland)', 'swissgerman nswissgerman'],
  ['fr-FR', 'French', 'french francais frenchb acadian'],
  ['fr-CA', 'French (Canada)', 'canadien'],
  ['es-ES', 'Spanish', 'spanish'],
  ['pt-PT', 'Portuguese', 'portuguese portuges'],
  ['pt-BR', 'Portuguese (Brazil)', 'brazilian brazil'],
  ['it-IT', 'Italian', 'italian'],
  ['ca', 'Catalan', 'catalan'],
  ['nl-NL', 'Dutch', 'dutch'],
  ['da', 'Danish', 'danish'],
  ['sv-SE', 'Swedish', 'swedish'],
  ['nb-NO', 'Norwegian (Bokmål)', 'norsk norwegian'],
  ['nn-NO', 'Norwegian (Nynorsk)', 'nynorsk'],
  ['fi', 'Finnish', 'finnish'],
  ['is', 'Icelandic', 'icelandic'],
  ['pl', 'Polish', 'polish'],
  ['cs', 'Czech', 'czech'],
  ['sk', 'Slovak', 'slovak'],
  ['sl', 'Slovenian', 'slovene slovenian'],
  ['hr', 'Croatian', 'croatian'],
  ['sr', 'Serbian', 'serbian serbianc'],
  ['hu', 'Hungarian', 'hungarian magyar'],
  ['ro', 'Romanian', 'romanian'],
  ['bg', 'Bulgarian', 'bulgarian'],
  ['uk', 'Ukrainian', 'ukrainian'],
  ['ru', 'Russian', 'russian'],
  ['el', 'Greek', 'greek'],
  ['tr', 'Turkish', 'turkish'],
  ['et', 'Estonian', 'estonian'],
  ['lv', 'Latvian', 'latvian'],
  ['lt', 'Lithuanian', 'lithuanian'],
  ['ga', 'Irish', 'irish'],
  ['cy', 'Welsh', 'welsh'],
  ['eu', 'Basque', 'basque'],
  ['gl', 'Galician', 'galician'],
  ['id', 'Indonesian', 'indonesian bahasa'],
  ['vi', 'Vietnamese', 'vietnamese'],
  ['he', 'Hebrew', 'hebrew'],
  ['ar', 'Arabic', 'arabic'],
  ['fa', 'Persian', 'farsi persian'],
  ['hi', 'Hindi', 'hindi'],
  ['ta', 'Tamil', 'tamil'],
  ['te', 'Telugu', 'telugu'],
];
export const SPELLING: readonly (readonly [code: string, name: string])[] = LANGUAGES.map(([code, name]) => [code, name] as const);
export const languageName = (code: string) => SPELLING.find(([c]) => c === code)?.[1] ?? code;

const BY_NAME = new Map(LANGUAGES.flatMap(([code, , tex]) => tex.split(' ').map((name) => [name, code] as const)));

/** What someone may choose: a language, "off", or null to go by the document. Undefined for anything else. */
export function readSpelling(v: unknown): string | null | undefined {
  if (v === null || v === '') return null;
  return v === 'off' || SPELLING.some(([code]) => code === v) ? (v as string) : undefined;
}

/** The language that a paper says it is written in. Null when it doesn't say. */
export function documentLanguage(main: string): string | null {
  const s = codeOnly(main.slice(0, 200_000));
  const options = (list: string | undefined) =>
    (list ?? '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean);
  // polyglossia, which has the kind of English as an option.
  const poly = /\\set(?:main|default)language\s*(?:\[([^\]]*)\])?\s*\{\s*(\w+)\s*\}/.exec(s);
  if (poly) {
    const kind = /variant\s*=\s*\{?(\w+)/.exec(poly[1] ?? '')?.[1];
    return BY_NAME.get({ uk: 'british', us: 'american', usmax: 'american', swiss: 'swissgerman' }[kind ?? ''] ?? kind ?? '') ?? BY_NAME.get(poly[2]) ?? null;
  }
  const provided = /\\babelprovide\s*\[[^\]]*\bmain\b[^\]]*\]\s*\{\s*(\w+)\s*\}/.exec(s);
  if (provided && BY_NAME.has(provided[1])) return BY_NAME.get(provided[1])!;
  const ofClass = options(/\\documentclass\s*\[([^\]]*)\]/.exec(s)?.[1]);
  const babel = /\\(?:usepackage|RequirePackage)\s*(?:\[([^\]]*)\])?\s*\{[^}]*\bbabel\b[^}]*\}/.exec(s);
  const list = [...ofClass, ...options(babel?.[1])];
  const main_ = list.map((o) => /^main\s*=\s*(\w+)$/.exec(o)?.[1]).find((o) => o && BY_NAME.has(o));
  if (main_) return BY_NAME.get(main_)!;
  // The last language is the main one, and the options of babel come after those of the class.
  const named = list.filter((o) => BY_NAME.has(o)).at(-1);
  return named ? BY_NAME.get(named)! : null;
}
