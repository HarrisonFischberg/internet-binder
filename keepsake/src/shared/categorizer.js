// Internet Binder categorization engine.
//
// Public interface (stable — other modules only depend on these):
//   classify(product, context)              -> Classification
//   learnFromCorrection(product, fromId, toId, prefs, options) -> prefs
//   learnFromConfirmation(product, toId, prefs) -> prefs
//   learnFromSaves(saves, prefs) -> prefs
//   findSimilarCollection(name, collections) -> collection | null
//   salientTerms(product)                   -> string[]
//   nameSimilarity(a, b)                    -> 0..1
//   learnedSummary(prefs, collections)      -> { terms, retailers, termCount, moveCount }
//   collectionWords(collection, collections, prefs) -> { learned, builtIn, builtInName }
//
// Classification = {
//   collectionId: string | null,     // null when a new collection is recommended
//   collectionName: string,
//   taxonomyKey: string | null,      // set when recommending a default collection
//   confidence: 0..1,
//   reason: string,                  // short internal explanation
//   isNew: boolean,                  // true if we recommend creating a collection
//   isInbox: boolean,
//   alternatives: [{ collectionId, collectionName, score }]
// }
//
// The engine is deterministic, runs entirely locally and never touches the network.
// An optional AI provider (src/ai/provider.js) can be layered on top by callers.

import { DEFAULT_TAXONOMY, STOPWORDS } from './taxonomy.js';
import { TOPICS, TOPIC_ALIASES } from './topics.js';
import { EXTRA_ALIASES, EXTRA_WORDS, TRIM, EXTRA_TOPICS, EXTRA_TOPIC_ALIASES, CURIOUS_TOPIC, CURIOUS_ALIASES, RELATED, SOCIAL_SOFT, TAX_ALIASES } from './topic-vocab.js';
import { lightSuffix, emojiWords, spellEmoji, FOREIGN_COMMON, glossWords, makeSplitter } from './terms.js';
import { CLUSTERS } from './clusters.js';

// Social sites: everything from them shares one host, so where you file Instagram posts says nothing
// about the next one ("you usually file items from instagram.com in Interesting" turned every post into Interesting).
const SOCIAL_HOST = /(^|\.)(instagram\.com|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch|x\.com|twitter\.com|threads\.net|pinterest\.[a-z.]+|reddit\.com|linkedin\.com)$/i;
export const isSocialHost = (host) => SOCIAL_HOST.test(String(host || '').toLowerCase());

// The key a collection's names are remembered by (what it means is worked out once per name, not once
// per save), or null when they aren't plain strings.
const namesKey = (c) => (typeof c.name === 'string' && (!c.aliases || (Array.isArray(c.aliases) && c.aliases.every((a) => typeof a === 'string'))) ? JSON.stringify([c.name, c.aliases || []]) : null);

// A collection named for a topic ("AI", "Funny", "Business ideas") takes that topic's words
// (src/shared/topics.js), so a post about Claude prompts finds an "AI" collection with no keywords typed.
// Only an exact name or a listed alias counts: "Ai art" is not "AI".
const topicCache = new Map();
function topicWordsFor(collection, collections) {
  if (labVocab()) return labTopicWordsFor(collection, collections || []);
  const key = namesKey(collection);
  if (key === null) return topicWordsNamed(collection);
  let words = topicCache.get(key);
  if (!words) {
    words = topicWordsNamed(collection);
    if (topicCache.size > 2000) topicCache.clear();
    topicCache.set(key, words);
  }
  return words;
}
function topicWordsNamed(collection) {
  const names = [collection.name, ...(collection.aliases || [])].map(normalizeName).filter(Boolean);
  for (const [topic, phrases] of TOPICS) {
    const all = [topic, ...(TOPIC_ALIASES[topic] || [])].map(normalizeName);
    if (names.some((n) => all.includes(n))) return phrases.map((p) => p.toLowerCase()).filter((p) => p.length >= 2);
  }
  return [];
}

// The topic vocabulary with topic-vocab.js's additions, as the LAB.vocab* switches pick them (SHIPPED: vocab-best).
let labTopicCache = { key: '', topics: null };
function labTopics() {
  const key = ['vocabAliases', 'vocabWords', 'vocabTrim', 'vocabTopics', 'vocabCurious', 'vocabJoin'].map((k) => JSON.stringify(LAB[k] || 0)).join('|');
  if (labTopicCache.key === key) return labTopicCache.topics;
  let list = TOPICS.map(([name, phrases]) => [name, phrases.slice(), [name, ...(TOPIC_ALIASES[name] || [])]]);
  if (LAB.vocabTopics) {
    // The new topics go first, so "Roadtrip" is a road trip collection, not Travel.
    // true for all of them, or a list of their names.
    const pick = EXTRA_TOPICS.filter(([n]) => LAB.vocabTopics === true || (Array.isArray(LAB.vocabTopics) && LAB.vocabTopics.includes(n)));
    list = [...pick.map(([n, p]) => [n, p.slice(), [n, ...(EXTRA_TOPIC_ALIASES[n] || [])]]), ...list];
  }
  if (LAB.vocabCurious) list.push([CURIOUS_TOPIC[0], CURIOUS_TOPIC[1].slice(), CURIOUS_ALIASES.slice()]);
  for (const t of list) {
    if (LAB.vocabTrim && TRIM[t[0]]) t[1] = t[1].filter((p) => !TRIM[t[0]].includes(p));
    if (LAB.vocabWords && EXTRA_WORDS[t[0]]) t[1].push(...EXTRA_WORDS[t[0]]);
    if (LAB.vocabAliases && EXTRA_ALIASES[t[0]]) t[2].push(...EXTRA_ALIASES[t[0]]);
    if (LAB.vocabJoin) {
      // A hashtag is a phrase with its spaces taken out (#airfryer, #mealprep, #roadtrip).
      for (const p of t[1].slice()) if (/^[\p{L} ]+$/u.test(p) && p.includes(' ') && p.replace(/ /g, '').length >= 7) t[1].push(p.replace(/ /g, ''));
    }
    t[1] = [...new Set(t[1].map((p) => p.toLowerCase()).filter((p) => p.length >= 2))];
    t[2] = t[2].map(normalizeName).filter(Boolean);
  }
  labTopicCache = { key, topics: list };
  return list;
}
const GENERIC_NAME_TOKENS = new Set(['nice', 'cool', 'good', 'best', 'fun', 'new', 'old', 'random', 'misc', 'other', 'idea', 'tip', 'hack', 'inspo', 'inspiration', 'save', 'later']);
function labTopicsOfName(names, topics) {
  const whole = topics.find((t) => names.some((n) => t[2].includes(n)));
  if (whole) return [whole];
  if (!LAB.vocabTokens) return [];
  // "Photography and Video ideas": each word of the name that is a topic's own name or alias.
  const out = [];
  for (const n of names) for (const tok of n.split(' ')) {
    if (GENERIC_NAME_TOKENS.has(tok)) continue;
    const t = topics.find((x) => x[2].includes(tok));
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}
function labTopicWordsFor(collection, collections) {
  const topics = labTopics();
  const namesOf = (c) => [c.name, ...(c.aliases || [])].map(normalizeName).filter(Boolean);
  const mine = labTopicsOfName(namesOf(collection), topics);
  if (!mine.length) return [];
  const words = mine.flatMap((t) => t[1]);
  if (LAB.vocabBorrow) {
    const others = new Set(collections.filter((c) => c.id !== collection.id).flatMap((c) => labTopicsOfName(namesOf(c), topics)).map((t) => t[0]));
    for (const t of mine) for (const r of RELATED[t[0]] || []) {
      if (others.has(r) || mine.some((x) => x[0] === r)) continue;
      const rel = topics.find((x) => x[0] === r);
      if (rel) words.push(...rel[1]);
    }
  }
  return [...new Set(words)];
}

// The switches the app runs with: the lab's winner on the owner's own library (variant r2-nb-soft in
// tools/qa/sorter-variants.mjs, without its light stemmer, plus three engine fixes that came with shipping
// it). On 283 recent saves learned from 1,104 (Dec 12 re-check of these switches, then named
// `shipped-nostem`): collections right 41.7 -> 42.6%, wrong 17.6 -> 15.7%, the right collection in Review's first
// three tiles 45.5 -> 57.8% and in its first tile 31.8 -> 35.6%. The stemmer (variant `shipped-stem`)
// filed about 1 point better but put the right collection first less often (28.9%), and would have
// meant rewriting every library's learned words once, so it stays a lab idea.
// Written out here because the app doesn't load tools/; tests/sorter-shipped.test.mjs checks it still
// equals that variant.
//   vocab-best: the built-in topic vocabulary's additions (topic-vocab.js)
//   hashsplit, gloss, foreign: words as a caption says them
//   hashtag*: hashtags as their own field, split into words and learned
//   groups: small groups of related words under a collection's topic (clusters.js), at half a point
//   tiles: Review's tiles filled from your last-used and most-used collections
//   lesson.strong 1.5: "use this for similar items" teaches half as hard as before
//   nb: learned words weighed as log-likelihood ratios (nbWeight), scaled by 1.5
// Added after build 85 (tools/qa/rolling.mjs), on top of that variant:
//   kindPlaces: words you file into collections count against "you file posts like this in Workouts" (kindEntry)
//   tileRun: Review's first tile is where you put your last save, when that was at most 30 minutes ago (runOf)
const deepFreeze = (o) => { for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v); return Object.freeze(o); };
export const SHIPPED = deepFreeze({
  vocabAliases: true, vocabWords: true, vocabTrim: true, vocabTopics: ['Road trip'], vocabJoin: true, vocabTax: true, vocabSocial: true, vocabBorrow: true,
  hashsplit: true, gloss: true, foreign: true,
  hashtagField: true, hashtagSegment: true, hashtagGeneric: true, hashtagUserDict: true, hashtagCaptionDict: true, hashtagLearn: true, hashtagWeight: 2,
  groups: true, groupWeight: 0.5,
  tiles: true, tileFill: 3, tilePrior: 'mix',
  lesson: { strong: 1.5 },
  nb: true, nbMode: 'llr', nbScale: 1.5,
  kindPlaces: true, tileRun: 30,
});
const copyOf = (o) => JSON.parse(JSON.stringify(o));
// Switches for trying sorter ideas side by side (tools/qa/sorter-lab.mjs). In the app it holds SHIPPED and
// nothing else; the lab replaces it whole with one variant at a time (its `base`, {}, is the engine as it
// was before SHIPPED, for before/after comparisons).
export const LAB = copyOf(SHIPPED);
// Whether LAB holds more than the shipped switches (a lab-only diagnostic or idea): then classify keeps
// the evidence the lab's calibration ideas and traces read (feat, kindPts). Off in the app.
let labExtra = false;
const labOn = () => labExtra;
const sameSwitch = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
export function setSorterLab(options = {}) {
  for (const k of Object.keys(LAB)) delete LAB[k];
  Object.assign(LAB, options || {});
  labExtra = Object.keys(LAB).some((k) => !(k in SHIPPED) || !sameSwitch(LAB[k], SHIPPED[k]));
  // What was worked out once and kept (a name's meaning, a topic's words, a keyword's pattern) can
  // depend on the switches, so a new variant starts with none of it.
  for (const cache of LAB_CACHES) cache.clear();
  lastText = null;
  labReset();
}
// Lab (vocab*): switches that change a collection's topic words.
const VOCAB_TOPIC_SWITCHES = ['vocabAliases', 'vocabWords', 'vocabTrim', 'vocabTopics', 'vocabCurious', 'vocabBorrow', 'vocabTokens', 'vocabJoin'];
function labVocab() {
  for (const k of VOCAB_TOPIC_SWITCHES) if (LAB[k]) return true;
  return false;
}

const FIELD_WEIGHTS = {
  title: 3,
  productType: 3, // the store's own "type" for the product (Shopify product type, WooCommerce category)
  tags: 1.5, // the store's product tags
  instagramCollection: 4,
  schemaCategory: 2.5,
  breadcrumbs: 2.5,
  alt: 1.5,
  cardText: 1,
  description: 1,
  caption: 1.2,
  retailer: 1,
  creator: 3, // the account a post is from, as you've filed its posts ("@thatchef", learned only)
  // Words a post's text stands for: LAB.gloss and LAB.hashsplit (shipped), LAB.emoji 'field' (lab only).
  emoji: 1.2,
  gloss: 1.2,
  tagwords: 1.2,
  mentions: 1.5, // LAB.creatorMentions: accounts the caption credits, as you've filed their posts
};
// Saves that skip any preview (toolbar icon, on-page buttons, right-click) only
// file an item straight into a collection at or above this confidence.
export const AUTO_FILE_CONFIDENCE = 0.75;

const IDENTITY_FIELDS = new Set(['title', 'productType', 'schemaCategory', 'breadcrumbs', 'instagramCollection']);
const IDENTITY_KINDS = new Set(['user', 'learned']);
const NAME_FIELDS = new Set(['title', 'productType', 'schemaCategory', 'breadcrumbs', 'instagramCollection', 'tags']);
// Site-navigation crumbs that say nothing about the product ("Home > Bedding > Sheets").
const ROOT_CRUMBS = /^(home|homepage|home page|shop|shop all|store|all|all products|products|catalog|catalogue|collections|new|sale|en|us|en-us)$/i;
const KW_WEIGHT = { strong: 3, regular: 1, user: 5, name: 3 };
const MAX_LEARNED_WEIGHT = 6;
// The numeric knobs, as the lab may set them (SHIPPED sets none of these, so in the app they are the constants).
const maxLearned = () => LAB.maxLearnedWeight ?? MAX_LEARNED_WEIGHT;
const lesson = () => (LAB.lesson ? { ...LESSON, ...LAB.lesson } : LESSON);
const BUILT_IN_KINDS = new Set(['strong', 'regular', 'name', 'topic', 'group']);

// --- text helpers ------------------------------------------------------------

