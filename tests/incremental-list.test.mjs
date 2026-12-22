// The iPhone app keeps its list of saves in memory and, after a write, reads only the saves that changed
// (RecordDatabase.listChanges, ios-bridge.js listItems). These run the app's own code and trigger SQL on real
// SQLite, with the app and the Share Extension as two connections to one file, and compare the kept list with
// a full read after every step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { open, migration, LIST_BODY } from '../tools/perf/native.mjs';

const res = (f) => readFileSync(fileURLToPath(new URL(`../ios/KeepsakeKit/Sources/KeepsakeKit/Resources/${f}`, import.meta.url)), 'utf8');
const coreSrc = res('keepsake-core.js');
const hook = '  globalThis.views = {\n';
const bridge = res('ios-bridge.js');
assert.equal(bridge.split(hook).length, 2);
// The list is private to the bridge; the tests look at it itself, not at what a screen makes of it.
const bridgeSrc = bridge.replace(hook, `  globalThis.__list = listItems;\n${hook}`);
const PIC = 'data:image/jpeg;base64,' + 'A'.repeat(500);

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ib-list-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'library.sqlite');
};
// Before v8 the list was this query, every time, ties and all.
const reload = (env) => env.db.prepare(`SELECT ${LIST_BODY} AS body FROM item WHERE deletedAt IS NULL ORDER BY createdAt DESC`).all().map((r) => JSON.parse(r.body));
const plain = (v) => JSON.parse(JSON.stringify(v));
const same = (env, what) => assert.deepEqual(plain(env.ctx.__list()), reload(env), what);
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let x = Math.imul(s ^ (s >>> 15), 1 | s); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
}

