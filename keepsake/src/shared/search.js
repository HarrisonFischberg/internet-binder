// Library search: local, ranked, forgiving of one typo. Pure (no DOM), so iOS/macOS can share it.
//
// Every word you type has to appear somewhere in the save (word starts count, so "lam" finds "lamp").
// Where it appears sets the rank: title > tags > note > collection > source (shop, site, channel,
// creator) > the rest (description, caption, ingredients, exercises, address, author…).

const FIELD_WEIGHTS = Object.entries({ title: 50, topics: 35, note: 30, collection: 20, source: 15, text: 5 });

export const normalize = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, '');
const words = (s) => normalize(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

// The text of a save, by field. `collectionName` comes from the caller (records only hold the id).
export function searchFields(item, collectionName = '') {
  const d = item.details || {};
  const flat = (v) => (Array.isArray(v) ? v.map((x) => (x && typeof x === 'object' ? x.name || [x.label, x.value].filter(Boolean).join(' ') : x)).join(' ') : v ?? '');
  return {
    title: normalize(item.title),
    topics: normalize((item.topics || []).join(' ')),
    note: normalize(item.note),
    collection: normalize(collectionName),
    source: normalize([item.retailer, item.host, item.instagram?.creator, d.channel, d.siteName, d.platform, d.shopName, d.brand].filter(Boolean).join(' ')),
    text: normalize([item.price !== null && item.price !== undefined ? String(item.price) : '', item.description, item.instagram?.caption, item.instagram?.collectionName, flat(d.ingredients), flat(d.exercises), d.address, d.locality, d.cuisine,
      d.region, d.postalCode, d.country, d.phone, flat(d.hours), item.instagram?.location,
      d.author, d.director, flat(d.genres), d.category, item.productType, item.wishName, flat(item.tags),
      d.model, d.shopTitle, d.shopDescription, d.summary, flat(d.features), flat(d.specs), item.currency].filter(Boolean).join(' ')),
  };
}

// How well a save matches a query: 0 when any word is missing.
export function scoreFields(fields, query) {
  return scoreTerms(fields, words(query));
}

function scoreTerms(fields, terms) {
  if (!terms.length) return 0;
  let total = 0;
  for (const t of terms) {
    let best = 0;
    for (const [field, weight] of FIELD_WEIGHTS) {
      const text = fields[field];
      if (!text) continue;
      const at = text.indexOf(t);
      if (at < 0) continue;
      const wordStart = at === 0 || /[^\p{L}\p{N}]/u.test(text[at - 1]);
      // A whole word or a word start beats the middle of a word ("art" in "tart").
      const s = weight * (wordStart ? 1 : 0.4) + (field === 'title' && at === 0 ? 10 : 0);
      if (s > best) best = s;
    }
    if (!best) return 0;
    total += best;
  }
  return total;
}

// Damerau–Levenshtein distance, stopping early past `max`.
export function editDistance(a, b, max = 2) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  if (!a.length || !b.length) return a.length + b.length;
  // Only cells within max of the diagonal can lead to a match. Keep the last
  // two rows for adjacent swaps, fencing off stale cells as the band moves.
  const limit = max + 1;
  let older = new Array(b.length + 1);
  let prev = new Array(b.length + 1);
  let row = new Array(b.length + 1);
  for (let j = 0; j <= Math.min(b.length, max); j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const start = Math.max(1, i - max);
    const end = Math.min(b.length, i + max);
    row[start - 1] = start === 1 ? i : limit;
    if (i + max <= b.length) prev[end] = limit;
    let rowMin = limit;
    for (let j = start; j <= end; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, older[j - 2] + 1);
      row[j] = d;
      rowMin = Math.min(rowMin, d);
    }
    if (rowMin > max) return limit;
    const spare = older;
    older = prev;
    prev = row;
    row = spare;
  }
  return Math.min(prev[b.length], limit);
}

// When nothing matches: the same query with each unknown word swapped for the closest word in the
// library (one edit for short words, two from 7 letters), or null when there's nothing close.
// The words of a save's text that a typo can be corrected to.
const vocabOf = (fields) => [...new Set(Object.values(fields).flatMap(words).filter((w) => w.length >= 3))];

// `wordLists` (optional): vocabOf for each of allFields, when the caller kept them from an earlier search.
export function correctQuery(query, allFields, wordLists = null) {
  const vocab = new Set();
  for (const list of wordLists || allFields.map(vocabOf)) for (const w of list) vocab.add(w);
  let changed = false;
  const out = words(query).map((t) => {
    if (vocab.has(t)) return t;
    for (const w of vocab) if (w.startsWith(t)) return t;
    const max = t.length >= 7 ? 2 : 1;
    if (t.length < 4) return t;
    let best = null;
    let bestD = max + 1;
    for (const w of vocab) {
      const dist = editDistance(t, w, max);
      if (dist < bestD || (dist === bestD && best && w.length < best.length)) {
        best = w;
        bestD = dist;
      }
    }
    if (best && bestD <= max) {
      changed = true;
      return best;
    }
    return t;
  });
  return changed ? out.join(' ') : null;
}

// Rank a list: [{ item, score }] best first (newest first among equals). `nameOf(item)` gives the
// collection name. Returns { results, query } where query is the one used (corrected or not).
// `cache` (a WeakMap the caller keeps) remembers each save's text between searches, so a keystroke
// doesn't prepare the whole library again. Only for callers whose save objects are replaced, never
// edited in place, when a save changes (the iOS list); a save filed under another name is prepared again.
export function searchItems(items, query, nameOf = () => '', cache = null) {
  const terms = words(query);
  if (!terms.length) return { results: [], query, corrected: false };
  const entryFor = (i) => {
    const name = nameOf(i);
    const hit = cache && cache.get(i);
    if (hit && hit.name === name) return hit;
    const entry = { name, fields: searchFields(i, name), words: null };
    if (cache) cache.set(i, entry);
    return entry;
  };
  const entries = items.map(entryFor);
  const fields = entries.map((e) => e.fields);
  const run = (tokens) => items.map((item, n) => ({ item, score: scoreTerms(fields[n], tokens) })).filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || (a.item.createdAt < b.item.createdAt ? 1 : -1));
  let results = run(terms);
  if (results.length) return { results, query, corrected: false };
  // Short terms never get corrected. Avoid tokenizing the library on early keystrokes.
  if (terms.every((t) => t.length < 4)) return { results, query, corrected: false };
  const fixed = correctQuery(query, fields, entries.map((e) => (e.words ||= vocabOf(e.fields))));
  if (fixed) {
    results = run(words(fixed));
    if (results.length) return { results, query: fixed, corrected: true };
  }
  return { results: [], query, corrected: false };
}
