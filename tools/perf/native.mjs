// A Node stand-in for KeepsakeKit's RecordDatabase + CoreEngine bridges (node:sqlite), with a meter on
// every native call: how many, how long, how many bytes crossed into JavaScript.
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const SPECS = {
  items: { table: 'item', keyField: 'id', columns: ['kind', 'collectionId', 'urlKey', 'status', 'favorite', 'purchased', 'captureState', 'needsReview', 'title', 'host', 'createdAt', 'updatedAt', 'deletedAt', 'openedAt'].sort(), indexes: ['urlKey', 'collectionId', 'kind', 'createdAt', 'deletedAt'] },
  collections: { table: 'collection', keyField: 'id', columns: ['name', 'pinned', 'sortOrder', 'createdAt', 'updatedAt'].sort(), indexes: [] },
  goals: { table: 'goal', keyField: 'id', columns: ['itemId', 'createdAt', 'updatedAt', 'deletedAt'].sort(), indexes: ['itemId'] },
  checkins: { table: 'checkin', keyField: 'id', columns: ['goalId', 'at'].sort(), indexes: ['goalId'] },
  kv: { table: 'kv', keyField: 'key', columns: [], indexes: [] },
};
// The item_revision and item_change tables and triggers, as the app makes them: the SQL of those migrations
// read out of RecordDatabase.swift, so a mistake in it fails the tests here too.
const swift = readFileSync(new URL('../../ios/KeepsakeKit/Sources/KeepsakeKit/RecordDatabase.swift', import.meta.url), 'utf8');
export const migration = (name) => {
  const sql = swift.split(`registerMigration("${name}"`)[1]?.match(/"""([\s\S]*?)"""/)?.[1];
  if (!sql) throw new Error(`No migration ${name} in RecordDatabase.swift`);
  return sql;
};
export const LIST_BODY = `CASE WHEN json_extract(body, '$.image') LIKE 'data:image/%'
  THEN json_set(json_remove(body, '$.images'), '$.image', 'data:image/stored;' || length(json_extract(body, '$.image')))
  ELSE json_remove(body, '$.images') END`;

