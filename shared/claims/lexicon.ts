/**
 * What a field calls its quantities. "The tensor charge is 0.989(34)" and `g_T = 0.989(34)` name the same
 * thing. This is `lexicon.py` of the AI Research Auditor (MIT). It covers lattice QCD. In other fields the
 * symbol before the equals sign does the work.
 */
import { rx } from './pattern.js';

/** The name of a quantity, a pattern for its symbol and one for its words. */
export const LATTICE_QCD: Record<string, [string, string]> = {
  'axial charge': [String.raw`g_\{?A(?![a-z])`, String.raw`axial(?:[- ]vector)? (?:charges?|couplings?)`],
  'tensor charge': [String.raw`g_\{?T(?![a-z])`, String.raw`tensor charges?`],
  'scalar charge': [String.raw`g_\{?S(?![a-z])`, String.raw`scalar charges?`],
  'pion-nucleon sigma term': [String.raw`σ_\{?π ?N`, String.raw`(?:pion[- ]nucleon|π ?N|light(?:-quark)?) (?:sigma|σ)[- ]?terms?`],
  'strange sigma term': [String.raw`σ_\{?s(?![a-z])`, String.raw`strange(?:ness)? (?:sigma|σ)[- ]?terms?`],
  'charm sigma term': [String.raw`σ_\{?c(?![a-z])`, String.raw`charm (?:sigma|σ)[- ]?terms?`],
  'electric radius': [String.raw`r_\{?E|r\^2_\{?E`, String.raw`electric (?:charge )?radi(?:us|i)|charge radi(?:us|i)`],
  'magnetic radius': [String.raw`r_\{?M|r\^2_\{?M`, String.raw`magnetic radi(?:us|i)`],
  'magnetic moment': [String.raw`μ_\{?[pnM]`, String.raw`magnetic moments?`],
  'pion mass': [String.raw`[mM]_\{?π`, String.raw`pion mass(?:es)?`],
  'kaon mass': [String.raw`[mM]_\{?K`, String.raw`kaon mass(?:es)?`],
  'omega mass': [String.raw`[mM]_\{?Ω`, String.raw`(?:Ω|omega)(?:[- ]baryon)? mass(?:es)?`],
  'lattice spacing': [String.raw`(?<![A-Za-z_])a(?= *(?:=|≈|≃|~|\[fm\]|\(fm\)))`, String.raw`lattice spacings?`],
  'strange quark mass': [String.raw`m_\{?s(?![a-z])`, String.raw`strange[- ]quark mass(?:es)?`],
  'light quark mass': [String.raw`m_\{?(?:ud|l|ℓ)(?![a-z])`, String.raw`(?:light|average up[-\/ ]down)[- ]quark mass(?:es)?`],
  'charm quark mass': [String.raw`m_\{?c(?![a-z])`, String.raw`charm[- ]quark mass(?:es)?`],
  'neutron EDM': [String.raw`d_\{?n(?![a-z])`, String.raw`(?:neutron )?(?:electric dipole moment|EDM)`],
  'hadronic vacuum polarization': [String.raw`a_\{?μ`, String.raw`(?:hadronic vacuum polari[sz]ation|HVP)`],
  'gradient flow scale': [String.raw`w_\{?0|√\(t_\{?0|t_\{?0`, String.raw`gradient[- ]flow scales?`],
};
/** The symbols mean these things only in a paper of this field. σ_c is a stress elsewhere, and μ_n a mobility. */
const FIELD = /\bQCD\b|quark|nucleon|hadron|\bpions?\b|gluon|baryon/i;
const ITS_SYMBOLS = /g_\{?A(?![a-z])|σ_\{?π ?N|[mM]_\{?π/;
/** Some of them mean something else even beside it, like w_0 for dark energy, so the paper has to say the word somewhere. */
const SAID: Record<string, RegExp> = {
  'gradient flow scale': /gradient[- ]flow|flow scale|wilson[- ]flow|scale setting/i,
  'neutron EDM': /dipole|\bn?EDM\b/i,
  'magnetic moment': /magnetic/i,
  'electric radius': /radius|radii/i,
  'magnetic radius': /radius|radii/i,
  'lattice spacing': /lattice/i,
  'hadronic vacuum polarization': /vacuum|HVP|muon/i,
};
const FLAVOUR = (
  [
    ['u-d', String.raw`\^\{?u ?[-−] ?d|isovector|iso-vector`],
    ['u+d+s', String.raw`\^\{?u ?\+ ?d ?\+ ?s`],
    ['u+d-2s', String.raw`\^\{?u ?\+ ?d ?[-−] ?2 ?s`],
    ['u+d', String.raw`\^\{?u ?\+ ?d(?! ?[-−+])`],
    ['u', String.raw`\^\{?u(?! ?[-−+])|\bup[- ]quark`],
    ['d', String.raw`\^\{?d(?! ?[-−+])|\bdown[- ]quark`],
    ['s', String.raw`\^\{?s(?! ?[-−+])|\bstrange[- ]quark`],
    ['c', String.raw`\^\{?c(?! ?[-−+])|\bcharm[- ]quark`],
  ] as const
).map(([name, source]) => [name, rx(source)] as const);
const flavourIn = (text: string) => FLAVOUR.find(([, re]) => re.test(text))?.[0] ?? '';

export interface Concept {
  name: string;
  flavour: string;
}
export const clashes = (a: Concept, b: Concept) => a.name !== b.name || (!!a.flavour && !!b.flavour && a.flavour !== b.flavour);
export const sayConcept = (c: Concept) => (c.flavour ? `${c.name} (${c.flavour})` : c.name);

export interface Mention {
  from: number;
  to: number;
  concept: Concept;
}

export class Lexicon {
  private patterns: { name: string; any: RegExp; words: RegExp; whole: RegExp }[];

  constructor(table: Record<string, [string, string]> = LATTICE_QCD) {
    this.patterns = Object.entries(table).map(([name, [symbol, words]]) => ({
      name,
      any: rx(`(?:${symbol})|(?:\\b${words}\\b)`, 'g'),
      words: rx(`\\b${words}\\b`, 'gi'),
      whole: rx(`^(?:\\b${words}\\b)$`, 'i'),
    }));
  }

  /**
   * The same, with only the quantities that a paper names somewhere, so that they aren't looked for in each sentence. The
   * symbols count only in a paper of the field. This is not in the auditor, which reads papers of one field.
   */
  within(texts: Iterable<string>): Lexicon {
    const all = [...texts].join('\n');
    const out = new Lexicon({});
    const inField = FIELD.test(all) || ITS_SYMBOLS.test(all);
    for (const p of this.patterns) {
      const symbols = inField && (!SAID[p.name] || SAID[p.name].test(all));
      if (all.search(p.words) >= 0 || (symbols && all.search(p.any) >= 0)) out.patterns.push(symbols ? p : { ...p, any: p.words });
    }
    return out;
  }

  /** Every place the text names a known quantity, in order. */
  mentions(text: string): Mention[] {
    const found = new Map<string, Mention>();
    for (const { name, any, words, whole } of this.patterns)
      for (const re of [any, words])
        for (const m of text.matchAll(re)) {
          const [from, to] = [m.index, m.index + m[0].length];
          if (found.has(`${from},${to}`)) continue;
          const tail = text
            .slice(from, to + 14)
            .split(' = ')[0]
            .split(': ')[0];
          const flavour = flavourIn(tail) || (whole.test(m[0]) ? flavourIn(text.slice(Math.max(0, from - 28), to + 14)) : '');
          found.set(`${from},${to}`, { from, to, concept: { name, flavour } });
        }
    const out: Mention[] = [];
    for (const m of [...found.values()].sort((a, b) => a.from - b.from || b.to - a.to)) if (!out.length || m.from >= out.at(-1)!.to) out.push(m);
    return out;
  }
}