for (const seed of [1, 2, 3]) {
  test(`the kept list is a full read's list after every one of 1,500 mixed writes, in both processes (seed ${seed})`, async (t) => {
    const path = temp(t);
    const app = open(path, { coreSrc, bridgeSrc });
    await app.call('store.init');
    const share = open(path, { coreSrc, bridgeSrc });
    await share.call('store.init');
    t.after(() => { app.db.close(); share.db.close(); });
    const r = rng(seed);
    const pick = (list) => list[Math.floor(r() * list.length)];
    const cols = () => app.db.prepare('SELECT key FROM collection ORDER BY key').all().map((x) => x.key);
    const ids = (where = 'deletedAt IS NULL') => app.db.prepare(`SELECT key FROM item WHERE ${where} ORDER BY key`).all().map((x) => x.key);
    const some = (list, n) => [...new Set(Array.from({ length: Math.min(n, list.length) }, () => pick(list)))];
    let made = 0;
    const input = () => {
      const n = ++made;
      return { url: `https://shop${n % 7}.example/p/${n}`, title: `Thing ${n} "é" 😀`, description: 'x'.repeat(Math.floor(r() * 80)), collectionId: r() < 0.5 ? pick(cols()) : null, needsReview: r() < 0.3,
        kind: pick(['product', 'link', 'recipe', 'place']), ...(r() < 0.4 ? { image: PIC, images: r() < 0.5 ? [PIC] : [PIC, 'https://x.example/1.jpg'] } : {}),
        // Few distinct moments, so most saves tie with others.
        createdAt: `2026-01-0${1 + Math.floor(r() * 4)}T00:00:00.000Z` };
    };
    // What iCloud and Safari do from Swift (RecordDatabase.upsert with no key fact, then packPictures).
    const sync = (env, id) => {
      const row = env.db.prepare('SELECT body FROM item WHERE key = ?').get(id);
      const obj = row ? { ...JSON.parse(row.body), title: `From iCloud ${++made}` } : { id, ...input(), updatedAt: '2026-02-01T00:00:00.000Z', deletedAt: null };
      if (obj.image === PIC) { obj.images = [PIC]; delete obj.coverAt; }
      env.db.exec('BEGIN IMMEDIATE');
      env.db.prepare('INSERT OR REPLACE INTO item (key, createdAt, deletedAt, kind, collectionId, body) VALUES (?, ?, ?, ?, ?, ?)').run(id, obj.createdAt, obj.deletedAt ?? null, obj.kind, obj.collectionId ?? null, JSON.stringify(obj));
      if (obj.images?.[0] === PIC) env.db.prepare("UPDATE item SET body = json_set(json_remove(body, '$.images[0]'), '$.coverAt', 0) WHERE key = ?").run(id);
      env.db.exec('COMMIT');
    };
    const ops = [
      [20, (e) => e.call('store.addItem', [input()])],
      [4, (e) => e.call('store.addItems', [Array.from({ length: 1 + Math.floor(r() * 12) }, input)])],
      [20, (e) => { const id = pick(ids()); return id && e.call('store.updateItem', [id, { title: `Edited ${++made}` }]); }],
      [6, (e) => { const id = pick(ids()); return id && e.call('store.updateItem', [id, { image: r() < 0.5 ? '' : PIC }]); }],
      [8, (e) => e.call('store.moveItems', [some(ids(), 4), pick(cols())])],
      [10, (e) => e.call('store.deleteItems', [some(ids(), 3)])],
      [8, (e) => e.call('store.restoreItems', [some(ids('deletedAt IS NOT NULL'), 3)])],
      [6, (e) => e.call('store.deleteForever', [some(ids('1'), 3)])],
      [5, (e) => { const id = pick(ids()); return id && e.call('store.markOpened', [id]); }],
      [10, (e) => sync(e, r() < 0.7 ? pick(ids('1')) || 'cloud-1' : `cloud-${Math.floor(r() * 30)}`)],
      // Deleted and made again between two reads, under the same id.
      [4, (e) => { const id = pick(ids()); if (!id) return; e.db.prepare('DELETE FROM item WHERE key = ?').run(id); sync(e, id); }],
      [3, (e) => { e.db.exec('UPDATE item SET fact = NULL WHERE rowid % 5 = 0'); return e.call('backfillFacts'); }],
      [3, (e) => e.call('store.purgeTrash', [{ now: Date.now() + 40 * 864e5 }])],
      // An UPDATE on its own (RecordDatabase.packStoredPictures): no insert goes with it.
      [6, (e) => { e.db.prepare("UPDATE item SET body = json_set(body, '$.title', ?) WHERE key IN (SELECT value FROM json_each(?))").run(`In place ${++made}`, JSON.stringify(some(ids('1'), 3))); }],
      // A write that fails half-way leaves nothing behind.
      [3, (e) => { e.db.exec('BEGIN IMMEDIATE; UPDATE item SET kind = \'video\'; DELETE FROM item WHERE rowid % 2 = 0; ROLLBACK'); }],
      [1, (e) => { e.db.exec('VACUUM'); }],
      [0.4, async (e) => { const file = await e.call('store.exportJSON'); return e.call('store.importJSON', [file, { mode: r() < 0.5 ? 'replace' : 'merge' }]); }],
      [0.3, async (e) => { await e.call('store.clearAll'); await e.call('store.init'); }],
      // What the screens do with the list must leave it as it was.
      [4, async (e) => { for (const v of ['wishList', 'review', 'places', 'widgetSnapshot', 'dealLines']) await e.call(`views.${v}`); await e.call('views.search', ['thing']); }],
    ];
    const total = ops.reduce((n, [w]) => n + w, 0);
    let patched = 0;
    for (const env of [app, share]) {
      const listChanges = env.native.db.listChanges;
      env.native.db.listChanges = (since) => { const s = listChanges(since); if (s.startsWith('{"revision"') && s.includes('"ids":')) patched++; return s; };
    }
    for (let step = 0; step < 1500; step++) {
      const env = r() < 0.5 ? app : share;
      let at = r() * total;
      const i = ops.findIndex(([w]) => (at -= w) < 0);
      await ops[i][1](env);
      const what = `step ${step}, op ${i}`;
      // Sometimes several writes land between two reads.
      if (r() < 0.8) same(app, what);
      if (r() < 0.5) same(share, what);
      if (step % 100 === 0) {
        assert.ok(app.db.prepare('SELECT COUNT(*) AS n FROM item_change WHERE key NOT IN (SELECT key FROM item)').get().n === 0, 'the change log holds no save that is gone');
      }
    }
    same(app, 'end'); same(share, 'end');
    assert.ok(patched > 800, `most reads were patches (${patched})`);
  });
}

