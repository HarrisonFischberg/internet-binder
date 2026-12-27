// The sorter learns from every collection choice: moves and picks (clear lessons) and suggestions you
// kept (quiet ones). These tests replay a person filing saves and check the sorter gets better at it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, emptyPrefs, learnFromCorrection, learnFromConfirmation, learnFromSaves } from '../keepsake/src/shared/categorizer.js';
import { createStore, memoryBackend, memoryRecordBackend, makeCollection } from '../keepsake/src/shared/storage.js';
import { saveCapture } from '../keepsake/src/shared/capture.js';

// Collections a person made for how they shop, with no keywords typed in: the built-in words
// don't know "Coffee setup" from Kitchen, or that their "Desk" is where lamps and chairs go.
const coffee = makeCollection({ name: 'Coffee setup' });
const camp = makeCollection({ name: 'Trip prep' });
const desk = makeCollection({ name: 'Desk' });
const clothes = makeCollection({ name: 'Wardrobe' });
const collections = [coffee, camp, desk, clothes];

const TRAIN = [
  ['Hario V60 ceramic pour over dripper', coffee], ['Fellow Stagg gooseneck kettle', coffee],
  ['Baratza Encore burr grinder', coffee], ['Chemex pour over glass coffeemaker', coffee],
  ['Acaia Pearl coffee scale', coffee], ['AeroPress espresso maker', coffee], ['Paper filters for V60 dripper', coffee],
  ['Ultralight backpacking tent 2 person', camp], ['Down sleeping bag 20 degree', camp],
  ['Titanium camp stove', camp], ['Headlamp rechargeable 400 lumen', camp], ['Trekking poles carbon', camp],
  ['Inflatable sleeping pad', camp], ['Water filter for backpacking', camp],
  ['Ergonomic office chair mesh', desk], ['LED desk lamp with USB port', desk], ['Standing desk converter', desk],
  ['Monitor arm dual', desk], ['Wool felt desk mat', desk], ['Mechanical keyboard tenkeyless', desk], ['Cable tray under desk', desk],
  ['Merino wool crew sweater', clothes], ['Selvedge denim jeans slim', clothes], ['Oxford button down shirt', clothes],
  ['Waxed canvas field jacket', clothes], ['Leather chelsea boots', clothes], ['Linen camp collar shirt', clothes], ['Wool overshirt', clothes],
];
// Different saves of the same sorts of things, never trained on.
const HELD_OUT = [
  ['Kalita Wave pour over dripper 185', coffee], ['Electric gooseneck kettle with temperature control', coffee],
  ['Comandante hand burr grinder', coffee], ['Espresso scale with timer', coffee], ['Chemex bonded filters', coffee],
  ['Freestanding backpacking tent', camp], ['Synthetic sleeping bag', camp], ['Camp stove fuel canister', camp],
  ['Headlamp waterproof', camp], ['Ultralight sleeping pad', camp],
  ['Mesh office chair with lumbar support', desk], ['Desk lamp architect', desk], ['Monitor arm single', desk],
  ['Desk mat leather', desk], ['Low profile mechanical keyboard', desk],
  ['Cashmere crew sweater', clothes], ['Raw denim jeans straight', clothes], ['Flannel button down shirt', clothes],
  ['Chore jacket canvas', clothes], ['Suede chelsea boots', clothes],
];

const product = ([title], i) => ({ id: `p${i}`, title, host: 'shop.example' });
const right = (prefs, set) => set.filter((row, i) => classify(product(row, i), { collections, prefs }).collectionId === row[1].id).length / set.length;

// A person going through saves: where the sorter got it right they keep it (a quiet lesson), where it
// didn't they move it (a clear one, from wherever it went: Review or the wrong collection).
function file(prefs, rows) {
  return rows.reduce((p, row, i) => {
    const got = classify(product(row, i), { collections, prefs: p });
    return got.collectionId === row[1].id ? learnFromConfirmation(product(row, i), row[1].id, p) : learnFromCorrection(product(row, i), got.collectionId, row[1].id, p);
  }, prefs);
}

