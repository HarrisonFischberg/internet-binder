// Synthetic post payloads. Exercise save, collection scoring and store readback without any fetches.
import test from 'node:test';
import assert from 'node:assert/strict';
import { saveCapture } from '../keepsake/src/shared/capture.js';
import { createStore, memoryBackend, memoryRecordBackend } from '../keepsake/src/shared/storage.js';
import { parsePostBundle } from '../keepsake/src/instagram/post.js';

const create = () => createStore(memoryBackend(), memoryRecordBackend());
const url = 'https://www.instagram.com/p/Binder01/';
const ig = (...pages) => ({ url, isInstagram: true, title: 'Instagram', igBundle: { scripts: pages.map((page) => ({ text: JSON.stringify(page) })) } });
const x = (text) => ({ url: 'https://x.com/fixture/status/1234567890', xBundle: { tweet: { text, user: { screen_name: 'fixture' } } } });
async function saved(input, store = create()) {
  const { item } = await saveCapture(store, input, { instant: true });
  return store.getItem(item.id);
}

test('the requested Instagram post wins across scripts, including coordinates and image', async () => {
  const other = { code: 'Other01', caption: { text: 'Workout\n3x8 squats\n3x10 lunges', pk: 1 }, product_tags: [{ name: 'Boots' }] };
  const own = { code: 'Binder01', caption: { text: 'Great espresso' }, display_url: 'https://example.com/cafe.jpg',
    location: { name: 'Demo Cafe', address: '42 Example Street', lat: 42, lng: -110 }, suggested: [other] };
  const item = await saved(ig(other, [other, own]));
  assert.equal(item.kind, 'place');
  assert.deepEqual([item.details.address, item.details.lat, item.details.lng], ['42 Example Street', 42, -110]);
  assert.equal(item.image, own.display_url);
  assert.equal(item.instagram.caption, own.caption.text);
  assert.deepEqual(item.instagram.products, []);
  assert.equal(parsePostBundle(ig(other).igBundle, url).caption, '');
});

test('a tagged item names an unnamed post and reaches an existing collection without changing the source', async () => {
  const store = create();
  const { collection } = await store.createCollection({ name: 'Clothing' });
  const product = { name: 'Cotton sweater', price: '$45.00', currency: 'USD', external_url: 'https://example.com/sweater' };
  const post = ig({ code: 'Binder01', carousel_media: [{ product_tags: [{ product }] }] });
  const item = await saved(post, store);
  assert.deepEqual([item.title, item.url, item.collectionId], ['Cotton sweater', url, collection.id]);
  const [tag] = item.instagram.products;
  assert.deepEqual([tag.price, tag.currency, tag.url], [45, 'USD', product.external_url]);
  const many = await saved(ig({ code: 'Binder01', product_tags: [product, { name: 'Boots' }] }));
  assert.notEqual(many.title, product.name);
  assert.equal(many.price, null);
  assert.equal(many.instagram.products.length, 2);
});

test('a published song finds Music without filing a podcast as a song', async () => {
  const store = create();
  const { collection } = await store.createCollection({ name: 'Music' });
  const track = await saved({ url: 'https://open.spotify.com/track/ABCDEF1234567890', linkBundle: {
    oembed: { title: 'Still Roads' }, page: '<meta property="og:description" content="Demo Band · Song · 2026"><meta property="og:type" content="music.song">' } }, store);
  assert.deepEqual([track.kind, track.topics, track.collectionId], ['link', ['Music'], collection.id]);
  const podcast = await saved({ url: 'https://open.spotify.com/episode/ABCDEF1234567890', sparse: true, linkBundle: { oembed: { title: 'Clouds' } } }, store);
  assert.equal(podcast.topics.includes('Music'), false);
  assert.equal(podcast.collectionId, null);
});

test('inline recipe headings preserve qualifiers and isolate directions from ingredients', async () => {
  const item = await saved(x('Pie Ingredients: 1 apple, peeled, 2 eggs, 1 cup flour Instructions: 1. Mix. 2. Bake.'));
  assert.equal(item.kind, 'recipe');
  assert.deepEqual(item.details.ingredients, ['1 apple, peeled', '2 eggs', '1 cup flour']);
  assert.deepEqual(item.details.steps, ['Mix.', 'Bake.']);
  const mixed = await saved(x('Ingredients:\n2 eggs\n1 cup milk\nInstructions: Mix until smooth.\nBake for 10 min.'));
  assert.deepEqual(mixed.details.ingredients, ['2 eggs', '1 cup milk']);
  assert.deepEqual(mixed.details.steps, ['Mix until smooth.', 'Bake for 10 min.']);
});