test('one save changed: only that save is read, and every other one stays the same object', async (t) => {
  const path = temp(t);
  const app = open(path, { coreSrc, bridgeSrc });
  await app.call('store.init');
  const made = await app.call('store.addItems', [Array.from({ length: 200 }, (_, i) => ({ url: `https://a.example/${i}`, title: `Save ${i}`, description: 'words '.repeat(100) }))]);
  const before = app.ctx.__list();
  assert.equal(before.length, 200);
  const share = open(path, { coreSrc, bridgeSrc });
  t.after(() => { app.db.close(); share.db.close(); });
  await share.call('store.updateItem', [made[50].id, { title: 'Renamed in the share sheet' }]);
  app.meter.reset();
  const after = app.ctx.__list();
  assert.ok(app.meter.calls['db.listChanges'].bytes < 15000, `${app.meter.calls['db.listChanges'].bytes} bytes`);
  const was = new Map(before.map((i) => [i.id, i]));
  assert.deepEqual(plain(after.filter((i) => was.get(i.id) !== i).map((i) => i.title)), ['Renamed in the share sheet']);
  app.meter.reset();
  assert.equal(app.ctx.__list()[0], after[0]);
  assert.equal(app.meter.calls['db.listChanges'].bytes, 2);
  // Most of the library changed: read whole, not one by one.
  await share.call('store.deleteItems', [made.slice(0, 40).map((i) => i.id)]);
  await share.call('store.updateItem', [made[199].id, { note: 'x' }]);
  for (const i of made.slice(60, 160)) await share.call('store.updateItem', [i.id, { note: 'y' }]);
  assert.ok('items' in JSON.parse(app.native.db.listChanges(1)));
  same(app, 'after a bulk change');
});