test('sorting gets better as you file: held-out saves land right far more often', () => {
  const before = right(emptyPrefs(), HELD_OUT);
  const half = file(emptyPrefs(), TRAIN.filter((_, i) => i % 2 === 0));
  const all = file(emptyPrefs(), TRAIN);
  const mid = right(half, HELD_OUT);
  const after = right(all, HELD_OUT);
  console.log(`held-out accuracy: ${Math.round(before * 100)}% → ${Math.round(mid * 100)}% (half the saves filed) → ${Math.round(after * 100)}% (all)`);
  assert.ok(before <= 0.5, `starts poor on collections it knows nothing about (${before})`);
  assert.ok(mid > before, 'better after some choices');
  assert.ok(after >= mid, 'and better still after more');
  assert.ok(after >= 0.8, `files most new saves right after ${TRAIN.length} choices (${after})`);
});

test('kept suggestions teach too: filing the same saves again with every one kept keeps it right', () => {
  const learned = file(emptyPrefs(), TRAIN);
  const again = file(learned, TRAIN);
  assert.equal(right(again, TRAIN), 1, 'every save it was taught lands where you put it');
  assert.ok(right(again, HELD_OUT) >= right(learned, HELD_OUT), 'confirming never makes it worse');
});

test('kept suggestions are quiet: one move outweighs a kept suggestion, and moving it back takes it back', () => {
  const item = { title: 'Enamel camp mug', host: 'mugs.example' };
  const kept = learnFromConfirmation(item, camp.id, emptyPrefs());
  const moved = learnFromCorrection(item, null, camp.id, emptyPrefs());
  assert.ok(kept.learnedKeywords.mug[camp.id] < moved.learnedKeywords.mug[camp.id]);
  assert.equal(kept.corrections.length, 0, 'the move log lists moves only');
  // Kept in Trip prep, later moved to Coffee setup: Trip prep's pull is gone, Coffee's is there.
  const undone = learnFromCorrection(item, camp.id, coffee.id, kept);
  assert.equal(undone.learnedKeywords.mug[camp.id], undefined);
  assert.ok(undone.learnedKeywords.mug[coffee.id] > 0);
  assert.equal(undone.retailerPrefs['mugs.example'][camp.id], undefined);
});

test('a word you file everywhere does not drag saves anywhere; a word you file in one place does', () => {
  let p = emptyPrefs();
  // "black" turns up in every collection; "espresso" only in Coffee setup.
  for (const [title, col] of [['Black wool sweater', clothes], ['Black desk lamp', desk], ['Black camp chair', camp], ['Black kettle', coffee], ['Black espresso cups', coffee]]) {
    p = learnFromCorrection({ title }, null, col.id, p);
  }
  assert.equal(classify({ title: 'Black' }, { collections, prefs: p }).isInbox, true, 'one everyday word decides nothing');
  const tamper = classify({ title: 'Espresso tamper' }, { collections, prefs: p });
  assert.equal(tamper.collectionId || tamper.suggested?.collectionId, coffee.id);
});

test('a shop you file everywhere counts for less than one you file in one place', () => {
  let p = emptyPrefs();
  const at = (host, col, n) => { for (let i = 0; i < n; i++) p = learnFromCorrection({ title: `thing ${host} ${i}`, host }, null, col.id, p); };
  at('everything.example', desk, 3); at('everything.example', clothes, 3); at('everything.example', camp, 3);
  at('outfitter.example', camp, 3);
  const score = (host) => classify({ title: 'Gift card', host }, { collections, prefs: p }).alternatives.find((a) => a.collectionId === camp.id)?.score || 0;
  assert.ok(score('outfitter.example') > score('everything.example'));
});

async function freshStore() {
  const store = createStore(memoryBackend(), memoryRecordBackend());
  await store.init();
  return store;
}