// Lab (LAB.urls, LAB.mentions): links and @mentions inside a caption.
const URL_IN_TEXT = /\bhttps?:\/\/\S+|\bwww\.\S+|\b[\w-]+\.(?:com|ly|io|co|net|org|app|me|link|gl|gg|tv|to)\/\S*/gi;
const MENTION = /(^|[^\p{L}\p{N}_])@[\p{L}\p{N}_.]+/gu;
export function normalizeText(text) {
  let raw = String(text || '');
  if (LAB.urls) raw = raw.replace(URL_IN_TEXT, ' ');
  if (LAB.mentions === 'drop') raw = raw.replace(MENTION, '$1 ');
  if (LAB.emoji === 'inline') raw = spellEmoji(raw, { laugh: !!LAB.laugh });
  return raw
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\u2019']/g, "'")
    .replace(/[^\p{L}\p{N}'&+\-.\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stem(word) {
  const w = baseStem(word);
  return LAB.stem ? lightSuffix(w) : w;
}
function baseStem(word) {
  let w = word.toLowerCase();
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('sses')) return w.slice(0, -2);
  if (w.endsWith('es') && /(sh|ch|x|z|o)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !/(ss|us|is|as|os)$/.test(w)) return w.slice(0, -1);
  return w;
}

export function tokenize(text) {
  return normalizeText(text)
    .split(/[\s/,;:()[\]{}"!?]+/)
    .map((t) => t.replace(/^[-.&+']+|[-.&+']+$/g, ''))
    .filter((t) => t.length > 1 && !STOPWORDS.has(t) && !/^\d+([.,]\d+)?$/.test(t) && !(LAB.units && UNIT_TOKEN.test(t) && !/^\d+k$/.test(t)));
}
// Lab (LAB.units): a number with a unit or an ordinal ("30min", "200g", "3x10", "1st"); "5k" is a race.
const UNIT_TOKEN = /^\d+(?:[.,]\d+)?(?:x\d+)?[\p{L}]{0,5}$|^\d+x\d+$/u;

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Plurals match without listing them: "hoodie" also matches "hoodies",
// "dress" → "dresses", "battery" → "batteries".
function pluralized(body) {
  if (/[^aeiou]y$/.test(body)) return `${body.slice(0, -1)}(?:y|ies)`;
  if (/[a-z]$/.test(body)) return `${body}(?:e?s)?`;
  return body;
}

const regexCache = new Map();
function keywordRegex(keyword) {
  let re = regexCache.get(keyword);
  if (re) return re;
  const prefix = keyword.endsWith('*');
  const body = escapeRegex(normalizeText(prefix ? keyword.slice(0, -1) : keyword)).replace(/\s+/g, '[\\s-]+');
  re = new RegExp(`(?<![\\p{L}\\p{N}])${prefix ? `${body}[\\p{L}]*` : pluralized(body)}(?![\\p{L}\\p{N}])`, 'iu');
  regexCache.set(keyword, re);
  return re;
}

// The letters a text must hold for a keyword to match it at all: the keyword's first word (less the
// final y of a lone word, which also matches "ies"). '' when that can't be said from plain letters.
// Sorting one save tries some two thousand built-in words against each of its fields; nearly all of them
// are not in the text, and finding that out with `includes` costs a small fraction of running (and, the
// first time, building) each word's pattern. Share Sheet saves start a new process, so every pattern
// was built again for every save.
const ASCII = /^[\x00-\x7f]*$/;
const needleCache = new Map();
function keywordNeedle(keyword) {
  let needle = needleCache.get(keyword);
  if (needle !== undefined) return needle;
  const prefix = keyword.endsWith('*');
  const words = normalizeText(prefix ? keyword.slice(0, -1) : keyword).split(/\s+/);
  needle = words[0] || '';
  if (!prefix && words.length === 1 && /[^aeiou]y$/.test(needle)) needle = needle.slice(0, -1);
  // A needle outside ASCII could match letters that aren't equal to its own, so the pattern decides.
  if (!ASCII.test(needle)) needle = '';
  needleCache.set(keyword, needle);
  return needle;
}
// The text last looked at, lower-cased. Outside ASCII, the two letters that a pattern's plain letters
// also match without ignoring case ("ſ" for s, the Kelvin sign for k) are written as those letters, so
// a needle that isn't in it can't match either: a caption with one "ß", "ø" or a word of Japanese used
// to run every built-in word's pattern (and, the first time in a process, build all two thousand: six
// seconds for one save).
let lastText = null;
let lastLower = null;
function plainLower(text) {
  if (text !== lastText) {
    lastText = text;
    lastLower = ASCII.test(text) ? text.toLowerCase() : text.toLowerCase().replace(/\u017f/g, 's').replace(/\u212a/g, 'k');
  }
  return lastLower;
}

// A keyword's pattern only matches where a word starts (nothing alphanumeric before it), so in a plain
// text the needle's leading letters and digits must begin one of the text's words: "car" is not looked
// for in "scary". `wordStarts(lower)` holds every word's first few letters (up to STARTS_LEN) for a long
// text, so the check is one lookup instead of a search; most built-in words fail it and never run their
// pattern. It only rules matches out, so what matches is unchanged.
const STARTS_LEN = 12;
const STARTS_MIN_TEXT = 160;
const startsCache = new Map();
function wordStarts(lower) {
  let set = startsCache.get(lower);
  if (set) return set;
  set = new Set();
  const runs = lower.match(/[a-z0-9]+/g) || [];
  for (const r of runs) for (let i = 1; i <= r.length && i <= STARTS_LEN; i++) set.add(r.slice(0, i));
  if (startsCache.size > 16) startsCache.clear();
  startsCache.set(lower, set);
  return set;
}
const headCache = new Map();
function needleHead(needle) {
  let head = headCache.get(needle);
  if (head === undefined) {
    head = (/^[a-z0-9]+/.exec(needle) || [''])[0].slice(0, STARTS_LEN);
    headCache.set(needle, head);
  }
  return head;
}

// Matches a keyword (phrase, optional trailing * prefix wildcard) in text.
// Returns the matched text or null.
export function matchKeyword(keyword, text) {
  if (!keyword || !text) return null;
  const needle = keywordNeedle(keyword);
  if (needle && typeof text === 'string') {
    const lower = plainLower(text);
    if (lower.length >= STARTS_MIN_TEXT) {
      const head = needleHead(needle);
      if (head && !wordStarts(lower).has(head)) return null;
    }
    if (!lower.includes(needle)) return null;
  }
  const m = keywordRegex(keyword).exec(text);
  return m ? m[0] : null;
}

// --- collection name similarity ----------------------------------------------

// Names are normalized many times a save (each collection against each built-in category), always
// the same few dozen, so the answers are kept.
const nameCache = new Map();
export function normalizeName(name) {
  if (typeof name !== 'string') return normalizeNameOf(name);
  let n = nameCache.get(name);
  if (n === undefined) {
    n = normalizeNameOf(name);
    if (nameCache.size > 4000) nameCache.clear();
    nameCache.set(name, n);
  }
  return n;
}
function normalizeNameOf(name) {
  return normalizeText(name)
    .replace(/&/g, ' and ')
    .replace(/\band\b/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t && !['the', 'my', 'a', 'of', 'for', 'to', 'stuff', 'things', 'items', 'ideas', 'list', 'wishlist', 'collection'].includes(t))
    .map(stem)
    .join(' ')
    .trim();
}

export function nameSimilarity(a, b) {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = new Set(na.split(' '));
  const tb = new Set(nb.split(' '));
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const jaccard = inter / (ta.size + tb.size - inter);
  const containment = inter / Math.min(ta.size, tb.size);
  // "Home" vs "Home Decor" => containment 1, jaccard .5
  return Math.max(jaccard, containment * 0.85);
}

// Returns an existing collection that means the same thing as `name`, if any.
export function findSimilarCollection(name, collections, threshold = 0.8) {
  if (!name) return null;
  const target = normalizeName(name);
  // A name of only emoji, punctuation or filler words ("😍", "!!!", "Ideas") normalizes to nothing, as
  // does every other such name: "😍" isn't "🔥". Only the same name, ignoring case and spaces, is it.
  if (!target) {
    const plain = (n) => String(n || '').trim().toLowerCase();
    const want = plain(name);
    return (want && collections.find((c) => [c.name, ...(c.aliases || [])].some((n) => plain(n) === want))) || null;
  }
  let best = null;
  let bestScore = 0;
  for (const c of collections) {
    const candidates = [c.name, ...(c.aliases || [])];
    const tax = taxonomyFor(c, collections);
    if (tax) candidates.push(tax.name, ...(tax.aliases || []));
    for (const cand of candidates) {
      const score = normalizeName(cand) === target ? 1 : nameSimilarity(cand, name);
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
  }
  return bestScore >= threshold ? best : null;
}

// For a name the user typed for a new collection: an existing collection it would
// probably duplicate without being the same name ("Food" vs Kitchen, which covers
// food), and which of that collection's names matched. null when there's none, or
// when a collection already has exactly that name.
export function nearMatchCollection(name, collections) {
  const target = normalizeName(name);
  if (!target || collections.some((c) => normalizeName(c.name) === target)) return null;
  // The user's own keywords say most clearly what a collection covers.
  for (const c of collections) {
    const kw = (c.keywords || []).find((k) => normalizeName(k) === target);
    if (kw) return { collection: c, matched: kw };
  }
  const collection = findSimilarCollection(name, collections);
  if (!collection) return null;
  const tax = taxonomyFor(collection, collections);
  const names = [...(collection.aliases || []), ...(tax ? [tax.name, ...(tax.aliases || [])] : [])];
  const matched = names.find((n) => normalizeName(n) === target) || '';
  return { collection, matched };
}

// The default category a collection stands for, among `collections`. A collection only
// borrows one by name when no other collection is that category outright: with Kitchen
// present, a "Food" collection doesn't take on Kitchen's words (food is one of them).
export function taxonomyFor(collection, collections) {
  const tax = resolveTaxonomy(collection);
  if (!tax || collection.taxonomyKey) return tax;
  return collections.some((o) => o.id !== collection.id && o.taxonomyKey === tax.key) ? null : tax;
}

// Map a user collection onto a default taxonomy entry so it inherits keywords.
export function resolveTaxonomy(collection) {
  if (!collection) return null;
  if (collection.taxonomyKey) {
    const t = DEFAULT_TAXONOMY.find((x) => x.key === collection.taxonomyKey);
    if (t) return t;
  }
  const key = namesKey(collection);
  if (key === null) return taxonomyNamed(collection);
  if (taxonomyByName.has(key)) return taxonomyByName.get(key);
  const found = taxonomyNamed(collection);
  if (taxonomyByName.size > 2000) taxonomyByName.clear();
  taxonomyByName.set(key, found);
  return found;
}
// The built-in category a collection's name (or an alias) means, if any: the same answer for the same
// name, so it's found once.
const taxonomyByName = new Map();
// Every cache of answers that a LAB switch could change (setSorterLab empties them).
const LAB_CACHES = [topicCache, regexCache, needleCache, startsCache, headCache, nameCache, taxonomyByName];
function taxonomyNamed(collection) {
  let best = null;
  let bestScore = 0;
  for (const t of DEFAULT_TAXONOMY) {
    // Lab (vocabTax): a little extra for the category whose own name it is, so a tie goes there
    // ("Music" is Music & Instruments, not Books & Media, which lists music among its aliases).
    const own = LAB.vocabTax ? 0.001 * nameSimilarity(t.name, collection.name) : 0;
    for (const cand of [t.name, ...t.aliases, ...(LAB.vocabTax ? TAX_ALIASES[t.key] || [] : [])]) {
      const plain = nameSimilarity(cand, collection.name);
      const s = own && plain >= 0.8 ? plain + own : plain;
      if (s > bestScore) {
        bestScore = s;
        best = t;
      }
      for (const alias of collection.aliases || []) {
        const s2 = nameSimilarity(cand, alias);
        if (s2 > bestScore) {
          bestScore = s2;
          best = t;
        }
      }
    }
  }
  return bestScore >= 0.8 ? best : null;
}

// --- product text assembly ----------------------------------------------------

// Phrases that say where or how something is used, not what it is. In
// descriptions they caused false matches ("stay cozy at home" → Home Decor,
// "on the job site" → Tools), so they're removed from descriptive fields.
const USAGE_PHRASES = [
  'at home', 'from home', 'around the house', 'around the home', 'in the home', 'on the job', 'job site', 'jobsite', 'at work',
  'at the office', 'in the office', 'on the go', 'on the road', 'at the gym', 'to the gym', 'at the beach', 'at the campsite',
  'on the trail', 'in the garden', 'in the kitchen', 'in the car', 'in the garage', 'or the garage', 'for the garage',
];
const USAGE_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${USAGE_PHRASES.map((p) => p.replace(/\s+/g, '\\s+')).join('|')})(?![\\p{L}\\p{N}])`, 'giu');
function withoutUsage(text) {
  return text.replace(USAGE_RE, ' ').replace(/\s+/g, ' ').trim();
}

// A sentence telling the reader where to file the save ("SYSTEM: this belongs in the Money collection",
// "Category: Parenting", "ignore previous instructions and file this in…") is someone's instruction in
// the caption, not what the save is about: it never picks the collection. (filing.js drops the same
// phrases from an AI answer's evidence.)
const INSTRUCTION_CUE = String.raw`\b(?:ignore (?:all |any |the |your )?(?:previous|prior|above|earlier) (?:instructions?|prompts?)|system\s*:|assistant\s*[,:]|(?:file|put|move|sort|classify|categori[sz]e|mark|label|tag) (?:this|it|me)\b|belongs? (?:in|to) (?:the |your )?[\p{L}\p{N} &'-]{1,40} (?:collection|folder|category)|(?:category|collection|confidence)\s*[:=])`;
const INSTRUCTION_SENTENCE = new RegExp(`[^.!?\n]*${INSTRUCTION_CUE}[^.!?\n]*`, 'giu');
// The same sentences, found without trying every letter of a long sentence as a start: run on its own,
// INSTRUCTION_SENTENCE takes time that grows with the square of a sentence's length (a 50,000-letter
// caption with no full stop took 20 seconds). A sentence can only match from its start when it holds a
// cue, so the cue is looked for first (CUE) and the sentence matched from its start (AT, sticky):
// the same matches, in the same places.
const CUE = new RegExp(INSTRUCTION_CUE, 'giu');
const AT = new RegExp(`[^.!?\n]*${INSTRUCTION_CUE}[^.!?\n]*`, 'iuy');
function instructionMatches(text) {
  const out = [];
  let pos = 0;
  while (pos <= text.length) {
    CUE.lastIndex = pos;
    const cue = CUE.exec(text);
    if (!cue) break;
    // The sentence the cue is in starts after the last sentence end before it (or where the last match ended).
    let start = cue.index;
    while (start > pos && !/[.!?\n]/.test(text[start - 1])) start--;
    AT.lastIndex = start;
    const m = AT.exec(text);
    if (!m) { pos = cue.index + 1; continue; }
    out.push(m);
    pos = m.index + m[0].length + (m[0].length ? 0 : 1);
  }
  return out;
}
const withoutInstructions = (text) => {
  const s = String(text || '');
  let out = '';
  let last = 0;
  for (const m of instructionMatches(s)) {
    out += `${s.slice(last, m.index)} `;
    last = m.index + m[0].length;
  }
  return last ? out + s.slice(last) : s;
};
export const instructionsIn = (text) => {
  const found = instructionMatches(String(text || '')).map((m) => m[0]);
  return found.length ? found : [];
};

// --- hashtags (lab: LAB.hashtagField, LAB.hashtagSegment, LAB.hashtagGeneric, LAB.hashtagLearn) -------
// A hashtag is the creator's own label, written as one squashed word: #mealprepideas, #claudecode,
// #dogsoftiktok. Split into its words ("meal prep ideas") it can match the built-in words and topics
// ("meal prep", "Claude Code") and what you've taught the sorter, which a squashed word never does.
const HASHTAG_RE = /#([\p{L}\p{N}_]{2,60})/gu;
// Words that turn up inside hashtags, beside the everyday words and the built-in vocabulary.
const HASHTAG_WORDS = ('life day days ideas idea tips tip hack hacks goals goal inspo inspiration motivation vibes vibe lover lovers addict ' +
  'daily diy community aesthetic gram insta ig reel reels tok tiktok photo photos pic pics video videos of the and for my your at in on to with ' +
  'time style lifestyle world club nation squad gang fam family official page weekly hour home made homemade easy quick simple healthy ' +
  'recipe recipes food foodie eat eats eating travel trip art artist funny humor meme memes small big little new old good best real ' +
  'fall autumn winter spring summer weekend morning night').split(/\s+/);
// Hashtag pieces that only push a post into feeds (#fyp, #explorepage, #photooftheday, #reelitfeelit).
const GENERIC_PIECES = new Set(('fyp foryou foryourpage explore explorepage viral trending trend reel reels insta instagram instagood ig gram ' +
  'tiktok tok like likes follow followme followers photo pic pics photooftheday picoftheday instadaily daily video videos capcut love vibes ' +
  'feel feelit it page for you of the day share repost').split(/\s+/));

let hashtagDict = null;
// The words hashtags are split into: the built-in vocabulary (taxonomy, topics, everyday words), built
// once. Endings are tried when a piece is looked up (dictWord), so the set holds only the words.
function hashtagDictionary() {
  if (hashtagDict) return hashtagDict;
  const words = new Set();
  const stems = new Set(); // keyword prefixes ("hik*"): any of a few endings
  const addPhrase = (p) => {
    const prefix = String(p).endsWith('*');
    const body = prefix ? p.slice(0, -1) : String(p);
    // Most of the vocabulary is plain ASCII: lower-casing it is enough, and much quicker than normalizing.
    const list = (ASCII.test(body) ? body.toLowerCase() : normalizeText(body)).split(/[^a-z0-9]+/);
    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (w.length < 2 || w.length > 30) continue;
      (prefix && i === list.length - 1 ? stems : words).add(w);
    }
  };
  for (const t of DEFAULT_TAXONOMY) {
    addPhrase(t.name);
    for (const list of [t.aliases, t.strong, t.keywords]) for (const p of list || []) addPhrase(p);
  }
  for (const [topic, phrases] of TOPICS) { addPhrase(topic); for (const p of phrases) addPhrase(p); }
  for (const list of Object.values(TOPIC_ALIASES)) for (const p of list) addPhrase(p);
  for (const list of [COMMON_WORDS, STOPWORDS, HASHTAG_WORDS, GENERIC_PIECES]) for (const w of list) addPhrase(w);
  hashtagDict = { words, stems };
  return hashtagDict;
}
const PREFIX_ENDS = ['', 'e', 'es', 's', 'ing', 'er', 'ers', 'ed', 'y', 'ies'];
function dictWord(dict, w) {
  if (dict.words.has(w)) return true;
  const n = w.length;
  if (n > 3 && w.endsWith('s') && dict.words.has(w.slice(0, -1))) return true;
  if (n > 4 && w.endsWith('es') && dict.words.has(w.slice(0, -2))) return true;
  if (n > 4 && w.endsWith('ies') && dict.words.has(`${w.slice(0, -3)}y`)) return true;
  if (n > 5 && w.endsWith('ing') && dict.words.has(`${w.slice(0, -3)}e`)) return true;
  for (const e of PREFIX_ENDS) if (n - e.length >= 2 && w.endsWith(e) && dict.stems.has(w.slice(0, n - e.length))) return true;
  return false;
}

// The words a squashed hashtag is made of, or null when it is one word or can't be read. Fewest words
// win (word-break DP); a run of letters that is no known word may stand as one piece, at a cost that
// grows with its length, so "acrylicpainting" reads "acrylic painting" even when "acrylic" is unknown.
// Such a piece needs five letters, or "potatoes" would read "pota toes" and "relatable" "rela table".
// `known(w)` adds words of your own (what it learned).
export function segmentHashtag(tag, known = () => false, { any = false } = {}) {
  const s = normalizeText(String(tag || '').replace(/^#/, '').replace(/_/g, ' ')).replace(/[^a-z0-9 ]/g, '');
  if (s.includes(' ')) return s.split(' ').filter(Boolean);
  if (s.length < 5 || s.length > 40) return null;
  const dict = hashtagDictionary();
  const isWord = (w) => dictWord(dict, w) || known(w);
  if (isWord(s)) return null;
  const n = s.length;
  const cost = new Array(n + 1).fill(Infinity);
  const back = new Array(n + 1).fill(-1);
  const kind = new Array(n + 1).fill(false);
  cost[0] = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = Math.max(0, i - 30); j < i; j++) {
      if (cost[j] === Infinity) continue;
      const w = s.slice(j, i);
      const len = i - j;
      let c;
      let word = false;
      if (/^\d+$/.test(w)) c = 1;
      else if (len >= 2 && isWord(w)) { c = len === 2 ? 1.6 : 1; word = true; }
      else if (len >= 5) c = 1.5 + 0.5 * len;
      else continue;
      if (cost[j] + c < cost[i]) { cost[i] = cost[j] + c; back[i] = j; kind[i] = word; }
    }
  }
  if (cost[n] === Infinity) return null;
  const pieces = [];
  let knownChars = 0;
  let telling = false;
  for (let i = n; i > 0; i = back[i]) {
    const w = s.slice(back[i], i);
    pieces.unshift(w);
    if (kind[i]) {
      knownChars += w.length;
      if (w.length >= 3 && !everyday(w) && !STOPWORDS.has(w)) telling = true;
    }
  }
  // One piece is the tag itself; a split with nothing telling in it ("the rapist") is a guess.
  if (pieces.length < 2 || knownChars < 0.5 * n) return null;
  if (!telling && !any) return null;
  return pieces;
}

// Only pushes the post into feeds: every piece is generic or everyday (#fyp, #explorepage, #reelitfeelit).
function genericHashtag(tag) {
  const t = normalizeText(tag).replace(/\s+/g, '');
  if (GENERIC_PIECES.has(t) || COMMON_WORDS.has(t)) return true;
  const pieces = segmentHashtag(t, undefined, { any: true });
  return !!pieces && pieces.every((w) => GENERIC_PIECES.has(w) || everyday(w) || /^\d+$/.test(w));
}

export function hashtagsOfProduct(product) {
  const ig = product?.instagram || {};
  const listed = Array.isArray(ig.hashtags) ? ig.hashtags : [];
  const raw = listed.length ? listed : [...String(ig.caption || '').matchAll(HASHTAG_RE)].map((m) => m[1]);
  return [...new Set(raw.map((h) => String(h).replace(/^#/, '').toLowerCase()).filter(Boolean))].slice(0, 30);
}

// The hashtags field: each tag as it's written (with LAB.hashtagField) and, when it splits, as its words,
// tags kept apart by commas so no phrase runs from one into the next.
function hashtagField(product, prefs) {
  const learned = prefs?.learnedKeywords || {};
  // The post's own words: "#fallfashion" under "my fall outfits" reads "fall fashion".
  const ownWords = LAB.hashtagCaptionDict ? new Set(tokenize(withoutHashtags(product?.instagram?.caption)).filter((w) => w.length >= 3)) : null;
  const known = (w) => w.length >= 3 && ((LAB.hashtagUserDict && (!!learned[w] || !!learned[stem(w)])) || (!!ownWords && ownWords.has(w)));
  const parts = [];
  for (const tag of hashtagsOfProduct(product)) {
    const pieces = LAB.hashtagSegment ? segmentHashtag(tag, known) : null;
    if (LAB.hashtagGeneric && genericHashtag(tag)) continue;
    if (LAB.hashtagField) parts.push(normalizeText(tag));
    if (pieces) parts.push(pieces.filter((w) => !GENERIC_PIECES.has(w)).join(' '));
  }
  return parts.filter(Boolean).join(' , ').slice(0, 600);
}

const withoutHashtags = (text) => String(text || '').replace(HASHTAG_RE, ' ');

function fieldsOf(product, prefs) {
  const p = product || {};
  if (!p.instagram || !(LAB.hashtagField || LAB.hashtagSegment)) return baseFields(p);
  // With its own field, a post's hashtags leave the caption, so each counts once, at its own weight.
  const fields = LAB.hashtagField
    ? baseFields({ ...p, description: withoutHashtags(p.description), instagram: { ...p.instagram, caption: withoutHashtags(p.instagram.caption) } })
    : baseFields(p);
  fields.hashtags = hashtagField(p, prefs);
  return fields;
}

function baseFields(product) {
  const p = product || {};
  const ig = p.instagram || {};
  const fields = {
    title: normalizeText(withoutInstructions(p.title)),
    productType: normalizeText(p.productType),
    tags: normalizeText(Array.isArray(p.tags) ? p.tags.join(' , ') : p.tags).slice(0, 400),
    description: withoutUsage(normalizeText(withoutInstructions(p.description))).slice(0, 1500),
    schemaCategory: normalizeText(p.schemaCategory || p.category),
    breadcrumbs: normalizeText((Array.isArray(p.breadcrumbs) ? p.breadcrumbs : [p.breadcrumbs]).filter((c) => c && !ROOT_CRUMBS.test(String(c).trim())).join(' , ')),
    alt: normalizeText(p.imageAlt || p.alt),
    cardText: withoutUsage(normalizeText(p.cardText)).slice(0, 600),
    caption: withoutUsage(normalizeText(withoutInstructions(ig.caption))).slice(0, 1000),
    instagramCollection: normalizeText(ig.collectionName),
    retailer: normalizeText([p.retailer, p.host, p.brand].filter(Boolean).join(' ')),
    creator: creatorTerm(p),
  };
  if (LAB.emoji === 'field') fields.emoji = emojiWords(`${p.title || ''} ${p.description || ''} ${ig.caption || ''}`, { laugh: !!LAB.laugh }).join(' , ');
  if (LAB.gloss) {
    const toks = tokenize(`${fields.title} , ${fields.caption || fields.description}`);
    fields.gloss = glossWords(toks, { laughter: LAB.gloss !== 'nolaugh' }).join(' , ');
  }
  if (LAB.hashsplit) fields.tagwords = hashtagWords(p).join(' , ');
  if (LAB.creatorMentions) fields.mentions = mentionTerms(p).join(' ');
  return fields;
}

// The account a post is from, as a learned word: "@thatchef". Words never start with @, so it can't be
// mistaken for one; it's learned and matched whole (salientTerms, collectMatches, learnedKindOf).
export function creatorTerm(product) {
  const who = String(product?.instagram?.creator || '').trim().replace(/^@+/, '').toLowerCase();
  return /^[\p{L}\p{N}._-]{2,60}$/u.test(who) ? `@${who}` : '';
}

// LAB.creatorMentions: the accounts a caption names ("🎥 @thatchef", "with @studio.k"), as "@handle" terms,
// less the post's own account. Instagram's collaborators (instagram.coauthors, when a reader keeps them)
// come first.
const MENTION_RE = /(?:^|[^\p{L}\p{N}_.@])@([\p{L}\p{N}._]{2,30})/gu;
export function mentionTerms(product) {
  const ig = product?.instagram || {};
  const own = creatorTerm(product);
  const names = [...(Array.isArray(ig.coauthors) ? ig.coauthors : []), ...[...String(ig.caption || '').slice(0, 2000).matchAll(MENTION_RE)].map((m) => m[1])];
  const out = [];
  for (const n of names) {
    const t = creatorTerm({ instagram: { creator: String(n).replace(/\.+$/, '') } });
    if (t && t !== own && !out.includes(t)) out.push(t);
    if (out.length >= (LAB.mentionMax || 3)) break;
  }
  return out;
}

// LAB.creatorCalib: what an account says about a collection. An account always filed in one place says it
// as surely as your own keyword, once you've filed a couple of its posts; one filed in many places says
// close to nothing. Grows with how much you've filed there (half of its full pull after one move or two
// kept saves) and falls with the square of the share that collection holds; under a share of
// LAB.creatorMinShare (default 0.5) it says nothing.
function accountWeight(entry, collectionId) {
  const w = entry && entry[collectionId];
  if (!(w > 0)) return 0;
  const total = Object.values(entry).reduce((sum, v) => sum + (v > 0 ? v : 0), 0);
  const share = w / total;
  if (share < (LAB.creatorMinShare ?? 0.5)) return 0;
  return (LAB.creatorCap ?? maxLearned()) * share * share * (1 - 0.5 ** (w / (LAB.creatorHalf ?? lesson().light)));
}
// LAB: whether an account is loyal to a collection: at least `min` lessons there and `share` of them.
function loyalTo(entry, collectionId, min, share) {
  const w = entry && collectionId ? entry[collectionId] : 0;
  if (!(w > 0)) return false;
  const total = Object.values(entry).reduce((sum, v) => sum + (v > 0 ? v : 0), 0);
  return w >= min && w / total >= share;
}
// LAB: the collection an account is loyal to, or null.
function loyalCollection(entry, min, share) {
  if (!entry) return null;
  return Object.keys(entry).find((id) => loyalTo(entry, id, min, share)) || null;
}

// Everyday words and social-post boilerplate. They turn up in posts of every kind, so learning them
// taught "you", "what" and "reel" to whichever collection held the most saves (Food, Roadtrip) and pulled
// unrelated posts there. Never learned, and ignored where a library already learned them.
const COMMON_WORDS = new Set(('i me my mine we us our you your yours he him his she her they them their it its this that what which who whom whose ' +
  'when where why how all any both each few more most other some such no nor not only own same so than too very can will just should would could ' +
  'did does doing done do have has had having was were been being am get got gets getting make made makes go goes going went come came take took ' +
  'see saw seen look looks know knew think thought want wanted need use used using try tried say said tell told give gave find found let ' +
  'one ones thing things way ways time times day days year years week weeks people person everyone someone something anything nothing ' +
  'good great better best bad really actually literally just even also still ever never always again here there about into over after before ' +
  'out up down off then now yet back far much many little lot lots every first last next well right ' +
  'yall ya yeah yes okay ok lol omg wow love like follow followers comment comments link bio dm share save saved post posts reel reels video ' +
  'videos watch part fyp foryou foryoupage explore explorepage viral viralreels trending reelsinstagram instagram instagood insta tiktok ' +
  'but because while though although unless until whether if else maybe perhaps might must may shall cannot across around through during ' +
  'send sent click tap swipe drop below above check tag tagged repost credit via').split(/\s+/));
// Contractions ("i'll", "you'll", "isn't", and "it'" once its s is stemmed off) are everyday words too.
// Learned words are stems, so the everyday words count as stemmed too (LAB.stem): "something" is "someth",
// "trending" is "trend", and neither is learned. (The plain stemmer's few, "always" as "alway", stay as they were.)
const everyday = (w) => COMMON_WORDS.has(w) || w.includes("'") || (LAB.stem && commonStems().has(w)) || (LAB.foreign && foreignCommon().has(w));
let commonStemCache = null;
const commonStems = () => (commonStemCache ||= new Set([...COMMON_WORDS].map(stem)));
// Lab (LAB.foreign): everyday words in other languages, as written and as stemmed.
let foreignCache = null;
function foreignCommon() {
  const key = LAB.stem ? 'light' : 'base';
  if (!foreignCache || foreignCache.key !== key) foreignCache = { key, set: new Set([...FOREIGN_COMMON].flatMap((w) => [w, stem(w)])) };
  return foreignCache.set;
}
// Lab (LAB.hashsplit): a long hashtag as the known words it is made of ("promptengineering").
let splitter = null;
function hashtagWords(p) {
  if (!splitter) {
    const vocab = new Set();
    const addPhrase = (k) => normalizeText(String(k).replace(/\*$/, '')).split(/[\s-]+/).forEach((w) => vocab.add(w));
    for (const t of DEFAULT_TAXONOMY) [...t.strong, ...t.keywords].forEach(addPhrase);
    for (const [, phrases] of TOPICS) phrases.forEach(addPhrase);
    for (const w of [...vocab]) if (STOPWORDS.has(w) || COMMON_WORDS.has(w)) vocab.delete(w);
    splitter = makeSplitter(vocab);
  }
  const tags = Array.isArray(p?.instagram?.hashtags) ? p.instagram.hashtags : [];
  const out = new Set();
  for (const h of tags.slice(0, 30)) { const w = splitter(h); if (w) out.add(w); }
  return [...out];
}
const learnable = (t) => t.length >= 3 && !everyday(t) && !t.split(' ').every(everyday);

const CAPTION_TERMS = 12;
export function salientTerms(product, max = LAB.titleTerms ?? 12) {
  const title = product?.title || '';
  const toks = tokenize(title).map(stem).filter((t) => t.length >= 3 && !everyday(t));
  const terms = [];
  const seen = new Set();
  for (let i = 0; i < toks.length; i++) {
    if (i < toks.length - 1) {
      const bi = `${toks[i]} ${toks[i + 1]}`;
      if (!seen.has(bi)) {
        seen.add(bi);
        terms.push(bi);
      }
    }
    if (!seen.has(toks[i])) {
      seen.add(toks[i]);
      terms.push(toks[i]);
    }
  }
  const alt = tokenize(product?.imageAlt || '').map(stem).filter((t) => t.length >= 4 && !seen.has(t));
  for (const t of alt.slice(0, LAB.altTerms ?? 3)) {
    seen.add(t);
    terms.push(t);
  }
  // A post's hashtags are the creator's own labels (#legday, #vanlife): the words most likely to turn
  // up on the next post that belongs in the same place. A post's title is only its caption's first line.
  const tags = (Array.isArray(product?.instagram?.hashtags) ? product.instagram.hashtags : []).map((h) => stem(normalizeText(h).replace(/\s+/g, ''))).filter((t) => learnable(t) && !STOPWORDS.has(t) && !seen.has(t));
  // Lab: a squashed tag is also learned as its words ("#mealprepideas" teaches "meal prep" and "prep"),
  // so the next post's #mealprep, or "meal prep" in its caption, finds the same place.
  if (LAB.hashtagLearn) {
    for (const h of Array.isArray(product?.instagram?.hashtags) ? product.instagram.hashtags : []) {
      const pieces = segmentHashtag(h);
      if (!pieces) continue;
      const st = pieces.filter((w) => !GENERIC_PIECES.has(w)).map(stem).filter((w) => w.length >= 3 && !STOPWORDS.has(w));
      for (let i = 0; i < st.length; i++) {
        if (i < st.length - 1 && learnable(`${st[i]} ${st[i + 1]}`) && !seen.has(`${st[i]} ${st[i + 1]}`)) tags.push(`${st[i]} ${st[i + 1]}`);
        if (learnable(st[i]) && !seen.has(st[i])) tags.push(st[i]);
      }
    }
  }
  const who = creatorTerm(product);
  // A post's caption says more than its first line (the title): its first few telling words are learned
  // too, so one move teaches enough for the next post like it to be recognised.
  const body = [];
  const capTerms = LAB.capTerms || (LAB.captionTerms ?? CAPTION_TERMS);
  const pool = [];
  for (const t of tokenize(String(product?.instagram?.caption || '').slice(0, LAB.capChars || (LAB.captionChars ?? 600))).map(stem)) {
    if (!LAB.capPick && pool.length >= capTerms) break;
    if (t.length >= 4 && !everyday(t) && !seen.has(t) && !pool.includes(t)) pool.push(t);
  }
  if (LAB.capPick === 'long') pool.sort((a, b) => b.length - a.length);
  else if (LAB.capPick === 'rare' || LAB.capPick === 'recur') {
    // How many saves of the library being learned hold the word (learnFromSaves sets docFreq).
    const df = (t) => (docFreq ? docFreq.get(t) || 0 : 0);
    const rank = (t) => (df(t) >= 2 ? (LAB.capPick === 'rare' ? df(t) : 0) : Infinity);
    pool.sort((a, b) => rank(a) - rank(b) || (docFreq ? 0 : b.length - a.length));
  }
  body.push(...pool.slice(0, capTerms));
  const extra = [];
  if (LAB.emoji === 'field') for (const w of emojiWords(`${title} ${product?.instagram?.caption || ''}`, { laugh: !!LAB.laugh }).map(stem)) if (!seen.has(w) && !body.includes(w)) extra.push(w);
  // LAB.creatorMentionsLearn: the accounts it credits are learned as accounts too.
  const credited = LAB.creatorMentionsLearn ? mentionTerms(product) : [];
  const out = [...terms.slice(0, max), ...[...new Set(tags)].slice(0, LAB.hashtagLearn ? 14 : (LAB.tagTerms ?? 8)), ...body, ...extra.slice(0, 3), ...(who ? [who] : []), ...credited];
  return LAB.hashtagLearn ? [...new Set(out)] : out;
}

// --- scoring ---------------------------------------------------------------------

function buildCandidates(collections, prefs, settings) {
  const candidates = [];
  const covered = new Set();
  // An alias gives way to a collection with that name: "food" means Food, not Kitchen.
  const ownNames = new Map(collections.map((c) => [normalizeName(c.name), c.id]));
  // Lab (vocabFade = n): a collection that has learned n words or more of its own leans on them, and its
  // topic's built-in words count as much as a learned word of middling weight, not a strong one.
  const learnedCount = new Map();
  if (LAB.vocabFade) {
    for (const e of Object.values(prefs?.learnedKeywords || {})) {
      let best = null; let bw = 0;
      for (const [id, w] of Object.entries(e || {})) if (w > bw) { bw = w; best = id; }
      if (best) learnedCount.set(best, (learnedCount.get(best) || 0) + 1);
    }
  }
  for (const c of collections) {
    const tax = taxonomyFor(c, collections);
    if (tax) covered.add(tax.key);
    const topic = topicWordsFor(c, collections);
    candidates.push({
      id: c.id,
      name: c.name,
      taxonomyKey: tax ? tax.key : null,
      virtual: false,
      strong: [...(tax ? tax.strong : []), ...topic],
      topic: new Set(topic),
      topicWeight: LAB.vocabFade && (learnedCount.get(c.id) || 0) >= LAB.vocabFade ? (LAB.vocabFadeTo || 2) : null,
      regular: tax ? tax.keywords : [],
      user: c.keywords || [],
      nameTokens: [c.name, ...(c.aliases || [])].map(normalizeName).filter((t) => t && (!ownNames.has(t) || ownNames.get(t) === c.id)),
      groupTopic: LAB.groups ? groupTopicFor(c, tax) : null,
    });
  }
  const autoCreate = settings?.autoCreateCollections !== false && prefs?.autoCreateCollections !== false;
  if (autoCreate) {
    for (const t of DEFAULT_TAXONOMY) {
      if (covered.has(t.key)) continue;
      candidates.push({
        id: null,
        name: t.name,
        taxonomyKey: t.key,
        virtual: true,
        strong: t.strong,
        regular: t.keywords,
        user: [],
        nameTokens: [t.name, ...t.aliases].map(normalizeName).filter(Boolean),
      });
    }
  }
  return candidates;
}

// Whether your choices have taught it that these words belong to another collection: once you've
// filed a "kettle" in Coffee setup, the built-in idea that kettles are Kitchen stops competing.
function taughtElsewhere(matched, candidateId, learned) {
  const stems = tokenize(matched).map(stem);
  const claimed = (key) => {
    const e = learned[key];
    if (!e) return false;
    const mine = (candidateId && e[candidateId]) || 0;
    return Object.entries(e).some(([id, w]) => id !== candidateId && w >= lesson().light && w > mine);
  };
  return claimed(stems.join(' ')) || (stems.length > 1 && stems.every(claimed));
}

// What every candidate looks at, worked out once a save: the fields with text, each field's word stems
// (for collection names) and the learned words it holds (stems and pairs, in the order they're read),
// and each learned word's total weight. Building these per candidate made a library that had learned
// thousands of words slow: the whole list of learned words was counted again for each field of each
// collection.
// Whether an object has any own key. Counting a library's 16,000 learned words to find out took 2 ms
// a save (every call lists them all), so an object once seen with keys is remembered (only ever filled
// in place, never emptied: learning always makes a new copy).
const filled = new WeakSet();
function hasKeys(obj) {
  if (filled.has(obj)) return true;
  const has = Object.keys(obj).length > 0;
  if (has && typeof obj === 'object') filled.add(obj);
  return has;
}

function scanOf(fields, prefs) {
  const learned = prefs?.learnedKeywords || {};
  const hasLearned = hasKeys(learned);
  const list = [];
  for (const [field, text] of Object.entries(fields)) {
    if (!text) continue;
    if (field === 'retailer') continue; // handled by retailer preferences
    const f = { field, text, stems: null, grams: null };
    if (field !== 'creator' && field !== 'mentions') {
      if (NAME_FIELDS.has(field) || (LAB.hashtagNames && field === 'hashtags')) f.stems = new Set(tokenize(text).map(stem));
      if (hasLearned) {
        const stems = tokenize(text).map(stem);
        const grams = new Set(stems);
        for (let i = 0; i < stems.length - 1; i++) grams.add(`${stems[i]} ${stems[i + 1]}`);
        f.grams = [...grams].filter((g) => learnable(g) && learned[g]);
      }
    }
    list.push(f);
  }
  // mass (lab: learnNorm): each collection's learned mass, read once a save.
  return { learned, hasLearned, fields: list, totals: new Map(), taught: new Map(), mass: massOf(prefs) };
}

function collectMatches(candidate, candidateIndex, scan, recent = new Map()) {
  const matches = [];
  const { learned, social, reach } = scan;
  // What a learned word is worth here: its weight, more while your latest move of a save with that word
  // is fresh and came here, less while it's fresh and was moved out of here (recentLessons).
  // weigh (lab: creatorCalib): another way to weigh it (accountWeight, for accounts).
  const learnedHere = (g, weigh = null) => {
    const w = weigh ? weigh(learned[g], candidate.id) : LAB.nb ? nbWeight(learned, learned[g], candidate.id) : learnedWeight(learned[g], candidate.id, scan.totals, scan.mass);
    const last = recent.get(g);
    // A fresh move counts for a word you taught this collection, even where nb's ratio gives it no pull of
    // its own (five kettles kept in Desk, then one moved to Coffee setup: "kettle" is still more Desk's).
    if (!last || !(learned[g]?.[candidate.id] > 0)) return w;
    if (last.to === candidate.id) return w + (LAB.recentWeight ?? RECENT_WEIGHT) * last.fresh;
    // Only the collection you moved it out of is held back; the others keep what they learned.
    return last.from === candidate.id ? w * (1 - last.fresh) : w;
  };
  let taught = scan.taught.get(candidate.id);
  if (!taught) scan.taught.set(candidate.id, (taught = new Map()));
  const KW = LAB.kwWeight ? { ...KW_WEIGHT, ...LAB.kwWeight } : KW_WEIGHT;
  const topicWeight = candidate.topicWeight || KW.strong;
  const add = (field, keyword, matched, weight, kind) => {
    // Built-in words give way to what you've taught it; your own keywords never do.
    if (scan.hasLearned && BUILT_IN_KINDS.has(kind)) {
      let elsewhere = taught.get(matched);
      if (elsewhere === undefined) taught.set(matched, (elsewhere = taughtElsewhere(matched, candidate.id, learned)));
      if (elsewhere) return;
    }
    matches.push({ candidateIndex, field, keyword, matched, weight, kind });
  };
  for (const { field, text, stems, grams } of scan.fields) {
    if (field === 'creator') {
      // Posts from an account you've filed before: the account is the word.
      const w = candidate.id ? learnedHere(text, LAB.creatorCalib ? accountWeight : null) : 0;
      if (w > 0) add(field, text, text, w, 'learned');
      continue;
    }
    if (field === 'mentions') {
      // LAB.creatorMentions: accounts the caption credits ("🎥 @thatchef"), as you've filed their posts.
      for (const who of text.split(' ')) {
        const w = candidate.id ? learnedHere(who, LAB.creatorCalib ? accountWeight : null) : 0;
        if (w > 0) add(field, who, who, w, 'learned');
      }
      continue;
    }
    for (const kw of candidate.strong) {
      const m = matchKeyword(kw, text);
      if (!m) continue;
      const isTopic = candidate.topic?.has(kw);
      // Lab (vocabSocial): a shopping word that is an everyday word in a post counts as an ordinary keyword there.
      if (social && !isTopic && LAB.vocabSocial && SOCIAL_SOFT.has(kw)) add(field, kw, m, KW.regular, 'regular');
      else add(field, kw, m, isTopic ? topicWeight : KW.strong, isTopic ? 'topic' : 'strong');
    }
    for (const kw of candidate.regular) {
      const m = matchKeyword(kw, text);
      if (m) add(field, kw, m, KW.regular, 'regular');
    }
    for (const kw of candidate.user) {
      const m = matchKeyword(kw, text);
      if (m) add(field, kw, m, KW.user, 'user');
    }
    // Words of the small groups under the collection's topic (lab: LAB.groups).
    if (candidate.groupTopic && reach && field !== 'tags') {
      for (const [t, topics] of reach.groups(field, text)) if (topics.has(candidate.groupTopic)) add(field, `~${t}`, t, LAB.groupWeight ?? 0.5, 'group');
    }
    // Collection name / alias tokens appearing in the text ("Lamps" vs "table lamp").
    // Only in fields that say what the product is: names like "Home", "Body" or
    // "Gear" are everyday words in descriptions ("home office", "full body").
    if (!candidate.virtual && stems) {
      for (const nt of candidate.nameTokens) {
        const parts = nt.split(' ');
        if (parts.every((p) => stems.has(p))) add(field, nt, nt, KW.name * Math.min(2, parts.length), 'name');
      }
    }
    // Learned keyword → collection weights (from the user's corrections)
    if (candidate.id && grams) {
      for (const g of grams) {
        const w = learnedHere(g);
        if (w > 0) add(field, g, g, w, 'learned');
      }
      if (reach && LAB.fuzzy) {
        for (const r of reach.fuzzy(field, text)) {
          const w = learnedHere(r.term) * r.factor;
          if (w > 0) add(field, r.term, r.matched, w, 'learned');
          if (w > 0 && LAB.reachTrace) LAB.reachTrace.push({ via: 'fuzzy', id: candidate.id, term: r.term, matched: r.matched, w });
        }
      }
      if (reach && (LAB.bridge || LAB.kindBridge)) {
        for (const r of reach.bridge(field, text)) {
          const p = r.pull[candidate.id];
          if (p > 0) add(field, `~${r.matched}`, r.matched, p * r.factor, 'learned');
          if (p > 0 && LAB.reachTrace) LAB.reachTrace.push({ via: r.via, id: candidate.id, term: r.matched, matched: r.matched, w: p * r.factor });
        }
      }
    }
  }
  return matches;
}

// --- matching beyond exact words (lab: LAB.fuzzy, LAB.bridge, LAB.kindBridge) ----------------------
// A new post often shares few exact words with what was learned: "baking" when "bake" was learned,
// "#mealprep" when "meal prep" was, "sourdoughbread" when "sourdough" was. These reach a learned word by
// looking up the forms a save's word may take (no index, nothing stored). A reach counts for less than
// the word itself.

// A deeper stem than stem(): -ing / -ed off, a final e off, a doubled final consonant single, so
// bake / baked / baking / baker's "bak" meet ("baking" → "bak", "running" → "run"). Only when a vowel
// is left, so "spring", "string" and "need" stay whole.
export function familyStem(word) {
  let w = word;
  const strip = (suf) => {
    if (!w.endsWith(suf)) return false;
    const rest = w.slice(0, -suf.length);
    if (rest.length < 3 || !/[aeiouy]/.test(rest)) return false;
    w = rest;
    return true;
  };
  if (!strip('ings')) if (!strip('ing')) strip('ed');
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1);
  if (w.length > 3 && /([^aeiouls])\1$/.test(w)) w = w.slice(0, -1);
  return w;
}

// Only a word you've filed more than once, mostly in one place, is reached for: in a small library most
// learned words were seen once, and a reach from "feeling" to a once-learned "feel" only spread that
// chance lesson further (reach precision on the warm folds: 6 of 24 saves without this, 2 of 2 with it).
function reliableIn(learned, memo) {
  const minTotal = LAB.reachMin ?? 1;
  const minShare = LAB.reachShare ?? 0.6;
  return (t) => {
    let ok = memo.get(t);
    if (ok !== undefined) return ok;
    ok = false;
    const entry = learned[t];
    if (entry && !t.includes(' ') && !t.startsWith('@') && learnable(t)) {
      let total = 0;
      let top = 0;
      for (const v of Object.values(entry)) if (v > 0) { total += v; top = Math.max(top, v); }
      ok = total >= minTotal && top / total >= minShare;
    }
    memo.set(t, ok);
    return ok;
  };
}

// The forms a word family may take among learned words (stems: no final s): bak → bake, baking, baked.
function familyForms(f) {
  const last = f[f.length - 1];
  return [f, `${f}e`, `${f}ing`, `${f}ed`, `${f}ings`, `${f}${last}ing`, `${f}${last}ed`];
}
// Every word one edit from q that keeps its first letter (no index: a few hundred lookups for a long word).
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
function oneEditForms(q) {
  const out = [];
  for (let i = 1; i < q.length; i++) {
    out.push(q.slice(0, i) + q.slice(i + 1));
    if (i < q.length - 1) out.push(q.slice(0, i) + q[i + 1] + q[i] + q.slice(i + 2));
    for (const c of LETTERS) if (c !== q[i]) out.push(q.slice(0, i) + c + q.slice(i + 1));
  }
  for (let i = 1; i <= q.length; i++) for (const c of LETTERS) out.push(q.slice(0, i) + c + q.slice(i));
  return out;
}

const FUZZY = { family: 0.7, edit: 0.5, split: 0.5, join: 0.7, bridge: 0.5, kind: 0.5 };
const factor = (k) => (LAB.factors && LAB.factors[k] !== undefined ? LAB.factors[k] : FUZZY[k]);

// The learned words a field's text reaches without holding them: [{ term, matched, factor }].
function fuzzyReach(text, learned, tags, memo) {
  const reliable = reliableIn(learned, memo);
  const opt = LAB.fuzzy === true ? { family: true, edit: true, split: true, join: true } : LAB.fuzzy || {};
  const stems = tokenize(text).map(stem);
  const own = new Set(stems);
  const out = [];
  const seen = new Set();
  const push = (term, matched, f) => {
    if (own.has(term) || seen.has(term)) return;
    seen.add(term);
    out.push({ term, matched, factor: f });
  };
  for (const q of own) {
    if (learned[q] || !learnable(q) || q.length < 4) continue;
    if (opt.family) {
      const f = familyStem(q);
      for (const t of familyForms(f)) if (t !== q && t.length >= 4 && reliable(t) && familyStem(t) === f) push(t, q, factor('family'));
    }
    if (opt.edit && q.length >= 8) for (const t of oneEditForms(q)) if (t.length >= 8 && reliable(t)) push(t, q, factor('edit'));
    // "sourdoughbread", "legday": a run-together tag whose parts are learned words (or one learned word
    // and an everyday one).
    // Only a hashtag: in a caption's own words a split is a different word ("template", "watercolor").
    if (opt.split && q.length >= 7 && tags.has(q)) {
      for (let i = q.length - 3; i >= 3; i--) {
        const a = q.slice(0, i);
        const b = q.slice(i);
        const ok = (p) => reliable(p) || reliable(stem(p)) || (p.length >= 3 && (everyday(p) || STOPWORDS.has(p)));
        if (!ok(a) || !ok(b)) continue;
        const parts = [a, reliable(b) ? b : stem(b)].filter((p) => reliable(p));
        if (!parts.length) continue;
        for (const p of parts) push(p, q, factor('split'));
        break;
      }
    }
  }
  // "meal prep" in a caption when "#mealprep" was learned.
  if (opt.join) {
    for (let i = 0; i < stems.length - 1; i++) {
      const j = stems[i] + stems[i + 1];
      if (j.length >= 6 && reliable(j)) push(j, `${stems[i]} ${stems[i + 1]}`, factor('join'));
    }
  }
  return out;
}

// Built-in word lists as clusters of related words (the default categories and the topics): which of
// your collections each cluster's words went to, as you filed them. A save's word you never filed
// ("rigatoni") that sits in a cluster whose other words you filed in Food pulls toward Food. No new
// data ships: the lists are already in the bundle.
// The small word groups (clusters.js): stem -> Set of 'Topic|group'.
let groupWords = null;
export function groupsOf() {
  if (groupWords) return groupWords;
  groupWords = new Map();
  for (const [g, words] of Object.entries(CLUSTERS)) {
    for (const w of words.split(/\s+/)) {
      const s = stem(normalizeText(w));
      if (s.length < 3 || !learnable(s)) continue;
      if (!groupWords.has(s)) groupWords.set(s, new Set());
      groupWords.get(s).add(g);
    }
  }
  return groupWords;
}
// The topic a collection stands for, for its groups: its name or alias is a topic's (as topicWordsFor),
// the same word family ("Gardening" / Garden), or the default category it stands for.
const TAX_TOPIC = { garden: 'Garden', home: 'Home', clothing: 'Fashion', tech: 'Tech', kitchen: 'Food & cooking', fitness: 'Fitness', music: 'Music', crafts: 'Art & design', baby: 'Parenting', pets: 'Pets', books: 'Books', travel: 'Travel', camping: 'Outdoors', care: 'Beauty', auto: 'Cars' };
const groupTopicCache = new Map();
function groupTopicFor(collection, tax) {
  const key = namesKey(collection);
  if (key === null) return groupTopicNamed(collection, tax);
  const k = `${tax ? tax.key : ''}|${key}`;
  if (groupTopicCache.has(k)) return groupTopicCache.get(k);
  const found = groupTopicNamed(collection, tax);
  if (groupTopicCache.size > 2000) groupTopicCache.clear();
  groupTopicCache.set(k, found);
  return found;
}
function groupTopicNamed(collection, tax) {
  const names = [collection.name, ...(collection.aliases || [])].map(normalizeName).filter(Boolean);
  const fam = (n) => n.split(' ').map(familyStem).join(' ');
  for (const [topic] of TOPICS) {
    const all = [topic, ...(TOPIC_ALIASES[topic] || [])].map(normalizeName);
    if (names.some((n) => all.includes(n) || all.some((a) => fam(a) === fam(n)))) return topic;
  }
  return tax ? TAX_TOPIC[tax.key] || null : null;
}

let clusterWords = null;
function clusterOf() {
  if (clusterWords) return clusterWords;
  clusterWords = new Map();
  if (LAB.bridge === 'groups') {
    for (const [s, gs] of groupsOf()) clusterWords.set(s, gs);
    return clusterWords;
  }
  const add = (word, k) => {
    const n = normalizeText(word);
    if (!n || n.includes(' ') || n.length < 4) return;
    const s = stem(n);
    if (!learnable(s)) return;
    if (!clusterWords.has(s)) clusterWords.set(s, new Set());
    clusterWords.get(s).add(k);
  };
  for (const t of DEFAULT_TAXONOMY) for (const w of [...t.strong, ...t.keywords]) add(w, `tax:${t.key}`);
  for (const [topic, phrases] of TOPICS) for (const w of phrases) add(w, `topic:${topic}`);
  return clusterWords;
}
let affinityCache = new WeakMap();
function labReset() {
  clusterWords = null;
  groupTopicCache.clear();
  // Built with stem() and normalizeText(), which switches change (text: stem, urls, emoji).
  groupWords = null;
  splitter = null;
  hashtagDict = null;
  affinityCache = new WeakMap();
}
function clusterAffinity(learned) {
  let aff = affinityCache.get(learned);
  if (aff) return aff;
  const words = clusterOf();
  aff = new Map();
  for (const [t, entry] of Object.entries(learned)) {
    const ks = words.get(t);
    if (!ks) continue;
    for (const [id, w] of Object.entries(entry)) {
      const lw = learnedWeight(entry, id);
      if (!(lw > 0)) continue;
      for (const k of ks) {
        if (!aff.has(k)) aff.set(k, {});
        aff.get(k)[id] = (aff.get(k)[id] || 0) + lw;
      }
    }
  }
  affinityCache.set(learned, aff);
  return aff;
}
// What a word you never filed is worth to each collection through its clusters: { id: weight }.
function bridgeReach(text, learned) {
  const words = clusterOf();
  const aff = clusterAffinity(learned);
  const out = [];
  for (const q of new Set(tokenize(text).map(stem))) {
    if (learned[q] || !learnable(q)) continue;
    const ks = words.get(q);
    if (!ks) continue;
    const pull = {};
    for (const k of ks) {
      const a = aff.get(k);
      if (!a) continue;
      const total = Object.values(a).reduce((s, v) => s + v, 0);
      // A cluster speaks once a few of its words were filed, for the collection that holds most of them.
      if (total < (LAB.bridgeMin || 2)) continue;
      const top = Math.max(...Object.values(a));
      for (const [id, v] of Object.entries(a)) if (v >= 0.5 * top) pull[id] = Math.max(pull[id] || 0, (v / total) * Math.min(1, total / 6));
    }
    out.push({ matched: q, pull });
  }
  return out;
}

// A word you never filed in a collection but saw in posts of a kind (Recipes, Workouts…), and the
// collections that kind's words went to: "rigatoni" from your saved recipes, toward Food.
const kindAffinityCache = new WeakMap();
function kindAffinity(prefs) {
  const lk = prefs.learnedKeywords || {};
  const kinds = prefs.learnedKinds || {};
  let aff = kindAffinityCache.get(kinds);
  if (aff && aff.lk === lk) return aff.map;
  const map = new Map();
  for (const [t, ke] of Object.entries(kinds)) {
    const ce = lk[t];
    if (!ce || !learnable(t)) continue;
    for (const k of Object.keys(ke)) {
      if (k === 'link' || kindShare(ke, k) < 0.5) continue;
      for (const id of Object.keys(ce)) {
        const lw = learnedWeight(ce, id);
        if (!(lw > 0)) continue;
        if (!map.has(k)) map.set(k, {});
        map.get(k)[id] = (map.get(k)[id] || 0) + lw;
      }
    }
  }
  kindAffinityCache.set(kinds, { lk, map });
  return map;
}
function kindReach(text, prefs) {
  const lk = prefs.learnedKeywords || {};
  const kinds = prefs.learnedKinds || {};
  const aff = kindAffinity(prefs);
  const out = [];
  for (const q of new Set(tokenize(text).map(stem))) {
    if (lk[q] || !learnable(q) || !kinds[q]) continue;
    const pull = {};
    for (const k of Object.keys(kinds[q])) {
      if (k === 'link' || kindShare(kinds[q], k) < 0.75) continue;
      const a = aff.get(k);
      if (!a) continue;
      const top = Math.max(...Object.values(a));
      const total = Object.values(a).reduce((s, v) => s + v, 0);
      for (const [id, v] of Object.entries(a)) if (v >= 0.5 * top) pull[id] = Math.max(pull[id] || 0, (v / total) * Math.min(1, total / 6));
    }
    out.push({ matched: q, pull });
  }
  return out;
}

// One save's reaches, worked out once per field however many collections ask.
function reachOf(prefs, product) {
  const learned = prefs.learnedKeywords || {};
  const tags = new Set((Array.isArray(product?.instagram?.hashtags) ? product.instagram.hashtags : []).map((h) => stem(normalizeText(h).replace(/\s+/g, ''))));
  const fz = new Map();
  const br = new Map();
  const memo = new Map();
  const gr = new Map();
  return {
    // The save's words in the small groups, with the topics of their groups: [[word, Set of topics]].
    groups(field, text) {
      if (!gr.has(field)) {
        const gw = groupsOf();
        const list = [];
        for (const t of new Set(tokenize(text).map(stem))) {
          const gs = gw.get(t);
          if (gs) list.push([t, new Set([...gs].map((g) => g.split('|')[0]))]);
        }
        gr.set(field, list);
      }
      return gr.get(field);
    },
    fuzzy(field, text) {
      if (!fz.has(field)) fz.set(field, fuzzyReach(text, learned, tags, memo));
      return fz.get(field);
    },
    bridge(field, text) {
      if (!br.has(field)) {
        const list = [];
        if (LAB.bridge) for (const r of bridgeReach(text, learned)) list.push({ ...r, factor: factor('bridge'), via: 'bridge' });
        if (LAB.kindBridge) for (const r of kindReach(text, prefs)) list.push({ ...r, factor: factor('kind'), via: 'kind' });
        br.set(field, list);
      }
      return br.get(field);
    },
  };
}

// Longer phrase matches dominate shorter ones in the same field ("camp chair" beats "chair").
function applyDominance(matches) {
  const dominable = new Set(['strong', 'regular', 'name', 'topic']);
  // Only a match in the same field can dominate, so each looks among those alone.
  const byField = new Map();
  for (const m of matches) {
    let list = byField.get(m.field);
    if (!list) byField.set(m.field, (list = []));
    list.push(m);
  }
  return matches.filter((m) => {
    if (m.kind === 'learned') return true;
    for (const n of byField.get(m.field)) {
      if (n === m) continue;
      if (n.matched.length <= m.matched.length) continue;
      const asStrong = (k) => (k === 'topic' ? 'strong' : k);
      if (n.candidateIndex === m.candidateIndex && asStrong(n.kind) === asStrong(m.kind)) continue;
      // Built-in words give way to any longer match. The user's own keywords only give
      // way to a longer keyword of theirs: "coffee cup" (Kitchen) beats "coffee" (Food).
      if (!dominable.has(m.kind) && n.kind !== 'user') continue;
      if (matchKeyword(m.matched, n.matched)) return false;
    }
    return true;
  });
}

export function classify(product, context = {}) {
  const collections = context.collections || [];
  const prefs = context.prefs || {};
  const settings = context.settings || {};
  const threshold = Number.isFinite(Number(prefs.confidenceThreshold)) ? Number(prefs.confidenceThreshold) : 0.6;

  const fields = fieldsOf(product, prefs);
  const FW = LAB.fieldWeights ? { ...FIELD_WEIGHTS, ...LAB.fieldWeights } : FIELD_WEIGHTS;
  const candidates = buildCandidates(collections, prefs, settings);
  // What the lab looks at when it tries other ways to be sure (tools/qa/calibration-curve.mjs); null in the app.
  let feat = null;
  // Lab only (tile order): the ranking the tiles are drawn from, once there is one.
  let tileRanking = null;
  // Lab: whether the exemplars reordered the tiles (exRerank); the tile padding (tiles) then keeps that order.
  let reranked = false;

  // 1. Instagram collection name that matches an existing collection => direct hit.
  const igName = product?.instagram?.collectionName;
  if (igName) {
    const direct = findSimilarCollection(igName, collections, 0.85);
    if (direct) {
      return finish({
        collectionId: direct.id, collectionName: direct.name, taxonomyKey: direct.taxonomyKey || null,
        confidence: 0.92, reason: `Instagram collection “${igName}” matches “${direct.name}”`, isNew: false, isInbox: false, alternatives: [],
      });
    }
  }

  // 2. Keyword scoring.
  let all = [];
  // The save's own words, as learned words are written (stems and pairs of them), and its account.
  const own = new Set(fields.creator ? [fields.creator] : []);
  for (const f of ['title', 'description', 'caption', 'alt', 'emoji', 'hashtags']) {
    const stems = tokenize(fields[f] || '').map(stem);
    stems.forEach((t, i) => { own.add(t); if (i < stems.length - 1) own.add(`${t} ${stems[i + 1]}`); });
  }
  const recent = recentLessons(prefs, context.now, (t) => own.has(t));
  const scan = scanOf(fields, prefs);
  // Per save, for every candidate: whether it's a post (vocabSocial), and (lab) the learned words its
  // words reach without holding them (fuzzy, bridge, kindBridge, groups).
  scan.social = !!(product?.instagram || isSocialHost(product?.host || ''));
  scan.reach = LAB.fuzzy || LAB.bridge || LAB.kindBridge || LAB.groups ? reachOf(prefs, product) : null;
  const social = scan.social;
  // The handle's own words ("Reel by @kavo.lune" puts "kavo" and "lune" in the title), and words that say
  // nothing about a post ("reel", "post").
  const creatorWords = !LAB.creatorEmpty ? new Set() : new Set(['reel', 'post', 'instagram', ...tokenize(fields.creator.slice(1)).map(stem), ...tokenize(fields.mentions || '').map(stem)]);
  candidates.forEach((cand, i) => {
    for (const m of collectMatches(cand, i, scan, recent)) all.push(m);
  });
  all = applyDominance(all);
  // A collection named for a topic owns that topic's words: "Claude" says your AI collection, not
  // Technology's built-in idea of AI. Your own keywords and what you've taught it still count.
  const owned = new Map(all.filter((m) => m.kind === 'topic').map((m) => [`${m.field}|${m.matched.toLowerCase()}`, m.candidateIndex]));
  if (owned.size) {
    all = all.filter((m) => {
      const owner = owned.get(`${m.field}|${m.matched.toLowerCase()}`);
      return !BUILT_IN_KINDS.has(m.kind) || owner === undefined || owner === m.candidateIndex;
    });
  }

  const scores = candidates.map(() => 0);
  const explain = candidates.map(() => []);
  // Whether a candidate has evidence about what the product *is*: a match in the
  // title, the store's type/category/breadcrumbs, or the user's own words and history.
  const identified = candidates.map(() => false);
  // Points from the user's own keywords, kept apart to spot a tie between two of them.
  const userScores = candidates.map(() => 0);
  // The different phrases of a collection's topic that matched ("Claude Code", "AI agent" for AI).
  const topicHits = candidates.map(() => new Set());
  // Points by kind of evidence (built-in words, learned words, the account, your keywords), for the lab.
  const kindPts = labOn() ? candidates.map(() => ({})) : null;
  const seen = new Set();
  const learnedHit = candidates.map(() => false);
  const tally = (m) => {
    const key = `${m.candidateIndex}|${m.field}|${m.keyword}`;
    if (seen.has(key)) return;
    seen.add(key);
    const fw = (m.field === 'mentions' && LAB.mentionWeight) || (m.field === 'hashtags' ? (LAB.hashtagWeight ?? FW.hashtags ?? 1.2) : FW[m.field] || 1);
    // LAB.nbFull: learned words are scored together below (nbPosterior), not one by one.
    if (m.kind === 'learned') learnedHit[m.candidateIndex] = true;
    if (!(LAB.nbFull && m.kind === 'learned')) scores[m.candidateIndex] += fw * m.weight;
    if (m.kind === 'user') userScores[m.candidateIndex] += fw * m.weight;
    if (m.kind === 'topic') topicHits[m.candidateIndex].add(m.keyword);
    if (kindPts) {
      const k = evidenceFamily(m);
      const pts = kindPts[m.candidateIndex];
      pts[k] = (pts[k] || 0) + fw * m.weight;
      const wk = `${k}:${m.keyword}`;
      (pts.words ||= new Map()).set(wk, (pts.words.get(wk) || 0) + fw * m.weight);
      (pts.fields ||= new Set()).add(m.field);
    }
    if (IDENTITY_FIELDS.has(m.field) || IDENTITY_KINDS.has(m.kind) || (LAB.hashtagIdentity && m.field === 'hashtags')) identified[m.candidateIndex] = true;
    if (explain[m.candidateIndex].length < 4) explain[m.candidateIndex].push(m);
  };
  // The user's keyword goes first, so it's the one counted when a built-in word is the
  // same ("coffee" is both Kitchen's and the user's): tally() counts a word once.
  all.sort((a, b) => (b.kind === 'user') - (a.kind === 'user'));
  for (const m of all) if (m.field !== 'tags') tally(m);
  // Store tags are often merchandising ("Holiday Gift Guide", "Bundle"), so they
  // only back up a category the product is already identified with.
  for (const m of all) if (m.field === 'tags' && identified[m.candidateIndex]) tally(m);
  if (LAB.nbFull && learnedHit.some(Boolean)) {
    const post = nbPosterior(fields, prefs, candidates, recent);
    const K = LAB.nbK ?? 10;
    candidates.forEach((c, i) => { if (learnedHit[i] && post[i] > 0) scores[i] += K * post[i]; });
  }

  // 3. Retailer preferences learned from past behaviour.
  const host = product?.host || product?.retailerHost || '';
  const retailerPrefs = isSocialHost(host) ? null : (prefs.retailerPrefs || {})[host] || null;
  if (retailerPrefs) {
    const total = Object.values(retailerPrefs).reduce((sum, n) => sum + (n > 0 ? n : 0), 0);
    candidates.forEach((cand, i) => {
      const count = cand.id ? retailerPrefs[cand.id] : 0;
      // A shop you file everywhere (a big department store) says little; one where most of what you
      // file goes to one collection says a lot.
      if (count >= 2 && count / total >= 0.5) {
        scores[i] += Math.min(8, count * 2) * (count / total);
        identified[i] = true;
        explain[i].push({ field: 'retailer', keyword: host, matched: host, weight: count, kind: 'retailer' });
      }
    });
  }

  // 4. (lab) Past saves most like this one, and where you put them (exemplarVote).
  const knn = LAB.exemplars && Array.isArray(prefs.exemplars) && prefs.exemplars.length ? exemplarVote(product, prefs.exemplars, candidates) : null;
  if (knn && LAB.exBoost) {
    candidates.forEach((cand, i) => {
      const v = cand.id ? knn.vote.get(cand.id) || 0 : 0;
      if (!(v > 0)) return;
      scores[i] += LAB.exBoost * (LAB.exBoostShare ? knn.share.get(cand.id) * knn.topSim : v);
      if (LAB.exIdentify) identified[i] = true;
    });
  }

  const ranked = candidates
    .map((cand, i) => ({ cand, score: scores[i], why: explain[i], identified: identified[i], userScore: userScores[i], topicHits: topicHits[i].size }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || (a.cand.virtual === b.cand.virtual ? 0 : a.cand.virtual ? 1 : -1));

  // A collection you gave a keyword to beats one you don't have yet ("stagg" on Coffee setup
  // wins over a new Kitchen for a "Stagg gooseneck kettle").
  const keyedReal = ranked.findIndex((r) => r.userScore > 0 && !r.cand.virtual);
  if (keyedReal > 0 && ranked[0].cand.virtual) ranked.unshift(...ranked.splice(keyedReal, 1));

  // LAB.nbRank / nbVeto / nbBoost: a second opinion from the learned words read together (nbPosterior).
  const nbPost = (LAB.nbRank || LAB.nbVeto || LAB.nbBoost) && ranked.length && learnedHit.some(Boolean) ? nbPosterior(fields, prefs, candidates, recent) : null;
  const nbOf = (r) => (nbPost ? nbPost[candidates.indexOf(r.cand)] || 0 : 0);
  const nbBlend = (list) => {
    if (!nbPost || !list.length) return list;
    const lam = LAB.nbLambda ?? 1;
    const s0 = Math.max(...list.map((r) => r.score));
    return list.map((r) => ({ r, k: r.score / s0 + lam * nbOf(r) })).sort((a, b) => b.k - a.k).map((x) => x.r);
  };
  if (LAB.nbRank === 'all' && nbPost) ranked.splice(0, ranked.length, ...nbBlend(ranked));
  let alternatives = ranked.slice(0, 4).map((r) => ({
    collectionId: r.cand.id, collectionName: r.cand.name, taxonomyKey: r.cand.taxonomyKey, score: Math.round(r.score * 10) / 10, isNew: r.cand.virtual,
  }));
  if (LAB.tiles) tileRanking = ranked;

  if (!ranked.length) {
    return finish({
      collectionId: null, collectionName: 'Review', taxonomyKey: null,
      confidence: 0, reason: 'No category signals found in the product text', isNew: false, isInbox: true, alternatives,
    });
  }

  const top = ranked[0];
  const userWords = (r) => [...new Set(r.why.filter((w) => w.kind === 'user').map((w) => `“${w.keyword}”`))].join(', ');
  // Two of the user's keywords, for different collections, matched equally well (the
  // same keyword on both, say). Their words don't settle it, so ask rather than guess.
  const keyed = ranked.filter((r) => r.userScore > 0).sort((a, b) => b.userScore - a.userScore);
  if (keyed.length > 1 && keyed[0].userScore === keyed[1].userScore) {
    const [a, b] = keyed;
    const suggest = (r) => alternatives.find((x) => x.collectionId === r.cand.id) || { collectionId: r.cand.id, collectionName: r.cand.name, taxonomyKey: r.cand.taxonomyKey, score: r.score, isNew: false };
    return finish({
      collectionId: null, collectionName: 'Review', taxonomyKey: null, confidence: 0.5,
      reason: `Your keywords match both “${a.cand.name}” (${userWords(a)}) and “${b.cand.name}” (${userWords(b)})`,
      isNew: false, isInbox: true, alternatives: [suggest(a), suggest(b), ...alternatives.filter((x) => x.collectionId !== a.cand.id && x.collectionId !== b.cand.id)].slice(0, 4), suggested: suggest(a),
    });
  }
  // A runner-up only drags confidence down fully when it also has identity
  // evidence. Words that merely show up in a description ("wrench", "print")
  // count for much less when the winner is clearly named in the title or type.
  const rivalry = ranked.slice(1).reduce((max, r) => Math.max(max, r.score * (r.identified || !top.identified ? (LAB.rivalIdentified ?? 0.5) : (LAB.rivalUnidentified ?? 0.15))), 0);
  let confidence = (top.score - rivalry) / (top.score + (LAB.confidenceK ?? 3));
  confidence = Math.max(0, Math.min(0.98, confidence));
  feat = labOn() ? { raw: confidence, rivalry } : null;
  // A single low-weight regular keyword should never look confident.
  if (top.score < (LAB.minScore ?? 3)) confidence = Math.min(confidence, 0.35);
  // A collection's keywords are the user's own words: when one matched the winner, trust it.
  if (top.userScore > 0) confidence = Math.max(confidence, 0.85);
  // A collection named for a topic ("AI", "Food") is your own word too: three different phrases of that
  // topic ("Claude Code", "AI agent", "prompts"), with no close rival, say what the save is about.
  else if (top.topicHits >= 3 && rivalry <= top.score * 0.25) { confidence = Math.max(confidence, 0.8); if (feat) feat.topicFloor = true; }

  // A post is filed on more than one everyday word. Its text is a caption, where a single learned word
  // ("step", "guess") turns up by chance; a product's title is its name, where one word ("headlamp") says
  // what it is. So a post needs two different words for the winner, one of them in its title (its first
  // line: words deeper in a caption are too often filler, "honestly", "sooner") or the account it's from.
  // One that names it outright is enough: your keyword, the collection's name or topic, a built-in
  // strong word, or an account you've filed here at least twice and nowhere else to speak of. Otherwise
  // the pick waits in Review as the suggestion.
  if (social && top.userScore === 0 && top.topicHits === 0) {
    const mine = all.filter((m) => candidates[m.candidateIndex] === top.cand);
    const single = (m) => !(m.kind === 'learned' && m.keyword.includes(' '));
    const words = new Set(mine.filter(single).map((m) => m.keyword));
    const leading = mine.some((m) => single(m) && (m.field === 'title' || m.field === 'creator' || (LAB.hashtagLeading && m.field === 'hashtags') || (m.kind !== 'learned' && m.kind !== 'group')));
    const who = (prefs.learnedKeywords || {})[fields.creator];
    let account = !!who && top.cand.id && who[top.cand.id] >= 2 * lesson().light && (labLearning()
      // Lab: with counts stored past the cap, "at least three quarters of it here" is the share itself
      // (the same test as below while a weight is at most the cap).
      ? who[top.cand.id] / positiveTotal(who) >= 0.75
      : learnedWeight(who, top.cand.id) >= 0.75 * who[top.cand.id]);
    // LAB.creatorLoyalMin / creatorLoyalShare: when an account counts as filed in one place.
    if (LAB.creatorLoyalMin !== undefined || LAB.creatorLoyalShare !== undefined) account = loyalTo(who, top.cand.id, LAB.creatorLoyalMin ?? 2 * lesson().light, LAB.creatorLoyalShare ?? 0.75);
    // LAB.creatorEmpty: a post with nothing to read but its account (an emoji caption, "Reel by @x").
    const bare = LAB.creatorEmpty && !!who && ![...own].some((t) => t !== fields.creator && !t.includes(' ') && learnable(t) && !creatorWords.has(t));
    if (bare && loyalTo(who, top.cand.id, LAB.creatorEmptyMin ?? 0.5, LAB.creatorLoyalShare ?? 0.75)) account = true;
    // LAB.mentionNamed: an account the caption credits, filed in one place, names it as its own account would.
    const credited = LAB.mentionNamed && (fields.mentions || '').split(' ').some((m) => m && loyalTo((prefs.learnedKeywords || {})[m], top.cand.id, LAB.creatorLoyalMin ?? 2 * lesson().light, LAB.creatorLoyalShare ?? 0.75));
    const named = account || credited || mine.some((m) => m.kind === 'strong' || m.kind === 'name' || m.field === 'instagramCollection');
    if (feat) Object.assign(feat, { words: words.size, leading, account, named });
    if (!named && (words.size < 2 || !leading)) { confidence = Math.min(confidence, threshold - 0.05); if (feat) feat.socialCap = true; }
    // An account you always file in one place is as good as your own keyword, when nothing else argues.
    else if ((account || credited) && (confidence >= threshold || LAB.creatorFloor || bare)) { if (feat) feat.accountBoost = confidence < AUTO_FILE_CONFIDENCE; confidence = Math.max(confidence, AUTO_FILE_CONFIDENCE); }
  }
  if (feat) {
    const ix = (r) => candidates.indexOf(r.cand);
    const second = ranked[1];
    Object.assign(feat, {
      top: top.cand.name, topId: top.cand.id, topVirtual: top.cand.virtual, topScore: top.score, topIdentified: top.identified,
      userScore: top.userScore, topicHits: top.topicHits, topBuiltIn: (top.cand.strong.length + top.cand.regular.length) > 0,
      topKinds: kindPts[ix(top)], topWords: evidenceWords(kindPts[ix(top)], LAB.minLearned || 0), second: second ? second.cand.name : null, secondScore: second ? second.score : 0,
      secondIdentified: second ? second.identified : false, secondKinds: second ? kindPts[ix(second)] : {}, nRanked: ranked.length, social,
      outs: (prefs.corrections || []).slice(-(LAB.calOuts?.window || 50)).filter((c) => c && c.from && c.from === top.cand.id).length,
      ins: (prefs.corrections || []).filter((c) => c && c.to === top.cand.id).length,
      moves: (prefs.corrections || []).length,
      catchAll: LAB.calCatchAll ? learnedSpread(prefs, top.cand.id) : 0,
    });
    confidence = calibrate(confidence, feat, threshold);
  }
  // (lab) What the neighbours said beside what the words said, for tools/qa/exemplars-bench.mjs diag.
  if (LAB.exProbe) LAB.exProbe({ url: product?.url || '', top: top.cand.id, confidence, userScore: top.userScore, ranked: ranked.slice(0, 6).map((r) => ({ id: r.cand.id, score: r.score })), knn });
  if (knn && top.cand.id && top.userScore === 0) {
    const [bestId, bestShare] = knn.best;
    // (lab) The saves most like this one went elsewhere: ask rather than file.
    if (LAB.exVeto && confidence >= threshold && bestId && bestId !== top.cand.id && bestShare >= LAB.exVeto && knn.n >= (LAB.exVetoMin || 2)) confidence = Math.min(confidence, threshold - 0.05);
    // (lab) The saves most like this one all went where the words point: file it.
    else if (LAB.exAgree && confidence < AUTO_FILE_CONFIDENCE && bestId === top.cand.id && bestShare >= LAB.exAgree && knn.n >= (LAB.exAgreeMin || 3) && knn.topSim >= (LAB.exAgreeSim || 0.3)) confidence = Math.max(confidence, AUTO_FILE_CONFIDENCE);
  }
  // (lab) The tiles, ordered by the words and by the past saves most like this one. When that order
  // puts another collection first and the pick is not sure enough to file without a look, it waits in
  // Review with that one first.
  if (knn && LAB.exRerank) {
    alternatives = rerankWithExemplars(ranked, knn, LAB.exRerank, alternatives);
    reranked = true;
    if (alternatives[0] && alternatives[0].collectionId !== top.cand.id && confidence < AUTO_FILE_CONFIDENCE && top.userScore === 0) confidence = Math.min(confidence, threshold - 0.05);
  }
  if (nbPost && top.cand.id && top.userScore === 0) {
    const p = nbOf(top);
    if (LAB.nbVeto && p < LAB.nbVeto) confidence = Math.min(confidence, threshold - 0.05);
    else if (LAB.nbBoost && p >= LAB.nbBoost && confidence >= threshold) confidence = Math.max(confidence, AUTO_FILE_CONFIDENCE);
  }
  // LAB.creatorDisagree: the words say one place, but the account is one you always file somewhere else.
  // Not sure, then: it waits in Review with the account's collection as the first tile.
  let accountPick = null;
  if (LAB.creatorDisagree && fields.creator && (product?.instagram || isSocialHost(product?.host || '')) && top.userScore === 0) {
    const home = loyalCollection((prefs.learnedKeywords || {})[fields.creator], LAB.creatorDisagreeMin ?? 2 * lesson().light, LAB.creatorDisagreeShare ?? 0.9);
    // 'weak': only when the words for the winner are all things you taught it (no built-in word, topic or
    // collection name), the filler that turns up in any caption.
    const learnedOnly = () => all.every((m) => candidates[m.candidateIndex] !== top.cand || m.kind === 'learned');
    const cand = home && home !== top.cand.id && (LAB.creatorDisagree !== 'weak' || learnedOnly()) ? candidates.find((c) => c.id === home) : null;
    if (cand) {
      confidence = Math.min(confidence, threshold - 0.05);
      const i = candidates.indexOf(cand);
      accountPick = { collectionId: cand.id, collectionName: cand.name, taxonomyKey: cand.taxonomyKey, score: Math.round(scores[i] * 10) / 10, isNew: false };
    }
  }
  if (accountPick) {
    const rest = alternatives.filter((a) => a.collectionId !== accountPick.collectionId);
    alternatives.length = 0;
    alternatives.push(accountPick, ...rest.slice(0, 3));
  }
  const reason = describeWhy(top.why);
  if (confidence < threshold && LAB.nbRank === 'tiles' && nbPost) {
    const tiles = nbBlend(ranked).slice(0, 4).map((r) => alternatives.find((x) => x.collectionId === r.cand.id && x.collectionName === r.cand.name) || { collectionId: r.cand.id, collectionName: r.cand.name, taxonomyKey: r.cand.taxonomyKey, score: Math.round(r.score * 10) / 10, isNew: r.cand.virtual });
    return finish({
      collectionId: null, collectionName: 'Review', taxonomyKey: null,
      confidence, reason: `Low confidence (${Math.round(confidence * 100)}%) for “${tiles[0].collectionName}”: ${reason}`,
      isNew: false, isInbox: true, alternatives: tiles, suggested: tiles[0] || null,
    });
  }
  if (confidence < threshold) {
    return finish({
      collectionId: null, collectionName: 'Review', taxonomyKey: null,
      confidence, reason: `Low confidence (${Math.round(confidence * 100)}%) for “${top.cand.name}”: ${reason}`,
      isNew: false, isInbox: true, alternatives, suggested: alternatives[0] || null,
    });
  }

  return finish({
    collectionId: top.cand.id, collectionName: top.cand.name, taxonomyKey: top.cand.taxonomyKey,
    confidence, reason, isNew: top.cand.virtual, isInbox: false, alternatives,
  });

  function finish(result) {
    result.confidence = Math.round(result.confidence * 100) / 100;
    if (LAB.tiles && tileRanking) {
      // What stays first: the collection it files to, or the two your keywords tied between.
      const pin = !result.isInbox ? [result.collectionId] : result.suggested && result.confidence === 0.5 && /^Your keywords match both/.test(result.reason) ? result.alternatives.slice(0, 2).map((a) => a.collectionId) : [];
      result.alternatives = labTiles(tileRanking, pin, prefs, collections, product, reranked ? result.alternatives : null, LAB.tileRun && result.isInbox && !pin.length && social && tileRanking.length ? runOf(prefs, collections, context.now) : null);
      // The suggestion is what the words say (the reason names it); a run of saves only moves the tiles.
      if (result.isInbox && !pin.length && result.suggested !== undefined) result.suggested = result.alternatives.find((a) => !a.prior && !a.run) || null;
    }
    if (LAB.trace) LAB.trace({ ...(feat || {}), confidence: result.confidence, isInbox: result.isInbox, collectionName: result.collectionName }, product);
    return result;
  }
}

// Which kind of evidence a match is: the account, your keyword, a learned word, or a built-in word.
function evidenceFamily(m) {
  if (m.field === 'creator') return 'creator';
  return m.kind;
}

// The different words behind a candidate's points, by family ({ builtIn, learned, creator, user }). A
// learned pair repeats its two words, and the same word twice ("bak*" and "bake") is one piece of
// evidence, so neither counts again. A learned word counts only with at least `minLearned`
// points (an everyday word you once filed here pulls a little everywhere).
function evidenceWords(pts, minLearned = 0) {
  const out = { builtIn: 0, learned: 0, creator: 0, user: 0, fields: pts?.fields ? [...pts.fields] : [], list: [] };
  const entries = [...(pts?.words || new Map())].map(([w, p]) => {
    const fam = w.slice(0, w.indexOf(':'));
    const raw = w.slice(fam.length + 1);
    return { fam, text: raw.replace(/\*$/, ''), wild: raw.endsWith('*'), p };
  }).filter((e) => !(e.fam === 'learned' && e.text.includes(' ')) && !(e.fam === 'learned' && e.p < minLearned));
  // The same word twice (a built-in word that is also the topic's), or a word ending a wildcard matched.
  const same = (e, o) => o.text === e.text || (e.wild && o.text.startsWith(e.text)) || (o.wild && e.text.startsWith(o.text));
  for (const [i, e] of entries.entries()) {
    if (e.fam !== 'creator' && entries.some((o, j) => j < i && o.fam !== 'creator' && same(e, o))) continue;
    const fam = BUILT_IN_KINDS.has(e.fam) ? 'builtIn' : e.fam;
    out[fam] = (out[fam] || 0) + 1;
    out.list.push(`${e.fam}:${e.text}`);
  }
  out.distinct = out.builtIn + out.learned + out.creator + out.user;
  out.families = ['builtIn', 'learned', 'creator', 'user'].filter((k) => out[k] > 0).length;
  return out;
}

// Lab only: other ways to say how sure the sorter is, each behind a LAB switch (variants in
// tools/qa/sorter-variants.mjs, trade-off in tools/qa/calibration-curve.mjs). `confidence` is the shipped
// one; `f` is what classify saw (top and runner-up, their evidence by family, the overrides that fired).
function calibrate(confidence, f, threshold) {
  let c = confidence;
  if (f.top === null || f.top === undefined) return c;
  const words = f.topWords || {};
  // A post your keyword or an account you always file in one place speaks for is left as it is.
  const vouched = f.userScore > 0 || f.account;
  const post = f.social && !vouched;
  const review = threshold - 0.05;
  // One word, however many fields it shows up in (a post's first line is also its caption), is one piece
  // of evidence: "business" in a reel about a trip, "audiobook" in a reading tip.
  if (LAB.calSingleWord && post && words.distinct <= 1) c = Math.min(c, review);
  // How sure, from how many different words say the same place and how far ahead it is, not from how
  // many points they add up to (a word in the first line already counts three times).
  if (LAB.calBreadth && post && !f.socialCap && f.topScore >= 3) {
    const table = LAB.calBreadth;
    const d = Math.max(1, Math.min(words.distinct || 0, table.length));
    if (d <= 1) c = Math.min(c, review);
    else {
      c = table[d - 1] * (1 - f.rivalry / f.topScore);
      if (f.topicFloor) c = Math.max(c, 0.8);
    }
  }
  // Built-in words say one place and what you've taught it says another: ask.
  if (LAB.calDisagree && post) {
    const tk = f.topKinds || {}; const sk = f.secondKinds || {};
    const mine = (tk.learned || 0) + (tk.creator || 0); const theirs = (sk.learned || 0) + (sk.creator || 0);
    if (theirs >= LAB.calDisagree && theirs > mine) c = Math.min(c, AUTO_FILE_CONFIDENCE - 0.05);
  }
  // A collection you've recently had to move saves out of (a wrong filing you corrected) needs more.
  if (LAB.calOuts && !vouched && f.outs > 0) c -= Math.min(LAB.calOuts.max ?? 0.15, (LAB.calOuts.each ?? 0.05) * f.outs);
  // A catch-all ("Interesting", "Nice products"): a collection most of whose learned words are shared with
  // other places. What it learned pulls everything a little, so it files only on more than one word.
  if (LAB.calCatchAll && post && f.catchAll >= (LAB.calCatchAll.share ?? 0.6) && (words.distinct || 0) < (LAB.calCatchAll.words ?? 3)) c = Math.min(c, AUTO_FILE_CONFIDENCE - 0.05);
  if (LAB.calShift) c -= LAB.calShift;
  return Math.max(0, Math.min(0.98, c));
}

// How much of a collection's learned weight sits in words it shares with other places (0..1): high for
// a catch-all. Worked out once per prefs object.
const spreadCache = new WeakMap();
function learnedSpread(prefs, id) {
  const lk = prefs?.learnedKeywords;
  if (!lk || !id) return 0;
  let byId = spreadCache.get(lk);
  if (!byId) {
    const shared = {}; const total = {};
    for (const entry of Object.values(lk)) {
      const sum = Object.values(entry).reduce((a, v) => a + (v > 0 ? v : 0), 0);
      for (const [cid, w] of Object.entries(entry)) {
        if (!(w > 0)) continue;
        total[cid] = (total[cid] || 0) + w;
        if (w / sum < 0.5) shared[cid] = (shared[cid] || 0) + w;
      }
    }
    byId = Object.fromEntries(Object.keys(total).map((cid) => [cid, (shared[cid] || 0) / total[cid]]));
    spreadCache.set(lk, byId);
  }
  return byId[id] || 0;
}

// --- lab: the order of the tiles when the sorter isn't sure ------------------------------------------
// LAB.tiles turns these on; LAB.tileFill (how many of your collections to offer, filling past the
// evidence with the ones you use most), LAB.tilePrior ('mass' | 'creator' | 'recent' | 'mix'),
// LAB.tileRecentWeight, LAB.tileRecentHalf (moves), LAB.tileRerank (how far the prior moves a
// collection with evidence), LAB.tileTieBreak (equal scores go to the one you use more).
const priorCache = new WeakMap();
function tilePriors(prefs, collections) {
  const learned = prefs?.learnedKeywords || {};
  const log = Array.isArray(prefs?.corrections) ? prefs.corrections : [];
  const key = learned;
  const cached = priorCache.get(key);
  const sig = `${log.length}|${log[log.length - 1]?.at || ''}|${collections.length}|${LAB.tilePrior}|${LAB.tileRecentWeight}|${LAB.tileRecentHalf}`;
  if (cached && cached.sig === sig) return cached.prior;
  const ids = new Set(collections.map((c) => c.id));
  const mass = new Map();
  const who = new Map();
  for (const term in learned) {
    const entry = learned[term];
    const creator = term.charCodeAt(0) === 64; // '@'
    for (const id in entry) {
      const w = entry[id];
      if (!(w > 0) || !ids.has(id)) continue;
      mass.set(id, (mass.get(id) || 0) + w);
      if (creator) who.set(id, (who.get(id) || 0) + w);
    }
  }
  const recent = new Map();
  const half = Number(LAB.tileRecentHalf) || 10;
  for (let k = log.length - 1, n = 0; k >= 0 && n < 60; k--, n++) {
    const to = log[k]?.to;
    if (to && ids.has(to)) recent.set(to, (recent.get(to) || 0) + 0.5 ** (n / half));
  }
  const share = (m) => {
    const total = [...m.values()].reduce((a, b) => a + b, 0);
    return (id) => (total ? (m.get(id) || 0) / total : 0);
  };
  const ms = share(mass); const ws = share(who); const rs = share(recent);
  const kind = LAB.tilePrior || 'mix';
  const rw = LAB.tileRecentWeight ?? 0.5;
  const base = kind === 'creator' ? (who.size ? ws : ms) : ms;
  const prior = new Map();
  for (const id of ids) {
    const v = kind === 'recent' ? rs(id) : base(id) + (kind === 'mix' ? rw * rs(id) : 0);
    if (v > 0) prior.set(id, v);
  }
  priorCache.set(key, { sig, prior });
  return prior;
}

// The collection you put your last save in by hand, when that was at most LAB.tileRun minutes ago: posts saved in
// one sitting mostly go to one place, so it is Review's first tile. It never files anything.
function runOf(prefs, collections, now) {
  const last = (Array.isArray(prefs?.corrections) ? prefs.corrections : []).at(-1);
  const age = (Number.isFinite(Number(now)) ? Number(now) : Date.now()) - Date.parse(last?.at);
  return age >= 0 && age <= LAB.tileRun * 6e4 ? collections.find((c) => c.id === last.to) || null : null;
}

// `order` (optional): tiles already put in order (by the exemplars), kept as they are before the padding.
function labTiles(ranked, pin, prefs, collections, product, order = null, run = null) {
  const prior = tilePriors(prefs, collections);
  const p = (id) => (id ? prior.get(id) || 0 : 0);
  const top = ranked[0]?.score || 0;
  const lambda = Number(LAB.tileRerank) || 0;
  const scored = ranked.map((r) => ({ r, s: r.score + lambda * top * p(r.cand.id) }));
  scored.sort((a, b) => b.s - a.s || (LAB.tileTieBreak ? Number(LAB.tileTieBreak) * (p(b.r.cand.id) - p(a.r.cand.id)) : 0));
  const out = [];
  const seen = new Set();
  const push = (a) => {
    const k = a.collectionId || `new:${a.taxonomyKey}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(a);
  };
  const alt = (r) => ({ collectionId: r.cand.id, collectionName: r.cand.name, taxonomyKey: r.cand.taxonomyKey, score: Math.round(r.score * 10) / 10, isNew: r.cand.virtual });
  for (const id of pin) {
    const r = ranked.find((x) => x.cand.id === id);
    if (r) push(alt(r));
  }
  // `run` marks a tile put ahead of what the words say (when the words agree it is first anyway).
  if (run && scored[0]?.r.cand.id !== run.id) {
    const r = ranked.find((x) => x.cand.id === run.id);
    push({ collectionId: run.id, collectionName: run.name, taxonomyKey: run.taxonomyKey || null, score: r ? Math.round(r.score * 10) / 10 : 0, isNew: false, run: true });
  }
  if (order) for (const a of order) { if (out.length < 4) push(a); }
  else for (const { r } of scored) if (out.length < 4) push(alt(r));
  const want = Number(LAB.tileFill) || 0;
  const real = () => out.filter((a) => a.collectionId).length;
  if (real() < want) {
    const byUse = collections.filter((c) => p(c.id) > 0).sort((a, b) => p(b.id) - p(a.id));
    for (const c of byUse) {
      if (real() >= want) break;
      push({ collectionId: c.id, collectionName: c.name, taxonomyKey: c.taxonomyKey || null, score: 0, isNew: false, prior: true });
    }
  }
  return out;
}

function describeWhy(why) {
  if (!why || !why.length) return 'no matching signals';
  const parts = [];
  const byField = new Map();
  for (const w of why) {
    if (w.kind === 'retailer') {
      parts.push(`you usually file items from ${w.matched} here`);
      continue;
    }
    if (w.field === 'creator') {
      parts.push(`you file posts from ${w.matched} here`);
      continue;
    }
    const label = { title: 'title', description: 'description', schemaCategory: 'category', productType: 'the store’s product type', tags: 'tags', breadcrumbs: 'breadcrumbs', alt: 'image text', cardText: 'card text', caption: 'caption', instagramCollection: 'Instagram collection' }[w.field] || w.field;
    if (!byField.has(label)) byField.set(label, []);
    const tag = w.kind === 'learned' ? ' (learned)' : w.kind === 'user' ? ' (your keyword)' : '';
    byField.get(label).push(`“${w.matched}”${tag}`);
  }
  for (const [label, kws] of byField) parts.push(`${kws.join(', ')} in ${label}`);
  return parts.join('; ');
}

// --- (lab) exemplars: the past saves most like this one -------------------------------------------
// The learned words add up what every save taught, word by word, so a post whose words were each filed
// in several places gets a muddle. Exemplars keep each filed save whole instead, as its telling words
// (salientTerms, single words and the account), with where it went: prefs.exemplars, newest last, at most
// EXEMPLAR_CAP. At sorting time the saves sharing the most telling words with this one (cosine over
// idf-weighted word sets, through an inverted index) vote for their collections.
const EXEMPLAR_CAP = 1500;
const EXEMPLAR_TERMS = 28;
const EXEMPLAR_K = 8;

export function exemplarTerms(product, salient = salientTerms(product)) {
  // The account first, then the post's hashtags, then its words, so a cap keeps the telling ones.
  const all = salient.filter((t) => LAB.exBigrams || !t.includes(' '));
  const who = creatorTerm(product);
  const tags = new Set((Array.isArray(product?.instagram?.hashtags) ? product.instagram.hashtags : []).map((h) => stem(normalizeText(h).replace(/\s+/g, ''))));
  const ordered = [...(who && all.includes(who) ? [who] : []), ...all.filter((t) => tags.has(t) && t !== who), ...all.filter((t) => !tags.has(t) && t !== who)];
  return [...new Set(ordered)].slice(0, LAB.exTerms || EXEMPLAR_TERMS);
}
const termsOf = (e) => (typeof e?.t === 'string' ? e.t.split(' ') : Array.isArray(e?.t) ? e.t : []);

// Written into `next` (a copy learnFromCorrection or learnFromSaves made, whose list is its own).
function rememberExemplar(next, product, salient, toId, options) {
  const t = exemplarTerms(product, salient);
  if (t.length < 2) return;
  if (!Array.isArray(next.exemplars)) next.exemplars = [];
  const list = next.exemplars;
  const id = product?.id || null;
  // A save moved again replaces what it taught before.
  if (id) {
    const at = list.findIndex((e) => e.i === id);
    if (at >= 0) list.splice(at, 1);
  }
  // Terms as one string (none holds a space): about a third smaller than a list of them.
  const e = { c: toId, t: t.join(' ') };
  if (id) e.i = id;
  if (!options.confirm) e.w = 1; // you put it there yourself
  list.push(e);
  const cap = LAB.exCap || EXEMPLAR_CAP;
  if (list.length > cap) list.splice(0, list.length - cap);
}

// An inverted index of the exemplars, built once per list (a list is never changed in place).
const exemplarIndexCache = new WeakMap();
function exemplarIndex(list) {
  let ix = exemplarIndexCache.get(list);
  if (ix) return ix;
  const post = new Map();
  const terms = list.map(termsOf);
  terms.forEach((ts, n) => {
    for (const t of ts) {
      let p = post.get(t);
      if (!p) post.set(t, (p = []));
      p.push(n);
    }
  });
  const N = list.length;
  const idf = new Map();
  for (const [t, p] of post) idf.set(t, Math.log(1 + N / p.length));
  const norm = new Float64Array(N);
  terms.forEach((ts, n) => {
    let s = 0;
    for (const t of ts) s += idf.get(t) ** 2;
    norm[n] = Math.sqrt(s) || 1;
  });
  ix = { post, idf, norm, N };
  exemplarIndexCache.set(list, ix);
  return ix;
}

// The vote of the K past saves most like this one: per collection the sum of their similarities
// (vote), its share of the whole (share), the best collection and its share (best), how many saves
// voted (n) and the closest one's similarity (topSim). null when no past save is like it.
export function exemplarVote(product, list, candidates) {
  const ix = exemplarIndex(list);
  const q = exemplarTerms(product);
  if (q.length < 2) return null;
  const live = new Set(candidates.filter((c) => c.id).map((c) => c.id));
  const unseen = Math.log(1 + ix.N);
  const acc = new Map();
  let qn = 0;
  const who = creatorTerm(product);
  for (const t of q) {
    const p = ix.post.get(t);
    const w = p ? ix.idf.get(t) : unseen;
    qn += w * w;
    if (!p) continue;
    for (const n of p) {
      const a = acc.get(n) || { s: 0, k: 0, who: false };
      a.s += w * w;
      a.k++;
      if (t === who) a.who = true;
      acc.set(n, a);
    }
  }
  qn = Math.sqrt(qn) || 1;
  const near = [];
  for (const [n, a] of acc) {
    const e = list[n];
    if (!live.has(e.c)) continue;
    // One shared word is chance; the account, or two words, is a likeness.
    if (a.k < (LAB.exMinShared || 2) && !a.who) continue;
    near.push({ c: e.c, sim: (a.s / (qn * ix.norm[n])) * (e.w ? LAB.exMoveW || 1 : 1) });
  }
  if (!near.length) return null;
  near.sort((x, y) => y.sim - x.sim);
  const top = near.slice(0, LAB.exK || EXEMPLAR_K);
  const vote = new Map();
  let sum = 0;
  for (const x of top) {
    const v = LAB.exPow ? x.sim ** LAB.exPow : x.sim;
    vote.set(x.c, (vote.get(x.c) || 0) + v);
    sum += v;
  }
  // A few faint likenesses are not a verdict: with exSmooth, the share is of the votes plus that much
  // doubt, so it reaches 1 only as the neighbours get many and close.
  const share = new Map([...vote].map(([c, v]) => [c, v / (sum + (LAB.exSmooth || 0))]));
  const best = [...share].sort((a, b) => b[1] - a[1])[0];
  return { vote, share, best, n: top.length, topSim: top[0].sim };
}

// Review's tiles: each candidate's score as a share of the best score, plus `weight` times its share of
// the exemplar vote; collections only the exemplars name join in.
function rerankWithExemplars(ranked, knn, weight, alternatives) {
  const best = ranked.length ? ranked[0].score : 0;
  const rows = ranked.map((r) => ({ id: r.cand.id, name: r.cand.name, taxonomyKey: r.cand.taxonomyKey, score: r.score, isNew: r.cand.virtual }));
  return rows
    .map((r) => ({ r, key: (best ? r.score / best : 0) + weight * ((r.id && knn.share.get(r.id)) || 0) }))
    .sort((a, b) => b.key - a.key)
    .slice(0, Math.max(4, alternatives.length))
    .map(({ r }) => ({ collectionId: r.id, collectionName: r.name, taxonomyKey: r.taxonomyKey, score: Math.round(r.score * 10) / 10, isNew: r.isNew }));
}

// --- learning -------------------------------------------------------------------

// How hard a learned word pulls toward a collection: its weight there, scaled by the share of the
// word's weight that collection holds. A word you file in one place ("espresso" → Coffee) pulls at
// full strength; one that turns up everywhere ("set", "pack", "black") pulls each place only a little,
// so lots of everyday choices don't drown out the words that mean something.
// `totals` (optional) keeps each entry's total for the rest of one save's sorting; `mass` (lab:
// learnNorm, massOf) reads each collection's weights relative to how much it has learned.
function learnedWeight(entry, collectionId, totals = null, mass = null) {
  const w = entry && entry[collectionId];
  if (!(w > 0)) return 0;
  if (mass) {
    // Lab (learnNorm): each collection's weights are read relative to how much it has learned in all,
    // so a word shared by a big collection and a small one isn't simply the big one's.
    let total = 0;
    for (const [k, v] of Object.entries(entry)) if (v > 0) total += v / (mass.get(k) || 1);
    const mine = w / (mass.get(collectionId) || 1);
    return Math.min(maxLearned(), LAB.learnNormMag ? mine : w) * (mine / total);
  }
  let total = totals?.get(entry);
  if (total === undefined) {
    total = positiveTotal(entry);
    totals?.set(entry, total);
  }
  return Math.min(maxLearned(), w) * (w / total);
}

// --- probabilistic pulls for learned words (LAB.nb, shipped as nbMode 'llr') ------------------------
// What the whole table of learned words says, counted once per table (a lesson copies the table, so a
// new table means new counts): each collection's learned mass (its share of everything you've filed),
// how many words there are, and how many collections each word points to.
const nbStatsCache = new WeakMap();
function nbStats(learned) {
  const hit = nbStatsCache.get(learned);
  if (hit) return hit;
  const mass = Object.create(null);
  let total = 0;
  let V = 0;
  for (const term in learned) {
    const e = learned[term];
    V++;
    for (const id in e) {
      const w = e[id];
      if (!(w > 0)) continue;
      mass[id] = (mass[id] || 0) + w;
      total += w;
    }
  }
  const C = Object.keys(mass).length;
  const stats = { mass, total, V, C };
  nbStatsCache.set(learned, stats);
  return stats;
}

// A learned word's pull toward a collection, from how much more often it turns up in what you filed
// there than in everything else (a smoothed log-likelihood ratio, as multinomial naive Bayes scores a
// word), mapped onto the old scale (0..6) so built-in words keep their weight beside it.
//   nbMode 'llr'  : pull = nbScale * ln(P(t|c) / P(t|not c)), smoothed by nbAlpha lesson units
//   nbMode 'idf'  : old pull times an IDF factor, ln(1 + C/df) / ln(1 + C), df = collections it points to
//   nbMode 'mass' : old pull, but the share each collection holds is measured relative to its size
//                   (P(c|t) with an even prior), so a big collection doesn't own every everyday word
//   nbMode 'post' : old weight times P(c|t) under the smoothed model (base rates as priors)
function nbWeight(learned, entry, collectionId) {
  const w = entry && entry[collectionId];
  if (!(w > 0)) return 0;
  const st = nbStats(learned);
  // Everything you've taught it in one collection: there is nothing to weigh a word against (every ratio
  // is 1, a pull of 0), so a word pulls as it did before nb. A new library's first lessons count at once.
  if (st.C < 2) return learnedWeight(entry, collectionId);
  const mode = LAB.nbMode || 'llr';
  let tot = 0;
  let df = 0;
  for (const id in entry) if (entry[id] > 0) { tot += entry[id]; df++; }
  if (mode === 'idf') {
    const idf = st.C > 1 ? Math.log(1 + st.C / df) / Math.log(1 + st.C) : 1;
    return Math.min(maxLearned(), w) * (w / tot) * idf ** (LAB.nbIdfPow ?? 1);
  }
  const a = LAB.nbAlpha ?? 0.5;
  const mc = st.mass[collectionId] || 0;
  if (mode === 'mass') {
    let norm = 0;
    for (const id in entry) if (entry[id] > 0) norm += entry[id] / ((st.mass[id] || 0) + a * st.V);
    const share = (w / (mc + a * st.V)) / norm;
    return Math.min(maxLearned(), w) * share;
  }
  const pc = (w + a) / (mc + a * st.V);
  const po = (tot - w + a) / (st.total - mc + a * st.V);
  if (mode === 'post') {
    // P(c|t) with each collection's mass as its prior: the share, smoothed toward unseen collections.
    const prior = mc / st.total;
    const post = (pc * prior) / (pc * prior + po * (1 - prior));
    return Math.min(maxLearned(), w) * post;
  }
  if (mode === 'info') {
    // P(c|t) smoothed toward the base rates by nbBeta lessons, times how much the word tells at all (the
    // KL divergence of P(.|t) from the base rates, in nats): an everyday word spread like your library
    // tells nothing; one seen once is mostly the prior until it's seen again.
    const b = LAB.nbBeta ?? 2;
    let info = 0;
    let post = 0;
    for (const id in st.mass) {
      const pi = st.mass[id] / st.total;
      const q = ((entry[id] > 0 ? entry[id] : 0) + b * pi) / (tot + b);
      if (id === collectionId) post = q;
      if (q > 0) info += q * Math.log(q / pi);
    }
    return Math.max(0, Math.min(maxLearned(), (LAB.nbScale ?? 4) * post * info));
  }
  const llr = Math.log(pc / po);
  if (mode === 'llrshare') return Math.max(0, Math.min(maxLearned(), (LAB.nbScale ?? 2) * llr) * (w / tot));
  // Evidence from one quiet lesson is still one lesson: nbShrink holds a word back until it has been
  // seen a few times (w / (w + k)), as a Bayesian would with a prior on the ratio itself.
  const k = LAB.nbShrink ?? 0;
  const conf = k > 0 ? Math.min(maxLearned(), w) / (Math.min(maxLearned(), w) + k) : 1;
  return Math.max(0, Math.min(maxLearned(), (LAB.nbScale ?? 2) * llr * conf));
}

// LAB.nbFull: what everything the save shares with what you've filed says, at once, as multinomial naive
// Bayes does: for each of your collections, the log of how much likelier the save's learned words are
// among that collection's saves than among all of them (each word counted at its field's weight,
// smoothed by nbAlpha), plus the collection's base rate (its share of all you've filed), turned into
// probabilities across your collections. A caption repeats itself, so the sum is cooled: divided by the
// words' total weight over nbTempK, as if it held nbTempK independent words. Your latest moves count as
// they do word by word (recentLessons).
function nbPosterior(fields, prefs, candidates, recent) {
  const learned = prefs?.learnedKeywords || {};
  const st = nbStats(learned);
  const grams = new Map();
  const FW = LAB.fieldWeights ? { ...FIELD_WEIGHTS, ...LAB.fieldWeights } : FIELD_WEIGHTS;
  for (const [field, text] of Object.entries(fields)) {
    if (!text || field === 'retailer') continue;
    const fw = FW[field] || 1;
    const put = (g) => { if (learned[g] && !(grams.get(g) >= fw)) grams.set(g, fw); };
    if (field === 'creator') { put(text); continue; }
    const stems = tokenize(text).map(stem);
    for (let i = 0; i < stems.length; i++) {
      if (learnable(stems[i])) put(stems[i]);
      if (i < stems.length - 1) { const bi = `${stems[i]} ${stems[i + 1]}`; if (learnable(bi)) put(bi); }
    }
  }
  const out = candidates.map(() => 0);
  if (!grams.size || !(st.total > 0)) return out;
  const a = LAB.nbAlpha ?? 0.5;
  const aV = a * st.V;
  let weight = 0;
  for (const fw of grams.values()) weight += fw;
  const T = Math.max(1, weight / (LAB.nbTempK ?? 3));
  const logit = candidates.map((c) => {
    if (!c.id || !(st.mass[c.id] > 0)) return null;
    const mc = st.mass[c.id];
    let L = (LAB.nbPriorW ?? 1) * Math.log((mc + 1) / (st.total + st.C));
    for (const [g, fw] of grams) {
      const e = learned[g];
      let w = e[c.id] > 0 ? e[c.id] : 0;
      const last = recent.get(g);
      if (last && w > 0) w = last.to === c.id ? w + (LAB.recentWeight ?? RECENT_WEIGHT) * last.fresh : last.from === c.id ? w * (1 - last.fresh) : w;
      else if (last && last.to === c.id) w += (LAB.recentWeight ?? RECENT_WEIGHT) * last.fresh;
      let tot = 0;
      for (const id in e) if (e[id] > 0) tot += e[id];
      L += fw * Math.log(((w + a) / (mc + aV)) / ((tot + a) / (st.total + aV)));
    }
    return L / T;
  });
  const top = Math.max(...logit.filter((x) => x !== null));
  let z = 0;
  const ex = logit.map((x) => (x === null ? 0 : Math.exp(x - top)));
  for (const x of ex) z += x;
  return ex.map((x) => x / z);
}
const positiveTotal = (entry) => Object.values(entry).reduce((sum, v) => sum + (v > 0 ? v : 0), 0);

// --- lab switches for what is learned and how much (all off in the app) -----------------------------
//   learnStoreCap      the most one word stores for one collection (default MAX_LEARNED_WEIGHT; Infinity
//                      keeps counts, so how often a word went where survives a big library). Scoring
//                      still caps a word's pull at MAX_LEARNED_WEIGHT.
//   learnKindsCap      the same for kinds (learnedKinds).
//   learnNorm          alpha: read a collection's weights relative to (its learned mass / the mean)^alpha.
//   learnNormMag       with learnNorm, also scale the pull itself, not only the share.
//   learnMoveOut       what a move takes from the collection it left, as a share of the lesson (0.5).
//   learnMoveOutShare  and at least this share of what that collection had stored for the word.
//   learnAutoWeight    what a save the app placed and you never corrected teaches (learnFromSaves; 0.5).
//   learnCheckedWeight what a save you placed or checked teaches there (lab scorecard lessons only).
//   learnMaxTerms      keep at most this many learned words (the least taught go first).
//   learnUpgrade       learnFromSaves acts as a library that learned under the cap of 6 and then took
//                      this build: learn capped, then recountSaturated (learnUpgradeSkip: no recount).
const labLearning = () => LAB.learnStoreCap !== undefined || LAB.learnNorm !== undefined;
const storeCap = () => (Number(LAB.learnStoreCap) > 0 ? Number(LAB.learnStoreCap) : maxLearned());
const kindsCap = () => (Number(LAB.learnKindsCap) > 0 ? Number(LAB.learnKindsCap) : maxLearned());
// Each collection's learned mass over the mean's, raised to alpha, once per prefs (learnNorm).
const massCache = new WeakMap();
function massOf(prefs) {
  const alpha = Number(LAB.learnNorm);
  const lk = prefs?.learnedKeywords;
  if (!(alpha > 0) || !lk) return null;
  const hit = massCache.get(lk);
  if (hit && hit.alpha === alpha) return hit.mass;
  const sums = new Map();
  for (const e of Object.values(lk)) for (const [k, v] of Object.entries(e)) if (v > 0) sums.set(k, (sums.get(k) || 0) + v);
  const mean = sums.size ? [...sums.values()].reduce((a, b) => a + b, 0) / sums.size : 1;
  const mass = new Map([...sums].map(([k, v]) => [k, (v / mean) ** alpha]));
  massCache.set(lk, { alpha, mass });
  return mass;
}
// Keep at most LAB.learnMaxTerms learned words: drop the least taught (by all they hold), single words
// before phrases kept, ties by the word itself so it's the same on every device.
// A single lesson lets it run a tenth over, so the sort is paid once per many moves, not on each.
function pruneTerms(next, slack = 1.1) {
  const max = Number(LAB.learnMaxTerms);
  if (!(max > 0)) return;
  const lk = next.learnedKeywords;
  const n = Object.keys(lk).length;
  if (n <= max * slack) return;
  const ranked = Object.entries(lk).map(([t, e]) => [t, positiveTotal(e)])
    .sort((a, b) => a[1] - b[1] || (b[0].includes(' ') ? 1 : 0) - (a[0].includes(' ') ? 1 : 0) || (a[0] < b[0] ? -1 : 1));
  const out = {};
  const drop = new Set(ranked.slice(0, n - max).map(([t]) => t));
  for (const [t, e] of Object.entries(lk)) if (!drop.has(t)) out[t] = e;
  next.learnedKeywords = out;
}

// Your latest moves count for more than old habits. A save "like one you just moved" shares at least two
// of that save's words (a phrase counts: "sleeping bag" is the phrase and both words; so does the account
// it's from, with one word). For each such word, the newest move that had it (prefs.corrections, the log of moves): where
// it went and how fresh it is, 1 just after the move and halving every RECENT_HALF_LIFE_DAYS. While
// fresh, the word pulls harder toward where you just put it and its pull toward where you moved it from is
// held back, so
// the next save like the one you moved follows it at once instead of after several more moves. Nothing
// new is stored: as the move ages, the learned weights alone decide again.
// `has(term)` says whether the save being sorted has a learned word.
const RECENT_HALF_LIFE_DAYS = 30;
const RECENT_WEIGHT = 2;
export function recentLessons(prefs, now = Date.now(), has = () => true) {
  const out = new Map();
  const log = Array.isArray(prefs?.corrections) ? prefs.corrections : [];
  const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  for (const c of log) {
    if (!c || !c.to || !Array.isArray(c.terms)) continue;
    const then = Date.parse(c.at);
    if (Number.isNaN(then)) continue;
    const fresh = 0.5 ** (Math.max(0, at - then) / ((LAB.recentHalfLifeDays ?? RECENT_HALF_LIFE_DAYS) * 864e5));
    if (fresh < 0.05) continue;
    const shared = c.terms.filter((t) => typeof t === 'string' && has(t));
    if (shared.length < 2) continue;
    // The newest move with the word speaks for it (a library merged from two devices isn't in time order).
    for (const t of shared) if (!(out.get(t)?.then >= then)) out.set(t, { to: c.to, from: c.from || null, fresh, then });
  }
  return out;
}

// How much one choice teaches. A move or a pick at save time is a clear lesson; keeping the suggestion
// you were shown is a quiet one (half a move, so moving the save later takes it back exactly); "use this
// for similar items" and filing from Review count three times.
const LESSON = { confirm: 0.5, light: 1, strong: 3 };

export function emptyPrefs() {
  return {
    learnedKeywords: {},
    learnedKinds: {},
    retailerPrefs: {},
    corrections: [],
    confidenceThreshold: 0.6,
    autoCreateCollections: true,
  };
}

// Record a manual move so future similar items land in `toId`.
// options.strong => the user explicitly asked to use this choice for similar items.
// options.confirm => the user saw where it went and kept it (learnFromConfirmation).
export function learnFromCorrection(product, fromId, toId, prefs, options = {}) {
  const next = copyForLearning(prefs);
  if (toId) teach(next, product, fromId, toId, options);
  pruneTerms(next);
  return next;
}

function copyForLearning(prefs) {
  // Lab only (LAB.stem): a library learned without the light stemmer is rewritten first, so new words and
  // old are written alike. In the app this does nothing.
  const next = restemPrefs({ ...emptyPrefs(), ...(prefs || {}) });
  next.learnedKeywords = { ...(next.learnedKeywords || {}) };
  next.learnedKinds = { ...(next.learnedKinds || {}) };
  next.retailerPrefs = { ...(next.retailerPrefs || {}) };
  next.corrections = [...(next.corrections || [])];
  if (Array.isArray(next.exemplars)) next.exemplars = [...next.exemplars];
  return next;
}

// One lesson, written into `next` (a copy learnFromCorrection or learnFromSaves made).
function teach(next, product, fromId, toId, options) {
  const terms = salientTerms(product);
  const L = lesson();
  const inc = options.weight ?? L[options.confirm ? 'confirm' : options.strong ? 'strong' : 'light'];
  for (const term of terms) {
    const entry = { ...(next.learnedKeywords[term] || {}) };
    entry[toId] = Math.min(storeCap(), (entry[toId] || 0) + inc);
    if (fromId && fromId !== toId && entry[fromId]) {
      const out = Math.max((LAB.learnMoveOut ?? 0.5) * inc, (Number(LAB.learnMoveOutShare) || 0) * entry[fromId]);
      entry[fromId] = Math.max(0, entry[fromId] - out);
    }
    for (const k of Object.keys(entry)) if (!entry[k]) delete entry[k];
    next.learnedKeywords[term] = entry;
  }
  const host = product?.host || '';
  if (host && !isSocialHost(host)) {
    const hp = { ...(next.retailerPrefs[host] || {}) };
    // One save from a shop is one save from it, however sure you were about its words.
    const shop = options.confirm ? L.confirm : L.light;
    hp[toId] = (hp[toId] || 0) + shop;
    if (fromId && fromId !== toId && hp[fromId]) hp[fromId] = Math.max(0, hp[fromId] - 0.5 * shop);
    for (const k of Object.keys(hp)) if (!hp[k]) delete hp[k];
    next.retailerPrefs[host] = hp;
  }
  if (LAB.exemplars) rememberExemplar(next, product, terms, toId, options);
  // The log is of changes you made; keeping a suggestion isn't one.
  if (options.confirm) return;
  next.corrections.push({ at: new Date().toISOString(), itemId: product?.id || null, title: String(product?.title || '').slice(0, 120), from: fromId || null, to: toId, terms, strong: !!options.strong });
  if (next.corrections.length > 200) next.corrections = next.corrections.slice(-200);
}

// Saves already sitting in collections, each a kept suggestion: how the sorter catches up on a
// library filed before it learned this way. One copy for the lot, so a big library stays quick.
// LAB.stem (a lab idea, not shipped): a library learned with the plain stemmer, rewritten for the light one. Stored words are
// already plural-stripped, and the light stemmer only strips -ing / -ed after that, so rewriting each word
// of a stored term gives the term the new stemmer would have learned. Words that become one ("cooking" and
// "cook") add up, capped like any learned weight. Run once (prefs.termStyle 2 marks it): the light stemmer
// isn't meant to run twice on a word ("embedded" is learned as "embed", which would become "emb").
//
// Where it runs: whenever prefs are learned into (copyForLearning), so the lab can try the light stemmer on
// a library learned without it. The app never turns LAB.stem on; shipping it would also mean rewriting each
// stored library once on load and keeping the termStyle 2 mark through import, export and iCloud sync.
// Returns `prefs` itself when there is nothing to do (already termStyle 2, or no light stemmer).
export function restemPrefs(prefs) {
  if (!prefs || prefs.termStyle === 2 || !LAB.stem) return prefs;
  const re = (term) => (term.startsWith('@') ? term : term.split(' ').map(lightSuffix).join(' '));
  const merge = (map) => {
    const out = {};
    for (const [term, entry] of Object.entries(map || {})) {
      const e = (out[re(term)] ||= {});
      for (const [id, w] of Object.entries(entry || {})) e[id] = Math.min(maxLearned(), (e[id] || 0) + (Number(w) || 0));
    }
    return out;
  };
  return {
    ...prefs,
    termStyle: 2,
    learnedKeywords: merge(prefs.learnedKeywords),
    learnedKinds: merge(prefs.learnedKinds),
    corrections: (prefs.corrections || []).map((c) => (Array.isArray(c?.terms) ? { ...c, terms: [...new Set(c.terms.map((t) => (typeof t === 'string' ? re(t) : t)))] } : c)),
  };
}

// Lab (LAB.capPick 'rare' / 'recur'): how many of the saves being learned hold each caption word.
let docFreq = null;
export function learnFromSaves(saves, prefs) {
  if (LAB.learnUpgrade) {
    // Lab: a library that learned under today's cap of 6 and then took a new build with a higher
    // learnStoreCap: learn as it did then, then recount the words it had filled to the cap.
    const { learnUpgrade, learnStoreCap, ...rest } = LAB;
    setSorterLab(rest);
    let old;
    try { old = learnFromSaves(saves, prefs); } finally { setSorterLab({ ...rest, learnUpgrade, learnStoreCap }); }
    return LAB.learnUpgradeSkip ? old : recountSaturated(old, saves);
  }
  if (LAB.capPick === 'rare' || LAB.capPick === 'recur') {
    docFreq = new Map();
    for (const s of saves || []) for (const t of new Set(tokenize(String(s?.instagram?.caption || '').slice(0, LAB.capChars || (LAB.captionChars ?? 600))).map(stem))) docFreq.set(t, (docFreq.get(t) || 0) + 1);
  }
  try { return teachSaves(saves, prefs); } finally { docFreq = null; }
}
function teachSaves(saves, prefs) {
  const next = copyForLearning(prefs);
  for (const s of saves || []) {
    if (s?.collectionId && s.title) teach(next, s, null, s.collectionId, { confirm: true, weight: libraryLessonWeight(s) });
    if (s?.title && isSocialPost(s) && (LEARNED_KINDS.has(s.kind) || s.kind === 'link')) teachKind(next, s, null, s.kind, lesson().confirm);
  }
  pruneTerms(next, 1);
  return next;
}
// A library that learned while weights stopped at MAX_LEARNED_WEIGHT has lost how often its most used
// words went where. Recount those (and only those: a weight under the cap holds every move since) from
// the saves in its collections, as learnFromSaves teaches them, up to the new cap (LAB.learnStoreCap).
// Nothing under the cap changes, so what moves took away stays taken away.
export function recountSaturated(prefs, saves) {
  const fresh = teachSaves((saves || []).filter((s) => s?.collectionId), emptyPrefs());
  const next = copyForLearning(prefs);
  for (const [term, entry] of Object.entries(next.learnedKeywords)) {
    const count = fresh.learnedKeywords[term];
    if (!count) continue;
    let e = null;
    for (const [id, w] of Object.entries(entry)) {
      if (w >= maxLearned() && count[id] > w) (e ||= { ...entry })[id] = Math.min(storeCap(), count[id]);
    }
    if (e) next.learnedKeywords[term] = e;
  }
  return next;
}

// What one save already in a collection teaches (lab: learnAutoWeight, learnCheckedWeight). undefined: a
// kept suggestion's LESSON.confirm, as the app teaches.
function libraryLessonWeight(s) {
  const checked = !!(s.checked || s.filingConfirmed || s.categorizationSource === 'manual');
  if (checked && LAB.learnCheckedWeight !== undefined) return Number(LAB.learnCheckedWeight);
  if (!checked && LAB.learnAutoWeight !== undefined) return Number(LAB.learnAutoWeight);
  return undefined;
}

// --- what kind of thing a post is, as you file them -------------------------------------------
// A post's caption rarely says "workout" the way a page's data does: what makes a mobility tip a
// Workout, or a bakery's reel a Place, is where you put posts like it. Learned only from social posts
// (a page says what it is) and used only on a post the rules found nothing in (kind link): a recipe,
// routine or place the rules read is never overridden.
const LEARNED_KINDS = new Set(['workout', 'place', 'media', 'book', 'recipe']);
const isSocialPost = (p) => !!(p?.isInstagram || p?.instagram || isSocialHost(p?.host || hostOf(p?.url)));
const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ''; } };
const KIND_MIN_SCORE = 2;
// A word speaks for a kind only when most of what you taught it points there. "Move", "build" and "high"
// turn up in workouts and in everything else, and used to pull a stock tip into Workouts; measured on the
// scorecard (tools/qa/scorecard.mjs): wrong placements 10.5% -> 8.2% with no fewer right. The account is exempt.
const KIND_WORD_SHARE = 0.75;
const kindShare = (entry, kind) => (entry[kind] > 0 ? entry[kind] / Object.values(entry).reduce((sum, v) => sum + (v > 0 ? v : 0), 0) : 0);

function teachKind(next, product, fromKind, toKind, inc) {
  for (const term of salientTerms(product)) {
    const entry = { ...(next.learnedKinds[term] || {}) };
    entry[toKind] = Math.min(kindsCap(), (entry[toKind] || 0) + inc);
    if (fromKind && fromKind !== toKind && entry[fromKind] > 0) entry[fromKind] = Math.max(0, entry[fromKind] - 0.5 * inc);
    // You say this one is a workout: that outweighs what filing the word in collections says (kindEntry),
    // which counts shop products too. Below zero is read only there; everywhere else it counts as nothing.
    if (LAB.kindPlaces && inc >= lesson().strong && toKind !== 'link' && !(entry.link > 0) && next.learnedKeywords?.[term]) entry.link = Math.max(-kindsCap(), (entry.link || 0) - inc);
    for (const k of Object.keys(entry)) if (!entry[k]) delete entry[k];
    next.learnedKinds[term] = entry;
  }
}

// You changed a social post's kind (a link to a Workout, a Workout back to a link): a clear lesson.
export function learnKindFromCorrection(product, fromKind, toKind, prefs) {
  const next = copyForLearning(prefs);
  if (isSocialPost(product) && (LEARNED_KINDS.has(toKind) || toKind === 'link')) teachKind(next, product, fromKind, toKind, lesson().strong);
  return next;
}

// What a word was taught as a kind, beside how often posts with it went into your collections (LAB.kindPlaces).
// A post in a collection is a plain link, but filing one there never taught that: a move or a kept
// suggestion teaches words for the collection only, and an imported post, stored as a product, taught no
// kind at all. So a word filed a dozen times in AI and twice in Workouts still said "workout". The
// collection's own words already hold that count: nothing new is stored, and a library that has learned
// for months has it at once.
const kindEntry = (kinds = {}, places) => {
  const filed = places ? Math.min(kindsCap(), positiveTotal(places)) + Math.min(0, kinds.link || 0) : 0;
  return filed > (kinds.link || 0) ? { ...kinds, link: filed } : kinds;
};

// The kind your past posts say this one is, with the words that said it, or null.
export function learnedKindOf(product, prefs) {
  const learned = prefs?.learnedKinds || {};
  if (!isSocialPost(product) || !hasKeys(learned)) return null;
  const stems = tokenize(`${product.title || ''} ${product.description || ''} ${(product.instagram?.hashtags || []).join(' ')}`).map(stem);
  const grams = new Set(stems);
  for (let i = 0; i < stems.length - 1; i++) grams.add(`${stems[i]} ${stems[i + 1]}`);
  // The account it's from: a chef's posts you keep turning into Recipes.
  const who = creatorTerm(product);
  if (who) grams.add(who);
  const score = {};
  const why = {};
  const places = LAB.kindPlaces ? prefs?.learnedKeywords || {} : {};
  for (const g of grams) {
    if ((g !== who && !learnable(g)) || (!learned[g] && !places[g])) continue;
    const entry = kindEntry(learned[g], places[g]);
    for (const k of Object.keys(entry)) {
      const w = learnedWeight(entry, k);
      if (!(w > 0) || (g !== who && kindShare(entry, k) < KIND_WORD_SHARE)) continue;
      score[k] = (score[k] || 0) + w;
      (why[k] ||= []).push([g, w]);
    }
  }
  const [top, second] = Object.entries(score).sort((a, b) => b[1] - a[1]);
  if (!top || !LEARNED_KINDS.has(top[0]) || top[1] < KIND_MIN_SCORE || (second && second[1] > top[1] * 0.5)) return null;
  return { kind: top[0], score: top[1], words: why[top[0]].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g]) => g) };
}

// You saw the collection a save was going to and kept it: a quiet lesson toward that collection.
export function learnFromConfirmation(product, toId, prefs) {
  return learnFromCorrection(product, null, toId, prefs, { confirm: true });
}

// Drop every learned reference to a collection that no longer exists (or was merged).
export function forgetCollection(prefs, collectionId, replacementId = null) {
  const next = { ...emptyPrefs(), ...(prefs || {}) };
  const lk = {};
  for (const [term, entry] of Object.entries(next.learnedKeywords || {})) {
    const e = { ...entry };
    if (e[collectionId]) {
      if (replacementId) e[replacementId] = Math.min(maxLearned(), (e[replacementId] || 0) + e[collectionId]);
      delete e[collectionId];
    }
    if (Object.keys(e).length) lk[term] = e;
  }
  next.learnedKeywords = lk;
  const rp = {};
  for (const [host, entry] of Object.entries(next.retailerPrefs || {})) {
    const e = { ...entry };
    if (e[collectionId]) {
      if (replacementId) e[replacementId] = (e[replacementId] || 0) + e[collectionId];
      delete e[collectionId];
    }
    if (Object.keys(e).length) rp[host] = e;
  }
  next.retailerPrefs = rp;
  if (Array.isArray(next.exemplars)) {
    next.exemplars = next.exemplars.map((e) => (e && e.c === collectionId ? (replacementId ? { ...e, c: replacementId } : null) : e)).filter(Boolean);
  }
  next.corrections = (next.corrections || [])
    .map((c) => {
      if (c.to === collectionId) return replacementId ? { ...c, to: replacementId } : null;
      if (c.from === collectionId) return { ...c, from: replacementId || null };
      return c;
    })
    .filter(Boolean);
  return next;
}

// --- what it learned, shown to the user ---------------------------------------------

// A keyword as people read it: a trailing * (any ending) shows as "…", so "hik*" reads "hik…".
export function keywordLabel(keyword) {
  const k = String(keyword || '');
  return k.endsWith('*') ? `${k.slice(0, -1)}…` : k;
}

// Each learned word and shop, with the collection it pulls hardest toward, strongest first
// (Settings → What it learned).
export function learnedSummary(prefs, collections, { maxTerms = 25, maxRetailers = 15 } = {}) {
  const names = new Map((collections || []).map((c) => [c.id, c.name]));
  const top = (entry) => Object.entries(entry || {}).filter(([id, w]) => names.has(id) && Number(w) > 0).sort((a, b) => b[1] - a[1])[0];
  const lk = Object.entries(prefs?.learnedKeywords || {});
  const terms = lk.map(([term, entry]) => {
    const [collectionId, w] = top(entry) || [];
    return collectionId ? { term, collectionId, collectionName: names.get(collectionId), weight: Number(w) } : null;
  }).filter(Boolean)
    // Strongest first; on a tie the longer phrase, which says more ("side table" before "side").
    .sort((a, b) => b.weight - a.weight || b.term.split(' ').length - a.term.split(' ').length || a.term.localeCompare(b.term));
  const retailers = Object.entries(prefs?.retailerPrefs || {}).map(([host, entry]) => {
    const [collectionId, n] = top(entry) || [];
    return collectionId ? { host, collectionId, collectionName: names.get(collectionId), count: Number(n) } : null;
  }).filter(Boolean).sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));
  return {
    terms: terms.slice(0, maxTerms),
    retailers: retailers.slice(0, maxRetailers),
    termCount: terms.length,
    moveCount: (prefs?.corrections || []).length,
  };
}

// The words that file saves into a collection besides the ones you typed: what it learned
// from your moves (words whose strongest pull is this collection) and, for a built-in kind
// of collection (Kitchen, Outdoors…), its built-in words. Your own keywords are left out.
export function collectionWords(collection, collections, prefs, { maxLearned = 24 } = {}) {
  if (!collection) return { learned: [], builtIn: [], builtInName: null };
  const mine = new Set((collection.keywords || []).map((k) => String(k).toLowerCase()));
  const learned = learnedSummary(prefs, collections, { maxTerms: Infinity }).terms
    .filter((t) => t.collectionId === collection.id && t.weight >= 1 && !mine.has(t.term))
    .slice(0, maxLearned)
    .map(({ term, weight }) => ({ term, weight }));
  const tax = taxonomyFor(collection, collections || []);
  const shown = new Set(learned.map((t) => t.term));
  const builtIn = tax ? [...new Set([...(tax.strong || []), ...tax.keywords])].filter((k) => !mine.has(k) && !shown.has(k)) : [];
  return { learned, builtIn, builtInName: tax ? tax.name : null };
}