export function open(path = ':memory:', { coreSrc, bridgeSrc }) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  const has = (table) => !!db.prepare('SELECT name FROM sqlite_master WHERE name = ?').get(table);
  if (!has('item')) {
    for (const s of Object.values(SPECS)) {
      db.exec(`CREATE TABLE "${s.table}" ("key" TEXT PRIMARY KEY NOT NULL, ${s.columns.map((c) => `"${c}",`).join(' ')} "body" TEXT NOT NULL)`);
      for (const c of s.indexes) db.exec(`CREATE INDEX "${s.table}_${c}" ON "${s.table}"("${c}")`);
    }
    db.exec(`ALTER TABLE item ADD COLUMN fact TEXT;
      CREATE TABLE setting ("key" TEXT PRIMARY KEY NOT NULL, "value" TEXT NOT NULL);`);
    db.exec(migration('v7-item-revision'));
  }
  if (!has('item_change')) db.exec(migration('v8-item-change'));
  const meter = { calls: {}, reset() { this.calls = {}; } };
  const metered = (name, fn) => (...a) => {
    const t = performance.now();
    const r = fn(...a);
    const m = (meter.calls[name] ||= { n: 0, ms: 0, bytes: 0 });
    m.n++; m.ms += performance.now() - t; m.bytes += typeof r === 'string' ? r.length : 0;
    return r;
  };
  const col = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'number' || typeof v === 'string' ? v : null);
  const upsert = (store, body, fact) => {
    const s = SPECS[store];
    const obj = JSON.parse(body);
    const key = obj[s.keyField];
    if (!key) throw new Error(`A ${store} record has no ${s.keyField}`);
    const items = store === 'items';
    const cols = ['key', ...s.columns, ...(items ? ['fact'] : []), 'body'];
    db.prepare(`INSERT OR REPLACE INTO "${s.table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(key, ...s.columns.map((c) => col(obj[c])), ...(items ? [fact ?? null] : []), body);
  };
  const tx = (fn, begin = 'BEGIN IMMEDIATE') => { db.exec(begin); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const bodies = (rows) => '[' + rows.map((r) => r.body).join(',') + ']';
  const safe = (fn) => { try { fn(); return ''; } catch (e) { return String(e.message || e); } };
  // swap compares with this too, natively: only `get` hands the body to JavaScript, so only that is metered.
  const bodyOf = (store, key) => db.prepare(`SELECT body FROM "${SPECS[store].table}" WHERE key = ?`).get(key)?.body ?? null;
  const ndb = {
    all: (store) => bodies(db.prepare(`SELECT body FROM "${SPECS[store].table}" ORDER BY rowid`).all()),
    get: bodyOf,
    byIndex: (store, index, value) => {
      const s = SPECS[store];
      if (!s.columns.includes(index)) return JSON.stringify(JSON.parse(ndb.all(store)).filter((r) => String(r[index] ?? '') === value));
      return bodies(value === '' ? db.prepare(`SELECT body FROM "${s.table}" WHERE "${index}" IS NULL OR "${index}" = '' ORDER BY rowid`).all() : db.prepare(`SELECT body FROM "${s.table}" WHERE "${index}" = ? ORDER BY rowid`).all(value));
    },
    count: (store) => db.prepare(`SELECT COUNT(*) AS n FROM "${SPECS[store].table}"`).get().n,
    put: (store, json) => safe(() => tx(() => { for (const r of JSON.parse(json)) Array.isArray(r) ? upsert(store, r[0], r[1]) : upsert(store, r); })),
    remove: (store, json) => safe(() => tx(() => { for (const k of JSON.parse(json)) db.prepare(`DELETE FROM "${SPECS[store].table}" WHERE key = ?`).run(k); })),
    swap: (store, json) => {
      try {
        return tx(() => {
          const ops = JSON.parse(json);
          for (const [key, expected] of ops) if (bodyOf(store, key) !== (expected ?? null)) return 'conflict';
          for (const [key, , next, fact] of ops) next == null ? db.prepare(`DELETE FROM "${SPECS[store].table}" WHERE key = ?`).run(key) : upsert(store, next, fact);
          return '';
        });
      } catch (e) { return String(e.message || e); }
    },
    swapBoth: (itemsJSON, settingsJSON) => {
      try {
        return tx(() => {
          const items = JSON.parse(itemsJSON);
          const settings = JSON.parse(settingsJSON);
          for (const [key, expected] of items) if ((ndb.get('items', key) ?? null) !== (expected ?? null)) return 'conflict';
          for (const [key, expected] of settings) if (kv.text(key) !== (expected ?? null)) return 'conflict';
          for (const [key, , next, fact] of items) next == null ? db.prepare('DELETE FROM item WHERE key = ?').run(key) : upsert('items', next, fact);
          for (const [key, , next] of settings) next == null ? db.prepare('DELETE FROM setting WHERE key = ?').run(key) : db.prepare('INSERT OR REPLACE INTO setting (key, value) VALUES (?, ?)').run(key, next);
          return '';
        });
      } catch (e) { return String(e.message || e); }
    },
    clear: (json) => safe(() => tx(() => { for (const s of JSON.parse(json)) db.exec(`DELETE FROM "${SPECS[s].table}"`); })),
    liveCounts: (column) => JSON.stringify(Object.fromEntries(db.prepare(`SELECT "${column}" AS value, COUNT(*) AS n FROM item WHERE deletedAt IS NULL AND "${column}" IS NOT NULL AND "${column}" != '' GROUP BY "${column}"`).all().map((r) => [r.value, r.n]))),
    missingFacts: () => bodies(db.prepare('SELECT body FROM item WHERE fact IS NULL').all()),
    setFacts: (json) => safe(() => tx(() => { for (const [id, f] of Object.entries(JSON.parse(json))) db.prepare('UPDATE item SET fact = ? WHERE key = ?').run(f, id); })),
    has: (store, key, field = '') => !!db.prepare(`SELECT 1 FROM "${SPECS[store].table}" WHERE key = ?1 AND (?2 = '' OR json_extract(body, '$.value.' || ?2) IS NOT NULL)`).get(key, field),
    // RecordDatabase.listChanges: in one read, so what it answers is one moment of the database.
    listChanges: (since) => tx(() => {
      const revision = db.prepare('SELECT n FROM item_revision').get().n;
      if (since === revision) return '{}';
      if (since >= 0 && since < revision) {
        const order = db.prepare('SELECT key FROM item WHERE deletedAt IS NULL ORDER BY createdAt DESC, rowid').all().map((r) => r.key);
        const changed = db.prepare('SELECT COUNT(*) AS n FROM item_change WHERE n > ?').get(since).n;
        if (changed * 2 <= order.length) {
          const rows = db.prepare(`SELECT ${LIST_BODY} AS body FROM item_change CROSS JOIN item ON item.key = item_change.key WHERE item_change.n > ? AND item.deletedAt IS NULL`).all(since);
          return `{"revision":${revision},"ids":${JSON.stringify(order)},"changed":${bodies(rows)}}`;
        }
      }
      return `{"revision":${revision},"items":${bodies(db.prepare(`SELECT ${LIST_BODY} AS body FROM item WHERE deletedAt IS NULL ORDER BY createdAt DESC, rowid`).all())}}`;
    }, 'BEGIN'),
    // What listChanges replaced: only for `npm run perf -- --repo` on a checkout from before it.
    listItems: () => bodies(db.prepare(`SELECT ${LIST_BODY} AS body FROM item WHERE deletedAt IS NULL ORDER BY createdAt DESC`).all()),
    itemsRevision: () => db.prepare('SELECT n FROM item_revision').get().n,
    trashedBefore: (cutoff) => JSON.stringify(db.prepare('SELECT key FROM item WHERE deletedAt IS NOT NULL AND deletedAt < ?').all(cutoff).map((r) => r.key)),
  };
  const kv = {
    get: (json) => {
      const keys = JSON.parse(json);
      const out = {};
      for (const r of db.prepare('SELECT key, value FROM setting').all()) if (!keys || keys.includes(r.key)) out[r.key] = JSON.parse(r.value);
      return JSON.stringify(out);
    },
    set: (json) => safe(() => tx(() => { for (const [k, v] of Object.entries(JSON.parse(json))) db.prepare('INSERT OR REPLACE INTO setting (key, value) VALUES (?, ?)').run(k, JSON.stringify(v)); })),
    remove: (json) => safe(() => { for (const k of JSON.parse(json)) db.prepare('DELETE FROM setting WHERE key = ?').run(k); }),
    clear: () => safe(() => db.exec('DELETE FROM setting')),
    text: (key) => db.prepare('SELECT value FROM setting WHERE key = ?').get(key)?.value ?? null,
    texts: (prefix) => JSON.stringify(db.prepare('SELECT key, value FROM setting WHERE substr(key, 1, ?) = ?').all(prefix.length, prefix).map((r) => [r.key, r.value])),
  };
  for (const k of Object.keys(ndb)) ndb[k] = metered(`db.${k}`, ndb[k]);
  for (const k of Object.keys(kv)) kv[k] = metered(`kv.${k}`, kv[k]);

  // The optional native extras a branch may add are passed through `extra` by the caller.
  const native = { uuid: () => randomUUID(), log: () => {}, setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id), db: ndb, kv,
    fetch: (u, m, h, b, done) => done(0, '', 'offline'), fetchPage: (u, done) => done(null), fetchAskedPage: (u, done) => done(null), loadImage: (u, done) => done(null), loadAskedImage: (u, done) => done(null) };
  const ctx = vm.createContext({ Intl, console, __native: native });
  ctx.globalThis = ctx;
  for (const k of ['URL', 'URLSearchParams', 'structuredClone', 'crypto', 'setTimeout', 'clearTimeout', 'fetch']) vm.runInContext(`delete globalThis.${k}`, ctx);
  const t0 = performance.now();
  vm.runInContext(coreSrc, ctx, { filename: 'keepsake-core.js' });
  vm.runInContext(bridgeSrc, ctx, { filename: 'ios-bridge.js' });
  const loadMs = performance.now() - t0;
  const call = (path, args = []) => new Promise((ok, fail) => ctx.__call(path, JSON.stringify(args), (v) => ok(JSON.parse(v)), (m) => fail(new Error(m))));
  return { db, ctx, call, meter, loadMs, native, SPECS };
}
