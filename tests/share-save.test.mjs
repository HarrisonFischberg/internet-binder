// Saved first, read after: the iPhone's Share Sheet writes the bare link at once and completes that same
// save when its page is read (capture.js startCapture/finishCapture, ios-bridge.js `waiting`). Run on the
// app's own bundle and bridge over SQLite (tools/perf/native.mjs), with two contexts on one file where the
// app and the Share Extension both take part. Every fixture is made up; nothing here touches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../tools/perf/native.mjs';
import { bundle } from '../ios/tools/bundle-core.mjs';
import { normalizeUrl } from '../keepsake/src/shared/url.js';

const src = { coreSrc: bundle(), bridgeSrc: readFileSync(new URL('../ios/KeepsakeKit/Sources/KeepsakeKit/Resources/ios-bridge.js', import.meta.url), 'utf8') };
const OPTIONS = { source: 'share-sheet', instant: true };
const IG = 'https://www.instagram.com/reel/Fixture01/';
const X = 'https://x.com/miachen/status/1851234567890123456';

async function library(path) {
  const lib = open(path, src);
  await lib.call('store.init');
  lib.fetched = 0;
  for (const k of ['fetch', 'fetchPage', 'fetchAskedPage', 'loadImage', 'loadAskedImage']) {
    const fn = lib.native[k];
    lib.native[k] = (...a) => { lib.fetched++; return fn(...a); };
  }
  lib.collection = async (name) => (await lib.call('store.createCollection', [{ name }])).collection.id;
  lib.begin = (product, share = { url: product.url }) => lib.call('waiting.begin', [product, OPTIONS, share]);
  lib.finish = (id, product) => lib.call('waiting.finish', [id, product]);
  lib.item = (id) => lib.call('store.getItem', [id]);
  lib.items = () => lib.call('store.getItems');
  lib.prefs = () => lib.call('store.getPrefs');
  lib.notes = () => lib.db.prepare("SELECT key, value FROM setting WHERE key LIKE 'keepsake_ios_waiting:%'").all().map((r) => JSON.parse(r.value));
  // Makes every waiting save due now, as if the time had passed.
  lib.pass = () => lib.db.exec(`UPDATE setting SET value = json_set(value, '$.next', 0) WHERE key LIKE 'keepsake_ios_waiting:%'`);
  return lib;
}

const post = (caption, extra = {}) => ({ code: 'Fixture01', caption: { text: caption, pk: 1 }, owner: { username: 'miachen' }, taken_at: 1790000000, display_url: 'https://scontent.example/p.jpg', ...extra });
const ig = (caption, extra, over = {}) => ({ url: IG, canonicalUrl: IG, isInstagram: true, sparse: false, title: 'Post', image: 'https://scontent.example/p.jpg',
  igBundle: { meta: {}, title: 'Instagram', scripts: [{ type: 'application/json', text: JSON.stringify(post(caption, extra)) }] }, ...over });
const link = (url, over = {}) => ({ url, canonicalUrl: url, sparse: true, ...over });
const read = (url, linkBundle, over = {}) => link(url, { linkBundle, linkUrl: url, sparse: false, ...over });
const page = (head) => `<html><head>${head}</head><body></body></html>`;
const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;
const RECIPE = 'Brown butter pasta\n\nIngredients\n- 350 g rigatoni\n- 90 g butter\n- 12 sage leaves\n\nMethod\n1. Boil the pasta.\n2. Brown the butter.';

