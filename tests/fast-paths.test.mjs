// The shortcuts that keep saving, the Wish List and search quick on a big library must never change an
// answer: each is checked here against the plain way of working it out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchKeyword, normalizeText } from '../keepsake/src/shared/categorizer.js';
import { DEFAULT_TAXONOMY } from '../keepsake/src/shared/taxonomy.js';
import { guessTopics, hasTopic, TOPICS } from '../keepsake/src/shared/topics.js';
import { editDistance, searchItems } from '../keepsake/src/shared/search.js';
import { createStore, memoryBackend, memoryRecordBackend, makeItem } from '../keepsake/src/shared/storage.js';
import { undoWishStamps, wishStampToUndo } from '../keepsake/src/shared/wishlist.js';

// matchKeyword as it was before the shortcut: the keyword's pattern, run on the text.
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pluralized = (body) => (/[^aeiou]y$/.test(body) ? `${body.slice(0, -1)}(?:y|ies)` : /[a-z]$/.test(body) ? `${body}(?:e?s)?` : body);
function plainMatch(keyword, text) {
  if (!keyword || !text) return null;
  const prefix = keyword.endsWith('*');
  const body = escapeRegex(normalizeText(prefix ? keyword.slice(0, -1) : keyword)).replace(/\s+/g, '[\\s-]+');
  const m = new RegExp(`(?<![\\p{L}\\p{N}])${prefix ? `${body}[\\p{L}]*` : pluralized(body)}(?![\\p{L}\\p{N}])`, 'iu').exec(text);
  return m ? m[0] : null;
}

const TEXTS = [
  'Rechargeable batteries for the camping lantern', 'two hoodies and a dress', 'Blue HOODIE, size M', 'A cast-iron dutch oven', 'cast iron skillet',
  'the best pour over coffee kettle', 'ſtainless ſteel pan', 'KELVIN lamp 2700K', 'crème brûlée torch', normalizeText('Crème brûlée torch & piñata'),
  'sauté pan 28 cm', '日本のラーメン ramen bowls', 'Fiancée gift ideas: ring dish', 'air-fryer liners', 'AIR FRYER', 'my puppy’s new toys', "puppy's toys",
  'party supplies', 'parties!', 'y', 'ies', '', 'running shoes for flat feet', 'camping', 'campsite chair', 't-shirt', 't shirt', 'tshirts',
  'wifi 6 router', 'wi-fi router', 'iPhone 17 case', 'K-cup pods', 'baby’s first books', 'σοφός ς', 'ΣΟΦΌΣ', 'straße', 'STRASSE', 'µ-fibre cloth', 'μ-fibre',
];

test('matchKeyword: the quick check never changes a match', () => {
  const keywords = [...new Set(DEFAULT_TAXONOMY.flatMap((t) => [...t.strong, ...t.keywords, t.name, ...t.aliases]))];
  keywords.push('battery', 'party', 'puppy', 'y', 'camp*', 'air fryer', 'cast iron', 'crème', 'ſteel', 'k', 'σοφός', 'strasse', 'μ', 'ラーメン', '  ', 'pour  over', 'wi fi', 't shirt', 'k cup');
  let matches = 0;
  for (const text of TEXTS) for (const k of keywords) {
    const want = plainMatch(k, text);
    assert.equal(matchKeyword(k, text), want, `"${k}" in "${text}"`);
    if (want) matches++;
  }
  // Anything that isn't a string is left to the pattern, as before.
  assert.equal(matchKeyword('lamp', ['Lamp']), 'Lamp');
  assert.equal(matchKeyword('lamp', 42), null);
  assert.ok(keywords.length > 1500 && matches > 40, `${keywords.length} keywords, ${matches} matches`);
});

test('hasTopic: the same answer as looking in guessTopics', () => {
  const saves = [
    { title: 'Claude Code tips', description: 'prompt engineering for AI agents with ChatGPT and Claude' },
    { description: 'Building an AI agent with Python, GitHub and Docker. Prompts inside. LLM, GPT.' },
    { description: 'recipe for an AI agent: prompts, ChatGPT, Claude' },
    { description: 'One prompt. Nothing else.' },
    { title: 'Weeknight pasta', description: 'a recipe for dinner: pasta, bread and steak. cooking with a chef in the kitchen' },
    { title: 'Python course', channel: 'freeCodeCamp', description: 'learn programming' },
    { description: 'Travel to Japan: Tokyo itinerary, hotel and flight tips', hashtags: ['#TravelVlog', 'roadTrip'] },
    { description: 'x '.repeat(1500) + 'AI ChatGPT Claude prompts' },
    {}, { title: 'AI' }, { hashtags: ['aitools', 'chatgpt', 'promptengineering'] },
  ];
  const sets = [['AI', 'Programming'], ['AI'], ['Programming'], ['Food & cooking'], ['Travel', 'Learning'], ['Nothing']];
  let yes = 0;
  for (const s of saves) for (const names of sets) {
    const want = guessTopics(s).some((t) => names.includes(t));
    assert.equal(hasTopic(s, names), want, `${JSON.stringify(s).slice(0, 60)} ${names}`);
    if (want) yes++;
  }
  // Every topic, each alone, on a text that names four topics (only three are kept).
  const crowded = { title: 'AI coding tutorial recipe', description: 'ChatGPT prompts, Python and GitHub, how to learn, cooking dinner' };
  for (const [name] of TOPICS) assert.equal(hasTopic(crowded, [name]), guessTopics(crowded).includes(name), name);
  assert.ok(yes >= 8, `${yes} positive cases`);
});

