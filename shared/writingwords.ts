/** The words that the writing rules know. Kept apart from the rules, so that a word can be added without reading them. */

const list = (s: string) => s.trim().split(/\s+/);

/** Things that are counted in papers, in the singular. */
const COUNTED = list(`
  result value sample method model measurement experiment error effect parameter feature figure table equation section chapter term example
  function variable factor problem solution system structure state particle electron proton neutron atom molecule cell gene protein patient
  participant student user group test trial run point curve peak line signal image pixel frame layer network node edge graph algorithm program
  procedure step stage process mechanism approach technique tool instrument device detector sensor spectrometer component element unit quantity
  number property relation theorem lemma proof definition assumption condition constraint bound estimate prediction simulation calculation
  computation observation assessment finding conclusion question answer theory concept idea argument claim paper article study author reader
  reviewer reference citation dataset database file record entry field column row matrix vector tensor operator eigenvalue coefficient
  constant ratio fraction rate frequency wavelength amplitude period oscillation wave mode channel event interaction collision reaction
  transition symmetry correlation correlator fluctuation deviation difference change increase decrease trend pattern shape region area surface
  volume boundary interface domain range limit threshold scale factor weight mass charge spin energy level temperature pressure
  density distribution histogram spectrum index criterion phenomenon hypothesis analysis axis basis
  effort task goal aim reason cause source target object body part piece member type kind class category case scenario option strategy
  configuration setup lattice site link loop path trajectory orbit planet star galaxy material crystal film coating electrode battery circuit
  response stimulus subject score metric measure baseline benchmark classifier predictor kernel filter window block module package version
  contribution correction improvement advantage disadvantage limitation challenge issue application implementation requirement
`);
const PLURALS: Record<string, string> = {
  matrix: 'matrices',
  index: 'indices',
  spectrum: 'spectra',
  criterion: 'criteria',
  phenomenon: 'phenomena',
  hypothesis: 'hypotheses',
  analysis: 'analyses',
  axis: 'axes',
  basis: 'bases',
  stimulus: 'stimuli',
};
export const pluralOf = (w: string) => PLURALS[w] ?? (/(s|x|ch|sh)$/.test(w) ? `${w}es` : /[^aeiou]y$/.test(w) ? `${w.slice(0, -1)}ies` : `${w}s`);
/** Singular to plural, and back. */
export const PLURAL = new Map(COUNTED.map((w) => [w, pluralOf(w)]));
export const SINGULAR = new Map(COUNTED.map((w) => [pluralOf(w), w]));

const thirdOf = (v: string) =>
  ({ be: 'is', have: 'has', do: 'does', go: 'goes' })[v] ?? (/(s|x|ch|sh)$/.test(v) ? `${v}es` : /[^aeiou]y$/.test(v) ? `${v.slice(0, -1)}ies` : `${v}s`);
/** Verbs that no noun looks like, in neither form. "The model lead" could be about lead, but "the model shows" could not be about shows. */
const PLAIN_VERBS = list(`
  show suggest indicate give allow depend agree predict describe contain become remain require provide imply follow demonstrate reveal confirm
  seem appear consist include explain explore illustrate represent reproduce improve reduce produce apply assume consider correspond differ
  exist fail generate happen introduce involve lie obtain occur prove receive reflect satisfy vanish enable ensure exceed
  define determine compare converge diverge behave belong discuss evaluate examine extend identify investigate justify
  maintain neglect perform prevent recover reject relate rely replace take tell tend validate vary verify write make know see propose observe analyze analyse employ adopt achieve compute calculate derive solve minimize maximize optimize characterize
`);
/** Base form to the form with an s. */
export const THIRD = new Map([...new Set(PLAIN_VERBS)].map((v) => [v, thirdOf(v)]));
/** And back. */
export const BASE = new Map([...THIRD].map(([a, b]) => [b, a]));
/** These may also be nouns, which does no harm behind "it" and "we". */
const MORE_VERBS = list(
  'construct rise present list plot fit test sample model decay yield neglect exhibit support cover claim argue report state note conclude increase decrease change work use need help lead cause mean measure study find start stop move turn hold keep run set grow come look play call try focus aim',
);
export const THIRD_ANY = new Map([...THIRD, ...MORE_VERBS.map((v) => [v, thirdOf(v)] as const)]);
export const BASE_ANY = new Map([...THIRD_ANY].map(([a, b]) => [b, a]));

