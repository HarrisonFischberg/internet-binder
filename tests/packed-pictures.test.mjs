// A save's cover picture is usually its first gallery picture too, and a picture kept in the save is a
// data: URL of ~35 KB. The iPhone app stores it once (storage.js packImages, ios-bridge.js); every read
// gives the save back whole, and what goes to iCloud or Safari is the whole save, as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { open } from '../tools/perf/native.mjs';
import { packImages, unpackImages } from '../keepsake/src/shared/storage.js';

const PIC = 'data:image/jpeg;base64,' + 'A'.repeat(4000);
const OTHER = 'https://shop.example/side.jpg';
const res = (f) => readFileSync(fileURLToPath(new URL(`../ios/KeepsakeKit/Sources/KeepsakeKit/Resources/${f}`, import.meta.url)), 'utf8');
const app = () => open(':memory:', { coreSrc: res('keepsake-core.js'), bridgeSrc: res('ios-bridge.js') });
const raw = (env, id) => JSON.parse(env.db.prepare('SELECT body FROM item WHERE key = ?').get(id).body);

test('packing and unpacking give the same save back, wherever the cover sits', () => {
  for (const images of [[PIC], [PIC, OTHER], [OTHER, PIC], [OTHER, PIC, 'https://x.example/3.jpg']]) {
    const item = { id: 'a', image: PIC, images };
    const packed = packImages(item);
    assert.equal(JSON.stringify(packed).split(PIC).length - 1, 1, 'the picture is written once');
    assert.deepEqual(unpackImages(packed), item);
  }
  const plain = { id: 'b', image: OTHER, images: [] };
  assert.equal(packImages(plain), plain);
  assert.equal(unpackImages(plain), plain);
});

test('unpacking copes with what an older version leaves behind', () => {
  // It doesn't know coverAt: it put the cover back in the gallery and kept the field.
  assert.deepEqual(unpackImages({ id: 'a', image: PIC, images: [PIC, OTHER], coverAt: 0 }), { id: 'a', image: PIC, images: [PIC, OTHER] });
  // It changed the cover.
  assert.deepEqual(unpackImages({ id: 'a', image: OTHER, images: [OTHER], coverAt: 2 }), { id: 'a', image: OTHER, images: [OTHER] });
  // It took the picture away.
  assert.deepEqual(unpackImages({ id: 'a', image: '', images: [], coverAt: 0 }), { id: 'a', image: '', images: [] });
  assert.deepEqual(unpackImages({ id: 'a', image: PIC, coverAt: 5 }), { id: 'a', image: PIC, images: [PIC] });
  assert.equal(unpackImages(undefined), undefined);
});

test('the iPhone stores a new save with its picture once and reads it back whole', async () => {
  const env = app();
  await env.call('store.init');
  const saved = await env.call('store.addItem', [{ url: 'https://shop.example/lamp', title: 'Lamp', image: PIC, images: [PIC, OTHER] }]);
  const body = raw(env, saved.id);
  assert.equal(body.coverAt, 0);
  assert.deepEqual(body.images, [OTHER]);
  assert.equal(env.db.prepare('SELECT body FROM item WHERE key = ?').get(saved.id).body.split(PIC).length - 1, 1);

  const read = await env.call('store.getItem', [saved.id]);
  assert.equal(read.image, PIC);
  assert.deepEqual(read.images, [PIC, OTHER]);
  assert.equal('coverAt' in read, false);
  assert.deepEqual((await env.call('store.getItems')).find((i) => i.id === saved.id).images, [PIC, OTHER]);

  // An edit keeps it that way, and the save is still whole.
  await env.call('store.updateItem', [saved.id, { title: 'Lamp, linen shade' }]);
  assert.deepEqual(raw(env, saved.id).images, [OTHER]);
  assert.equal(raw(env, saved.id).title, 'Lamp, linen shade');
  assert.deepEqual((await env.call('store.getItem', [saved.id])).images, [PIC, OTHER]);

  // The export is what it was.
  const out = await env.call('store.exportJSON');
  const exported = out.items[saved.id];
  assert.equal(JSON.stringify(exported).split(PIC).length - 1, 1);
  assert.deepEqual(unpackImages(exported).images, [PIC, OTHER]);
});

test('a save stored the old way (picture twice) reads the same and is packed when it is next written', async () => {
  const env = app();
  await env.call('store.init');
  const saved = await env.call('store.addItem', [{ url: 'https://shop.example/chair', title: 'Chair', image: PIC, images: [PIC] }]);
  const whole = await env.call('store.getItem', [saved.id]);
  env.db.prepare('UPDATE item SET body = ? WHERE key = ?').run(JSON.stringify(whole), saved.id);
  assert.deepEqual(await env.call('store.getItem', [saved.id]), whole);
  // The one-time cleanup in SQL (RecordDatabase.packStoredPictures) leaves the same thing the shared code writes.
  env.db.prepare("UPDATE item SET body = json_set(json_remove(body, '$.images[0]'), '$.coverAt', 0) WHERE key = ? AND COALESCE(json_extract(body, '$.image'), '') != '' AND json_extract(body, '$.images[0]') = json_extract(body, '$.image')").run(saved.id);
  assert.deepEqual(raw(env, saved.id), packImages(whole));
  assert.deepEqual(await env.call('store.getItem', [saved.id]), whole);
  env.db.prepare('UPDATE item SET body = ? WHERE key = ?').run(JSON.stringify(whole), saved.id);
  await env.call('store.updateItem', [saved.id, { note: 'for the hall' }]);
  assert.deepEqual(raw(env, saved.id).images, []);
  assert.equal(raw(env, saved.id).coverAt, 0);
});
