// Sorter ideas the lab (tools/qa/sorter-lab.mjs) scores side by side. Each entry is a set of switches
// for categorizer.js's LAB object; `base` is the engine exactly as it ships. An idea earns a place in
// the engine only when it helps on the person's own library (the scorecard on their export), not just
// on the synthetic suites.
export const VARIANTS = {
  base: {},
  // How text becomes terms (keepsake/src/shared/terms.js).
  'text-stem': { stem: true }, // -ing / -ed stripped after the plural stripper
  'text-emoji': { emoji: 'field' }, // topical emoji as words, in a field of their own
  'text-emoji-laugh': { emoji: 'field', laugh: true }, // … and laughing faces as "funny"
  'text-emoji-inline': { emoji: 'inline' }, // topical emoji spelled out inside every field
  'text-foreign': { foreign: true }, // es/pt/fr/it/de function words never learned
  'text-gloss': { gloss: true }, // foreign topical words → the English word a topic knows (+ "jajaja")
  'text-hashsplit': { hashsplit: true }, // "#promptengineering" → "prompt engineering"
  'text-units': { units: true }, // "30min", "200g", "3x10" are not words
  'text-urls': { urls: true, mentions: 'drop' }, // links and @mentions in captions are not words
  'text-cap-long': { capPick: 'long', capChars: 1000 }, // caption words to learn: longest first, whole caption
  'text-cap-recur': { capPick: 'recur', capChars: 1000 }, // … words that recur in the library first
  'text-cap-rare': { capPick: 'rare', capChars: 1000 }, // … rarest recurring words first
  'text-cap-20': { capTerms: 20, capChars: 1000 }, // first 20 caption words instead of 12
  // Together.
  'text-mix': { stem: true, emoji: 'inline', foreign: true, gloss: true, hashsplit: true },
  'text-mix-laugh': { stem: true, emoji: 'inline', laugh: true, foreign: true, gloss: true, hashsplit: true },
  'text-mix-field': { stem: true, emoji: 'field', laugh: true, foreign: true, gloss: true, hashsplit: true },
  'text-mix-all': { stem: true, emoji: 'inline', laugh: true, foreign: true, gloss: true, hashsplit: true, units: true, urls: true, mentions: 'drop', capPick: 'recur', capChars: 1000 },
};
