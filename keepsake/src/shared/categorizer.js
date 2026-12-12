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

// Social sites: everything from them shares one host, so where you file Instagram posts says nothing
// about the next one ("you usually file items from instagram.com in Interesting" turned every post into Interesting).
const SOCIAL_HOST = /(^|\.)(instagram\.com|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch|x\.com|twitter\.com|threads\.net|pinterest\.[a-z.]+|reddit\.com|linkedin\.com)$/i;
export const isSocialHost = (host) => SOCIAL_HOST.test(String(host || '').toLowerCase());

// A collection named for a topic ("AI", "Funny", "Business ideas") takes that topic's words
// (src/shared/topics.js), so a post about Claude prompts finds an "AI" collection with no keywords typed.
// Only an exact name or a listed alias counts: "Ai art" is not "AI".
function topicWordsFor(collection) {
  const names = [collection.name, ...(collection.aliases || [])].map(normalizeName).filter(Boolean);
  for (const [topic, phrases] of TOPICS) {
    const all = [topic, ...(TOPIC_ALIASES[topic] || [])].map(normalizeName);
    if (names.some((n) => all.includes(n))) return phrases.map((p) => p.toLowerCase()).filter((p) => p.length >= 2);
  }
  return [];
}

// Switches for trying sorter ideas side by side (tools/qa/sorter-lab.mjs). Always empty in the app,
// where the engine runs exactly as written; the lab sets one variant at a time.
export const LAB = {};
export function setSorterLab(options = {}) {
  for (const k of Object.keys(LAB)) delete LAB[k];
  Object.assign(LAB, options || {});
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
const BUILT_IN_KINDS = new Set(['strong', 'regular', 'name', 'topic']);

// --- text helpers ------------------------------------------------------------

export function normalizeText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\u2019']/g, "'")
    .replace(/[^\p{L}\p{N}'&+\-.\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stem(word) {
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
    .filter((t) => t.length > 1 && !STOPWORDS.has(t) && !/^\d+([.,]\d+)?$/.test(t));
}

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
  // Outside ASCII, letters can match without being equal ("ſ" and "s"), so the pattern decides.
  if (!ASCII.test(needle)) needle = '';
  needleCache.set(keyword, needle);
  return needle;
}
// The text last looked at, lower-cased, or null when it holds more than ASCII (the pattern decides then).
let lastText = null;
let lastLower = null;
function plainLower(text) {
  if (text !== lastText) {
    lastText = text;
    lastLower = ASCII.test(text) ? text.toLowerCase() : null;
  }
  return lastLower;
}

// Matches a keyword (phrase, optional trailing * prefix wildcard) in text.
// Returns the matched text or null.
export function matchKeyword(keyword, text) {
  if (!keyword || !text) return null;
  const needle = keywordNeedle(keyword);
  if (needle && typeof text === 'string') {
    const lower = plainLower(text);
    if (lower !== null && !lower.includes(needle)) return null;
  }
  const m = keywordRegex(keyword).exec(text);
  return m ? m[0] : null;
}

// --- collection name similarity ----------------------------------------------

export function normalizeName(name) {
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
  let best = null;
  let bestScore = 0;
  for (const t of DEFAULT_TAXONOMY) {
    for (const cand of [t.name, ...t.aliases]) {
      const s = nameSimilarity(cand, collection.name);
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
const INSTRUCTION_SENTENCE = /[^.!?\n]*\b(?:ignore (?:all |any |the |your )?(?:previous|prior|above|earlier) (?:instructions?|prompts?)|system\s*:|assistant\s*[,:]|(?:file|put|move|sort|classify|categori[sz]e|mark|label|tag) (?:this|it|me)\b|belongs? (?:in|to) (?:the |your )?[\p{L}\p{N} &'-]{1,40} (?:collection|folder|category)|(?:category|collection|confidence)\s*[:=])[^.!?\n]*/giu;
const withoutInstructions = (text) => String(text || '').replace(INSTRUCTION_SENTENCE, ' ');
export const instructionsIn = (text) => String(text || '').match(INSTRUCTION_SENTENCE) || [];

function fieldsOf(product) {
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
  return fields;
}

// The account a post is from, as a learned word: "@thatchef". Words never start with @, so it can't be
// mistaken for one; it's learned and matched whole (salientTerms, collectMatches, learnedKindOf).
export function creatorTerm(product) {
  const who = String(product?.instagram?.creator || '').trim().replace(/^@+/, '').toLowerCase();
  return /^[\p{L}\p{N}._-]{2,60}$/u.test(who) ? `@${who}` : '';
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
const everyday = (w) => COMMON_WORDS.has(w) || w.includes("'");
const learnable = (t) => t.length >= 3 && !everyday(t) && !t.split(' ').every(everyday);

const CAPTION_TERMS = 12;
export function salientTerms(product, max = 12) {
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
  for (const t of alt.slice(0, 3)) {
    seen.add(t);
    terms.push(t);
  }
  // A post's hashtags are the creator's own labels (#legday, #vanlife): the words most likely to turn
  // up on the next post that belongs in the same place. A post's title is only its caption's first line.
  const tags = (Array.isArray(product?.instagram?.hashtags) ? product.instagram.hashtags : []).map((h) => stem(normalizeText(h).replace(/\s+/g, ''))).filter((t) => learnable(t) && !STOPWORDS.has(t) && !seen.has(t));
  const who = creatorTerm(product);
  // A post's caption says more than its first line (the title): its first few telling words are learned
  // too, so one move teaches enough for the next post like it to be recognised.
  const body = [];
  for (const t of tokenize(String(product?.instagram?.caption || '').slice(0, 600)).map(stem)) {
    if (body.length >= CAPTION_TERMS) break;
    if (t.length >= 4 && !everyday(t) && !seen.has(t) && !body.includes(t)) body.push(t);
  }
  return [...terms.slice(0, max), ...[...new Set(tags)].slice(0, 8), ...body, ...(who ? [who] : [])];
}

// --- scoring ---------------------------------------------------------------------

function buildCandidates(collections, prefs, settings) {
  const candidates = [];
  const covered = new Set();
  // An alias gives way to a collection with that name: "food" means Food, not Kitchen.
  const ownNames = new Map(collections.map((c) => [normalizeName(c.name), c.id]));
  for (const c of collections) {
    const tax = taxonomyFor(c, collections);
    if (tax) covered.add(tax.key);
    const topic = topicWordsFor(c);
    candidates.push({
      id: c.id,
      name: c.name,
      taxonomyKey: tax ? tax.key : null,
      virtual: false,
      strong: [...(tax ? tax.strong : []), ...topic],
      topic: new Set(topic),
      regular: tax ? tax.keywords : [],
      user: c.keywords || [],
      nameTokens: [c.name, ...(c.aliases || [])].map(normalizeName).filter((t) => t && (!ownNames.has(t) || ownNames.get(t) === c.id)),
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
    return Object.entries(e).some(([id, w]) => id !== candidateId && w >= LESSON.light && w > mine);
  };
  return claimed(stems.join(' ')) || (stems.length > 1 && stems.every(claimed));
}

// Whether a learned table has any words, remembered per table once it has some (an empty one is quick
// to check, and a test may fill it in place).
const nonEmpty = new WeakSet();
function hasAnyKey(o) {
  if (nonEmpty.has(o)) return true;
  for (const k in o) if (Object.prototype.hasOwnProperty.call(o, k)) { nonEmpty.add(o); return true; }
  return false;
}

function collectMatches(candidate, candidateIndex, fields, prefs, recent = new Map()) {
  const matches = [];
  // What a learned word is worth here: its weight, more while your latest move of a save with that word
  // is fresh and came here, less while it's fresh and was moved out of here (recentLessons).
  const learnedHere = (g) => {
    const w = LAB.nb ? nbWeight(prefs?.learnedKeywords || {}, (prefs?.learnedKeywords || {})[g], candidate.id) : learnedWeight((prefs?.learnedKeywords || {})[g], candidate.id);
    const last = recent.get(g);
    if (!last || !(w > 0)) return w;
    if (last.to === candidate.id) return w + RECENT_WEIGHT * last.fresh;
    // Only the collection you moved it out of is held back; the others keep what they learned.
    return last.from === candidate.id ? w * (1 - last.fresh) : w;
  };
  const learnedWords = prefs?.learnedKeywords || {};
  // Counted once per table, not once per candidate: a library's table holds thousands of words.
  const hasLearned = hasAnyKey(learnedWords);
  const add = (field, keyword, matched, weight, kind) => {
    // Built-in words give way to what you've taught it; your own keywords never do.
    if (hasLearned && BUILT_IN_KINDS.has(kind) && taughtElsewhere(matched, candidate.id, learnedWords)) return;
    matches.push({ candidateIndex, field, keyword, matched, weight, kind });
  };
  for (const [field, text] of Object.entries(fields)) {
    if (!text) continue;
    if (field === 'retailer') continue; // handled by retailer preferences
    if (field === 'creator') {
      // Posts from an account you've filed before: the account is the word.
      const w = candidate.id ? learnedHere(text) : 0;
      if (w > 0) add(field, text, text, w, 'learned');
      continue;
    }
    for (const kw of candidate.strong) {
      const m = matchKeyword(kw, text);
      if (m) add(field, kw, m, KW_WEIGHT.strong, candidate.topic?.has(kw) ? 'topic' : 'strong');
    }
    for (const kw of candidate.regular) {
      const m = matchKeyword(kw, text);
      if (m) add(field, kw, m, KW_WEIGHT.regular, 'regular');
    }
    for (const kw of candidate.user) {
      const m = matchKeyword(kw, text);
      if (m) add(field, kw, m, KW_WEIGHT.user, 'user');
    }
    // Collection name / alias tokens appearing in the text ("Lamps" vs "table lamp").
    // Only in fields that say what the product is: names like "Home", "Body" or
    // "Gear" are everyday words in descriptions ("home office", "full body").
    if (!candidate.virtual && NAME_FIELDS.has(field)) {
      const textStems = new Set(tokenize(text).map(stem));
      for (const nt of candidate.nameTokens) {
        const parts = nt.split(' ');
        if (parts.every((p) => textStems.has(p))) add(field, nt, nt, KW_WEIGHT.name * Math.min(2, parts.length), 'name');
      }
    }
    // Learned keyword → collection weights (from the user's corrections)
    const learned = learnedWords;
    if (candidate.id && hasLearned) {
      const stems = tokenize(text).map(stem);
      const grams = new Set(stems);
      for (let i = 0; i < stems.length - 1; i++) grams.add(`${stems[i]} ${stems[i + 1]}`);
      for (const g of grams) {
        if (!learnable(g)) continue;
        if (!learned[g]) continue;
        const w = learnedHere(g);
        if (w > 0) add(field, g, g, w, 'learned');
      }
    }
  }
  return matches;
}

// Longer phrase matches dominate shorter ones in the same field ("camp chair" beats "chair").
function applyDominance(matches) {
  const dominable = new Set(['strong', 'regular', 'name', 'topic']);
  return matches.filter((m) => {
    if (m.kind === 'learned') return true;
    for (const n of matches) {
      if (n === m || n.field !== m.field) continue;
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

  const fields = fieldsOf(product);
  const candidates = buildCandidates(collections, prefs, settings);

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
  for (const f of ['title', 'description', 'caption', 'alt']) {
    const stems = tokenize(fields[f] || '').map(stem);
    stems.forEach((t, i) => { own.add(t); if (i < stems.length - 1) own.add(`${t} ${stems[i + 1]}`); });
  }
  const recent = recentLessons(prefs, context.now, (t) => own.has(t));
  candidates.forEach((cand, i) => {
    all = all.concat(collectMatches(cand, i, fields, prefs, recent));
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
  const seen = new Set();
  const learnedHit = candidates.map(() => false);
  const tally = (m) => {
    const key = `${m.candidateIndex}|${m.field}|${m.keyword}`;
    if (seen.has(key)) return;
    seen.add(key);
    const fw = FIELD_WEIGHTS[m.field] || 1;
    // LAB.nbFull: learned words are scored together below (nbPosterior), not one by one.
    if (m.kind === 'learned') learnedHit[m.candidateIndex] = true;
    if (!(LAB.nbFull && m.kind === 'learned')) scores[m.candidateIndex] += fw * m.weight;
    if (m.kind === 'user') userScores[m.candidateIndex] += fw * m.weight;
    if (m.kind === 'topic') topicHits[m.candidateIndex].add(m.keyword);
    if (IDENTITY_FIELDS.has(m.field) || IDENTITY_KINDS.has(m.kind)) identified[m.candidateIndex] = true;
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
  const alternatives = ranked.slice(0, 4).map((r) => ({
    collectionId: r.cand.id, collectionName: r.cand.name, taxonomyKey: r.cand.taxonomyKey, score: Math.round(r.score * 10) / 10, isNew: r.cand.virtual,
  }));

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
  const rivalry = ranked.slice(1).reduce((max, r) => Math.max(max, r.score * (r.identified || !top.identified ? 0.5 : 0.15)), 0);
  let confidence = (top.score - rivalry) / (top.score + 3);
  confidence = Math.max(0, Math.min(0.98, confidence));
  // A single low-weight regular keyword should never look confident.
  if (top.score < 3) confidence = Math.min(confidence, 0.35);
  // A collection's keywords are the user's own words: when one matched the winner, trust it.
  if (top.userScore > 0) confidence = Math.max(confidence, 0.85);
  // A collection named for a topic ("AI", "Food") is your own word too: three different phrases of that
  // topic ("Claude Code", "AI agent", "prompts"), with no close rival, say what the save is about.
  else if (top.topicHits >= 3 && rivalry <= top.score * 0.25) confidence = Math.max(confidence, 0.8);

  // A post is filed on more than one everyday word. Its text is a caption, where a single learned word
  // ("step", "guess") turns up by chance; a product's title is its name, where one word ("headlamp") says
  // what it is. So a post needs two different words for the winner, one of them in its title (its first
  // line: words deeper in a caption are too often filler, "honestly", "sooner") or the account it's from.
  // One that names it outright is enough: your keyword, the collection's name or topic, a built-in
  // strong word, or an account you've filed here at least twice and nowhere else to speak of. Otherwise
  // the pick waits in Review as the suggestion.
  if ((product?.instagram || isSocialHost(product?.host || '')) && top.userScore === 0 && top.topicHits === 0) {
    const mine = all.filter((m) => candidates[m.candidateIndex] === top.cand);
    const single = (m) => !(m.kind === 'learned' && m.keyword.includes(' '));
    const words = new Set(mine.filter(single).map((m) => m.keyword));
    const leading = mine.some((m) => single(m) && (m.field === 'title' || m.field === 'creator' || m.kind !== 'learned'));
    const who = (prefs.learnedKeywords || {})[fields.creator];
    const account = !!who && top.cand.id && who[top.cand.id] >= 2 * LESSON.light && learnedWeight(who, top.cand.id) >= 0.75 * who[top.cand.id];
    const named = account || mine.some((m) => m.kind === 'strong' || m.kind === 'name' || m.field === 'instagramCollection');
    if (!named && (words.size < 2 || !leading)) confidence = Math.min(confidence, threshold - 0.05);
    // An account you always file in one place is as good as your own keyword, when nothing else argues.
    else if (account && confidence >= threshold) confidence = Math.max(confidence, AUTO_FILE_CONFIDENCE);
  }
  if (nbPost && top.cand.id && top.userScore === 0) {
    const p = nbOf(top);
    if (LAB.nbVeto && p < LAB.nbVeto) confidence = Math.min(confidence, threshold - 0.05);
    else if (LAB.nbBoost && p >= LAB.nbBoost && confidence >= threshold) confidence = Math.max(confidence, AUTO_FILE_CONFIDENCE);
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
    return result;
  }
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

// --- learning -------------------------------------------------------------------

// How hard a learned word pulls toward a collection: its weight there, scaled by the share of the
// word's weight that collection holds. A word you file in one place ("espresso" → Coffee) pulls at
// full strength; one that turns up everywhere ("set", "pack", "black") pulls each place only a little,
// so lots of everyday choices don't drown out the words that mean something.
function learnedWeight(entry, collectionId) {
  const w = entry && entry[collectionId];
  if (!(w > 0)) return 0;
  const total = Object.values(entry).reduce((sum, v) => sum + (v > 0 ? v : 0), 0);
  return Math.min(MAX_LEARNED_WEIGHT, w) * (w / total);
}

// --- lab: probabilistic pulls for learned words (LAB.nb) ------------------------------------------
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
  const mode = LAB.nbMode || 'llr';
  let tot = 0;
  let df = 0;
  for (const id in entry) if (entry[id] > 0) { tot += entry[id]; df++; }
  if (mode === 'idf') {
    const idf = st.C > 1 ? Math.log(1 + st.C / df) / Math.log(1 + st.C) : 1;
    return Math.min(MAX_LEARNED_WEIGHT, w) * (w / tot) * idf ** (LAB.nbIdfPow ?? 1);
  }
  const a = LAB.nbAlpha ?? 0.5;
  const mc = st.mass[collectionId] || 0;
  if (mode === 'mass') {
    let norm = 0;
    for (const id in entry) if (entry[id] > 0) norm += entry[id] / ((st.mass[id] || 0) + a * st.V);
    const share = (w / (mc + a * st.V)) / norm;
    return Math.min(MAX_LEARNED_WEIGHT, w) * share;
  }
  const pc = (w + a) / (mc + a * st.V);
  const po = (tot - w + a) / (st.total - mc + a * st.V);
  if (mode === 'post') {
    // P(c|t) with each collection's mass as its prior: the share, smoothed toward unseen collections.
    const prior = mc / st.total;
    const post = (pc * prior) / (pc * prior + po * (1 - prior));
    return Math.min(MAX_LEARNED_WEIGHT, w) * post;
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
    return Math.max(0, Math.min(MAX_LEARNED_WEIGHT, (LAB.nbScale ?? 4) * post * info));
  }
  const llr = Math.log(pc / po);
  if (mode === 'llrshare') return Math.max(0, Math.min(MAX_LEARNED_WEIGHT, (LAB.nbScale ?? 2) * llr) * (w / tot));
  // Evidence from one quiet lesson is still one lesson: nbShrink holds a word back until it has been
  // seen a few times (w / (w + k)), as a Bayesian would with a prior on the ratio itself.
  const k = LAB.nbShrink ?? 0;
  const conf = k > 0 ? Math.min(MAX_LEARNED_WEIGHT, w) / (Math.min(MAX_LEARNED_WEIGHT, w) + k) : 1;
  return Math.max(0, Math.min(MAX_LEARNED_WEIGHT, (LAB.nbScale ?? 2) * llr * conf));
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
  for (const [field, text] of Object.entries(fields)) {
    if (!text || field === 'retailer') continue;
    const fw = FIELD_WEIGHTS[field] || 1;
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
      if (last && w > 0) w = last.to === c.id ? w + RECENT_WEIGHT * last.fresh : last.from === c.id ? w * (1 - last.fresh) : w;
      else if (last && last.to === c.id) w += RECENT_WEIGHT * last.fresh;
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
    const fresh = 0.5 ** (Math.max(0, at - then) / (RECENT_HALF_LIFE_DAYS * 864e5));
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
  return next;
}

function copyForLearning(prefs) {
  const next = { ...emptyPrefs(), ...(prefs || {}) };
  next.learnedKeywords = { ...(next.learnedKeywords || {}) };
  next.learnedKinds = { ...(next.learnedKinds || {}) };
  next.retailerPrefs = { ...(next.retailerPrefs || {}) };
  next.corrections = [...(next.corrections || [])];
  return next;
}

// One lesson, written into `next` (a copy learnFromCorrection or learnFromSaves made).
function teach(next, product, fromId, toId, options) {
  const terms = salientTerms(product);
  const inc = LESSON[options.confirm ? 'confirm' : options.strong ? 'strong' : 'light'];
  for (const term of terms) {
    const entry = { ...(next.learnedKeywords[term] || {}) };
    entry[toId] = Math.min(MAX_LEARNED_WEIGHT, (entry[toId] || 0) + inc);
    if (fromId && fromId !== toId && entry[fromId]) entry[fromId] = Math.max(0, entry[fromId] - 0.5 * inc);
    for (const k of Object.keys(entry)) if (!entry[k]) delete entry[k];
    next.learnedKeywords[term] = entry;
  }
  const host = product?.host || '';
  if (host && !isSocialHost(host)) {
    const hp = { ...(next.retailerPrefs[host] || {}) };
    // One save from a shop is one save from it, however sure you were about its words.
    const shop = options.confirm ? LESSON.confirm : LESSON.light;
    hp[toId] = (hp[toId] || 0) + shop;
    if (fromId && fromId !== toId && hp[fromId]) hp[fromId] = Math.max(0, hp[fromId] - 0.5 * shop);
    for (const k of Object.keys(hp)) if (!hp[k]) delete hp[k];
    next.retailerPrefs[host] = hp;
  }
  // The log is of changes you made; keeping a suggestion isn't one.
  if (options.confirm) return;
  next.corrections.push({ at: new Date().toISOString(), itemId: product?.id || null, title: String(product?.title || '').slice(0, 120), from: fromId || null, to: toId, terms, strong: !!options.strong });
  if (next.corrections.length > 200) next.corrections = next.corrections.slice(-200);
}

// Saves already sitting in collections, each a kept suggestion: how the sorter catches up on a
// library filed before it learned this way. One copy for the lot, so a big library stays quick.
export function learnFromSaves(saves, prefs) {
  const next = copyForLearning(prefs);
  for (const s of saves || []) {
    if (s?.collectionId && s.title) teach(next, s, null, s.collectionId, { confirm: true });
    if (s?.title && isSocialPost(s) && (LEARNED_KINDS.has(s.kind) || s.kind === 'link')) teachKind(next, s, null, s.kind, LESSON.confirm);
  }
  return next;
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
    entry[toKind] = Math.min(MAX_LEARNED_WEIGHT, (entry[toKind] || 0) + inc);
    if (fromKind && fromKind !== toKind && entry[fromKind]) entry[fromKind] = Math.max(0, entry[fromKind] - 0.5 * inc);
    for (const k of Object.keys(entry)) if (!entry[k]) delete entry[k];
    next.learnedKinds[term] = entry;
  }
}

// You changed a social post's kind (a link to a Workout, a Workout back to a link): a clear lesson.
export function learnKindFromCorrection(product, fromKind, toKind, prefs) {
  const next = copyForLearning(prefs);
  if (isSocialPost(product) && (LEARNED_KINDS.has(toKind) || toKind === 'link')) teachKind(next, product, fromKind, toKind, LESSON.strong);
  return next;
}

// The kind your past posts say this one is, with the words that said it, or null.
export function learnedKindOf(product, prefs) {
  const learned = prefs?.learnedKinds || {};
  if (!isSocialPost(product) || !Object.keys(learned).length) return null;
  const stems = tokenize(`${product.title || ''} ${product.description || ''} ${(product.instagram?.hashtags || []).join(' ')}`).map(stem);
  const grams = new Set(stems);
  for (let i = 0; i < stems.length - 1; i++) grams.add(`${stems[i]} ${stems[i + 1]}`);
  // The account it's from: a chef's posts you keep turning into Recipes.
  const who = creatorTerm(product);
  if (who) grams.add(who);
  const score = {};
  const why = {};
  for (const g of grams) {
    if ((g !== who && !learnable(g)) || !learned[g]) continue;
    for (const k of Object.keys(learned[g])) {
      const w = learnedWeight(learned[g], k);
      if (!(w > 0) || (g !== who && kindShare(learned[g], k) < KIND_WORD_SHARE)) continue;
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
      if (replacementId) e[replacementId] = Math.min(MAX_LEARNED_WEIGHT, (e[replacementId] || 0) + e[collectionId]);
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