// [name, what the host app gave, what the read made of it]
const CAPTURES = [
  ['Instagram recipe', link(IG, { isInstagram: true }), ig(RECIPE)],
  ['Instagram workout', link(IG, { isInstagram: true, title: 'Leg day' }), ig('Leg day workout\nSquats 3x12\nLunges 3x10\nDeadlifts 4x8')],
  ['Instagram place', link(IG, { isInstagram: true }), ig('Best espresso in town', { location: { name: 'Demo Cafe', address: '42 Example Street', city: 'Denver', lat: 39.7, lng: -104.9 } })],
  ['Instagram product tag', link(IG, { isInstagram: true }), ig('', { product_tags: [{ product: { name: 'Cotton sweater', price: '$45.00', currency: 'USD', external_url: 'https://shop.example/sweater' } }] })],
  ['Instagram post for an existing collection', link(IG, { isInstagram: true }), ig('Cast iron skillet, dutch oven and chef knife care for your kitchen cookware')],
  ['Instagram with only its tags', link(IG, { isInstagram: true }), { url: IG, canonicalUrl: IG, isInstagram: true, title: 'Mia', igBundle: { meta: { 'og:description': '12 likes, 1 comments - miachen on May 1, 2026: "A quiet lamp for the bedroom".' }, scripts: [] } }],
  ['Instagram that shared nothing', link(IG, { isInstagram: true }), link(IG, { isInstagram: true, igRead: 'none' })],
  ['Instagram reading off', link(IG, { isInstagram: true, description: 'Look at this' }), link(IG, { isInstagram: true, description: 'Look at this', igRead: 'off' })],
  ['Instagram with an attached screenshot', link(IG, { isInstagram: true, title: 'Leg day' }), { ...link(IG, { isInstagram: true, title: 'Leg day', igRead: 'none' }), attachedOCR: { lines: ['Leg workout', 'Squats 3x10', 'Lunges 3x12', 'Calf raises 3x15'] } }],
  ['X post', link(`${X}?s=46`), link(`${X}?s=46`, { isXPost: true, sparse: false, xBundle: { tweet: { __typename: 'Tweet', text: RECIPE, created_at: '2026-10-30T14:05:00.000Z', user: { screen_name: 'miachen', name: 'Mia Chen' }, mediaDetails: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/pasta.jpg' }] } } })],
  ['X offer', link(X), link(X, { isXPost: true, xBundle: { tweet: { text: 'Shop these running shoes for $129.00 at https://shop.example/shoes', user: { screen_name: 'demo' } } } })],
  ['song', link('https://open.spotify.com/track/ABCDEF1234567890'), read('https://open.spotify.com/track/ABCDEF1234567890', { oembed: { title: 'Still Roads' }, page: page('<meta property="og:description" content="Demo Band · Song · 2026"><meta property="og:type" content="music.song">') })],
  ['product page', link('https://shop.example/arc?variant=42'), read('https://shop.example/arc?variant=42', { page: page(ld({ '@type': 'Product', name: 'Arc titanium skillet', brand: 'Kestrel', sku: 'ZX-501', category: 'Cookware', image: 'https://shop.example/arc.jpg', offers: { price: '89.00', priceCurrency: 'USD', availability: 'https://schema.org/InStock' } })) })],
  ['recipe page', link('https://food.example/lasagna', { title: 'Lasagna' }), read('https://food.example/lasagna', { page: page('<title>Lasagna</title>' + ld({ '@type': 'Recipe', name: 'Lasagna', recipeIngredient: ['1 kg ragù', '12 sheets pasta', '500 g ricotta'], recipeInstructions: ['Layer it.', 'Bake it.'] })) })],
  ['place page', link('https://pine.example/denver'), read('https://pine.example/denver', { page: page(ld({ '@type': 'CafeOrCoffeeShop', name: 'Pine Mug', telephone: '303-555-0123', address: { streetAddress: '19 Pine St', addressLocality: 'Denver', addressRegion: 'CO', postalCode: '80202' } })) })],
  ['article', link('https://news.example/a-story'), read('https://news.example/a-story', { page: page('<title>A story</title><meta property="og:type" content="article"><meta property="og:description" content="How a town learned to garden">' + ld({ '@type': 'NewsArticle', headline: 'A story', author: { name: 'Jo' } })) })],
  ['video', link('https://www.youtube.com/watch?v=abcdefghijk', { title: 'Dumplings' }), read('https://www.youtube.com/watch?v=abcdefghijk', { oembed: { title: 'Dumplings from scratch', author_name: 'Mia', thumbnail_url: 'https://i.ytimg.com/vi/abcdefghijk/hq.jpg' } }, { title: 'Dumplings' })],
  ['short map link', link('https://maps.app.goo.gl/ABCxyz'), { ...read('https://maps.app.goo.gl/ABCxyz', { page: page('<title>Google Maps</title>') }), sourceUrl: 'https://maps.app.goo.gl/ABCxyz', url: 'https://www.google.com/maps/place/Pine+Mug/@39,-105,12z/data=!3d39.75!4d-104.99', canonicalUrl: 'https://www.google.com/maps/place/Pine+Mug/@39,-105,12z/data=!3d39.75!4d-104.99', linkUrl: 'https://www.google.com/maps/place/Pine+Mug/@39,-105,12z/data=!3d39.75!4d-104.99' }],
  ['link with nothing published', link('https://vm.tiktok.com/ZMabc123/'), link('https://vm.tiktok.com/ZMabc123/', { linkRead: 'none' })],
];

// Everything but the id and the times of saving.
const comparable = ({ id, createdAt, updatedAt, understoodAt, instagram, ...rest }) => ({ ...rest, understood: !!understoodAt, instagram: instagram && { ...instagram, importedAt: '' } });
const AI = [['without AI', null], ['with AI on', { ai: { on: true, provider: 'anthropic' } }]];

for (const [mode, settings] of AI) {
  test(`a save written in two steps is the save one step makes (${mode})`, async () => {
    for (const [name, bare, full] of CAPTURES) {
      const [one, two] = [await library(), await library()];
      const ids = [];
      for (const lib of [one, two]) {
        if (settings) { await lib.call('store.updateSettings', [settings]); await lib.call('store.setSecret', ['aiApiKey', 'test-key']); }
        ids.push([await lib.collection('Kitchen things'), await lib.collection('Music')]);
      }
      // Collections carry random ids: compared by name.
      const names = async (lib) => new Map((await lib.call('store.getCollections')).map((c) => [c.id, c.name]));
      const direct = await one.call('capture', [full, OPTIONS]);
      const first = await two.begin(bare);
      assert.equal(first.ok, true, name);
      const last = await two.finish(first.item.id, full);
      const [na, nb] = [await names(one), await names(two)];
      const view = (item, n) => ({ ...comparable(item), collectionId: n.get(item.collectionId) ?? null });
      const [a, b] = [await one.item(direct.item.id), await two.item(first.item.id)];
      assert.equal(b.id, first.item.id, `${name}: same save`);
      assert.equal(b.createdAt, first.item.createdAt, `${name}: saved when it was shared`);
      // One step has nothing to call it; two steps keep the name it was first saved under.
      if (a.title === 'Untitled item') { assert.equal(b.title, first.item.title, name); a.title = b.title; }
      assert.deepEqual(view(b, nb), view(a, na), name);
      const cls = (r, n) => { const { collectionId, alternatives = [], ...c } = r.classification; return { ...c, to: n.get(collectionId) ?? null, alternatives: alternatives.map((x) => ({ ...x, collectionId: n.get(x.collectionId) ?? null })) }; };
      assert.deepEqual(cls(last, nb), cls(direct, na), `${name}: classification`);
      assert.deepEqual([...nb.values()].sort(), [...na.values()].sort(), `${name}: collections`);
      const covers = async (lib) => (await lib.call('store.getCollections')).map((c) => [c.name, c.coverImage || '']).sort();
      assert.deepEqual(await covers(two), await covers(one), `${name}: covers`);
      const facts = (lib, id) => lib.db.prepare('SELECT fact FROM item WHERE key = ?').get(id).fact;
      assert.equal(facts(two, b.id), facts(one, a.id), `${name}: card fact`);
      assert.deepEqual([(await two.items()).length, two.notes().length, two.fetched], [1, 0, 0], name);
    }
  });
}

test('the sorter starts its own collection only once the page is read', async () => {
  const [one, two] = [await library(), await library()];
  const full = CAPTURES.find(([name]) => name === 'product page')[2];
  const count = async (lib) => (await lib.call('store.getCollections')).length;
  const before = await count(one);
  await one.call('capture', [full, OPTIONS]);
  assert.ok((await count(one)) > before, 'this capture starts one');
  const { item } = await two.begin(link(full.url));
  assert.equal(await count(two), before);
  await two.finish(item.id, full);
  assert.equal(await count(two), await count(one));
});

test('the bare link teaches nothing, starts no collection and waits for no AI', async () => {
  const lib = await library();
  await lib.call('store.updateSettings', [{ ai: { on: true, provider: 'anthropic' } }]);
  await lib.call('store.setSecret', ['aiApiKey', 'test-key']);
  const before = { prefs: await lib.prefs(), cols: await lib.call('store.getCollections') };
  for (const [name, bare] of CAPTURES.filter(([, b], i, all) => all.findIndex(([, o]) => normalizeUrl(o.url) === normalizeUrl(b.url)) === i)) {
    const { item } = await lib.begin({ ...bare, title: 'Cast iron skillet and wool sweater' });
    assert.equal(item.captureState, 'complete', name);
    assert.equal(await lib.call('views.confirmFiling', [item.id]), false, name);
  }
  assert.deepEqual({ prefs: await lib.prefs(), cols: await lib.call('store.getCollections') }, before);
  assert.deepEqual(await lib.call('views.readOnDevice'), 0);
  // Nothing about the waiting is on the save itself: older builds and iCloud never see it.
  assert.ok(!lib.db.prepare("SELECT body FROM item").all().some((r) => /waiting|tries/.test(r.body)));
});

test('a link you already have is answered before anything is read', async () => {
  const lib = await library();
  const kitchen = await lib.collection('Kitchen things');
  const { item } = await lib.call('capture', [ig(RECIPE), OPTIONS]);
  await lib.call('views.put', [[item.id], kitchen]);
  const again = await lib.begin(link('https://www.instagram.com/miachen/reel/Fixture01/?igsh=abc', { isInstagram: true }));
  assert.deepEqual([again.duplicate, again.existing.id, again.existing.collectionName], [true, item.id, 'Kitchen things']);
  assert.deepEqual([(await lib.items()).length, lib.notes().length, lib.fetched], [1, 0, 0]);
  // Shared twice before the first read landed: the waiting save is the duplicate.
  const a = await lib.begin(link(X));
  assert.equal((await lib.begin(link(X))).existing.id, a.item.id);
});

test('what you did while the page was read wins', async () => {
  const full = ig(RECIPE);
  const start = async () => { const lib = await library(); return [lib, await lib.collection('Weekend'), (await lib.begin(link(IG, { isInstagram: true }))).item.id]; };
  {
    const [lib, weekend, id] = await start();
    await lib.call('views.put', [[id], weekend, 'strong']);
    assert.equal(Object.keys((await lib.prefs()).learnedKeywords || {}).length, 0, 'a bare link taught nothing');
    await lib.finish(id, full);
    const it = await lib.item(id);
    assert.deepEqual([it.collectionId, it.needsReview, it.kind, it.categorizationSource], [weekend, false, 'link', 'manual']);
    assert.match(it.instagram.caption, /rigatoni/);
    assert.ok(it.userFields.includes('collectionId'));
    assert.ok(Object.keys((await lib.prefs()).learnedKeywords).length > 0, 'the move teaches from what the post says');
  }
  {
    const [lib, , id] = await start();
    await lib.call('views.put', [[id], 'kind:workout']);
    await lib.finish(id, full);
    assert.deepEqual([(await lib.item(id)).kind, (await lib.item(id)).userFields.includes('kind')], ['workout', true]);
  }
  {
    const [lib, , id] = await start();
    await lib.call('store.updateItem', [id, { note: 'For Sunday', title: 'My pasta', favorite: true }]);
    await lib.finish(id, full);
    const it = await lib.item(id);
    assert.deepEqual([it.note, it.title, it.favorite, it.kind, it.details.ingredients.length], ['For Sunday', 'My pasta', true, 'recipe', 3]);
  }
  {
    // The address alone made it a video; you sent it to Review.
    const lib = await library();
    const url = 'https://www.youtube.com/watch?v=abcdefghijk';
    const { item } = await lib.begin(link(url));
    assert.equal(item.kind, 'video');
    await lib.call('views.toReview', [[item.id]]);
    await lib.finish(item.id, read(url, { oembed: { title: 'Dumplings from scratch', author_name: 'Mia' } }));
    const it = await lib.item(item.id);
    assert.deepEqual([it.title, it.kind, it.needsReview, it.collectionId], ['Dumplings from scratch', 'link', true, null]);
  }
});

test('Undo and Delete while the page is read: it never comes back', async () => {
  const lib = await library();
  const { item } = await lib.begin(link(IG, { isInstagram: true }));
  await lib.call('views.undoSave', [item.id]);
  assert.deepEqual(await lib.finish(item.id, ig(RECIPE)), { ok: true, gone: true });
  assert.deepEqual([(await lib.items()).length, lib.db.prepare('SELECT COUNT(*) n FROM item').get().n, lib.notes().length], [0, 0, 0]);
  assert.equal(await lib.call('waiting.claim'), null);
  const second = await lib.begin(link(X));
  await lib.call('store.deleteItems', [[second.item.id]]);
  lib.pass();
  assert.equal(await lib.call('waiting.claim'), null);
  assert.equal((await lib.finish(second.item.id, link(X, { xRead: 'none' }))).gone, true);
  assert.ok((await lib.item(second.item.id)).deletedAt, 'still in the Trash');
  // Erasing everything takes the waiting links too.
  await lib.begin(link(IG, { isInstagram: true }));
  await lib.call('store.clearAll');
  assert.equal(lib.notes().length, 0);
});

test('a short link that leads to a post you have ends as that post', async () => {
  const lib = await library();
  const video = 'https://www.tiktok.com/@chef.mia/video/7301234567890123456';
  const kept = (await lib.call('capture', [link(video, { title: 'Cacio e pepe', note: '' }), { ...OPTIONS, note: 'Old note' }])).item;
  const { item } = await lib.begin(link('https://vm.tiktok.com/ZMabc123/'));
  await lib.call('store.updateItem', [item.id, { note: 'New note' }]);
  const r = await lib.finish(item.id, read('https://vm.tiktok.com/ZMabc123/', { resolvedUrl: video, oembed: { title: 'Cacio e pepe', author_unique_id: 'chef.mia' } }));
  assert.deepEqual([r.duplicate, r.existing.id], [true, kept.id]);
  const left = await lib.items();
  assert.deepEqual([left.length, left[0].id, left[0].note, lib.notes().length], [1, kept.id, 'Old note New note', 0]);
});

test('killed between the two steps: the app finishes it, once, with the sheet still allowed to', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'share-save-'));
  try {
    const path = join(dir, 'library.sqlite');
    const sheet = await library(path);
    const { item } = await sheet.begin(link(IG, { isInstagram: true, title: 'Shared' }), { url: IG, title: 'Shared', text: null });
    const app = await library(path);
    assert.equal((await app.items()).length, 1, 'saved before anything was read');
    assert.equal(await app.call('waiting.claim'), null, 'the sheet may still be reading it');
    assert.ok((await app.call('waiting.soon')) > 0);
    app.pass();
    const claimed = await app.call('waiting.claim');
    assert.deepEqual(claimed, { id: item.id, share: { url: IG, title: 'Shared', text: null }, last: false });
    assert.equal(await sheet.call('waiting.claim'), null, 'one reader at a time');
    const [a, b] = await Promise.all([app.finish(item.id, ig(RECIPE)), sheet.finish(item.id, ig(RECIPE))]);
    assert.deepEqual([a.item.id, b.item.id], [item.id, item.id]);
    const left = await app.items();
    assert.deepEqual([left.length, left[0].kind, app.notes().length], [1, 'recipe', 0]);
    assert.equal(await app.call('waiting.soon'), -1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('nothing answered: tried again later and later, six reads at most, then left as the link says', async () => {
  const lib = await library();
  const { item } = await lib.begin(link(IG, { isInstagram: true }));
  const waits = [];
  let again = await lib.call('waiting.again', [item.id]);
  while (again) {
    waits.push(Math.round((await lib.call('waiting.soon')) / 60e3));
    assert.equal(await lib.call('waiting.claim'), null);
    lib.pass();
    assert.equal((await lib.call('waiting.claim')).last, false);
    again = await lib.call('waiting.again', [item.id]);
  }
  assert.deepEqual(waits, [1, 10, 60, 360, 1440]);
  // Stopped during that last read as well: handed out once more, not to be read.
  lib.pass();
  assert.equal((await lib.call('waiting.claim')).last, true);
  await lib.finish(item.id, link(IG, { isInstagram: true, igRead: 'none' }));
  assert.deepEqual([(await lib.items()).length, lib.notes().length], [1, 0]);
  assert.match((await lib.item(item.id)).categorizationReason, /Only the link came through/);
});

test('saves from before this are never read again', async () => {
  const lib = await library();
  await lib.call('capture', [link(IG, { isInstagram: true, igRead: 'none' }), OPTIONS]);
  assert.equal(await lib.call('waiting.claim'), null);
  assert.equal(await lib.call('waiting.soon'), -1);
});

test('another device already had the link: iCloud keeps one save, and it is still read', async () => {
  for (const by of ['finish', 'claim']) {
    const lib = await library();
    const { item } = await lib.begin(link(IG, { isInstagram: true }));
    // SyncDedupe.swift: the other device's id stays, with this one's (newer) bare fields.
    const row = lib.db.prepare('SELECT body FROM item WHERE key = ?').get(item.id);
    await lib.call('store.deleteForever', [[item.id]]);
    assert.equal(lib.native.db.put('items', JSON.stringify([[JSON.stringify({ ...JSON.parse(row.body), id: 'other-device' }), null]])), '');
    let id = item.id;
    if (by === 'claim') {
      lib.pass();
      await lib.call('waiting.claim');
      id = (await lib.call('waiting.claim')).id;
      assert.equal(id, 'other-device');
    }
    const done = await lib.finish(id, ig(RECIPE));
    assert.deepEqual([done.item.id, done.item.kind, lib.notes().length, (await lib.items()).length], ['other-device', 'recipe', 0, 1], by);
  }
});

test('deleted while waiting, then restored: it is read after all', async () => {
  const lib = await library();
  const { item } = await lib.begin(link(IG, { isInstagram: true }));
  await lib.call('store.deleteItems', [[item.id]]);
  lib.pass();
  assert.equal(await lib.call('waiting.claim'), null);
  assert.ok((await lib.call('waiting.soon')) > 0, 'not asked for again at once');
  await lib.call('store.restoreItems', [[item.id]]);
  lib.pass();
  assert.equal((await lib.call('waiting.claim')).id, item.id);
  assert.equal((await lib.finish(item.id, ig(RECIPE))).item.kind, 'recipe');
});

test('moved to a Lifestyle view while its page was read: the post teaches, not the bare link', async () => {
  const lib = await library();
  const { item } = await lib.begin(link(IG, { isInstagram: true, title: 'Shared by Mia' }));
  await lib.call('views.put', [[item.id], 'kind:workout']);
  assert.deepEqual((await lib.prefs()).learnedKinds, {});
  const done = await lib.finish(item.id, ig('Kettlebell windmill flow for tight shoulders'));
  assert.equal(done.item.kind, 'workout');
  const { learnedKinds } = await lib.prefs();
  assert.ok(learnedKinds.kettlebell?.workout > 0);
  assert.equal(learnedKinds.shared, undefined);
});
