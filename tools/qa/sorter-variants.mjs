// Sorter ideas the lab (tools/qa/sorter-lab.mjs) scores side by side. Each entry is a set of switches
// for categorizer.js's LAB object; `base` is the engine exactly as it ships. An idea earns a place in
// the engine only when it helps on the person's own library (the scorecard on their export), not just
// on the synthetic suites.
const seg = { hashtagSegment: true, hashtagGeneric: true };
const field = { hashtagField: true, hashtagSegment: true, hashtagGeneric: true };
export const VARIANTS = {
  base: {},
  // Hashtags (categorizer.js, "hashtags (lab)"):
  //   hashtagSegment  split squashed tags into words (#mealprepideas -> meal prep ideas) into a hashtags field
  //   hashtagGeneric  drop feed-only tags (#fyp, #explorepage, #photooftheday)
  //   hashtagField    move tags out of the caption/description into their own field (squashed + split)
  //   hashtagWeight   that field's weight (caption is 1.2)
  //   hashtagUserDict learned words also split tags (classify only; learning uses the built-in words)
  //   hashtagLearn    learn a tag's words too, not only the squashed tag
  //   hashtagLeading / hashtagNames / hashtagIdentity  a tag counts like the title for the post gate /
  //                   collection-name matches / identity evidence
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
  //   hashtagCaptionDict  the post's own caption words also split its tags
  'hashtags-field-learn-cap-w2': { ...field, hashtagUserDict: true, hashtagCaptionDict: true, hashtagLearn: true, hashtagWeight: 2 },
};
