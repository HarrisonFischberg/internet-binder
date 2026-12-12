// Sorter ideas the lab (tools/qa/sorter-lab.mjs) scores side by side. Each entry is a set of switches
// for categorizer.js's LAB object; `base` is the engine exactly as it ships. An idea earns a place in
// the engine only when it helps on the person's own library (the scorecard on their export), not just
// on the synthetic suites.
export const VARIANTS = {
  base: {},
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
};
