// Sorter ideas the lab (tools/qa/sorter-lab.mjs) scores side by side. Each entry is a set of switches
// for categorizer.js's LAB object; `base` is the engine exactly as it ships. An idea earns a place in
// the engine only when it helps on the person's own library (the scorecard on their export), not just
// on the synthetic suites.
export const VARIANTS = {
  base: {},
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
};
