// Sorter ideas the lab (tools/qa/sorter-lab.mjs) scores side by side. Each entry is a set of switches
// for categorizer.js's LAB object. `base` ({}) is the engine before SHIPPED (the switches the app runs
// with since December 2026, r2-nb-soft); `shipped` is the engine as it ships. An idea earns a place in
// the engine only when it helps on the person's own library (the scorecard on their export), not just
// on the synthetic suites.
import { SHIPPED } from '../../keepsake/src/shared/categorizer.js';
//
// vocab-*: the built-in topic and shopping vocabulary (keepsake/src/shared/topic-vocab.js).
const VOCAB_ALL = { vocabAliases: true, vocabWords: true, vocabTrim: true, vocabTopics: true, vocabJoin: true, vocabTax: true, vocabSocial: true };
export const VARIANTS = {
  base: {},
  shipped: SHIPPED,
  // The engine up to build 85: without the two switches rolling.mjs led to (kindPlaces, tileRun).
  'shipped-85': (({ kindPlaces, tileRun, ...rest }) => rest)(SHIPPED),
  // The shipped switches with the light stemmer, which the app left out (see categorizer.js SHIPPED). Shipping
  // it would mean rewriting each library's learned words once (they are written unstemmed).
  'shipped-stem': { ...SHIPPED, stem: true },
  // When to file and when to leave in Review (tools/qa/calibration-curve.mjs prints the trade-off).
  // A post filed on one word only, however many fields it shows in, waits in Review.
  'calibration-single': { calSingleWord: true },
  // Confidence from how many different words agree and how far ahead the pick is, not from points.
  'calibration-breadth': { calBreadth: [0.6, 0.85, 0.92, 0.96] },
  // The same, with a learned word counting only when it carries at least 1.5 points.
  'calibration-breadth-strict': { calBreadth: [0.6, 0.85, 0.92, 0.96], minLearned: 1.5 },
  // Built-in words for one place, learned words for another: Review.
  'calibration-disagree': { calDisagree: 2 },
  // A collection recently corrected out of (wrong filings you moved) needs more to file.
  'calibration-outs': { calOuts: { each: 0.05, max: 0.15, window: 50 } },
  // A catch-all collection (most of its learned words shared) files only on three different words.
  'calibration-catchall': { calCatchAll: { share: 0.6, words: 3 } },
  // The plain bar moved up, for comparison.
  'calibration-bar80': { calShift: 0.05 },
  'calibration-bar85': { calShift: 0.10 },
  // Combinations.
  'calibration-single-outs': { calSingleWord: true, calOuts: { each: 0.05, max: 0.15, window: 50 } },
  'calibration-breadth-outs': { calBreadth: [0.6, 0.85, 0.92, 0.96], calOuts: { each: 0.05, max: 0.15, window: 50 } },
  'calibration-breadth-all': { calBreadth: [0.6, 0.85, 0.92, 0.96], calOuts: { each: 0.05, max: 0.15, window: 50 }, calCatchAll: { share: 0.6, words: 3 } },
  'vocab-aliases': { vocabAliases: true },
  'vocab-words': { vocabWords: true },
  'vocab-trim': { vocabTrim: true },
  'vocab-topics': { vocabTopics: true },
  'vocab-curious': { vocabCurious: true },
  'vocab-tokens': { vocabTokens: true },
  'vocab-join': { vocabWords: true, vocabJoin: true },
  'vocab-borrow': { vocabAliases: true, vocabBorrow: true },
  'vocab-tax': { vocabTax: true },
  'vocab-social': { vocabSocial: true },
  'vocab-fade': { vocabFade: 40 },
  'vocab-names': { vocabAliases: true, vocabTopics: true, vocabTax: true },
  'vocab-all': VOCAB_ALL,
  'vocab-all-borrow': { ...VOCAB_ALL, vocabBorrow: true },
  'vocab-all-fade': { ...VOCAB_ALL, vocabFade: 40 },
  'vocab-all-fade120': { ...VOCAB_ALL, vocabBorrow: true, vocabFade: 120, vocabFadeTo: 2.5 },
  'vocab-best-notrim': { ...VOCAB_ALL, vocabBorrow: true, vocabTrim: false },
  'vocab-best-notopics': { ...VOCAB_ALL, vocabBorrow: true, vocabTopics: false },
  'vocab-best-nosocial': { ...VOCAB_ALL, vocabBorrow: true, vocabSocial: false },
  // The candidate: everything that helped or is a first-principles safety fix, without the Products topic
  // (it filed one real save wrongly into Nice products) and without fading (it lost right answers warm).
  'vocab-best': { ...VOCAB_ALL, vocabBorrow: true, vocabTopics: ['Road trip'] },
  'vocab-best-tokens': { ...VOCAB_ALL, vocabBorrow: true, vocabTokens: true, vocabCurious: true },
  // How text becomes terms (keepsake/src/shared/terms.js).
  'text-stem': { stem: true }, // -ing / -ed stripped after the plural stripper
  'text-emoji': { emoji: 'field' }, // topical emoji as words, in a field of their own
  'text-emoji-laugh': { emoji: 'field', laugh: true }, // … and laughing faces as "funny"
  'text-emoji-inline': { emoji: 'inline' }, // topical emoji spelled out inside every field
  'text-foreign': { foreign: true }, // es/pt/fr/it/de function words never learned
  'text-gloss': { gloss: true }, // foreign topical words → the English word a topic knows (+ "jajaja")
  'text-hashsplit': { hashsplit: true }, // "#promptengineering" → "prompt engineering"
  'text-units': { units: true }, // "30min", "200g", "3x10" are not words
  'text-urls': { urls: true, mentions: 'drop' }, // links and @mentions in captions are not words
  'text-cap-long': { capPick: 'long', capChars: 1000 }, // caption words to learn: longest first, whole caption
  'text-cap-recur': { capPick: 'recur', capChars: 1000 }, // … words that recur in the library first
  'text-cap-rare': { capPick: 'rare', capChars: 1000 }, // … rarest recurring words first
  'text-cap-20': { capTerms: 20, capChars: 1000 }, // first 20 caption words instead of 12
  // Together.
  'text-mix': { stem: true, emoji: 'inline', foreign: true, gloss: true, hashsplit: true },
  'text-mix-laugh': { stem: true, emoji: 'inline', laugh: true, foreign: true, gloss: true, hashsplit: true },
  'text-mix-field': { stem: true, emoji: 'field', laugh: true, foreign: true, gloss: true, hashsplit: true },
  'text-mix-all': { stem: true, emoji: 'inline', laugh: true, foreign: true, gloss: true, hashsplit: true, units: true, urls: true, mentions: 'drop', capPick: 'recur', capChars: 1000 },
};

