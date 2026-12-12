// Sorter ideas the lab (tools/qa/sorter-lab.mjs) scores side by side. Each entry is a set of switches
// for categorizer.js's LAB object; `base` is the engine exactly as it ships. An idea earns a place in
// the engine only when it helps on the person's own library (the scorecard on their export), not just
// on the synthetic suites.
export const VARIANTS = {
  base: {},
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
