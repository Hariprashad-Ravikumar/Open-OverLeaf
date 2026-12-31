import { BASE, BASE_ANY, SINGULAR } from '../../../../shared/writingwords.js';
import type { Area } from '../../../../shared/writing.js';

/** One of Harper's marks, where its words stand. */
interface Found {
  /** The words that are marked, and the line around them. */
  text: string;
  before: string;
  after: string;
  fixes: string[];
}
interface HarperRule {
  area: Area;
  /** Why the words are marked. Harper's own reasons are written for letters and chats, and some don't hold for a paper. */
  say: string | ((f: Found) => string);
  /** Whether the mark makes sense here. */
  when?: (f: Found) => boolean;
  /** What to write instead, where Harper's own answer isn't the one for a paper. */
  fix?: (f: Found) => string[];
}

const is = (now: string) => `It is “${now}”.`;
const DETERMINER = /^\s(?:the|a|an|this|these|those|that|our|its|their|all|both|each|every|any|no)\s/;
/** Things that are never several in English. Harper has more of them, and is wrong about "spacings" and "couplings". */
const NEVER_MANY = /^(?:informations|equipments|softwares|hardwares|evidences|knowledges|literatures|advices|datas|furnitures|homeworks)$/i;
/** Letters with a u or an o in front that isn't said as a vowel, and silent h. */
const LIKE_YOU = /^(?:uni(?!n|m[^o])|eu|ewe|one(?!r)|once|us[aeiu]|ut[ei]|ubi|ur[aio]|uk|ufo)/i;
const SILENT_H = /^(?:hour|honou?r|honest|heir)/i;

/**
 * The rules of Harper that are used. It has over 900, and most of them are about chats, brands, places and idioms.
 * A rule stands here when it was right in papers that people published, or is about one plain slip.
 * Every other rule stays off, and so does each new one of a later version.
 */