/** Before a thing that is counted, these leave its number to the word before them. */
export const COMMON_ADJECTIVES = list(
  'different new independent similar main other more small large separate additional possible common important recent previous distinct identical key major significant simple old such further good typical known unknown',
);

/** Wordy phrases and what says the same. */
export const WORDY: [string, string][] = [
  ['in order to', 'to'],
  ['so as to', 'to'],
  ['due to the fact that', 'because'],
  ['owing to the fact that', 'because'],
  ['because of the fact that', 'because'],
  ['on account of the fact that', 'because'],
  ['in view of the fact that', 'because'],
  ['in light of the fact that', 'because'],
  ['by virtue of the fact that', 'because'],
  ['for the reason that', 'because'],
  ['in spite of the fact that', 'although'],
  ['despite the fact that', 'although'],
  ['regardless of the fact that', 'although'],
  ['at this point in time', 'now'],
  ['at the present time', 'now'],
  ['at the current time', 'now'],
  ['in the event that', 'if'],
  ['on the condition that', 'if'],
  ['under circumstances in which', 'when'],
  ['for the purpose of', 'for'],
  ['with the purpose of', 'for'],
  ['a large number of', 'many'],
  ['a great number of', 'many'],
  ['a great deal of', 'much'],
  ['a small number of', 'a few'],
  ['a sufficient number of', 'enough'],
  ['a sufficient amount of', 'enough'],
  ['an insufficient number of', 'too few'],
  ['the vast majority of', 'most'],
  ['the majority of', 'most'],
  ['has the ability to', 'can'],
  ['have the ability to', 'can'],
  ['has the capability to', 'can'],
  ['have the capability to', 'can'],
  ['is capable of being', 'can be'],
  ['are capable of being', 'can be'],
  ['is able to', 'can'],
  ['are able to', 'can'],
  ['prior to', 'before'],
  ['previous to', 'before'],
  ['subsequent to', 'after'],
  ['at the conclusion of', 'after'],
  ['in the course of', 'during'],
  ['during the course of', 'during'],
  ['in close proximity to', 'near'],
  ['with the exception of', 'except for'],
  ['in a manner similar to', 'like'],
  ['in a similar manner to', 'like'],
  ['in an accurate manner', 'accurately'],
  ['in an efficient manner', 'efficiently'],
  ['in a timely manner', 'promptly'],
  ['on a daily basis', 'daily'],
  ['on a regular basis', 'regularly'],
  ['make a decision', 'decide'],
  ['made a decision', 'decided'],
  ['make an assumption', 'assume'],
  ['made an assumption', 'assumed'],
  ['make a comparison of', 'compare'],
  ['made a comparison of', 'compared'],
  ['make an attempt to', 'try to'],
  ['made an attempt to', 'tried to'],
  ['make use of', 'use'],
  ['makes use of', 'uses'],
  ['made use of', 'used'],
  ['making use of', 'using'],
  ['conduct an analysis of', 'analyze'],
  ['perform an analysis of', 'analyze'],
  ['performed an analysis of', 'analyzed'],
  ['conducted an analysis of', 'analyzed'],
  ['carry out an analysis of', 'analyze'],
  ['carried out an analysis of', 'analyzed'],
  ['conduct an investigation of', 'investigate'],
  ['conducted an investigation of', 'investigated'],
  ['conducted an investigation into', 'investigated'],
  ['perform a measurement of', 'measure'],
  ['performed a measurement of', 'measured'],
  ['carried out a measurement of', 'measured'],
  ['provide a description of', 'describe'],
  ['provides a description of', 'describes'],
  ['give an explanation of', 'explain'],
  ['gives an explanation of', 'explains'],
  ['give an indication of', 'indicate'],
  ['gives an indication of', 'indicates'],
  ['has an effect on', 'affects'],
  ['have an effect on', 'affect'],
  ['had an effect on', 'affected'],
  ['has an impact on', 'affects'],
  ['have an impact on', 'affect'],
  ['had an impact on', 'affected'],
  ['is in agreement with', 'agrees with'],
  ['are in agreement with', 'agree with'],
  ['is dependent on', 'depends on'],
  ['are dependent on', 'depend on'],
  ['is indicative of', 'indicates'],
  ['are indicative of', 'indicate'],
  ['come to the conclusion', 'conclude'],
  ['came to the conclusion', 'concluded'],
  ['give consideration to', 'consider'],
  ['take into consideration', 'consider'],
  ['taking into consideration', 'considering'],
  ['each and every', 'every'],
  ['first and foremost', 'first'],
  ['until such time as', 'until'],
  ['in the near future', 'soon'],
  ['whether or not', 'whether'],
  ['the question as to whether', 'whether'],
  ['the question of whether', 'whether'],
  ['as to whether', 'whether'],
  ['the reason is because', 'the reason is that'],
  ['the reason why is that', 'the reason is that'],
  ['the reason for this is because', 'the reason is that'],
  ['is of great importance', 'is important'],
  ['is of importance', 'is important'],
  ['are of importance', 'are important'],
  ['of a complex nature', 'complex'],
  ['completely finished', 'finished'],
  ['completely eliminate', 'eliminate'],
  ['completely eliminates', 'eliminates'],
  ['completely eliminated', 'eliminated'],
  ['completely identical', 'identical'],
  ['absolutely essential', 'essential'],
  ['absolutely necessary', 'necessary'],
  ['end result', 'result'],
  ['final outcome', 'outcome'],
  ['past history', 'history'],
  ['future plans', 'plans'],
  ['advance planning', 'planning'],
  ['basic fundamentals', 'fundamentals'],
  ['basic essentials', 'essentials'],
  ['various different', 'various'],
  ['brief summary', 'summary'],
  ['close proximity', 'proximity'],
  ['general consensus', 'consensus'],
  ['new innovation', 'innovation'],
  ['new innovations', 'innovations'],
  ['joint collaboration', 'collaboration'],
  ['combine together', 'combine'],
  ['combined together', 'combined'],
  ['connected together', 'connected'],
  ['joined together', 'joined'],
  ['repeat again', 'repeat'],
  ['repeated again', 'repeated'],
  ['still remains', 'remains'],
  ['still remain', 'remain'],
  ['summarize briefly', 'summarize'],
  ['round in shape', 'round'],
  ['small in size', 'small'],
  ['large in size', 'large'],
  ['few in number', 'few'],
  ['red in color', 'red'],
  ['period of time', 'period'],
  ['utilize', 'use'],
  ['utilizes', 'uses'],
  ['utilized', 'used'],
  ['utilizing', 'using'],
  ['utilise', 'use'],
  ['utilises', 'uses'],
  ['utilised', 'used'],
  ['utilising', 'using'],
  ['utilization of', 'use of'],
];
/** Openings that can go. The sentence starts with what comes behind them. */
export const EMPTY = [
  'it is important to note that',
  'it is interesting to note that',
  'it is worth noting that',
  'it is worth mentioning that',
  'it is worthwhile to note that',
  'it should be noted that',
  'it should be mentioned that',
  'it must be noted that',
  'it can be noted that',
  'it is noted that',
  'it is noteworthy that',
  'it should be pointed out that',
  'it is to be noted that',
  'note the fact that',
  'as a matter of fact,',
  'needless to say,',
  'for all intents and purposes,',
  'it goes without saying that',
];