// Exemplars: the past saves most like this one, and where they went (categorizer.js exemplarVote).
// Every one keeps prefs.exemplars (exemplars: true); they differ in how the neighbours' vote is used.
// Shared: neighbours share two telling words or the account (exMinShared 2), the 8 nearest vote (exK),
// a move you made counts double (exMoveW), and the share carries 0.5 of doubt (exSmooth).
const EX = { exemplars: true, exK: 8, exMoveW: 2, exSmooth: 0.5 };
Object.assign(VARIANTS, {
  'exemplars-store': { exemplars: true }, // kept but unused: the cost of keeping them
  'exemplars-tiles': { ...EX, exRerank: 0.5 }, // Review's tiles reordered by the vote
  'exemplars-veto': { ...EX, exVeto: 0.6 }, // a sure-looking pick the neighbours disagree with waits in Review
  'exemplars-boost': { ...EX, exBoost: 8 }, // the vote added to each collection's score
  'exemplars-agree': { ...EX, exAgree: 0.8 }, // an unsure pick the neighbours all back is filed
  'exemplars-tiles-veto': { ...EX, exRerank: 0.5, exVeto: 0.6 },
  // Single shared words count as likeness too (shown to be noise on the synthetic suites).
  'exemplars-tiles-1word': { ...EX, exMinShared: 1, exRerank: 0.5 },
});