export const HARPER: Record<string, HarperRule> = {
  SpellCheck: { area: 'spelling', say: '' },
  // ------------------------------------------------ small words
  RepeatedWords: {
    area: 'grammar',
    say: (f) => `“${f.text.split(/\s+/)[0]}” stands here twice.`,
    when: (f) => /^(\p{Ll}+)\s+\1$/u.test(f.text) && !/^(?:that|had|(\p{L})\1*|\p{L}+(?:ei|us|ensis))\s/u.test(f.text),
  },
  DoubleModal: { area: 'grammar', say: (f) => `One of “${f.text}” is enough.`, when: (f) => /^\p{Ll}+\s\p{Ll}+$/u.test(f.text) },
  AnA: {
    area: 'grammar',
    say: (f) => `“${/^an$/i.test(f.text) ? 'A' : 'An'}” goes in front of “${/^\s+([\p{L}'’]+)/u.exec(f.after)?.[1]}”.`,
    when(f) {
      const next = /^\s+(\p{L}[\p{Ll}'’]+)/u.exec(f.after)?.[1];
      // How a single letter or an abbreviation is said, nobody can tell from its letters.
      if (!next || !(/^an?$/.test(f.text) ? /(?:^|[\s(“])$/ : /(?:^|[.!?:]\s)$/).test(f.before)) return false;
      if (/^\s+[^\s]*[\d_^=]/.test(f.after)) return false;
      const vowel = (/^[aeiou]/i.test(next) && !LIKE_YOU.test(next)) || SILENT_H.test(next);
      return vowel === /^a$/i.test(f.text) && !/^(?:histor|herb|hum[bi]|habit|hyster|ux|ouija)/i.test(next);
    },
  },
  AnAnother: { area: 'grammar', say: '“Another” has its “an” already.' },
  TheMy: { area: 'grammar', say: 'One of the two words is enough.', when: (f) => /^(?:the (?:its|their|our)|(?:its|their|our) the)$/i.test(f.text) },
  OnADailyBasis: { area: 'grammar', say: '“Basis” needs “a” in front of it.', when: (f) => /^on$/i.test(f.text) },
  ToTwoToo: {
    area: 'spelling',
    say: '“Too” means more than enough. In front of a verb it is “to”.',
    // "Studying too short a time" is right, and "it allows us too see" is not.
    when: (f) => /^too$/i.test(f.text) && BASE_ANY_VERB.has(/^\s(\p{Ll}+)/u.exec(f.after)?.[1] ?? '') && !/(?:be|is|are|was|were|not|it)\s$/.test(f.before),
    fix: () => ['to'],
  },
  ThenThan: {
    area: 'spelling',
    say: '“Than” compares. “Then” says what comes next.',
    when: (f) => /^then$/.test(f.text) && /\b(?:less|more|fewer|better|worse|other|rather)\s$/i.test(f.before),
  },
  ItsPossessive: {
    area: 'grammar',
    say: '“It’s” is short for “it is”. What belongs to it is “its”.',
    when: (f) =>
      /^it['’]s$/.test(f.text) &&
      // "Though it's clear" is short for "it is", and "lost it's calibration" is not.
      /\p{Ll}{2,}\s$/u.test(f.before) &&
      !/\b(?:that|and|but|or|because|if|when|think|so|as|while|though|although|where|since|say|says|said|know|means|mean|believe|whether|then|than|now|here|sure|like|hope|what|why|how|until|unless|once|perhaps|maybe)\s$/.test(
        f.before,
      ) &&
      !/^\s(?:a|an|the|not|been|just|only|also|very|too|clear|easy|hard|possible|worth|\p{L}+(?:ing|ed))(?!\p{L})/u.test(f.after),
  },
  // ------------------------------------------------ forms of nouns and verbs
  MassNouns: {
    area: 'grammar',
    say: (f) => `“${f.fixes[0]}” has no plural.`,
    when: (f) => NEVER_MANY.test(f.text),
  },
  RegularIrregulars: {
    area: 'grammar',
    say: (f) => `The plural is “${f.fixes[0]}”.`,
    when: (f) => /^(?:aircrafts|spacecrafts|childs|mans|womans|mouses|sheeps|foots|tooths|gooses|oxes|phenomenons|criterions)$/.test(f.text),
  },
  CriteriaPhenomena: {
    area: 'grammar',
    say: (f) => `“${f.text.split(' ').at(-1)}” is the plural. One is a “${/phenomena$/i.test(f.text) ? 'phenomenon' : 'criterion'}”.`,
    when: (f) => /(?:criteria|phenomena)$/i.test(f.text),
  },
  OneOfTheSingular: {
    area: 'grammar',
    say: '“One of the” goes with several things.',
    when: (f) => /^\p{Ll}/u.test(f.text) && !!f.fixes[0] && SINGULAR.has(f.fixes[0].toLowerCase()),
  },
  InflectedVerbAfterTo: {
    area: 'grammar',
    say: 'After “to” the verb stands without an ending.',
    when(f) {
      const verb = /^to (\p{Ll}+)$/u.exec(f.text)?.[1] ?? '';
      if (
        /\b(?:due|owing|according|related|compared|corresponding|up|close|leads?|led|leading|similar|relative|equal|proportional|with respect|in addition)\s$/i.test(
          f.before,
        )
      )
        return false;
      return /s$/.test(verb)
        ? BASE.has(verb)
        : /ed$/.test(verb) && DETERMINER.test(f.after) && /\b(?:us|used|able|possible|how|is|was|order|need|want)\s$/.test(f.before);
    },
  },
  ModalBeAdjective: {
    area: 'grammar',
    say: (f) => `Between “${f.text}” and this verb “be” may be missing.`,
    when: (f) =>
      /^\p{Ll}/u.test(f.text) &&
      /^\s\p{Ll}+(?:ed|own|ound|osen|iven|aken)\s/u.test(f.after) &&
      !/^\s\p{Ll}+\s(?:the|a|an|this|these|our|its|their)\s/u.test(f.after),
  },
  SimplePastToPastParticiple: { area: 'grammar', say: (f) => `The form that fits here is “${f.fixes[0]}”.`, when: (f) => /^\p{Ll}+$/u.test(f.text) },
  AllowTo: {
    area: 'grammar',
    say: '“Allow to” needs someone in between, as in “allows us to see”. Or it is “allows seeing”.',
    when: (f) => /^allow(?:s|ed|ing)? to\s/.test(f.text),
    fix: () => [],
  },
  LetsConfusion: {
    area: 'grammar',
    say: '“Let” needs someone who does it: “let us”.',
    when: (f) => /^let$/i.test(f.text) && /^\s(?:assume|consider|define|denote by|suppose|recall|introduce|examine|look|see|start by|note)\s/.test(f.after),
    fix: (f) => [/^L/.test(f.text) ? 'Let us' : 'let us'],
  },
  ModalOf: { area: 'grammar', say: 'It is “have” and not “of”.' },
  WorthToDo: { area: 'grammar', say: 'After “worth” the verb ends in -ing.' },
  NounVerbConfusion: {
    area: 'grammar',
    say: '“Affect” is the verb, to have an influence. “Effect” is mostly the thing that comes of it.',
    when: (f) =>
      // "Temperature effects the result" is wrong, and "cutoff effects grow" is not. "To effect a change" is right too.
      /^effects?$/i.test(f.text)
        ? /^\s(?:the|a|an|this|these|those|our|its|their|all|both|each|every)\s/.test(f.after) &&
          !/^\s(?:a|an|the|this)\s(?:change|transition|transfer|conversion|cure)/.test(f.after) &&
          !/\b(?:the|an|no|this|of|side|feedback|same|main|net|small|large|strong|weak|such|any)\s$/i.test(f.before)
        : /^affect$/.test(f.text) && /\b(?:no|little|little to no|side|an|in)\s$/i.test(f.before),
  },
  PhrasalVerbAsCompoundNoun: {
    area: 'grammar',
    say: (f) => `“${f.text}” in one word is a thing. What somebody does is “${f.fixes[0]}”.`,
    when: (f) =>
      /^(?:speedup|setup|breakdown|lookup|cleanup|buildup|startup|shutdown|backup|login|rollout|scaleup|takeoff|checkout)$/.test(f.text) &&
      /\b(?:to|we|they|can|could|must|will|would|should|may)\s$/i.test(f.before) &&
      !/\b(?:prior|due|compared|similar|according|owing|related|respect|close|next|leads?|led|leading)\sto\s$/i.test(f.before) &&
      DETERMINER.test(f.after),
  },
  AdjectiveDoubleDegree: {
    area: 'grammar',
    say: (f) => `“${f.fixes[0]}” is enough.`,
    when: (f) =>
      /^(?:more|most) (?:larger|smaller|higher|better|faster|slower|easier|harder|stronger|weaker|bigger|longer|shorter|simpler|deeper|closer|largest|smallest|highest|lowest|best|fastest|easiest|strongest|closest|simplest)$/.test(
        f.text,
      ) && !/^-/.test(f.after),
    fix: (f) => [f.text.split(' ')[1]],
  },
  // ------------------------------------------------ set phrases
  DiscourseMarkers: {
    area: 'grammar',
    say: (f) => `A comma goes after “${f.text}” at the start of a sentence.`,
    when: (f) =>
      /^(?:However|Moreover|Furthermore|Nevertheless|For example|For instance|In addition|In contrast|As a result|In conclusion)$/.test(f.text) &&
      !/^\s(?:to|of|the|much|many|small|large|little|few|high|low|long|short|hard|difficult|$)/.test(f.after),
  },
  InspiredBy: { area: 'grammar', say: is('inspired by') },
  DespiteOf: { area: 'grammar', say: 'It is “despite”, or “in spite of”.' },
  InDetail: { area: 'grammar', say: is('in detail'), when: (f) => !/^\s(?:of|about|on|that|which)\s/.test(f.after) },
  StateOfTheArt: { area: 'grammar', say: is('state of the art') },
  AsFollows: { area: 'grammar', say: is('as follows') },
  AsEvidentBy: { area: 'grammar', say: 'It is “as evidenced by”, or “as is evident from”.' },
  ComprisesOf: { area: 'grammar', say: 'A thing comprises its parts, without “of”.' },
  DependOf: { area: 'grammar', say: 'What something depends on comes after “on”.' },
  ExceptOf: { area: 'grammar', say: 'It is “except” or “except for”.' },
  SupposedTo: { area: 'grammar', say: is('supposed to') },
  RiseTheQuestion: { area: 'grammar', say: 'Somebody raises a question. To “rise” is to go up by itself.' },
  LookForwardTo: { area: 'grammar', say: 'After “look forward to” the verb ends in -ing.' },
  SufficientEnough: { area: 'clarity', say: '“Sufficient” and “enough” say the same.' },
  ExtendOrExtent: { area: 'spelling', say: '“Extent” is how far something goes. To “extend” is to make it longer.' },
  BellowBelow: { area: 'spelling', say: 'To bellow is to shout. The place is “below”.' },
  TenantTenet: { area: 'spelling', say: 'A tenant pays rent. What people hold to be true is a “tenet”.' },
  RelayOnForRely: { area: 'spelling', say: 'To “relay” is to pass on. What fits here is “rely”.' },
  RedundantSuperlatives: { area: 'clarity', say: (f) => `“${f.text.split(/\s/).at(-1)}” is as far as it goes, without “${f.text.split(/\s/)[0]}”.` },
  AvoidAndAlso: { area: 'clarity', say: '“And” is enough.', when: (f) => /^and also$/i.test(f.text) },
  // ------------------------------------------------ one word or two
  ViceVersa: { area: 'spelling', say: is('vice versa') },
  Nowadays: { area: 'spelling', say: is('nowadays') },
  LikelyHood: { area: 'spelling', say: '“Likelihood” is one word.' },
  Furthermore: { area: 'spelling', say: '“Furthermore” is one word.', when: (f) => /^F/.test(f.text) || /^,/.test(f.after) },
  Nonetheless: { area: 'spelling', say: '“Nonetheless” is one word.' },
  Itself: { area: 'spelling', say: '“Itself” is one word.' },
  Without: { area: 'spelling', say: '“Without” is one word.', when: (f) => !/^-/.test(f.after) },
  Straightforward: { area: 'spelling', say: '“Straightforward” is one word.' },
  Widespread: { area: 'spelling', say: '“Widespread” is one word.', when: (f) => !/^\s(?:of|in|between|over)\s/.test(f.after) },
  OpenCompounds: {
    area: 'spelling',
    say: (f) => `“${f.fixes[0]}” is two words.`,
    when: (f) => /^(?:upto|infact|alot|aswell|inspite|eventhough|atleast|ofcourse|insofar as)$/i.test(f.text) && !!f.fixes[0],
  },
  CorrectNumberSuffix: { area: 'spelling', say: (f) => `This number ends in “${f.fixes[0]}”.`, when: (f) => /\d$/.test(f.before) },
};
/** Verbs in their plain form, with some short ones that the rules for papers don't need. */
const BASE_ANY_VERB = new Set([...BASE_ANY.values(), ...'see get find say use try learn build think run take make have do be put keep hold read'.split(' ')]);

/**
 * Words that nobody wants to be offered in a paper. Harper's dictionary has them, and some are one letter away from good words.
 * They are written with the letters shifted by thirteen, so that nobody has to read them here. A star stands for any ending.
 */
const NEVER =
  'nff nffrf nefr nefrf ohgg ohggf obbo obbof obbol obbovrf gvg gvgf gvggl gvggvrf pbpx pbpxf qvpx qvpxf cevpx cevpxf phag phagf gjng gjngf chffl chffvrf fuvg* ohyyfuvg* penc* shpx* fyhg* juber juberf ovgpu* onfgneq onfgneqf snt sntf snttbg* avtt* fcvp fcvpf xvxr xvxrf puvax puvaxf tbbx tbbxf pbba pbbaf qlxr qlxrf ergneq ergneqf jnax* cvff* sneg* gheq gheqf cbbc* cbea* frkl frkvre ubeal phz phzf phzzvat wvmm qvyqb qvyqbf ohttre* obyybpxf qnza* qhzonff* wnpxnff* nffubyr* ubbxre ubbxref qbhpur* ovzob* ubr ubrf fpuybat*';
/** These have their place in medicine, so they are offered where the paper has them already. */
const SELDOM =
  'oernfg oernfgf avccyr avccyrf cravf cravfrf cravyr intvan intvanf intvany nany nahf betnfz* betl betvrf rebgvp* frzra encr encrf encrq encvfg* encvat zbyrfg* frk frkhny* anxrq ahqr* fhvpvqr* jubevat fpebghz grfgvpyr* chovp erpghz erpgny travgny* vaprfg*';
const shifted = (s: string) => s.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 84) % 26) + 97));
const oneOf = (list: string) => new RegExp(`^(?:${shifted(list).replaceAll('*', '\\p{L}*').replaceAll(' ', '|')})$`, 'iu');
const RUDE = oneOf(NEVER);
const BLUNT = oneOf(SELDOM);
/** Whether something must not be offered. `has` says whether the paper uses a word itself. */
export const isRude = (words: string, has: (word: string) => boolean = () => false) =>
  words.includes('*') || words.split(/[^\p{L}]+/u).some((w) => RUDE.test(w) || (BLUNT.test(w) && !has(w.toLowerCase())));
