// Sorter ideas the lab (tools/qa/sorter-lab.mjs) scores side by side. Each entry is a set of switches
// for categorizer.js's LAB object; `base` is the engine exactly as it ships. An idea earns a place in
// the engine only when it helps on the person's own library (the scorecard on their export), not just
// on the synthetic suites.
export const VARIANTS = {
  base: {},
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
};