Object.assign(VARIANTS, {
  // Matching beyond exact words (categorizer.js: fuzzyReach, bridgeReach, kindReach).
  'cooccur-family': { fuzzy: { family: true } },
  'cooccur-edit': { fuzzy: { edit: true } },
  'cooccur-split': { fuzzy: { split: true } },
  'cooccur-join': { fuzzy: { join: true } },
  'cooccur-fuzzy': { fuzzy: true },
  'cooccur-bridge': { bridge: true },
  'cooccur-kind': { kindBridge: true },
  'cooccur-all': { fuzzy: true, bridge: true, kindBridge: true },
});
const sweep = (f) => ({ fuzzy: true, bridge: true, kindBridge: true, factors: { family: f, edit: f * 0.7, split: f * 0.7, join: f, bridge: f, kind: f } });
VARIANTS['cooccur-all-x2'] = sweep(1.4);
VARIANTS['cooccur-all-x4'] = sweep(2.8);
VARIANTS['cooccur-kind-x3'] = { kindBridge: true, factors: { kind: 1.5 } };
VARIANTS['cooccur-bridge-x3'] = { bridge: true, factors: { bridge: 1.5 } };
VARIANTS['cooccur-groups'] = { groups: true };
VARIANTS['cooccur-groups1'] = { groups: true, groupWeight: 1 };
VARIANTS['cooccur-gbridge'] = { bridge: 'groups' };
VARIANTS['cooccur-gbridge-x3'] = { bridge: 'groups', factors: { bridge: 1.5 } };
VARIANTS['cooccur-mix'] = { fuzzy: true, groups: true, bridge: 'groups', kindBridge: true };
VARIANTS['cooccur-mix-x2'] = { fuzzy: true, groups: true, bridge: 'groups', kindBridge: true, factors: { bridge: 1, kind: 1 } };
VARIANTS['cooccur-groups15'] = { groups: true, groupWeight: 1.5 };
VARIANTS['cooccur-rec'] = { fuzzy: true, groups: true, groupWeight: 1, bridge: 'groups' };

// Hashtags (categorizer.js, "hashtags (lab)"):
//   hashtagSegment  split squashed tags into words (#mealprepideas -> meal prep ideas) into a hashtags field
//   hashtagGeneric  drop feed-only tags (#fyp, #explorepage, #photooftheday)
//   hashtagField    move tags out of the caption/description into their own field (squashed + split)
//   hashtagWeight   that field's weight (caption is 1.2)
//   hashtagUserDict learned words also split tags (classify only; learning uses the built-in words)
//   hashtagLearn    learn a tag's words too, not only the squashed tag
//   hashtagLeading / hashtagNames / hashtagIdentity  a tag counts like the title for the post gate /
//                   collection-name matches / identity evidence
//   hashtagCaptionDict  the post's own caption words also split its tags
// (text-hashsplit is another way to split tags: into a `tagwords` field, with the built-in words only.)
const seg = { hashtagSegment: true, hashtagGeneric: true };
const field = { hashtagField: true, hashtagSegment: true, hashtagGeneric: true };
Object.assign(VARIANTS, {
  'hashtags-seg': { ...seg },
  'hashtags-seg-w2': { ...seg, hashtagWeight: 2 },
  'hashtags-seg-dict': { ...seg, hashtagUserDict: true },
  'hashtags-seg-learn': { ...seg, hashtagUserDict: true, hashtagLearn: true },
  'hashtags-field': { ...field },
  'hashtags-field-w2': { ...field, hashtagWeight: 2 },
  'hashtags-field-learn': { ...field, hashtagUserDict: true, hashtagLearn: true },
  'hashtags-field-lead': { ...field, hashtagUserDict: true, hashtagLearn: true, hashtagLeading: true },
  'hashtags-field-names': { ...field, hashtagUserDict: true, hashtagLearn: true, hashtagNames: true },
  'hashtags-field-all': { ...field, hashtagUserDict: true, hashtagLearn: true, hashtagLeading: true, hashtagNames: true, hashtagIdentity: true },
  'hashtags-field-all-w15': { ...field, hashtagUserDict: true, hashtagLearn: true, hashtagLeading: true, hashtagNames: true, hashtagIdentity: true, hashtagWeight: 1.5 },
  'hashtags-field-all-w2': { ...field, hashtagUserDict: true, hashtagLearn: true, hashtagLeading: true, hashtagNames: true, hashtagIdentity: true, hashtagWeight: 2 },
  'hashtags-field-all-w3': { ...field, hashtagUserDict: true, hashtagLearn: true, hashtagLeading: true, hashtagNames: true, hashtagIdentity: true, hashtagWeight: 3 },
  'hashtags-field-learn-w2': { ...field, hashtagUserDict: true, hashtagLearn: true, hashtagWeight: 2 },
  'hashtags-field-learn-cap-w2': { ...field, hashtagUserDict: true, hashtagCaptionDict: true, hashtagLearn: true, hashtagWeight: 2 },
});

