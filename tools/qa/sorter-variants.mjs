// Sorter ideas the lab (tools/qa/sorter-lab.mjs) scores side by side. Each entry is a set of switches
// for categorizer.js's LAB object; `base` is the engine exactly as it ships. An idea earns a place in
// the engine only when it helps on the person's own library (the scorecard on their export), not just
// on the synthetic suites.
//
// vocab-*: the built-in topic and shopping vocabulary (keepsake/src/shared/topic-vocab.js).
const VOCAB_ALL = { vocabAliases: true, vocabWords: true, vocabTrim: true, vocabTopics: true, vocabJoin: true, vocabTax: true, vocabSocial: true };
export const VARIANTS = {
  base: {},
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
};
