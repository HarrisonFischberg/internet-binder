// Sorter ideas the lab (tools/qa/sorter-lab.mjs) scores side by side. Each entry is a set of switches
// for categorizer.js's LAB object; `base` is the engine exactly as it ships. An idea earns a place in
// the engine only when it helps on the person's own library (the scorecard on their export), not just
// on the synthetic suites.
//
// creator-*: who posted it. creatorCalib weighs an account by how much of it you filed in one place
// (accountWeight); creatorLoyalMin/Share say when an account counts as filed in one place; creatorFloor
// files on such an account even when the caption's words are weak; creatorEmpty does that for a post with
// nothing but its account to read; creatorDisagree sends a post to Review, its account's collection first,
// when the words say elsewhere; creatorMentions reads accounts the caption credits (mentionNamed lets a
// loyal one name the collection; creatorMentionsLearn learns them from your saves too).
// Synthetic stress library for these: tools/qa/creator-stress.mjs.
const calib = { creatorCalib: true };
const loyal = { creatorLoyalMin: 1, creatorLoyalShare: 0.8 };
export const VARIANTS = {
  base: {},
  'creator-calib': { ...calib },
  'creator-loyal': { ...loyal },
  'creator-floor': { ...loyal, creatorFloor: true },
  'creator-empty': { creatorEmpty: true },
  'creator-disagree': { creatorDisagree: true },
  'creator-disagree-weak': { creatorDisagree: 'weak' },
  'creator-mentions': { creatorMentions: true },
  'creator-mentions-named': { creatorMentions: true, mentionNamed: true },
  'creator-mentions-learn': { creatorMentions: true, mentionNamed: true, creatorMentionsLearn: true },
  'creator-calib-floor': { ...calib, ...loyal, creatorFloor: true, creatorEmpty: true },
  'creator-all': { ...calib, ...loyal, creatorFloor: true, creatorEmpty: true, creatorDisagree: true, creatorMentions: true, mentionNamed: true },
  'creator-strong': { ...calib, ...loyal, creatorFloor: true, creatorEmpty: true, creatorMentions: true, mentionNamed: true, creatorMentionsLearn: true },
  'creator-best': { ...calib, ...loyal, creatorFloor: true, creatorEmpty: true, creatorDisagree: 'weak', creatorMentions: true, mentionNamed: true, creatorMentionsLearn: true },
};