Object.assign(VARIANTS, {
  // Numeric knobs (tools/qa/sorter-search.mjs). A move out of Review teaches 1.5x a move instead of 3x:
  // one correction no longer outweighs six saves already filed, so its everyday words stop pulling
  // unrelated posts after it. The only knob that moved the scorecard path by more than a save or two.
  'weights-s15': { lesson: { strong: 1.5 } },
  // ...with a post's first line counting a little less against the rest of its caption.
  'weights-s15t25': { lesson: { strong: 1.5 }, fieldWeights: { title: 2.5 } },
  // ...or with a stricter confidence (fewer filed, fewer wrong).
  'weights-k4s15': { confidenceK: 4, lesson: { strong: 1.5 } },
  // The synthetic suites' own best (greedy descent), for contrast: it files one more save wrong on the export.
  'weights-t25r2': { fieldWeights: { title: 2.5 }, kwWeight: { regular: 2 } },
});

Object.assign(VARIANTS, {
  // The order of the tiles when the sorter isn't sure (categorizer.js labTiles / tilePriors). None of
  // these changes where a save is filed; only `alternatives` (and Review's `suggested`).
  'ranking-same': { tiles: true }, // the lab path with nothing on: must equal base
  // Pad to three of your collections, past the evidence, with the ones you file into most (prior):
  // mass = what each collection learned; creator = from accounts only; recent = your latest moves;
  // mix = mass + half of recent. Padded tiles carry prior: true and score 0.
  'ranking-fill-mass': { tiles: true, tileFill: 3, tilePrior: 'mass' },
  'ranking-fill-creator': { tiles: true, tileFill: 3, tilePrior: 'creator' },
  'ranking-fill-recent': { tiles: true, tileFill: 3, tilePrior: 'recent' },
  'ranking-fill-mix': { tiles: true, tileFill: 3, tilePrior: 'mix' },
  // The prior inside the evidence too: equal scores to the bigger collection (tie), to the smaller
  // (tieinv), or every score nudged toward (rerank) or away from (neg) the bigger ones. All lost first tiles.
  'ranking-tie': { tiles: true, tileTieBreak: 1, tilePrior: 'mass' },
  'ranking-fill-tieinv': { tiles: true, tileFill: 3, tilePrior: 'mass', tileTieBreak: -1 },
  'ranking-fill-rerank02': { tiles: true, tileFill: 3, tilePrior: 'mix', tileRerank: 0.2 },
  'ranking-fill-neg02': { tiles: true, tileFill: 3, tilePrior: 'mass', tileRerank: -0.2 },
});

Object.assign(VARIANTS, {
  // Learned-word pulls as probabilities (categorizer.js nbWeight), on the old 0..6 scale.
  'nb-llr': { nb: true, nbMode: 'llr' }, // smoothed log-likelihood ratio, one collection vs the rest
  'nb-llr-a1': { nb: true, nbMode: 'llr', nbAlpha: 1 }, // more smoothing: a word seen once counts less
  'nb-llrshare': { nb: true, nbMode: 'llrshare' }, // the ratio, split by the share as today
  'nb-idf': { nb: true, nbMode: 'idf' }, // today's pull times IDF over collections
  'nb-mass': { nb: true, nbMode: 'mass' }, // today's pull, share measured relative to collection size
  'nb-post': { nb: true, nbMode: 'post' }, // today's weight times smoothed P(c|t) with base-rate priors
  'nb-info': { nb: true, nbMode: 'info', nbScale: 6 }, // P(c|t) times the word's information (KL from base rates)
  // All learned words scored together as multinomial naive Bayes with base-rate priors (nbPosterior).
  'nb-full': { nbFull: true, nbK: 30, nbTempK: 5 }, // in place of the word-by-word pulls
  'nb-tiles': { nbRank: 'tiles' }, // only reorders the Review tiles
  'nb-veto': { nbVeto: 0.25 }, // a filing the posterior gives under 25% waits in Review
});