/** What a sentence says when it leans on studies that it doesn't name. */
export const CLAIMS =
  /\b(it is (?:well|widely|generally|commonly) (?:known|accepted|believed|agreed|recognized|recognised|established|understood) that|(?<!\b(?:our|these|those|the|their|both|two|three|such) )(?:many |several |numerous |recent |previous |earlier |some )?(?:studies|researchers|scientists|experts) (?:have (?:shown|found|demonstrated|suggested|reported|proven|argued)|show|agree|believe|suggest)(?: that)?|(?<!\b(?:our|this|the|their) )(?:previous |recent |earlier |past )?research (?:shows|has shown|suggests|has demonstrated|indicates|has found)(?: that)?|it has (?:often |long |frequently |previously )?been (?:shown|demonstrated|reported|proven|suggested|argued) that)/giu;

/** Everybody knows these, so nobody explains them. */
export const KNOWN_SHORT = new Set(
  list(`DNA RNA USA US UK EU UN PDF URL HTTP HTTPS HTML XML JSON CSV API CPU GPU TPU RAM ROM USB SSD IEEE ACM APS AIP NASA ESA CERN NSF NIH DOE DOI ISBN
  ISSN ISO GPS LED AI RMS PHD OK SI UTC GMT AM PM TV FM AC DC ID IP PC IT CD DVD COVID SARS HIV AIDS WWW ASCII SQL GNU MIT BSD ORCID ANSI NIST UNESCO WHO
  AND OR NOT IF THEN ELSE NO YES THE ALL TODO FIXME NOTE TITLE AUTHOR NB PS FAQ CEO BC AD CE BCE USD EUR GBP JPEG PNG GIF
  RSA AES SHA SVG TIFF ZIP TCP UDP SSH FTP SSL TLS GUI IDE SDK CLI OS PDA CAD FPGA ASIC SIMD CUDA MPI OPENMP BLAS LAPACK FFTW MATLAB SPSS SAS STATA FORTRAN COBOL LISP BASIC
  UNIX LINUX NUMA DARPA IBM AMD NVIDIA ARM MRI CT PCR ATP CRISPR NCBI EMBL EBI GENBANK BLAST CDC FDA EPA NOAA USGS NCAR ECMWF IPCC OECD IMF GDP NATO OPEC NGO
  LIGO ALMA HST JWST ESO SDSS NRAO GAIA LHC ATLAS CMS ALICE SLAC DESY KEK BNL FNAL ITER ETH EPFL MIT UCLA CNRS INRIA DFG EPSRC ERC NWO JSPS RGB CMYK HDR
  KB MB GB TB PB AU
  UV IR NMR XRD SEM TEM AFM CCD CMOS SQUID PVC ANOVA ANCOVA CI SD SE NS MCMC LIDAR RADAR LASER MASER SONAR QR LU NP CV PI PHYS LETT REV PROC`),
);