test('store.confirmFiling learns once per save, and never for a save you moved', async () => {
  const store = await freshStore();
  const { collection: col } = await store.createCollection({ name: 'Coffee setup' });
  const a = await store.addItem({ title: 'Gooseneck kettle', url: 'https://a.example/k', collectionId: col.id, categorizationSource: 'local' });
  assert.equal(await store.confirmFiling(a.id), true);
  const once = (await store.getPrefs()).learnedKeywords;
  assert.ok(Object.values(once).some((e) => e[col.id] > 0));
  assert.equal(await store.confirmFiling(a.id), false, 'a second Done teaches nothing more');
  assert.deepEqual((await store.getPrefs()).learnedKeywords, once);
  const { collection: other } = await store.createCollection({ name: 'Trip prep' });
  const b = await store.addItem({ title: 'Camp stove', url: 'https://a.example/s', collectionId: col.id, categorizationSource: 'local' });
  await store.moveItems([b.id], other.id);
  const afterMove = (await store.getPrefs()).learnedKeywords;
  assert.equal(await store.confirmFiling(b.id), false, 'the move already taught it');
  assert.deepEqual((await store.getPrefs()).learnedKeywords, afterMove);
  const review = await store.addItem({ title: 'Mystery thing', url: 'https://a.example/m', collectionId: null });
  assert.equal(await store.confirmFiling(review.id), false, 'nothing to learn from a save left in Review');
});

test('saving where the toolbar suggested teaches the sorter; an instant save nobody looked at does not', async () => {
  const store = await freshStore();
  const { collection: col } = await store.createCollection({ name: 'Coffee setup', keywords: ['stagg'] });
  const shown = await saveCapture(store, { title: 'Fellow Stagg EKG', url: 'https://shop.example/stagg' }, { confirmed: true });
  assert.equal(shown.item.collectionId, col.id);
  const learned = (await store.getPrefs()).learnedKeywords;
  assert.ok(Object.values(learned).some((e) => e[col.id] > 0), 'kept suggestion learned');
  assert.equal((await store.getItem(shown.item.id)).filingConfirmed, true);
  const before = JSON.stringify((await store.getPrefs()).learnedKeywords);
  await saveCapture(store, { title: 'Stagg pour over set', url: 'https://shop.example/electric' }, { instant: true });
  assert.equal(JSON.stringify((await store.getPrefs()).learnedKeywords), before);
});

test('learnFromSaves is the same as keeping each save where it is, one by one', () => {
  const saves = TRAIN.map(([title, col], i) => ({ id: `s${i}`, title, host: 'shop.example', collectionId: col.id }));
  const oneByOne = saves.reduce((p, s) => learnFromConfirmation(s, s.collectionId, p), emptyPrefs());
  const together = learnFromSaves(saves, emptyPrefs());
  assert.deepEqual(together.learnedKeywords, oneByOne.learnedKeywords);
  assert.deepEqual(together.retailerPrefs, oneByOne.retailerPrefs);
  assert.ok(right(together, HELD_OUT) > right(emptyPrefs(), HELD_OUT), 'a filed library teaches it before any new choice');
});

test('store.learnFromLibrary teaches from what you already filed, once, skipping moves, Review and samples', async () => {
  const store = await freshStore();
  const { collection: trip } = await store.createCollection({ name: 'Trip prep' });
  const add = (title, extra = {}) => store.addItem({ title, url: `https://shop.example/${encodeURIComponent(title)}`, collectionId: trip.id, ...extra });
  await add('Titanium camp stove');
  await add('Folding camp stove');
  await add('Camp stove windscreen');
  await add('Moved lantern', { categorizationSource: 'manual' });
  await add('Sample tarp', { categorizationSource: 'sample' });
  await store.addItem({ title: 'Mystery stove thing', url: 'https://shop.example/m', collectionId: null, needsReview: true });
  assert.equal(await store.learnFromLibrary(), 3);
  const learned = (await store.getPrefs()).learnedKeywords;
  assert.equal(learned['camp stove'][trip.id], 1.5);
  assert.equal(learned.lantern, undefined, 'a moved save taught it when it was moved');
  assert.equal(learned.tarp, undefined, 'samples are not yours');
  assert.equal(await store.learnFromLibrary(), 0, 'only once');
  assert.deepEqual((await store.getPrefs()).learnedKeywords, learned);
  const next = await saveCapture(store, { title: 'Camp stove pot set', url: 'https://shop.example/pot' }, { instant: true });
  assert.equal(next.item.collectionId || next.classification.suggested?.collectionId, trip.id, 'the next stove goes with the others (or is suggested there)');
});

