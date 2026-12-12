// Sorter ideas the lab (tools/qa/sorter-lab.mjs) scores side by side. Each entry is a set of switches
// for categorizer.js's LAB object; `base` is the engine exactly as it ships. An idea earns a place in
// the engine only when it helps on the person's own library (the scorecard on their export), not just
// on the synthetic suites.
export const VARIANTS = {
  base: {},
  // Matching beyond exact words (categorizer.js: fuzzyReach, bridgeReach, kindReach).
  'cooccur-family': { fuzzy: { family: true } },
  'cooccur-edit': { fuzzy: { edit: true } },
  'cooccur-split': { fuzzy: { split: true } },
  'cooccur-join': { fuzzy: { join: true } },
  'cooccur-fuzzy': { fuzzy: true },
  'cooccur-bridge': { bridge: true },
  'cooccur-kind': { kindBridge: true },
  'cooccur-all': { fuzzy: true, bridge: true, kindBridge: true },
};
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