test('a library from before v8 gets the change log and keeps its saves', async (t) => {
  const path = temp(t);
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE item (key TEXT PRIMARY KEY NOT NULL, createdAt TEXT, deletedAt TEXT, body TEXT NOT NULL, fact TEXT);
    ${migration('v7-item-revision')}
    INSERT INTO item VALUES ('a', '2026-01-01', NULL, '{"id":"a"}', ''), ('b', '2026-01-02', NULL, '{"id":"b"}', ''), ('c', '2026-01-03', NULL, '{"id":"c"}', '');
    ${migration('v8-item-change')}`);
  t.after(() => old.close());
  const n = () => old.prepare('SELECT n FROM item_revision').get().n;
  const log = () => old.prepare('SELECT key, n FROM item_change ORDER BY n').all().map((x) => `${x.key}${x.n}`);
  assert.equal(n(), 3);
  assert.deepEqual(log(), []);
  old.exec("UPDATE item SET fact = 'x' WHERE key = 'b'");
  old.exec("INSERT OR REPLACE INTO item VALUES ('a', '2026-01-01', NULL, '{}', '')");
  old.exec("UPDATE item SET fact = 'y' WHERE key = 'b'");
  assert.deepEqual(log(), ['a5', 'b6']);
  old.exec("DELETE FROM item WHERE key = 'b'");
  assert.deepEqual(log(), ['a5']);
  assert.equal(n(), 7);
  // With recursive_triggers a REPLACE also fires the delete trigger, before the insert's: same rows.
  old.exec("PRAGMA recursive_triggers = ON; INSERT OR REPLACE INTO item VALUES ('a', '2026-01-01', NULL, '{}', '')");
  assert.deepEqual(log(), [`a${n()}`]);
});

test('the learned words: not read at a start, parsed once in a call, not written when nothing was learned', async () => {
  const env = open(':memory:', { coreSrc, bridgeSrc });
  await env.call('store.init');
  const cols = await env.call('store.getCollections');
  const post = await env.call('store.addItem', [{ url: 'https://www.instagram.com/p/abc/', title: 'Chicken thighs with rice', kind: 'recipe', isInstagram: true }]);
  const thing = await env.call('store.addItem', [{ url: 'https://shop.example/kettle', title: 'Gooseneck kettle', kind: 'recipe' }]);
  await env.call('store.learnFromLibrary');
  const prefs = () => env.db.prepare("SELECT rowid AS at, body FROM kv WHERE key = 'prefs'").get();
  // Every parse of the learned words, and the text it came from.
  const parses = [];
  const json = vm.runInContext('JSON', env.ctx);
  const read = json.parse;
  json.parse = (s, f) => { const v = read(s, f); if (typeof s === 'string' && s.startsWith('{"key":"prefs"')) parses.push([s, v]); return v; };

  await env.call('store.init');
  assert.equal(await env.call('store.learnFromLibrary'), 0);
  assert.equal(parses.length, 0);

  // A kind changed on something that isn't a post teaches nothing: no write. Then the move does.
  let was = prefs();
  await env.call('store.updateItem', [thing.id, { kind: 'product' }]);
  assert.deepEqual(prefs(), was, 'the very same row');
  await env.call('store.updateItem', [thing.id, { kind: 'recipe' }]);
  parses.length = 0;
  await env.call('views.put', [[thing.id], cols[0].id, 'strong']);
  assert.equal(parses.length, 1);
  assert.notEqual(prefs().body, was.body);
  assert.equal(read(prefs().body).value.corrections.at(-1).to, cols[0].id);

  // Another process's lesson, between two calls, is seen.
  was = read(prefs().body);
  env.db.prepare("UPDATE kv SET body = ? WHERE key = 'prefs'").run(JSON.stringify({ ...was, value: { ...was.value, confidenceThreshold: 0.71 } }));
  assert.equal((await env.call('store.getPrefs')).confidenceThreshold, 0.71);

  // Nothing changes the shared copy in place.
  await env.call('views.put', [[post.id, thing.id], cols[1].id, 'strong']);
  const token = await env.call('views.notThisKind', [(await env.call('store.addItem', [{ url: 'https://www.instagram.com/p/def/', title: 'Push-up ladder', kind: 'workout', isInstagram: true }])).id]);
  assert.ok(token.learnedKinds);
  const filed = await env.call('store.addItem', [{ url: 'https://shop.example/pan', title: 'Carbon steel pan', collectionId: cols[1].id }]);
  await env.call('store.confirmFiling', [filed.id]);
  await env.call('store.deleteCollection', [cols[1].id, { moveTo: cols[0].id }]);
  const undo = await env.call('views.clearLearned');
  await env.call('views.restoreLearned', [undo]);
  await env.call('store.importJSON', [await env.call('store.exportJSON'), { mode: 'merge' }]);
  assert.ok(parses.length > 5);
  for (const [text, value] of parses) assert.equal(JSON.stringify(value), text);
});

test('emptying old Trash reads only what goes', async () => {
  const env = open(':memory:', { coreSrc, bridgeSrc });
  await env.call('store.init');
  const [a, b] = await env.call('store.addItems', [[{ url: 'https://a.example/1', title: 'Old' }, { url: 'https://a.example/2', title: 'Kept' }]]);
  const goal = await env.call('store.createGoal', [{ itemId: a.id, type: 'sessions', target: 3 }]);
  await env.call('store.deleteItems', [[a.id]]);
  env.meter.reset();
  assert.equal(await env.call('store.purgeTrash', [{ now: Date.now() + 31 * 864e5 }]), 1);
  assert.deepEqual(plain(env.ctx.__list().map((i) => i.id)), [b.id]);
  assert.deepEqual(await env.call('store.getTrash'), []);
  assert.ok(goal.id);
  assert.deepEqual(await env.call('store.getGoals', [{ itemId: a.id }]), []);
});