Object.assign(VARIANTS, {
  // What gets learned and how much (categorizer.js, "lab switches for what is learned").
  // Counts kept past the cap of 6 (the pull is still capped when scoring), so frequency survives.
  'learning-uncapped': { learnStoreCap: Infinity },
  'learning-cap12': { learnStoreCap: 12 },
  'learning-cap24': { learnStoreCap: 24 },
  'learning-cap24-norm05': { learnStoreCap: 24, learnNorm: 0.5 },
  // The same for a library that already learned under the cap of 6: its capped words recounted once.
  'learning-cap24-norm05-upgrade': { learnStoreCap: 24, learnNorm: 0.5, learnUpgrade: true },
  // A library that already learned, with only the normalization (no recount): what it gets at once.
  'learning-cap24-norm05-noupgrade': { learnStoreCap: 24, learnNorm: 0.5, learnUpgrade: true, learnUpgradeSkip: true },
  'learning-cap24-norm1': { learnStoreCap: 24, learnNorm: 1 },
  'learning-cap48-norm05': { learnStoreCap: 48, learnNorm: 0.5 },
  'learning-uncapped-norm1': { learnStoreCap: Infinity, learnNorm: 1 },
  'learning-cap24-moveout-half': { learnStoreCap: 24, learnMoveOutShare: 0.5 },
  'learning-uncapped-kinds': { learnStoreCap: Infinity, learnKindsCap: Infinity },
  // Big collections drowning small ones: weights read relative to each collection's learned mass.
  'learning-norm05': { learnNorm: 0.5 },
  'learning-norm1': { learnNorm: 1 },
  'learning-norm05-mag': { learnNorm: 0.5, learnNormMag: true },
  'learning-uncapped-norm05': { learnStoreCap: Infinity, learnNorm: 0.5 },
  // Stronger negative evidence: a move takes the whole lesson, or half the word's weight, from where it left.
  'learning-moveout1': { learnMoveOut: 1 },
  'learning-moveout-half': { learnMoveOutShare: 0.5 },
  'learning-uncapped-moveout-half': { learnStoreCap: Infinity, learnMoveOutShare: 0.5 },
  // Saves the app placed and you never corrected teach less (or more) than ones you placed.
  'learning-auto025': { learnAutoWeight: 0.25 },
  'learning-auto1': { learnAutoWeight: 1 },
  'learning-checked1': { learnCheckedWeight: 1 },
  'learning-auto025-checked1': { learnAutoWeight: 0.25, learnCheckedWeight: 1 },
  // Prefs kept bounded: at most this many learned words.
  'learning-max4000': { learnMaxTerms: 4000 },
  'learning-max2500': { learnMaxTerms: 2500 },
});

// creator-*: who posted it. creatorCalib weighs an account by how much of it you filed in one place
// (accountWeight); creatorLoyalMin/Share say when an account counts as filed in one place; creatorFloor
// files on such an account even when the caption's words are weak; creatorEmpty does that for a post with
// nothing but its account to read; creatorDisagree sends a post to Review, its account's collection first,
// when the words say elsewhere; creatorMentions reads accounts the caption credits (mentionNamed lets a
// loyal one name the collection; creatorMentionsLearn learns them from your saves too).
// Synthetic stress library for these: tools/qa/creator-stress.mjs.
const creatorCalibSw = { creatorCalib: true };
const creatorLoyalSw = { creatorLoyalMin: 1, creatorLoyalShare: 0.8 };
Object.assign(VARIANTS, {
  'creator-calib': { ...creatorCalibSw },
  'creator-loyal': { ...creatorLoyalSw },
  'creator-floor': { ...creatorLoyalSw, creatorFloor: true },
  'creator-empty': { creatorEmpty: true },
  'creator-disagree': { creatorDisagree: true },
  'creator-disagree-weak': { creatorDisagree: 'weak' },
  'creator-mentions': { creatorMentions: true },
  'creator-mentions-named': { creatorMentions: true, mentionNamed: true },
  'creator-mentions-learn': { creatorMentions: true, mentionNamed: true, creatorMentionsLearn: true },
  'creator-calib-floor': { ...creatorCalibSw, ...creatorLoyalSw, creatorFloor: true, creatorEmpty: true },
  'creator-all': { ...creatorCalibSw, ...creatorLoyalSw, creatorFloor: true, creatorEmpty: true, creatorDisagree: true, creatorMentions: true, mentionNamed: true },
  'creator-strong': { ...creatorCalibSw, ...creatorLoyalSw, creatorFloor: true, creatorEmpty: true, creatorMentions: true, mentionNamed: true, creatorMentionsLearn: true },
  'creator-best': { ...creatorCalibSw, ...creatorLoyalSw, creatorFloor: true, creatorEmpty: true, creatorDisagree: 'weak', creatorMentions: true, mentionNamed: true, creatorMentionsLearn: true },
});