/** What is written one way in the US and another in the UK. With `only`, just that side tells anything: "program" is right in both. */
const OUR = list('behavi col fav hon lab neighb vap harb rum tum od endeav hum flav arm vig sav clam cand rig');
const forms = (us: string, uk: string, ends = '') => ends.split('|').map((e) => [us + e, uk + e] as const);
export const US_UK: (readonly [us: string, uk: string, only?: 'uk'])[] = [
  ...OUR.flatMap((s) => forms(`${s}or`, `${s}our`, '|s|ed|ing')),
  ...forms('behavior', 'behaviour', 'al|ally'),
  ...forms('color', 'colour', 'ful|less|bar|map|maps'),
  ...forms('favor', 'favour', 'able|ably|ite|ites'),
  ...forms('neighbor', 'neighbour', 'hood|hoods'),
  ...forms('labor', 'labour', 'er|ers'),
  ...forms('center', 'centre', '|s'),
  ['centered', 'centred'],
  ['centering', 'centring'],
  ['centerline', 'centreline'],
  ...forms('theater', 'theatre', '|s'),
  ...forms('fiber', 'fibre', '|s'),
  ...forms('caliber', 'calibre', ''),
  ...forms('liter', 'litre', '|s'),
  ...forms('meter', 'metre', '|s').map(([a, b]) => [a, b, 'uk'] as [string, string, 'uk']),
  ...forms('kilometer', 'kilometre', '|s'),
  ...forms('centimeter', 'centimetre', '|s'),
  ...forms('millimeter', 'millimetre', '|s'),
  ...forms('micrometer', 'micrometre', '|s').map(([a, b]) => [a, b, 'uk'] as [string, string, 'uk']),
  ...forms('nanometer', 'nanometre', '|s'),
  ...['anal', 'catal', 'paral', 'electrol', 'hydrol'].flatMap((s) => forms(`${s}yz`, `${s}ys`, 'e|ed|ing|er|ers')),
  ...forms('gray', 'grey', '|s|ish'),
  ...forms('grayscale', 'greyscale', ''),
  ...[
    'model',
    'label',
    'travel',
    'cancel',
    'signal',
    'level',
    'channel',
    'fuel',
    'tunnel',
    'pencil',
    'dial',
    'marvel',
    'counsel',
    'quarrel',
    'total',
    'unravel',
    'relabel',
  ].flatMap((s) => forms(s, `${s}l`, 'ed|ing')),
  ...forms('modeler', 'modeller', '|s'),
  ...forms('traveler', 'traveller', '|s'),
  ...forms('defense', 'defence', '|s'),
  ...forms('offense', 'offence', '|s'),
  ['license', 'licence', 'uk'],
  ['licenses', 'licences', 'uk'],
  ['program', 'programme', 'uk'],
  ['programs', 'programmes', 'uk'],
  ...forms('artifact', 'artefact', '|s'),
  ...forms('skeptic', 'sceptic', '|s|al|ism'),
  ['aluminum', 'aluminium'],
  ['sulfur', 'sulphur', 'uk'],
  ...forms('catalog', 'catalogue', '|s'),
  ...forms('mold', 'mould', '|s|ed|ing'),
  ...forms('fulfill', 'fulfil', '|s'),
  ...forms('fulfillment', 'fulfilment', ''),
  ...forms('hemoglobin', 'haemoglobin', ''),
  ...forms('anemia', 'anaemia', ''),
  ...forms('pediatric', 'paediatric', ''),
  ...forms('maneuver', 'manoeuvre', '|s'),
  ...forms('pretense', 'pretence', ''),
  ['favorably', 'favourably'],
  ...forms('unfavor', 'unfavour', 'able|ably'),
  ...forms('color', 'colour', 'ize|ized|ization|ation'),
  ...forms('milliliter', 'millilitre', '|s'),
  ...forms('epicenter', 'epicentre', '|s'),
  ...forms('enrollment', 'enrolment', '|s'),
  ...forms('anesthe', 'anaesthe', 'sia|tic|tics|tist|tists|tized'),
  ...forms('anemi', 'anaemi', 'c'),
  ...forms('leukemia', 'leukaemia', '|s'),
  ...forms('ischemi', 'ischaemi', 'a|c'),
  ...forms('septicemia', 'septicaemia', ''),
  ...forms('hemorrhag', 'haemorrhag', 'e|es|ic'),
  ...forms('hemato', 'haemato', 'logy|logical|logic|crit|poietic'),
  ...forms('hemophilia', 'haemophilia', '|c|cs'),
  ...forms('hemodynamic', 'haemodynamic', '|s'),
  ...forms('hemodialysis', 'haemodialysis', ''),
  ...forms('gynecolog', 'gynaecolog', 'y|ical|ist|ists'),
  ...forms('orthopedic', 'orthopaedic', '|s'),
  ...forms('pediatrician', 'paediatrician', '|s'),
  ...forms('etiolog', 'aetiolog', 'y|ies|ical'),
  ...forms('estrogen', 'oestrogen', '|s|ic'),
  ...forms('edema', 'oedema', '|s'),
  ...forms('esophag', 'oesophag', 'us|eal'),
  ...forms('fetus', 'foetus', '|es'),
  ...forms('feces', 'faeces', ''),
  ...forms('fecal', 'faecal', ''),
  ...forms('diarrhea', 'diarrhoea', '|l'),
  ...forms('paleo', 'palaeo', 'ntology|ntological|climate|magnetic'),
  ...forms('goiter', 'goitre', '|s'),
  ...forms('counsel', 'counsell', 'or|ors'),
  ...forms('remodel', 'remodell', 'ed|ing'),
  ['analyzable', 'analysable'],
  ...forms('distill', 'distil', '|s'),
  ...forms('enroll', 'enrol', '|s'),
  ...forms('unlabel', 'unlabell', 'ed'),
  ...forms('sulfate', 'sulphate', '|s').map(([a, b]) => [a, b, 'uk'] as [string, string, 'uk']),
  ...forms('mollusk', 'mollusc', '|s'),
  ...forms('plow', 'plough', '|s|ed|ing'),
  ['somber', 'sombre'],
  ['mustache', 'moustache'],
];