test('searchItems: the kept text gives the same results, and follows a collection’s new name', () => {
  const items = [
    { id: 'a', title: 'Gooseneck kettle', collectionId: 'c1', createdAt: '2026-01-03', description: 'pour over coffee' },
    { id: 'b', title: 'Chicken thighs with rice', collectionId: '', createdAt: '2026-01-02', instagram: { caption: 'crispy chili chicken' } },
    { id: 'c', title: 'Trail running shoes', collectionId: 'c2', createdAt: '2026-01-01', retailer: 'REI' },
  ];
  const names = new Map([['c1', 'Coffee setup'], ['c2', 'Running']]);
  const nameOf = (i) => names.get(i.collectionId) || '';
  const cache = new WeakMap();
  const ids = (r) => ({ ids: r.results.map((x) => [x.item.id, x.score]), query: r.query, corrected: r.corrected });
  for (const q of ['kettle', 'chi', 'coffee', 'runing', 'chiken', 'rei', 'nothing here', 'cofee setup']) {
    for (let pass = 0; pass < 2; pass++) assert.deepEqual(ids(searchItems(items, q, nameOf, cache)), ids(searchItems(items, q, nameOf)), q);
  }
  assert.deepEqual(searchItems(items, 'brewing', nameOf, cache).results, []);
  names.set('c1', 'Brewing');
  assert.deepEqual(searchItems(items, 'brewing', nameOf, cache).results.map((r) => r.item.id), ['a']);
  assert.deepEqual(searchItems(items, 'brewng', nameOf, cache).results.map((r) => r.item.id), ['a'], 'a typo is corrected to the new name');
});

test('the AI change log is still cut to its limit at start, and left unread while under it', async () => {
  const db = memoryRecordBackend();
  let reads = 0;
  const all = db.all.bind(db);
  db.all = (store) => { if (store === 'kv') reads++; return all(store); };
  const store = createStore(memoryBackend(), db);
  await store.init();
  await store.appendAiLog([{ id: 'one', at: '2026-01-01T00:00:00.000Z', changes: [] }]);
  reads = 0;
  await store.init();
  assert.equal(reads, 0, 'a short log is not read when the store starts');
  assert.equal((await store.getAiLog()).length, 1);
  const entry = (n) => ({ id: `e${n}`, at: new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString(), changes: [] });
  await store.appendAiLog(Array.from({ length: 3010 }, (_, n) => entry(n)));
  await store.init();
  const log = await store.getAiLog();
  assert.equal(log.length, 3000);
  assert.equal(log[log.length - 1].id, 'e3009', 'the newest entries stay');
  assert.ok(!log.some((e) => e.id === 'one'), 'the oldest went');
});

test('undoWishStamps: a list read without pictures finds the same saves', async () => {
  const picture = 'data:image/jpeg;base64,AAAA';
  const stamped = (extra = {}) => makeItem({ id: 's1', type: 'instagram', kind: 'product', title: 'Not a product: quote graphic', originalTitle: 'The spark you are chasing', url: 'https://www.instagram.com/reel/AAA/', collectionId: 'rel', price: null, wishHidden: true, understoodAt: '2026-10-21T03:33:12Z', image: picture, images: [picture], details: { category: 'not a product (quote graphic)', summary: 'A quote graphic.', source: 'ai' }, instagram: { caption: 'The spark you are chasing' }, ...extra });
  const make = async () => {
    const store = createStore(memoryBackend(), memoryRecordBackend());
    await store.init();
    const post = await store.addItem(stamped());
    const kept = await store.addItem(stamped({ id: 's2', url: 'https://www.instagram.com/reel/BBB/', wishHidden: false, title: 'Area rug' }));
    return { store, post, kept };
  };
  const a = await make();
  assert.equal(await undoWishStamps(a.store), 1);
  const b = await make();
  // As iOS lists saves: the picture is a marker and the second copy is left out.
  const listed = (await b.store.getItems()).map(({ images, ...i }) => ({ ...i, image: 'data:image/stored;26' }));
  assert.equal(listed.filter(wishStampToUndo).length, 1);
  assert.equal(await undoWishStamps(b.store, listed), 1);
  const [whole, viaList] = [await a.store.getItem(a.post.id), await b.store.getItem(b.post.id)];
  assert.deepEqual([viaList.kind, viaList.title, viaList.details], [whole.kind, whole.title, whole.details]);
  assert.equal(viaList.kind, 'link');
  assert.deepEqual([viaList.image, viaList.images], [picture, [picture]], 'the stored picture is untouched');
  assert.equal((await b.store.getItem(b.kept.id)).kind, 'product', 'what you kept is untouched');
});

test('search skips library preparation when there are no searchable terms', () => {
  const items = [{ title: 'Coffee' }];
  for (const query of ['', '   ', '…!']) {
    const result = searchItems(items, query, () => assert.fail('unexpected collection lookup'));
    assert.deepEqual(result, { results: [], query, corrected: false });
  }
});

test('bounded typo distance agrees with the full matrix across band edges and swaps', () => {
  function full(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + Number(a[i - 1] !== b[j - 1]));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
    return d[a.length][b.length];
  }
  const samples = Array.from({ length: 127 }, (_, n) => (n + 1).toString(2).slice(1));
  for (const a of samples) for (const b of samples) {
    const distance = full(a, b);
    for (const max of [0, 1, 2]) assert.equal(editDistance(a, b, max), Math.min(distance, max + 1), [a, b, max].join('/'));
  }
});

test('short missed searches defer vocabulary until a word can be corrected', () => {
  const item = { title: 'coffee' };
  const cache = new WeakMap();
  assert.deepEqual(searchItems([item], 'zzz xyz', undefined, cache).results, []);
  assert.equal(cache.get(item).words, null);
  assert.equal(searchItems([item], 'cofee', undefined, cache).query, 'coffee');
});
