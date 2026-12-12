// Sorter ideas the lab (tools/qa/sorter-lab.mjs) scores side by side. Each entry is a set of switches
// for categorizer.js's LAB object; `base` is the engine exactly as it ships. An idea earns a place in
// the engine only when it helps on the person's own library (the scorecard on their export), not just
// on the synthetic suites.
export const VARIANTS = {
  base: {},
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
};