test('your keyword beats a collection you do not have yet', async () => {
  const kept = makeCollection({ name: 'Coffee setup', keywords: ['stagg'] });
  const r = classify({ title: 'Stagg gooseneck kettle' }, { collections: [kept], prefs: emptyPrefs() });
  assert.equal(r.collectionId, kept.id);
  assert.ok(r.confidence >= 0.85);
  // With no keyword of yours in play, a new Kitchen is still suggested.
  assert.equal(classify({ title: 'Gooseneck kettle' }, { collections: [kept], prefs: emptyPrefs() }).collectionName, 'Kitchen');
});

// --- learning kinds and skipping everyday words (QA 2026-10-30) ---------------------------------
import { learnedKindOf, learnKindFromCorrection, salientTerms, stem } from '../keepsake/src/shared/categorizer.js';

const igPost = (caption, extra = {}) => ({ isInstagram: true, host: 'www.instagram.com', url: 'https://www.instagram.com/reel/x/', title: caption.split('\n')[0], description: caption, instagram: { caption, hashtags: [...caption.matchAll(/#(\w+)/g)].map((m) => m[1].toLowerCase()) }, ...extra });

test('everyday words and post boilerplate are never learned; hashtags are', () => {
  const terms = salientTerms(igPost('What do you think of this reel? Comment below #vanlife #roadtrip'));
  for (const w of ['what', 'you', 'think', 'reel', 'comment']) assert.ok(!terms.includes(w), w);
  assert.ok(terms.includes('vanlife') && terms.includes('roadtrip'));
});

test('posts you keep as Workouts teach the kind; a new post like them becomes one, others stay links', () => {
  const saves = [
    'Ankle stability drill most people fail #mobility #fascia', 'Fix your posture with this fascia release #mobility',
    'Hip mobility for desk workers #mobility #fascia', 'Your fascia and tendons lose their spring #mobility',
  ].map((c) => ({ ...igPost(c), kind: 'workout' }));
  const links = ['Funniest dog compilation #dogs', 'My dog hates the vacuum #dogs'].map((c) => ({ ...igPost(c), kind: 'link', collectionId: 'funny' }));
  const prefs = learnFromSaves([...saves, ...links], emptyPrefs());
  assert.equal(learnedKindOf(igPost('Knee pain when skiing? It starts in your fascia #mobility'), prefs)?.kind, 'workout');
  assert.equal(learnedKindOf(igPost('My dog learned to open the fridge #dogs'), prefs), null);
  // A web page says what it is: never re-kinded from posts.
  assert.equal(learnedKindOf({ title: 'Fascia and mobility explained', url: 'https://example.com/a', host: 'example.com' }, prefs), null);
});

test('a kind you change teaches it; changing it back unteaches it', () => {
  const p = igPost('Pecking House fried chicken, NYC #nycfood #friedchicken');
  let prefs = learnKindFromCorrection(p, 'link', 'place', emptyPrefs());
  assert.equal(learnedKindOf(igPost('Best fried chicken in NYC #nycfood #friedchicken'), prefs)?.kind, 'place');
  prefs = learnKindFromCorrection(p, 'place', 'link', learnKindFromCorrection(p, 'place', 'link', prefs));
  assert.equal(learnedKindOf(igPost('Best fried chicken in NYC #nycfood #friedchicken'), prefs), null);
});

test('saving a post: the learned kind files it, a recipe the rules read is never overridden', async () => {
  const store = createStore(memoryBackend(), memoryRecordBackend());
  await store.init();
  const prefs = learnFromSaves(['Ankle stability drill #mobility #fascia', 'Fascia release for posture #mobility #fascia', 'Hip mobility flow #mobility #fascia'].map((c) => ({ ...igPost(c), kind: 'workout' })), await store.getPrefs());
  await store.setPrefs(prefs);
  const a = await saveCapture(store, igPost('Why your fascia is tight in the morning #mobility'), { source: 'share-sheet', instant: true });
  assert.equal(a.item.kind, 'workout');
  assert.match(a.item.categorizationReason, /learned/);
  const b = await saveCapture(store, igPost('Fascia-friendly smoothie #mobility\nIngredients:\n1 banana\n1 cup oat milk\n1 tbsp chia seeds\nBlend.', { url: 'https://www.instagram.com/reel/y/' }), { source: 'share-sheet', instant: true });
  assert.equal(b.item.kind, 'recipe');
});

test('updateItem with a new kind teaches the sorter; learnFromLibrary learns kinds once, even after collections', async () => {
  const store = createStore(memoryBackend(), memoryRecordBackend());
  await store.init();
  const r = await saveCapture(store, igPost('Pecking House fried chicken #nycfood #friedchicken'), { source: 'share-sheet', instant: true });
  await store.updateItem(r.item.id, { kind: 'place' });
  assert.equal(learnedKindOf(igPost('Fried chicken spot #nycfood #friedchicken'), await store.getPrefs())?.kind, 'place');
  await store.setPrefs({ ...(await store.getPrefs()), learnedKinds: {}, libraryLearnedAt: '2026-10-01T00:00:00Z' });
  assert.ok((await store.learnFromLibrary()) > 0);
  assert.equal(learnedKindOf(igPost('Fried chicken spot #nycfood #friedchicken'), await store.getPrefs())?.kind, 'place');
  assert.equal(await store.learnFromLibrary(), 0);
});

// --- learning faster: recent moves, the account a post is from, a caption's words (2026-11-23) ----
import { recentLessons, creatorTerm } from '../keepsake/src/shared/categorizer.js';

const DAY = 864e5;

test('one move ends an old habit: the next save like it follows the move at once', () => {
  // Five kettles kept in Desk (a habit), then one moved out of Desk into Coffee setup.
  let p = emptyPrefs();
  for (let i = 0; i < 5; i++) p = learnFromConfirmation({ title: `Gooseneck kettle no ${i}` }, desk.id, p);
  const before = classify({ title: 'Gooseneck kettle matte' }, { collections, prefs: p });
  assert.equal(before.collectionId || before.suggested?.collectionId, desk.id, 'the habit decides until you say otherwise');
  p = learnFromCorrection({ title: 'Gooseneck kettle copper' }, desk.id, coffee.id, p);
  const after = classify({ title: 'Gooseneck kettle matte' }, { collections, prefs: p });
  assert.equal(after.collectionId, coffee.id, 'filed where you just moved one like it');
  assert.ok(after.confidence >= 0.75, `sure enough to file without asking (${after.confidence})`);
  // Long after, with nothing fresh, one odd move hasn't erased the habit: the five kept saves speak again.
  const later = classify({ title: 'Gooseneck kettle matte' }, { collections, prefs: p, now: Date.now() + 400 * DAY });
  assert.equal(later.collectionId || later.suggested?.collectionId, desk.id);
  // Only the collection it was moved out of was held back: another collection's learning is untouched,
  // just as if the move had come from nowhere. (Trip prep keeps three kettles, so "kettle" still pulls
  // there under nb's ratios, where Coffee setup holds the rest.)
  let q = emptyPrefs();
  for (let i = 0; i < 3; i++) q = learnFromConfirmation({ title: 'Gooseneck kettle travel' }, camp.id, q);
  const score = (prefs, id) => classify({ title: 'Gooseneck kettle matte' }, { collections, prefs }).alternatives.find((a) => a.collectionId === id)?.score || 0;
  const moved = learnFromCorrection({ title: 'Gooseneck kettle copper' }, desk.id, coffee.id, q);
  assert.ok(score(moved, camp.id) > 0, 'Trip prep still pulls');
  assert.equal(score(moved, camp.id), score(learnFromCorrection({ title: 'Gooseneck kettle copper' }, null, coffee.id, q), camp.id), 'and as much as it would have anyway');
});

test('recent moves count more than old ones, and fade with time', () => {
  const p = learnFromCorrection({ title: 'Titanium camp stove' }, null, camp.id, emptyPrefs());
  const at = Date.parse(p.corrections[0].at);
  const has = () => true;
  assert.equal(recentLessons(p, at, has).get('camp stove').fresh, 1);
  assert.ok(Math.abs(recentLessons(p, at + 30 * DAY, has).get('camp stove').fresh - 0.5) < 0.01, 'half as fresh after a month');
  assert.equal(recentLessons(p, at + 365 * DAY, has).size, 0, 'an old move is only what it taught');
  const score = (now) => classify({ title: 'Camp stove windscreen' }, { collections, prefs: p, now }).alternatives.find((a) => a.collectionId === camp.id).score;
  assert.ok(score(at) > score(at + 60 * DAY), 'a fresh move pulls harder');
  assert.ok(score(at + 60 * DAY) > score(at + 365 * DAY));
});

test('a recent move only speaks for saves like the one you moved (two shared words)', () => {
  const p = learnFromCorrection({ title: 'Black leather wallet' }, null, clothes.id, emptyPrefs());
  const at = Date.parse(p.corrections[0].at);
  assert.equal(recentLessons(p, at, (t) => t === 'black').size, 0, 'one shared word is not "like it"');
  assert.equal(recentLessons({ corrections: [{ at: new Date(at).toISOString(), to: 'x', terms: ['@a', 'soup'] }] }, at, (t) => t === '@a').size, 0, 'nor is the account alone');
  assert.ok(recentLessons(p, at, (t) => ['leather wallet', 'leather', 'wallet'].includes(t)).has('wallet'));
  // The newest move with a word speaks for it, whatever order a merged library lists them in.
  const two = { corrections: [
    { at: new Date(at).toISOString(), to: 'new', terms: ['camp stove', 'camp', 'stove'] },
    { at: new Date(at - 5 * DAY).toISOString(), to: 'old', terms: ['camp stove', 'camp', 'stove'] },
  ] };
  assert.equal(recentLessons(two, at, has2).get('stove').to, 'new');
  function has2() { return true; }
});

test('the account a post is from is learned: one move makes it the suggestion, two make its posts follow', async () => {
  const store = await freshStore();
  const { collection: food } = await store.createCollection({ name: 'Dinner ideas' });
  const post = (caption, creator, n) => ({ ...igPost(caption), url: `https://www.instagram.com/p/${n}/`, canonicalUrl: `https://www.instagram.com/p/${n}/`, instagram: { ...igPost(caption).instagram, creator } });
  const first = await saveCapture(store, post('Tuesday night, nothing fancy', 'thatchef', 'a1'), { instant: true });
  assert.equal(first.item.collectionId, null, 'nothing to go on yet: Review');
  await store.moveItems([first.item.id], food.id, { learn: 'light' });
  assert.equal((await store.getPrefs()).learnedKeywords['@thatchef'][food.id], 1);
  // One move: an unrelated post from the account waits in Review with that collection suggested (a news
  // account's recipe doesn't send its headlines to Dinner ideas)…
  const second = await saveCapture(store, post('Back at it with something new', 'thatchef', 'a2'), { instant: true });
  assert.equal(second.item.collectionId, null);
  assert.equal(second.classification.suggested?.collectionId, food.id);
  // …but one that shares a word with the post you moved follows at once.
  const like = await saveCapture(store, post('Another Tuesday special', 'thatchef', 'a2b'), { instant: true });
  assert.equal(like.item.collectionId, food.id, like.item.categorizationReason);
  // Twice in the same place and nowhere else: the account itself is enough.
  await store.moveItems([second.item.id], food.id, { learn: 'light' });
  const next = await saveCapture(store, post('Completely different words here', 'thatchef', 'a3'), { instant: true });
  assert.equal(next.item.collectionId, food.id, next.item.categorizationReason);
  assert.match(next.item.categorizationReason, /you file posts from @thatchef here/);
  const other = await saveCapture(store, post('Completely different words here', 'someoneelse', 'a4'), { instant: true });
  assert.equal(other.item.collectionId, null, 'another account’s post is not “like it”');
  assert.equal(creatorTerm({ instagram: { creator: '@That.Chef' } }), '@that.chef');
  assert.equal(creatorTerm({ instagram: { creator: 'not a handle!' } }), '');
});

test('filler words deep in a caption never file a post by themselves', () => {
  const p = learnFromCorrection(igPost('The one tip I needed\nHonestly I wish someone told me sooner, thanks coach'), null, camp.id, emptyPrefs());
  const r = classify(igPost('Sourdough loaf day\nHonestly I wish I had started sooner. Thanks for all the love'), { collections, prefs: p });
  assert.equal(r.isInbox, true, r.reason);
});

test('an account whose posts you turn into Workouts teaches the kind', () => {
  const by = (caption) => ({ ...igPost(caption), instagram: { ...igPost(caption).instagram, creator: 'coachkim' } });
  // Two changes: a clear lesson teaches 1.5 since the sorter's weights-s15 change (categorizer.js SHIPPED),
  // under the 2 a learned kind needs, so one post you once made a Workout doesn't make the account's next one.
  let prefs = learnKindFromCorrection({ ...by('Try this tomorrow morning'), kind: 'workout' }, 'link', 'workout', emptyPrefs());
  assert.equal(learnedKindOf(by('Something different today'), prefs), null, 'not on one change');
  prefs = learnKindFromCorrection({ ...by('Leg day, no excuses'), kind: 'workout' }, 'link', 'workout', prefs);
  assert.equal(learnedKindOf(by('Something different today'), prefs)?.kind, 'workout');
  assert.equal(learnedKindOf(igPost('Something different today'), prefs), null);
});

test('a post is not filed on one everyday learned word; a product’s one word still names it', () => {
  let p = emptyPrefs();
  p = learnFromCorrection(igPost('One step at a time on the trail'), null, camp.id, p, { strong: true });
  const post = classify(igPost('The first step is admitting it'), { collections, prefs: p, now: Date.now() + 400 * DAY });
  assert.equal(post.isInbox, true, 'waits in Review');
  assert.equal(post.suggested?.collectionId, camp.id, 'with the guess as its suggestion');
  let q = emptyPrefs();
  q = learnFromCorrection({ title: 'Headlamp rechargeable 400 lumen', host: 'shop.example' }, null, camp.id, q, { strong: true });
  assert.equal(classify({ title: 'Headlamp waterproof', host: 'shop.example' }, { collections, prefs: q }).collectionId, camp.id);
});

test('a caption’s telling words are learned, not only its first line; contractions never are', () => {
  const terms = salientTerms(igPost('You’ll love this one\nSlow braised short ribs with polenta, I’ll send the recipe'));
  // As stems: "braised" (and "braising") are learned as "brais".
  assert.ok(terms.includes(stem('braised')) && terms.includes('polenta'), terms.join(' '));
  for (const w of ["you'll", "i'll", 'send']) assert.ok(!terms.includes(w), w);
});

test('a word you use in workouts and everywhere else does not make a post a workout', () => {
  // "build" and "move" turn up in three workouts, and just as often in posts you kept as plain posts.
  let prefs = emptyPrefs();
  for (const t of ['Build strength: move better every day #mobility', 'Move well, build power #mobility', 'Build your squat, move pain free #mobility']) prefs = learnKindFromCorrection(igPost(t), 'link', 'workout', prefs);
  for (const t of ['Build a portfolio that can move with the market', 'Move fast and build things', 'How I build apps that move money']) prefs = learnKindFromCorrection(igPost(t), 'workout', 'link', learnKindFromCorrection(igPost(t), 'workout', 'link', prefs));
  assert.equal(learnedKindOf(igPost('Stocks that will move this week: build your watchlist'), prefs), null);
  // The word that is only ever a workout still decides.
  assert.equal(learnedKindOf(igPost('Daily mobility flow for stiff hips #mobility'), prefs)?.kind, 'workout');
});

test('words you file into a collection count against a learned kind, with nothing extra stored', () => {
  let prefs = emptyPrefs();
  for (let i = 0; i < 4; i++) prefs = learnFromSaves([{ ...igPost(`Mobility drill number ${'abcd'[i]} for hips #mobility`), kind: 'workout' }], prefs);
  const post = igPost('Mobility startup raises money #mobility');
  assert.equal(learnedKindOf(post, prefs)?.kind, 'workout');
  // The same words, moved into a collection as the apps do it: the kind is a plain link by then.
  const kinds = JSON.stringify(prefs.learnedKinds);
  for (let i = 0; i < 2; i++) prefs = learnFromCorrection({ ...post, kind: 'link' }, null, 'stocks', prefs);
  assert.equal(learnedKindOf(post, prefs), null);
  assert.equal(JSON.stringify(prefs.learnedKinds), kinds, 'read when sorting, not written');
  assert.equal(learnedKindOf(igPost('Daily drill for stiff hips'), prefs)?.kind, 'workout', 'words only workouts use still say so');
});

test('a run of saves: the collection you just put one in is the first tile; it never files or renames the suggestion', () => {
  const cols = [makeCollection({ name: 'Coffee setup' }), makeCollection({ name: 'Friday dump' })];
  const [cafe, dump] = cols;
  let prefs = learnFromCorrection(igPost('Grinder dial in for espresso'), null, cafe.id, emptyPrefs());
  prefs = learnFromCorrection(igPost('Unrelated sunset clip'), null, dump.id, prefs);
  const at = Date.parse(prefs.corrections.at(-1).at);
  const post = igPost('Grinder jokes');
  const soon = classify(post, { collections: cols, prefs, now: at + 5 * 6e4 });
  const later = classify(post, { collections: cols, prefs, now: at + 31 * 6e4 });
  assert.equal(soon.isInbox, true);
  assert.equal(soon.alternatives[0].collectionId, dump.id);
  assert.equal(soon.suggested.collectionId, cafe.id, 'the suggestion is still what the words say');
  assert.equal(later.alternatives[0].collectionId, cafe.id);
  assert.equal(later.isInbox, true);
  // When the words already say the same place, it is simply first.
  const same = classify(igPost('Sunset jokes'), { collections: cols, prefs, now: at + 6e4 });
  assert.equal(same.alternatives[0].collectionId, dump.id);
  assert.equal(same.suggested.collectionId, dump.id);
});

test('shop products filed with a word do not hold it back once you say a post is a workout', () => {
  let prefs = emptyPrefs();
  const workout = (t) => ({ ...igPost(t), kind: 'workout' });
  for (const t of ['Kettlebell swing flow', 'Kettlebell clean ladder', 'Kettlebell press drill']) prefs = learnKindFromCorrection(workout(t), 'link', 'workout', prefs);
  for (const t of ['Cast iron kettlebell 16kg', 'Adjustable kettlebell set', 'Competition kettlebell']) prefs = learnFromCorrection({ title: t, kind: 'product' }, null, 'gym', prefs, { strong: true });
  for (const t of ['Slow kettlebell tempo', 'Kettlebell basics']) prefs = learnKindFromCorrection(workout(t), 'link', 'workout', prefs);
  assert.equal(learnedKindOf(igPost('Kettlebell for busy mornings'), prefs)?.kind, 'workout');
});
