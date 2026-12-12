// Sorter ideas the lab (tools/qa/sorter-lab.mjs) scores side by side. Each entry is a set of switches
// for categorizer.js's LAB object; `base` is the engine exactly as it ships. An idea earns a place in
// the engine only when it helps on the person's own library (the scorecard on their export), not just
// on the synthetic suites.
export const VARIANTS = {
  base: {},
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
};