// combo-*: the best of each branch together. Members' switches are spread in order, so a later member's
// key wins; COMBO_CONFLICTS lists every key two members set to different values.
export const COMBO_CONFLICTS = [];
function combo(name, members) {
  const out = {};
  const from = {};
  for (const [label, sw] of members) {
    for (const [k, v] of Object.entries(sw)) {
      if (k in out && JSON.stringify(out[k]) !== JSON.stringify(v)) COMBO_CONFLICTS.push({ combo: name, key: k, was: out[k], from: from[k], now: v, by: label });
      out[k] = v;
      from[k] = label;
    }
  }
  return out;
}
const V = VARIANTS;
const textLowRisk = { stem: true, hashsplit: true, gloss: true, foreign: true };
const comboA = [
  ['vocab-best', V['vocab-best']],
  ['text-low-risk', textLowRisk],
  ['hashtags-field-learn-cap-w2', V['hashtags-field-learn-cap-w2']],
  ['cooccur-groups', { ...V['cooccur-groups'], groupWeight: 0.5 }],
  ['ranking-fill-mix', V['ranking-fill-mix']],
  ['weights-s15', V['weights-s15']],
  ['calibration-breadth', V['calibration-breadth']],
];
Object.assign(VARIANTS, {
  'combo-a': combo('combo-a', comboA),
  'combo-b': combo('combo-b', [
    ...comboA.filter(([l]) => l !== 'cooccur-groups'),
    ['text-emoji', { emoji: 'field' }],
    ['cooccur-rec', V['cooccur-rec']],
  ]),
  'combo-c': combo('combo-c', [...comboA, ['learning-cap24-norm05', V['learning-cap24-norm05']]]),
  'combo-d': combo('combo-d', [...comboA, ['nb-llr', V['nb-llr']]]),
  'combo-e': combo('combo-e', [...comboA, ['creator-strong', V['creator-strong']]]),
  'combo-all': combo('combo-all', [
    ...comboA,
    ['learning-cap24-norm05', V['learning-cap24-norm05']],
    ['nb-llr', V['nb-llr']],
    ['creator-strong', V['creator-strong']],
    ['exemplars-tiles-veto', V['exemplars-tiles-veto']],
  ]),
  'combo-a-nocal': combo('combo-a-nocal', comboA.filter(([l]) => l !== 'calibration-breadth')),
});

// What `--variants shortlist` runs: the engine before and as it ships, each branch's recommended variant, and the combos.
export const SHORTLIST = [
  'base', 'shipped', 'shipped-stem',
  'vocab-best', 'text-mix-laugh', 'cooccur-groups1', 'hashtags-field-learn-cap-w2', 'ranking-fill-mix', 'weights-s15',
  'calibration-breadth', 'calibration-single', 'nb-llr', 'learning-cap24-norm05', 'creator-strong', 'exemplars-tiles-veto',
  'combo-a', 'combo-b', 'combo-c', 'combo-d', 'combo-e', 'combo-all', 'combo-a-nocal',
];

// Round 2, after the first run on a real library (283 saves, learned from 1,104): there the evidence-breadth
// rule (calibration-breadth) filed more wrong, not fewer, and nb-llr cut wrong filings and lifted the top three.
// So these start from combo-a without calibration, try nb-llr and the learning change on top, and drop one
// member at a time to see which ones earn their place.
const core = comboA.filter(([l]) => l !== 'calibration-breadth');
const nb = ['nb-llr', V['nb-llr']];
const learn = ['learning-cap24-norm05', V['learning-cap24-norm05']];
Object.assign(VARIANTS, {
  'r2-nb': combo('r2-nb', [...core, nb]),
  'r2-nb-soft': combo('r2-nb-soft', [...core, ['nb-llr-soft', { ...V['nb-llr'], nbScale: 1.5 }]]),
  'r2-nb-single': combo('r2-nb-single', [...core, nb, ['calibration-single', V['calibration-single']]]),
  'r2-learn': combo('r2-learn', [...core, learn]),
  'r2-nb-learn': combo('r2-nb-learn', [...core, nb, learn]),
  'r2-all': combo('r2-all', [...core, nb, learn, ['creator-strong', V['creator-strong']], ['exemplars-tiles-veto', V['exemplars-tiles-veto']]]),
});
for (const [label] of core) VARIANTS[`r2-nb-minus-${label.split('-')[0]}`] = combo(`r2-nb-minus-${label}`, [...core.filter(([l]) => l !== label), nb]);

export const ROUND2 = [
  'base', 'shipped', 'shipped-stem', 'combo-a-nocal', 'combo-d',
  'r2-nb', 'r2-nb-soft', 'r2-nb-single', 'r2-learn', 'r2-nb-learn', 'r2-all',
  ...core.map(([label]) => `r2-nb-minus-${label.split('-')[0]}`),
];