test('quantified moves survive compact sharing while a generic routine does not count as training', async () => {
  const item = await saved(x('Workout: 3x10 squats, 3x12 lunges, 2×8 push-ups'));
  assert.deepEqual(item.details.exercises.map(({ name, sets, reps }) => [name, sets, reps]), [['Squats', 3, 10], ['Lunges', 3, 12], ['Push-ups', 2, 8]]);
  const reversed = await saved(x('Workout: squats 3x10, lunges 3x12, push-ups 3x8'));
  assert.deepEqual(reversed.details.exercises.map(({ name, sets, reps }) => [name, sets, reps]), [['Squats', 3, 10], ['Lunges', 3, 12], ['Push-ups', 3, 8]]);
  assert.equal((await saved(x('Morning routine\nSkincare and journaling'))).kind, 'link');
  assert.equal((await saved(x('Yoga routine for late nights'))).kind, 'workout');
});

test('a disabled Instagram reader explains the setting without asserting a login wall', async () => {
  const item = await saved({ url, isInstagram: true, igRead: 'off' });
  assert.equal(item.needsReview, true);
  assert.match(item.categorizationReason, /off in Settings/);
});

test('a complete single offer preserves the post, its price and the separate shop URL', async () => {
  const description = 'Shop these running shoes for $129.00 at https://example.com/shoes';
  const sentence = await saved(x('Get these running shoes for $129 at https://www.example.com/sneakers.'));
  assert.equal(sentence.details.shopUrl, 'https://www.example.com/sneakers');
  const query = await saved(x('Get these running shoes for $129 at https://www.example.com/shoes.html?size=9.5!'));
  assert.equal(query.details.shopUrl, 'https://www.example.com/shoes.html?size=9.5');
  for (const input of [x(description), { isInstagram: true, description, title: description, url }]) {
    const item = await saved(input);
    assert.deepEqual([item.kind, item.price, item.currency, item.title], ['product', 129, 'USD', 'Running shoes']);
    assert.equal(item.url, input.url);
    assert.equal(item.details.shopUrl, 'https://example.com/shoes');
    assert.equal(item.description, description);
  }
  for (const text of [
    'I paid $129.00 at https://example.com/shoes',
    'Shop shoes for $50 or $129 at https://example.com/shoes',
    'Get $10 off your next order at https://example.com/shoes',
    'Shop these shoes for $129.00 at https://instagram.com/p/Other01/',
    'Shop these shoes for $129.00 at https://example.com/shoes per month',
  ]) {
    const item = await saved(x(text));
    assert.equal(item.kind, 'link', text);
    assert.equal(item.price, null, text);
  }
});

test('an offline Spotify track URL identifies the category without inventing a performer', async () => {
  const store = create();
  const { collection } = await store.createCollection({ name: 'Music' });
  const title = 'Quiet Blue by The Fictions';
  const item = await saved({ url: 'https://open.spotify.com/track/ABCDEF1234567890', title, sparse: true }, store);
  assert.deepEqual([item.kind, item.title, item.collectionId, item.topics], ['link', title, collection.id, ['Music']]);
});

test('known streaming routes file offline without mistaking a podcast or a lookalike for Music', async () => {
  const store = create();
  const { collection } = await store.createCollection({ name: 'Music' });
  for (const url of ['https://music.apple.com/us/album/quiet-blue/123456789?i=234567890',
    'https://music.apple.com/gb/song/spring-leaves/111111111',
    'https://music.apple.com/us/album/quiet-blue/555555555']) {
    const item = await saved({ url, title: 'Quiet Blue', sparse: true }, store);
    assert.equal(item.collectionId, collection.id, url);
    assert.ok(item.topics.includes('Music'));
  }
  for (const url of ['https://podcasts.apple.com/us/podcast/example/123456789',
    'https://open.spotify.com.example.org/track/ABCDEF1234567890']) {
    const item = await saved({ url, title: 'Quiet Blue', sparse: true }, store);
    assert.equal(item.collectionId, null);
  }
});