/** Both are right on either side of the ocean, and a paper takes one of them. */
export const EITHER: [string, string][] = [
  ['toward', 'towards'],
  ['among', 'amongst'],
  ['while', 'whilst'],
  ['acknowledgment', 'acknowledgement'],
  ['acknowledgments', 'acknowledgements'],
  ['judgment', 'judgement'],
  ['focused', 'focussed'],
  ['focusing', 'focussing'],
  ['aging', 'ageing'],
  ['sizable', 'sizeable'],
  ['usable', 'useable'],
  ['advisor', 'adviser'],
  ['learned', 'learnt'],
  ['formulas', 'formulae'],
  ['appendices', 'appendixes'],
];

/** Words in -ise that are written with an s everywhere. */
export const ALWAYS_ISE =
  /^(surm|adv|exerc|rev|comprom|surpr|prom|prec|otherw|ra|no|po|compr|dev|superv|enterpr|expert|conc|disgu|improv|telev|merchand|franch|likew|parad|prem|treat|r|w|ar|ev|telesc|circumc|exc|inc|dem|desp|repr|appr|chast|clockw|counterclockw|anticlockw|stepw|pairw|piecew|elementw|pointw|componentw|layerw|bra|pra|cru|bru|mort|adverb|v|d|gu|pro|po|poi|noi|voi|choi|mal|val|tortoi|turquoi?|\w*w)$/;
/** Two words that are often written as one, or with a hyphen. */
export const OPEN_PAIRS = list(
  'data-set time-step wave-function work-flow band-width back-ground test-bed cross-section web-site life-time e-mail on-line off-line co-author sub-section sub-set data-base time-scale length-scale quasi-particle',
);
