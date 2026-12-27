// iOS backends for Keepsake's shared store (keepsake/src/shared/storage.js), on top of the native
// SQLite bridge in RecordDatabase.swift. Loaded after keepsake-core.js.
//
// __native.db (synchronous; strings in and out, JSON for records):
//   all(store) → "[...]"             get(store, key) → "{...}" | null
//   byIndex(store, index, value) → "[...]"   count(store) → number
//   put(store, "[recordJSON, …]") → ""|error       remove(store, "[keys]") → ""|error
//   swap(store, "[[key, expectedBodyOrNull, nextBodyOrNull], …]") → ""|"conflict"|error
//   clear("[stores]") → ""|error
//   liveCounts(column) → "{value: count}" (items not in the Trash, counted without reading bodies)
//   has(store, key, field) → boolean: the record is there and, unless field is '', its value has that field
//   listChanges(revision) → the items not in the Trash, newest first, without the pictures stored inside them
//     (`image` is "data:image/stored;<length>" and the app reads the picture when it draws it), as what
//     changed since the list was read at `revision` (-1: never): "{}" nothing, {revision, items} every item,
//     or {revision, ids, changed}: every item's id in order and the items that changed. The revision moves on
//     every write to an item, from any process.
//   trashedBefore(isoDate) → "[keys]" (items in the Trash since before that date)
//   swapBoth("[item ops as swap takes them]", "[[settingKey, expectedTextOrNull, nextTextOrNull], …]")
//     → ""|"conflict"|error (saves and settings in one transaction: all of it lands, or none)
// __native.kv: get("[keys]") → "{...}", set("{...}") → ""|error, remove("[keys]"), clear()
//   text(key) → "..." | null     texts(prefix) → "[[key, text], …]" (values as stored, for swapBoth)

(function () {
  const K = KeepsakeCore;
  const S = K.storage;
  const check = (r) => {
    if (r === '' || r === undefined || r === null) return;
    if (/full|SQLITE_FULL/i.test(r)) throw new S.StorageFullError();
    throw new Error(r);
  };

  // The card's key fact for a save (kinds.js keyFact), stored beside it so screens never call JS to draw a card.
  const factOf = (item) => {
    try { return KeepsakeCore.kinds.keyFact(item, { formatPrice: KeepsakeCore.util.formatPrice }) || ''; } catch { return ''; }
  };
  // A save's cover picture is usually also its first gallery picture, and a picture saved on this device is
  // a data: URL of ~35 KB, so every save was stored (and sent to iCloud) with its picture twice. Saves are
  // stored the way exports already write them (storage.js packImages: the gallery copy left out, coverAt
  // says where it goes back) and read back whole, so the shared code never sees the difference.
  const stored = (store, r) => JSON.stringify(store === 'items' ? S.packImages(r) : r);
  const loaded = (store, r) => (store === 'items' ? S.unpackImages(r) : r);
  const row = (store, r) => (store === 'items' ? [stored(store, r), factOf(r)] : stored(store, r));

  // What your AI provider may read besides its own answer (understand.js), through the host, which allows
  // them only while Optional AI is on with a key: the shop page its web search found for a product
  // (__native.fetchPage, no cookies), and a small copy of the picture a card shows (__native.loadImage,
  // made on this device). Both answer null when they can't.
  const viaNative = (name) => (url) => new Promise((resolve) => {
    const fn = typeof __native !== 'undefined' && __native[name];
    if (typeof fn !== 'function') { resolve(null); return; }
    fn(String(url), (v) => resolve(typeof v === 'string' && v ? v : null));
  });
  // Apple Intelligence (__native.appleAI, KeepsakeKit OnDeviceAI.swift): work that runs by itself uses the model
  // on this device; your key only when you ask (src/ai/provider.js withReader, keyFor).
  //   ready() → boolean     resting() → boolean (Low Power Mode, or the phone is hot)
  //   respond(system, userText, maxTokens, done(text | null, error | null))
  const resting = () => typeof __native !== 'undefined' && !!__native.appleAI?.resting?.();
  if (typeof __native !== 'undefined' && __native.appleAI) {
    const apple = __native.appleAI;
    KeepsakeCore.provider.setLocalModel({
      ready: () => !!apple.ready(),
      respond: ({ system, userText, maxTokens }) => new Promise((resolve, reject) => {
        apple.respond(String(system || ''), String(userText || ''), Number(maxTokens) || 600, (text, error) => (typeof text === 'string' ? resolve(text) : reject(new Error(error || 'Apple Intelligence didn’t answer.'))));
      }),
    });
  }
  // Only the shop page: the app reads no page a save links to (PRIVACY-iOS.md), so fetchPage stays unset.
  const aiDeps = { fetchShopPage: viaNative('fetchPage'), loadImage: viaNative('loadImage') };
  // What fill.js needs for a run of fill-ins: Lookups only where turned on, one request every 1.1 s
  // (the free public sources ask for that), and the AI reads above.
  const fillDeps = () => {
    let last = 0;
    const waitTurn = async () => {
      const wait = 1100 - (Date.now() - last);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
    };
    return { fetchFn: fetch, allowed: async (s, which) => !!s.lookups?.[which], waitTurn, ...aiDeps };
  };
  // Work that runs by itself (after a save, when the app opens) stays on the device while Apple
  // Intelligence is there; your key is only used when you ask (provider.js keyFor).
  const autoDeps = { ...aiDeps, deviceOnly: true };
  // Find on the map's Lookups, kept between places so the 1.1 s pace holds across the run.
  let mapDeps = null;
  // How many unread saves Apple Intelligence reads each time the app opens or a save finishes.
  const DEVICE_SWEEP = 12;

  // The learned words (~300 KB) are parsed once while a call runs, however often it asks for them: SQLite is
  // still read each time, so another process's change is seen. What's shared is never changed in place: every
  // lesson copies what it touches (categorizer.js copyForLearning; tests/incremental-list.test.mjs checks).
  // Dropped when the call ends, so the Share Extension doesn't hold it.
  let running = 0;
  let parsedPrefs = null;
  const parsed = (store, key, raw) => {
    if (store !== 'kv' || key !== 'prefs' || !running) return loaded(store, JSON.parse(raw));
    if (parsedPrefs?.raw !== raw) parsedPrefs = { raw, value: JSON.parse(raw) };
    return parsedPrefs.value;
  };

  function nativeRecordBackend() {
    const n = __native.db;
    const listeners = new Set();
    const emit = (stores) => listeners.forEach((fn) => fn({ stores }));
    return {
      kind: 'sqlite',
      async all(store) { const list = JSON.parse(n.all(store)); return store === 'items' ? list.map(S.unpackImages) : list; },
      async get(store, key) { const s = n.get(store, String(key)); return s == null ? undefined : parsed(store, String(key), s); },
      async byIndex(store, index, value) { const list = JSON.parse(n.byIndex(store, index, value == null ? '' : String(value))); return store === 'items' ? list.map(S.unpackImages) : list; },
      async count(store) { return n.count(store); },
      async has(store, key) { return n.has(store, String(key), ''); },
      async put(store, records) { if (!records.length) return; check(n.put(store, JSON.stringify(records.map((r) => row(store, r))))); emit([store]); },
      async remove(store, keys) { if (!keys.length) return; check(n.remove(store, JSON.stringify(keys))); emit([store]); },
      // Atomic read-modify-write: read, apply fn, then write only if nothing changed underneath
      // (another process, e.g. the Share Extension, may have written). Retries on conflict.
      async update(store, keys, fn) {
        for (let attempt = 0; attempt < 8; attempt++) {
          const ops = [];
          const results = [];
          for (const key of keys) {
            const raw = n.get(store, String(key));
            const next = fn(raw == null ? undefined : parsed(store, String(key), raw));
            if (next === undefined) continue;
            if (next === null) { if (raw != null) ops.push([String(key), raw, null]); continue; }
            const body = stored(store, next);
            results.push(store === 'kv' ? next : structuredClone(next));
            // A lesson that taught nothing (or a forgotten save no import knew) is not a write: the learned
            // words would be stored, and sent to iCloud, again for nothing.
            if (store === 'kv' && body === raw) continue;
            ops.push([String(key), raw == null ? null : raw, body, store === 'items' ? factOf(next) : null]);
          }
          if (!ops.length) return results;
          const r = n.swap(store, JSON.stringify(ops));
          if (r === 'conflict') continue;
          check(r);
          emit([store]);
          return results;
        }
        throw new Error('Keepsake could not save because the library kept changing. Try again.');
      },
      async clear(stores) { check(n.clear(JSON.stringify(stores))); emit(stores); },
      onChanged(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    };
  }

  function nativeKvBackend() {
    const n = __native.kv;
    const listeners = new Set();
    return {
      async get(keys) {
        const list = keys == null ? null : Array.isArray(keys) ? keys : [keys];
        return JSON.parse(n.get(JSON.stringify(list)));
      },
      async set(obj) { check(n.set(JSON.stringify(obj))); const changes = {}; for (const k of Object.keys(obj)) changes[k] = { newValue: obj[k] }; listeners.forEach((fn) => fn(changes)); },
      async remove(keys) { check(n.remove(JSON.stringify(Array.isArray(keys) ? keys : [keys]))); },
      async clear() { check(n.clear()); },
      onChanged(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    };
  }

  const records = nativeRecordBackend();
  globalThis.store = S.createStore(nativeKvBackend(), records);

  // Saves for lists, search and counts, read without their pictures (~35 KB each, stored twice): the
  // whole library with pictures took seconds to parse here and hundreds of MB to hold. Read-only: never
  // write one of these back (its picture is a marker), read the save with store.getItem first.
  // A search keystroke or a view read again with nothing changed reuses the list; after a write (from any
  // process) only the saves that changed are read and parsed, and the others stay the same objects, so
  // what search keeps beside each one (searchText) still holds. Callers get their own array; the saves in
  // it are shared, so treat them as read-only too.
  let listed = { revision: -1, items: [] };
  const listItems = () => {
    let r = JSON.parse(__native.db.listChanges(listed.revision));
    if (r.ids) {
      const byId = new Map(listed.items.map((i) => [i.id, i]));
      for (const i of r.changed) byId.set(i.id, i);
      const items = r.ids.map((id) => byId.get(id));
      // A save that is in neither would mean a write the change log missed: read them all.
      if (items.includes(undefined)) r = JSON.parse(__native.db.listChanges(-1));
      else listed = { revision: r.revision, items };
    }
    if (r.items) listed = { revision: r.revision, items: r.items };
    return listed.items.slice();
  };

  // The same answers as storage.js, asked of SQLite's columns instead of parsing every save: these run
  // each time the app opens or comes back.
  const live = (i) => i && !i.deletedAt;
  store.getPendingItems = async () => (await records.byIndex('items', 'captureState', 'pending')).filter(live);
  const purgeTrash = store.purgeTrash.bind(store);
  store.purgeTrash = async (opts = {}) => {
    const cutoff = new Date((opts.now ?? Date.now()) - (opts.olderThanDays ?? S.TRASH_DAYS ?? 30) * 864e5).toISOString();
    const oldGoals = (await records.all('goals')).some((g) => g.deletedAt && g.deletedAt < cutoff);
    const old = JSON.parse(__native.db.trashedBefore(cutoff));
    if (old.length) await store.deleteForever(old);
    // Goals ended long ago on a workout you kept: rare, and the shared purge reads every save to get to them.
    if (oldGoals) await purgeTrash(opts);
    return old.length;
  };

  // Once per library: whether it already learned is asked first, so the list isn't read for nothing.
  const learnFromLibrary = store.learnFromLibrary.bind(store);
  store.learnFromLibrary = async () => {
    const learned = (field) => __native.db.has('kv', 'prefs', field);
    return learned('libraryLearnedAt') && learned('libraryKindsLearnedAt') ? 0 : learnFromLibrary(listItems());
  };

  // A save from the Share Sheet: Chrome's capture rules (src/shared/capture.js), same as the toolbar.
  // The after-save fill-in (AI, Lookups) isn't wired on iOS yet, so its hooks do nothing.
  globalThis.capture = (product, options) => KeepsakeCore.capture.saveCapture(store, product, options || {});

  // --- saved first, read after ---------------------------------------------------------------------
  // The Share Sheet writes a shared link as a save before its page is read (capture.js startCapture) and
  // completes that save when the read lands (finishCapture). Until then the save has a note here, one
  // setting per save: device only (never synced, never on the save itself, which older builds and iCloud
  // would strip or spread). A read that never finished (iOS stopped the sheet, no network) is finished by
  // the app from this note. The app and the Share Extension both work on these, so every step is one
  // SQLite transaction that only lands if neither the save nor its note changed underneath.
  //   { at, next, tries, options, share, base, learn }
  //   share: what was shared, as Swift reads it again (Library.SharedLink)      base: the save as first written
  //   next: nobody else picks it up before this time (being read now, or waiting to try again)
  const WAITING = 'keepsake_ios_waiting:';
  // Longer than the slowest read takes to give up (X, two tries of 10 s; a short link, two of 8 s; Instagram, 15 s).
  const READ_LEASE = 25e3;
  // After a read that got no answer (no network, a busy site): 1 min, 10 min, 1 h, 6 h, 1 day. The first
  // read is the sheet's own; after the sixth the save is completed with what the link says by itself.
  const READ_AGAIN = [60e3, 600e3, 36e5, 6 * 36e5, 24 * 36e5];
  const READ_TRIES = READ_AGAIN.length + 1;
  const db = __native.db;
  const kv = __native.kv;
  const noteOf = (id) => kv.text(WAITING + id);
  const waitingNotes = () => JSON.parse(kv.texts(WAITING)).map(([key, text]) => ({ id: key.slice(WAITING.length), text, note: JSON.parse(text) }));
  const waitingIds = () => new Set(waitingNotes().map((w) => w.id));
  // Changes a note only if it is still the one read; false when it isn't (or is gone).
  const setNote = (id, text, next) => {
    const r = db.swapBoth('[]', JSON.stringify([[WAITING + id, text, next && JSON.stringify(next)]]));
    if (r === 'conflict') return false;
    check(r);
    return true;
  };
  const itemOp = (id, was, item) => [id, was, item && stored('items', item), item && factOf(item)];

  // iCloud keeps one of two saves of the same link (SyncDedupe.swift), and it may keep the other device's id
  // with this one's bare fields. The note then belongs to the save that is left. Its id, or null when there
  // is none (deleted for good): the note goes.
  const rehome = (id, text) => {
    const { base } = JSON.parse(text);
    const left = base?.urlKey ? JSON.parse(db.byIndex('items', 'urlKey', base.urlKey)).find((i) => !i.deletedAt && i.id !== id) : null;
    const move = left && noteOf(left.id) == null;
    const r = db.swapBoth('[]', JSON.stringify([[WAITING + id, text, null], ...(move ? [[WAITING + left.id, null, text]] : [])]));
    if (r !== 'conflict') check(r);
    return left ? left.id : null;
  };
  globalThis.waiting = {
    // Saves the bare link now. The same answer as capture(): the save, or the one it duplicates.
    async begin(product, options, share) {
      const r = await K.capture.startCapture(store, product, options || {});
      if (r.duplicate) return r;
      if (db.count('items') >= S.LIMITS.maxItems) throw new Error('Item limit reached');
      const now = Date.now();
      const note = { at: now, next: now + READ_LEASE, tries: 1, options: options || {}, share, base: r.item };
      check(db.swapBoth(JSON.stringify([itemOp(r.item.id, null, r.item)]), JSON.stringify([[WAITING + r.item.id, null, JSON.stringify(note)]])));
      return r;
    },
    // Completes it with what the read found (`product`, as capture() takes it). The same answer as
    // capture(), or { gone: true } when you undid or deleted it meanwhile: it never comes back.
    async finish(id, product) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const text = noteOf(id);
        const was = db.get('items', id);
        const current = was == null ? null : loaded('items', JSON.parse(was));
        if (!current && text != null) {
          const kept = rehome(id, text);
          if (!kept) return { ok: true, gone: true };
          id = kept;
          continue;
        }
        // In the Trash: the note stays, so a save you restore is still read.
        if (!current || current.deletedAt) return { ok: true, gone: true };
        // Completed already, by the other process.
        if (text == null) return { ok: true, item: current, collection: null, classification: null };
        const note = JSON.parse(text);
        const done = await K.capture.finishCapture(store, note.base, current, product, note.options);
        const ops = [];
        let saved = done.item;
        if (done.twin) {
          const twinWas = db.get('items', done.twin.id);
          if (twinWas == null) continue;
          const twin = loaded('items', JSON.parse(twinWas));
          const carried = done.carry(twin);
          saved = carried || twin;
          ops.push(itemOp(id, was, null));
          ops.push(carried ? itemOp(twin.id, twinWas, carried) : [twin.id, twinWas, twinWas, factOf(twin)]);
        } else ops.push(itemOp(id, was, done.item));
        const r = db.swapBoth(JSON.stringify(ops), JSON.stringify([[WAITING + id, text, null]]));
        if (r === 'conflict') continue;
        check(r);
        return done.settle(saved, note.learn);
      }
      throw new Error('Internet Binder could not finish this save because the library kept changing.');
    },
    // The next save whose read never finished, newest first, marked as being read: { id, share, last }, or
    // null. last: it has had all its tries, so finish it with the link alone.
    async claim() {
      const now = Date.now();
      // A clock set back leaves times far ahead: those are due as well.
      const due = waitingNotes().filter((w) => w.note.next <= now || w.note.next > now + 2 * 864e5).sort((a, b) => b.note.at - a.note.at);
      for (const { id, text, note } of due) {
        const raw = db.get('items', id);
        // Merged into another device's save of the same link: that one is read, the next time round.
        if (raw == null) { rehome(id, text); continue; }
        // In the Trash: nothing to read unless you restore it.
        if (JSON.parse(raw).deletedAt) { setNote(id, text, { ...note, next: now + 864e5 }); continue; }
        const last = note.tries >= READ_TRIES;
        if (setNote(id, text, { ...note, next: now + READ_LEASE, tries: note.tries + 1 })) return { id, share: note.share, last };
      }
      return null;
    },
    // Nothing answered: tried again later. False when that was the last try (finish it as it is).
    async again(id) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const text = noteOf(id);
        if (text == null) return true;
        const note = JSON.parse(text);
        if (note.tries >= READ_TRIES) return false;
        if (setNote(id, text, { ...note, next: Date.now() + READ_AGAIN[note.tries - 1] })) return true;
      }
      return true;
    },
    // How long until the next one is due, in milliseconds (0: now); -1 when nothing waits.
    async soon() {
      const next = waitingNotes().map((w) => w.note.next);
      return next.length ? Math.max(0, Math.min(...next) - Date.now()) : -1;
    },
  };

  // A bare link teaches the sorter nothing: a move made now teaches when the save is complete (its note
  // remembers how strongly), and keeping it where it is says nothing about where the finished save goes.
  const moveItems = store.moveItems.bind(store);
  store.moveItems = async (ids, collectionId, options = {}) => {
    const learn = options.learn ?? 'light';
    const bare = !learn ? new Set() : ids.length > 1 ? waitingIds() : new Set(ids.filter((id) => noteOf(id) != null));
    const later = ids.filter((id) => {
      if (!bare.has(id)) return false;
      const text = noteOf(id);
      return text != null && setNote(id, text, { ...JSON.parse(text), learn });
    });
    const now = ids.filter((id) => !later.includes(id));
    if (now.length || !later.length) await moveItems(now, collectionId, options);
    if (later.length) await moveItems(later, collectionId, { ...options, learn: false });
  };
  // Erasing the library takes what was shared to it as well.
  const clearAll = store.clearAll.bind(store);
  store.clearAll = async () => {
    await clearAll();
    kv.remove(JSON.stringify(waitingNotes().map((w) => WAITING + w.id)));
  };
  const confirmFiling = store.confirmFiling.bind(store);
  store.confirmFiling = async (id) => (noteOf(id) != null ? false : confirmFiling(id));

  // Fills in key facts for saves stored without one (older rows). Run once when the library opens.
  globalThis.backfillFacts = () => {
    const missing = JSON.parse(__native.db.missingFacts());
    if (!missing.length) return 0;
    const facts = {};
    for (const item of missing) facts[item.id] = factOf(item);
    check(__native.db.setFacts(JSON.stringify(facts)));
    return missing.length;
  };

  // What the screens list, decided by Chrome's own functions (the dashboard does the same).

  // Once per device: posts an older version made into products by a guess, which you have since taken off
  // the Wish List, become plain posts again (wishlist.js undoWishStamps; Undo is in the change log).
  globalThis.undoWishStamps = async () => {
    const key = 'keepsake_ios_wish_stamps';
    if ((await store.backend.get([key]))[key]) return 0;
    // An empty library (a new install before iCloud has brought the saves) waits for the next launch.
    // Asked of the list without pictures: reading every save whole, twice, took over a second on a
    // library of 1,500 and held all its pictures in memory.
    const items = listItems();
    if (!items.length) return 0;
    const n = await K.wishlist.undoWishStamps(store, items);
    await store.backend.set({ [key]: new Date().toISOString() });
    return n;
  };
  const withFact = (i) => ({ ...i, fact: factOf(i) });
  const money = (n, cur) => K.util.formatPrice(n, cur) || String(n);
  // One save as the Wish List (and the save's own page) shows it: prices are formatted here so the
  // screens never do money maths.
  const wishRow = (item, summary, names) => ({
    item: withFact(item),
    collection: names.get(item.collectionId) || '',
    savedPrice: Number.isFinite(item.price) && item.price > 0 ? money(item.price, item.currency) : '',
    state: summary.state,
    offers: summary.offers.map((o) => ({ store: o.store, url: o.url, price: money(o.price, o.currency), sale: o.sale || '', note: o.note || '',
      confirmed: o.confirmed === true, outOfStock: o.outOfStock === true, lowest: o === summary.best, doubt: o.doubt === true })),
    // What the last lookup took the product to be, and your own words for it (wins; empty when unset).
    product: item.deals?.product || '', wishName: item.wishName || '',
    bestStore: summary.best ? summary.best.store : '',
    bestPrice: summary.best ? money(summary.best.price, summary.best.currency) : '',
    saving: summary.saving !== null ? money(summary.saving, summary.best.currency || item.currency) : '',
    savingPct: summary.savingPct,
    checkedAt: summary.checkedAt, old: summary.old,
  });
  const placeUndo = new Map();
  // Each listed save's text as search reads it, kept while the save is unchanged (listItems hands out the
  // same objects until a save is written), so a keystroke searches without preparing every save again.
  const searchText = new WeakMap();
  globalThis.views = {
    // Review: saves that need a collection and aren't bought (dashboard.js: needsCollection && isActive).
    async review() {
      return listItems().filter((i) => K.kinds.needsCollection(i) && !i.purchased).map(withFact);
    },
    // What it learned from your moves (Chrome's Settings → Categorization).
    async learned() {
      const [prefs, cols] = await Promise.all([store.getPrefs(), store.getCollections()]);
      return K.categorizer.learnedSummary(prefs, cols);
    },
    // Returns what restoreLearned needs to bring it all back.
    async clearLearned() {
      const { learnedKeywords, retailerPrefs, corrections } = await store.getPrefs();
      await store.updatePrefs({ learnedKeywords: {}, retailerPrefs: {}, corrections: [] });
      return { all: { learnedKeywords, retailerPrefs, corrections } };
    },
    // Forget one learned word ('term') or shop ('shop'); returns what restoreLearned needs to undo it.
    async forgetLearned(kind, key) {
      const field = kind === 'shop' ? 'retailerPrefs' : 'learnedKeywords';
      const all = { ...((await store.getPrefs())[field] || {}) };
      if (!all[key]) return null;
      const entry = all[key];
      delete all[key];
      await store.updatePrefs({ [field]: all });
      return { field, key, entry };
    },
    async restoreLearned(undo) {
      if (!undo) return;
      if (undo.all) return store.updatePrefs(undo.all);
      const all = { ...((await store.getPrefs())[undo.field] || {}) };
      all[undo.key] = undo.entry;
      await store.updatePrefs({ [undo.field]: all });
    },
    // The words that already file saves into a collection besides yours (categorizer.collectionWords).
    async collectionWords(collectionId) {
      const [prefs, cols] = await Promise.all([store.getPrefs(), store.getCollections()]);
      const col = cols.find((c) => c.id === collectionId);
      const w = K.categorizer.collectionWords(col, cols, prefs);
      return { learned: w.learned.map((x) => x.term), builtIn: w.builtIn.map((k) => ({ word: k, label: K.categorizer.keywordLabel(k) })), builtInName: w.builtInName };
    },
    async ofKind(kind) {
      return listItems().filter((i) => i.kind === kind).map(withFact);
    },
    async inCollection(collectionId) {
      return listItems().filter((i) => i.collectionId === collectionId).map(withFact);
    },
    // Search: ranked, forgives a typo (search.js), collection names count as text. `within` (save
    // ids) keeps it to one page's saves: a collection, a Lifestyle view, Places.
    async search(query, within) {
      const scope = Array.isArray(within) ? new Set(within) : null;
      const [items, cols] = [scope ? listItems().filter((i) => scope.has(i.id)) : listItems(), await store.getCollections()];
      const names = new Map(cols.map((c) => [c.id, c.name]));
      const r = K.search.searchItems(items, query, (i) => names.get(i.collectionId) || '', searchText);
      return { items: r.results.map((x) => withFact(x.item)), query: r.query, corrected: r.corrected };
    },
    // Places: ready ones by state then city (dashboard.js renderPlaceList); the rest wait in Places review.
    async places() {
      const all = listItems().filter((i) => i.kind === 'place');
      const review = [];
      const states = new Map();
      for (const item of all) {
        const reasons = K.places.placeReviewReasons(item);
        // The place check found more than one it could be (placeResolve.js placeChoices): you pick.
        const choices = item.details?.lat == null && Array.isArray(item.placeChoices) ? item.placeChoices : [];
        if (choices.length) reasons.push('choose place');
        if (reasons.length) {
          review.push({ item: withFact(item), reasons, choices: choices.map((c) => ({ name: c.name, area: [c.address, c.locality, c.region].filter(Boolean).join(', '), why: c.why || '', lat: c.lat ?? null, lng: c.lng ?? null })) });
          continue;
        }
        const st = K.places.placeState(item)?.name || 'Somewhere';
        const city = String(item.details?.locality || '').trim();
        if (!states.has(st)) states.set(st, new Map());
        const cities = states.get(st);
        if (!cities.has(city)) cities.set(city, []);
        cities.get(city).push(item);
      }
      const byName = (a, b) => (a.status === 'done') - (b.status === 'done') || a.title.localeCompare(b.title);
      const groups = [...states.keys()].sort((a, b) => a.localeCompare(b)).map((state) => {
        const cities = states.get(state);
        return {
          state,
          cities: [...cities.keys()].sort((a, b) => (!a) - (!b) || a.localeCompare(b)).map((city) => ({ city, items: cities.get(city).sort(byName).map(withFact) })),
        };
      });
      return { groups, review };
    },
    // Where a save can go: the Lifestyle views, then collections (pinned first, then most used), as in
    // Chrome's pickers ("kind:place" means the Places view).
    async destinations() {
      // Counted in SQLite: reading every save here would hold the whole library (pictures and all) in
      // memory, more than the Share Extension is allowed, and iOS would close the share sheet.
      const cols = await store.getCollections();
      const counts = new Map(Object.entries(JSON.parse(__native.db.liveCounts('collectionId'))));
      const ordered = [...cols].sort((a, b) => (b.pinned === true) - (a.pinned === true) || (counts.get(b.id) || 0) - (counts.get(a.id) || 0) || a.name.localeCompare(b.name));
      return [
        ...K.kinds.LIFESTYLE().map((k) => ({ value: `kind:${k.value}`, label: k.plural, group: 'lifestyle', kind: k.value })),
        ...ordered.map((c) => ({ value: c.id, label: c.name, group: 'collection', kind: null })),
      ];
    },
    // Puts saves where you chose (dashboard.js putItems): a Lifestyle view (each becomes that kind, its
    // details worked out from what it holds) or a collection (a Lifestyle save going there becomes
    // something to buy). Returns where they went, for the toast.
    async put(ids, target, learn) {
      const items = (await Promise.all(ids.map((id) => store.getItem(id)))).filter(Boolean);
      if (target.startsWith('kind:')) {
        const kind = target.slice(5);
        for (const it of items) {
          const now = await store.updateItem(it.id, K.kinds.kindChangePatch(it, kind, { yours: true }), { by: 'kind' });
          // A bare link teaches nothing: its lesson comes when its page has been read (finishCapture).
          if (noteOf(it.id) == null) await store.learnKindMove(now, K.kinds.kindOf(it), kind);
        }
        return K.kinds.kindInfo(kind).plural;
      }
      for (const it of items) if (K.kinds.hasOwnView(K.kinds.kindOf(it))) {
        const now = await store.updateItem(it.id, { kind: K.kinds.shoppingKindFor(it), details: {} }, { by: 'kind' });
        if (noteOf(it.id) == null) await store.learnKindMove(now, K.kinds.kindOf(it), 'link');
      }
      await store.moveItems(items.map((i) => i.id), target, { learn: learn || 'light' });
      const col = await store.getCollection(target);
      return col ? col.name : 'collection';
    },
    // Merge only fields the editor changed. Write the entire edit in one record update.
    async editSave(id, changes) {
      const item = await store.getItem(id);
      if (!item || item.deletedAt) throw new Error('Save no longer available');
      const patch = {};
      for (const key of ['title', 'note']) if (key in changes) patch[key] = changes[key];
      const fields = ['ingredients', 'steps', 'exercises'].filter(k => k in changes);
      if (fields.length) {
        const d = { ...item.details };
        for (const k of fields) {
          if (item.kind !== (k === 'exercises' ? 'workout' : 'recipe') || !Array.isArray(changes[k])) throw new Error('Invalid edit for this save');
          d[k] = changes[k];
        }
        for (const key of ['drafted', 'screenshotFields']) if (d[key]) d[key] = d[key].filter(k => !fields.includes(k));
        if (d.source === 'ai-draft' && !d.drafted?.length) d.source = 'you';
        if (d.source === 'screenshot' && Array.isArray(d.screenshotFields) && !d.screenshotFields.length) d.source = 'you';
        // Keep the source of untouched lines, including linked recipe attribution.
        if (item.kind === 'workout' || (!d.basedOn && ['ingredients', 'steps'].every(k => fields.includes(k) || !d[k]?.length))) d.source = 'you';
        patch.details = K.kinds.sanitizeDetails(item.kind, d);
        for (const k of fields) {
          if (patch.details[k].length !== changes[k].length) throw new Error('Some rows could not be saved');
        }
        patch.userFields = ['details'];
      }
      await store.updateItem(id, patch);
      return true;
    },
    // Everything a save's own screen needs, formatted by Chrome's code: exercises (formatExercise),
    // goals with progress, the maps links (mapsLinks: built from what's saved, nothing looked up).
    async detail(id) {
      const item = await store.getItem(id);
      if (!item) return null;
      const d = item.details || {};
      const out = { item: withFact(item), exercises: [], goals: [], maps: null, time: '' };
      if (item.kind === 'workout') {
        out.exercises = (d.exercises || []).map((e) => K.kinds.formatExercise(e));
        out.goals = await this.goals(id);
      }
      if (item.kind === 'place') out.maps = K.kinds.mapsLinks(item.title, d);
      if (item.kind === 'recipe') out.time = K.kinds.formatMinutes(d.totalMinutes);
      // Where the card's details came from (dashboard.js's labels), and what your AI provider drafted
      // because the save didn't say it ("AI draft" beside those headings).
      const SOURCE = {
        recipe: { screenshot: 'Recipe from a screenshot', page: 'Recipe from the page', caption: 'Recipe from the caption', you: 'Recipe added by you', ai: 'Recipe read by AI', 'ai-draft': 'Drafted by AI: check it before you cook', web: '' },
        workout: { screenshot: 'Exercises from a screenshot', page: 'Exercises from the page', caption: 'Exercises from the caption', you: 'Exercises added by you', ai: 'Exercises read by AI', 'ai-draft': 'Exercises drafted by AI: check them before you train' },
        place: { page: 'Details from the page', 'maps-link': 'From a maps link', you: 'Added by you', ai: 'Details found by AI' },
      };
      // A recipe from a link you added says where it's from itself (basedOn below), so no label repeats it.
      const linked = item.kind === 'recipe' && d.basedOn?.url && d.source !== 'web';
      out.sourceLabel = linked ? '' : SOURCE[item.kind]?.[d.source] || '';
      if (d.screenshotFields?.length && d.source !== 'screenshot') out.sourceLabel = [out.sourceLabel, 'Includes screenshot text'].filter(Boolean).join(' · ');
      if (item.userFields?.includes('details') && d.source !== 'you') out.sourceLabel = 'Edited by you';
      out.drafted = Array.isArray(d.drafted) ? d.drafted : [];
      // A recipe your provider found online because the post never wrote one down: the page it's based on.
      // linked: the page you pointed it to yourself (Import recipe from a link); readByAI: AI read it from that page.
      if (item.kind === 'recipe' && d.basedOn?.url) out.basedOn = { ...d.basedOn, linked: !!linked, readByAI: !!linked && d.source === 'ai' };
      return out;
    },
    // What the widgets show, worked out here so the widget process never runs this code: active goals
    // with their week (goalProgress), the latest save, and one to come back to.
    async widgetSnapshot() {
      const items = listItems();
      const byId = new Map(items.map((i) => [i.id, i]));
      const goals = [];
      for (const g of await store.getGoals()) {
        const item = byId.get(g.itemId);
        if (!item) continue;
        const p = K.goals.goalProgress(g, await store.getCheckins(g.id));
        if (p.status !== 'active') continue;
        goals.push({ goalId: g.id, itemId: item.id, title: item.title, summary: p.summary, ring: p.ring,
          weeks: (p.strip || []).map((w) => ({ week: w.week, met: w.met, count: w.count, target: w.target, current: w.current })) });
      }
      const latest = items[0] ? { id: items[0].id, title: items[0].title, kind: items[0].kind, fact: factOf(items[0]) } : null;
      return { at: new Date().toISOString(), count: items.length, goals, latest };
    },
    // The after-save work Chrome queues right after a save (background.js: AI tidy, Lifestyle fill-in),
    // run here when the app is open. Only what is turned on runs; a save is filled in once.
    async finishSaves() {
      const settings = await store.getSettings();
      const secret = await store.getSecret('aiApiKey');
      const aiOn = K.provider.aiAvailable(settings, secret);
      // Prefer my Claude key: new saves go to your provider (tidySave), so they don't wait for a cooler phone.
      const keyFirst = K.provider.prefersKey(settings, secret);
      const lookupsOn = Object.values(settings.lookups || {}).some(Boolean);
      let tidied = 0;
      // With AI on, tidySave first has your provider work out what each save is (understand.js). A handful
      // at most: a pile from an import waits for Run AI on imported saves instead (fill.js pendingToTidy).
      // In Low Power Mode or on a hot phone, Apple Intelligence's work waits for a later open: new saves stay
      // as they were saved (still waiting to be tidied) and nothing is swept.
      const waitForLater = K.provider.localModelReady() && resting();
      if (!waitForLater || keyFirst) for (const it of await K.fill.pendingToTidy(store)) { await K.fill.tidySave(store, it.id, autoDeps); tidied++; }
      const read = await views.readOnDevice();
      // A product saved from a store's own page: that page is read once, so the card has the page's real
      // name, price, picture and details without your pasting a link the save already has.
      let pages = 0;
      if (settings.links?.readShared !== false && (!waitForLater || keyFirst || !aiOn)) pages = await views.readOwnPages();
      if ((!aiOn && !lookupsOn) || waitForLater) return { tidied, filled: 0, read, pages };
      const raw = await store.backend.get(['keepsake_ios_filled']);
      const filled = new Set(raw.keepsake_ios_filled || []);
      // Read again: a save the tidy found to be a recipe or place is filled in now. A save your provider
      // hasn't read yet (you moved it into a Lifestyle view) is filled in again.
      // An imported save waiting for Run AI (needsAi) gets its Lookups only, once.
      const bare = waitingIds();
      const todo = listItems().filter((i) => !bare.has(i.id) && K.capture.FILLED_KINDS.includes(K.kinds.kindOf(i)) && (!filled.has(i.id) || (aiOn && !i.understoodAt && !i.needsAi))).slice(0, 20);
      const deps = fillDeps();
      for (const it of todo) {
        await K.fill.fillSave(store, it.id, {}, { ...deps, deviceOnly: true });
        filled.add(it.id);
      }
      await store.backend.set({ keepsake_ios_filled: [...filled].slice(-5000) });
      return { tidied, filled: todo.length, read, pages };
    },
    // Products saved (from now on) from a store's own page get that page read once, a few each time the app
    // opens or a save finishes: fetched without cookies, its product data put on the card, and its text read
    // for the summary and specs by Apple Intelligence on the device (your provider instead with Prefer my
    // key). What you typed stays; each change is logged with Undo. Off with Read links you share.
    // Saves from before this existed aren't swept: Update from its page (Play) does those one at a time.
    async readOwnPages() {
      const raw = await store.backend.get(['keepsake_ios_page_since', 'keepsake_ios_page_read']);
      let since = raw.keepsake_ios_page_since;
      if (!since) {
        since = new Date().toISOString();
        await store.backend.set({ keepsake_ios_page_since: since });
      }
      const tried = new Set(raw.keepsake_ios_page_read || []);
      // A bare link whose page is still to be read (waiting, above) isn't a save to work on yet.
      const bare = waitingIds();
      const todo = listItems().filter((i) => !bare.has(i.id) && !i.deletedAt && !tried.has(i.id) && !i.needsAi && i.captureState !== 'pending' && (i.createdAt || '') >= since && K.understand.ownStorePage(i)).slice(0, 6);
      if (!todo.length) return 0;
      // Marked first, so a page that stops the run (or the app) isn't tried again and again.
      for (const i of todo) tried.add(i.id);
      await store.backend.set({ keepsake_ios_page_read: [...tried].slice(-5000) });
      const deviceOnly = !K.provider.prefersKey(await store.getSettings(), await store.getSecret('aiApiKey'));
      let changed = 0;
      for (const i of todo) {
        try {
          const r = await K.understand.linkProductPage(store, i.id, K.understand.ownStorePage(i), { fetchPage: viaNative('fetchAskedPage'), loadImage: viaNative('loadAskedImage'), rewrite: true, auto: true, deviceOnly });
          if (r && r.logId) changed++;
        } catch {
          /* unreadable: the save stays as it was */
        }
      }
      return changed;
    },
    // Apple Intelligence reads every save it hasn't yet, a few at a time (each app open and finished save),
    // newest first, imports included: what it is, its details, a tidier title, and a collection only with
    // AI files new saves on (Fix with AI, on the device only). Each save is tried once; what it can't work out stays as it is, for Fix with
    // AI with your key. Nothing leaves the device.
    async readOnDevice() {
      if (!K.provider.localModelReady() || resting()) return 0;
      const raw = await store.backend.get(['keepsake_ios_device_read']);
      const tried = new Set(raw.keepsake_ios_device_read || []);
      const bare = waitingIds();
      const todo = listItems().filter((i) => !bare.has(i.id) && !i.understoodAt && !tried.has(i.id) && i.captureState !== 'pending').slice(0, DEVICE_SWEEP);
      if (!todo.length) return 0;
      // Marked first, so a save that stops the run (or the app) isn't tried again and again.
      for (const i of todo) tried.add(i.id);
      await store.backend.set({ keepsake_ios_device_read: [...tried].slice(-20000) });
      const report = await views.fixWithAI(todo.map((i) => i.id), { deviceOnly: true, auto: true });
      return report.changed || 0;
    },
    // Run AI on imported saves, one save (fill.js readImported): your provider reads it, then its fill-in
    // or the shopping tidy. Throws the provider's error, so the app can slow down and try again.
    async readImported(id) {
      const r = await K.fill.readImported(store, id, fillDeps());
      return { changed: !!r?.changed, kind: r?.kind || '' };
    },
    // Fix with AI / Read again for one save (Places review): Chrome's fill-in with review on.
    async fixPlace(id) {
      await K.fill.fillSave(store, id, { review: true }, { fetchFn: fetch, allowed: async (s, which) => !!s.lookups?.[which] });
      return withFact(await store.getItem(id));
    },
    // Find on the map (Places → Map, fill.js placesToMap): the places with no pin that haven't been looked
    // for with what they say now. lookupsOn: Lookups → Places, which the search needs.
    async placesToMap() {
      const raw = await store.backend.get(['keepsake_ios_map_tried']);
      const ids = K.fill.placesToMap(listItems(), raw.keepsake_ios_map_tried || {}).map((i) => i.id);
      return { ids, lookupsOn: !!(await store.getSettings()).lookups?.places };
    },
    // One place for Find on the map (fill.js mapPlace), on the device's AI (your key only stands in when
    // Apple Intelligence isn't there), at OpenStreetMap's pace across the whole run.
    async mapPlace(id, review = false) {
      mapDeps ||= { ...fillDeps(), deviceOnly: true };
      const r = await K.fill.mapPlace(store, id, review ? { ...mapDeps, deviceOnly: false, review: true } : mapDeps);
      if (!r) return { outcome: 'unclear', title: '' };
      const raw = await store.backend.get(['keepsake_ios_map_tried']);
      const tried = raw.keepsake_ios_map_tried || {};
      tried[id] = r.key;
      await store.backend.set({ keepsake_ios_map_tried: tried });
      return { outcome: r.outcome, title: r.title };
    },
    // You picked one of the places Fix with AI found (shared/placeResolve.js placeChoices).
    // Each keeps the save as it was first, for Undo (undoPlace).
    async choosePlace(id, index) {
      const before = await store.getItem(id);
      if (before) placeUndo.set(id, K.placeResolve.placeSnapshot(before));
      return withFact(await K.placeResolve.choosePlace(store, id, index));
    },
    // None of them is the place: the choices are cleared, the save is left as it was.
    async dismissPlaceChoices(id) {
      const before = await store.getItem(id);
      if (before) placeUndo.set(id, K.placeResolve.placeSnapshot(before));
      return withFact(await K.placeResolve.dismissPlaceChoices(store, id));
    },
    async undoPlace(id) {
      const snap = placeUndo.get(id);
      placeUndo.delete(id);
      return snap ? withFact(await K.placeResolve.restorePlace(store, snap)) : null;
    },
    async aiLog() { return (await store.getAiLog()).slice().reverse(); },
    // Undo AI changes (shared/aiFix.js undoFixes): newest first, back to each "before"; a collection
    // deleted since sends the save to Review instead.
    async undoAi(ids) {
      const want = new Set(ids);
      return (await K.aiFix.undoFixes(store, (await store.getAiLog()).filter((e) => want.has(e.id)))).entries;
    },
    // Apple Intelligence is ready on this device, or Optional AI is on with a key: the AI buttons show.
    async aiReady() {
      const settings = await store.getSettings();
      return K.provider.aiAvailable(settings, await store.getSecret('aiApiKey'));
    },
    // Import recipe from a link: the page you pasted fills this recipe (understand.js importRecipeFromLink): its
    // own recipe card, or AI reads it (Apple Intelligence, or your key: you asked). The page is read once,
    // without cookies (__native.fetchAskedPage). { ok, error, site, ingredients, steps, logId } for Undo.
    async importRecipe(id, link) {
      try {
        return await K.understand.importRecipeFromLink(store, id, link, { fetchPage: viaNative('fetchAskedPage') });
      } catch (e) {
        const msg = String((e && e.message) || e);
        return { ok: false, error: /\((401|403|429)\)|API key/i.test(msg) ? `Your AI provider didn’t answer: ${msg}` : msg || 'Something went wrong.' };
      }
    },
    // Add product link: the store page you pasted becomes this save's shop page (understand.js
    // linkProductPage). Read once, without cookies. { ok, error, site, read, ai, aiError, title, price, logId } for Undo.
    // rewrite: the page is the product, so the card is rebuilt from it and your AI reads the page for the
    // summary, features and specs (the page's text goes to your provider, or stays on device with Apple Intelligence).
    async linkProduct(id, link, rewrite) {
      try {
        return await K.understand.linkProductPage(store, id, link, { fetchPage: viaNative('fetchAskedPage'), loadImage: viaNative('loadAskedImage'), rewrite: !!rewrite });
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) || 'Something went wrong.' };
      }
    },
    // Optional AI is on with a key: your provider backs Apple Intelligence up.
    async aiBackupReady() {
      const settings = await store.getSettings();
      return !!K.provider.usableKey(settings, await store.getSecret('aiApiKey'));
    },
    // Fix with AI for any saves (one, a collection, a Lifestyle view, everything; dashboard/aiCleanup.js
    // runAiCleanup, planFixes): each is read again by your provider (understand.js, with its picture; a
    // product's shop page too), then what's still to buy gets the shopping check: its title, description
    // (an Instagram post's caption) and current collection go to your provider in batches; a confident
    // answer files a save from Review and confirms a price. Every change is logged with Undo. Hand-edited
    // fields stay.
    // deviceOnly: readOnDevice's own run, which never uses your key. auto: that run is the sweep on each
    // open, not your tap, so it picks collections only with AI files new saves on (filing.js autoFiles).
    async fixWithAI(ids, { deviceOnly = false, auto = false, mapPlaces = false } = {}) {
      const settings = await store.getSettings();
      const files = !auto || K.filing.autoFiles(settings);
      const key = K.provider.keyFor(settings, await store.getSecret('aiApiKey'), { deviceOnly });
      if (!K.provider.aiAvailable(settings, key)) throw new Error('Turn on Apple Intelligence, or Optional AI with your key, first.');
      const prefs = await store.getPrefs();
      const threshold = prefs.confidenceThreshold || 0.6;
      const report = { checked: 0, changed: 0, products: 0, filed: [], error: '' };
      const changed = new Set();
      const runId = `ios-fix-${Date.now()}`;
      const found = (await Promise.all(ids.map((id) => store.getItem(id)))).filter((i) => i && !i.deletedAt);
      // What each save is, first (Chrome's Fix with AI, understand.js): a recipe, workout or place goes to
      // its Lifestyle view with its details; the rest get the shopping check below.
      const items = [];
      for (const it of found) {
        let r = null;
        try {
          r = await K.understand.understandItem(store, it.id, { force: true, runId }, deviceOnly ? autoDeps : aiDeps);
        } catch (e) {
          report.error = String((e && e.message) || e);
          if (/\((401|403|429)\)|API key|base URL/i.test(report.error)) { report.changed = changed.size; return report; }
        }
        if (r && K.kinds.hasOwnView(r.kind)) {
          report.checked++;
          if (r.changed) changed.add(it.id);
          // Share the map lookup throttle across chunks and keep verified pins in this run's Undo.
          if (mapPlaces && r.kind === 'place' && settings.lookups?.places) {
            const place = await store.getItem(it.id);
            if (place && place.details?.lat == null) {
              mapDeps ||= { ...fillDeps(), deviceOnly: true };
              try {
                const pin = await K.placeResolve.resolvePlaceSave(store, it.id, { ...mapDeps, deviceOnly, runId });
                if (pin?.changed) changed.add(it.id);
              } catch {
                // Keep the classification. Places can retry an unavailable lookup later.
              }
            }
          }
          if (r.moved) report.filed.push({ id: it.id, collection: K.kinds.kindInfo(r.kind).plural });
        } else if (K.kinds.kindOf((await store.getItem(it.id)) || it) !== 'product') {
          // A post or link: which of your collections it's about, with the words of the save that show it,
          // checked before it moves (shared/filing.js). Not sure: it waits in Review with the reason.
          if (r && r.changed) changed.add(it.id);
          if (!files) { report.checked++; continue; }
          let f = null;
          try {
            f = await K.filing.fileSave(store, it.id, { runId, deviceOnly, scope: deviceOnly ? 'review' : 'all', items: async () => listItems() });
          } catch (e) {
            report.error = String((e && e.message) || e);
            if (/\((401|403|429)\)|API key|base URL/i.test(report.error)) break;
            continue;
          }
          report.checked++;
          if (f && f.moved) {
            changed.add(it.id);
            const col = (await store.getCollections()).find((c) => c.id === f.filing.collectionId);
            report.filed.push({ id: it.id, collection: col ? col.name : '' });
          }
        } else {
          // Something to buy: your provider already named it from its picture and shop page (understandProduct);
          // the check below only files it and confirms a price.
          if (r && r.changed) { changed.add(it.id); report.products++; }
          items.push((await store.getItem(it.id)) || it);
        }
      }
      report.logIds = (await store.getAiLog()).filter((e) => e.runId === runId).map((e) => e.id);
      for (let at = 0; at < items.length; at += K.provider.CLEANUP_BATCH) {
        const batch = items.slice(at, at + K.provider.CLEANUP_BATCH);
        const collections = await store.getCollections();
        const entries = batch.map((item, n) => {
          const col = item.collectionId ? collections.find((c) => c.id === item.collectionId) : null;
          return { ref: `i${n}`, item: item.instagram?.caption ? { ...item, description: item.instagram.caption } : item, live: null, currentCollection: col ? col.name : '' };
        });
        let results;
        try {
          results = await K.provider.cleanupWithAI(entries, collections, settings, key);
        } catch (e) {
          report.error = String((e && e.message) || e);
          break;
        }
        const log = [];
        for (let n = 0; n < batch.length; n++) {
          const ai = results.get(`i${n}`);
          if (!ai) continue;
          report.checked++;
          const item = (await store.getItem(batch[n].id)) || batch[n];
          // Review only, and a title the read above just chose stays (shared/aiFix.js, as Chrome's Review run).
          const plan = K.aiFix.planFixes(item, files ? ai : { ...ai, collectionId: null }, { scope: 'review', threshold, keepTitle: changed.has(item.id) });
          if (!plan.changes.length) continue;
          const moved = plan.changes.find((c) => c.field === 'collection');
          if (moved) report.filed.push({ id: item.id, collection: moved.to || '' });
          log.push(await K.aiFix.applyFix(store, item, plan, { runId, reason: ai.reason || '' }));
          changed.add(item.id);
        }
        if (log.length) await store.appendAiLog(log);
        report.logIds = [...(report.logIds || []), ...log.map((e) => e.id)];
      }
      report.changed = changed.size;
      return report;
    },
    async testAi() {
      const settings = await store.getSettings();
      return K.provider.testConnection(settings, await store.getSecret('aiApiKey'));
    },
    // Review's three suggestions for a save (dashboard.js topSuggestions): the categorizer's best
    // matches first, padded with the collections you file into most.
    async suggestions(id) {
      const [item, collections, prefs, settings] = await Promise.all([store.getItem(id), store.getCollections(), store.getPrefs(), store.getSettings()]);
      if (!item) return [];
      const cls = K.categorizer.classify(item, { collections, prefs, settings });
      const counts = new Map();
      for (const [c, n] of Object.entries(JSON.parse(__native.db.liveCounts('collectionId')))) counts.set(c, n);
      const picks = [];
      const seen = new Set();
      const add = (s) => {
        const key = s.isNew ? `new:${s.taxonomyKey}` : s.collectionId;
        if (!key || seen.has(key) || picks.length >= 3) return;
        seen.add(key);
        picks.push({ value: key, label: s.collectionName, isNew: !!s.isNew });
      };
      // What AI picked but left for you to confirm (shared/filing.js) comes first.
      const ai = item.filing?.outcome === 'review' && collections.find((c) => c.id === item.filing.collectionId);
      if (ai) add({ collectionId: ai.id, collectionName: ai.name, isNew: false });
      for (const a of cls.alternatives || []) if (!a.prior && (a.isNew ? a.taxonomyKey : a.collectionId)) add(a);
      for (const c of [...collections].sort((a, b) => (counts.get(b.id) || 0) - (counts.get(a.id) || 0))) add({ collectionId: c.id, collectionName: c.name, isNew: false });
      return { reason: item.categorizationReason || cls.reason || '', picks };
    },
    // Files a save from Review (a suggestion may be a collection not created yet: "new:<taxonomy>").
    async file(id, target) {
      let to = target;
      if (to.startsWith('new:')) {
        const col = await store.ensureCollectionForTaxonomy(to.slice(4));
        if (!col) throw new Error('That collection could not be made.');
        to = col.id;
      }
      return this.put([id], to, 'strong');
    },
    // Not sure where a save goes: it waits in Review (no collection, nothing to buy decided yet). A
    // Lifestyle save becomes something to file (shoppingKindFor), since Review holds only those.
    async toReview(ids) {
      for (const id of ids) {
        const it = await store.getItem(id);
        if (!it) continue;
        const patch = { collectionId: null, needsReview: true };
        if (K.kinds.hasOwnView(K.kinds.kindOf(it))) Object.assign(patch, { kind: K.kinds.shoppingKindFor(it), details: {} });
        await store.updateItem(id, patch, { by: 'kind' });
      }
    },
    // "Not this kind": the wrong category goes and the save waits in Review (as toReview does). Returns an
    // undo token (the save's fields and the sorter's kind lessons as they were) for undoNotThisKind.
    // A social post's kind is taught down (learnKindFromCorrection): it only helps where the rules said link.
    async notThisKind(id) {
      const it = await store.getItem(id);
      if (!it) throw new Error('Save not found');
      const token = { fields: { kind: it.kind, collectionId: it.collectionId ?? null, details: it.details || {}, needsReview: it.needsReview === true,
        userFields: it.userFields || [], understoodAt: it.understoodAt ?? null }, learnedKinds: (await store.getPrefs()).learnedKinds || {} };
      const patch = { collectionId: null, needsReview: true };
      if (K.kinds.hasOwnView(K.kinds.kindOf(it))) Object.assign(patch, { kind: K.kinds.shoppingKindFor(it), details: {} });
      const lesson = K.categorizer.learnKindFromCorrection({ ...it, ...patch }, it.kind, patch.kind || it.kind, { learnedKinds: token.learnedKinds }).learnedKinds;
      await store.updatePrefs({ learnedKinds: lesson });
      try { await store.updateItem(id, patch, { by: 'kind' }); } catch (e) { await store.updatePrefs({ learnedKinds: token.learnedKinds }); throw e; }
      return token;
    },
    // Puts the save back exactly (by 'undo': no relearning, userFields as they were) and the lessons with it.
    async undoNotThisKind(id, token) {
      await store.updateItem(id, token.fields, { by: 'undo' });
      await store.updatePrefs({ learnedKinds: token.learnedKinds });
    },
    // Undoing a save that just happened removes it outright (background.js UNDO_SAVE).
    async undoSave(id) {
      // The note first: a save undone is never looked for again.
      kv.remove(JSON.stringify([WAITING + id]));
      await store.deleteForever([id]);
    },
    // Done on the share card with the save still where Internet Binder put it: the sorter learns a little.
    async confirmFiling(id) { return store.confirmFiling(id); },
    // Wish List (shared/wishlist.js): everything still to buy, from every collection and Review, with the
    // deals found for each. Prices are formatted here so the screen never does money maths.
    //   keyReady: Optional AI is on with a key (Apple Intelligence can't search the web);
    //   searchReady: that provider has web search (Anthropic or OpenAI, not a custom endpoint);
    //   toCheck: what Check all would look up (nothing checked in the last 12 hours).
    async wishList() {
      const [settings, secret, cols] = [await store.getSettings(), await store.getSecret('aiApiKey'), await store.getCollections()];
      const names = new Map(cols.map((c) => [c.id, c.name]));
      const items = listItems();
      // Decided once per save: the rows and Check all both start from what's on the list.
      const on = items.filter(K.wishlist.onWishList);
      const row = ({ item, summary }) => wishRow(item, summary, names);
      return {
        rows: K.wishlist.wishList(on).map(row),
        hidden: items.filter(K.wishlist.hiddenFromWishList).map(withFact),
        keyReady: !!K.provider.usableKey(settings, secret),
        searchReady: K.provider.supportsWebLookup(settings),
        toCheck: K.wishlist.dealsToCheck(on).map((i) => i.id),
        // Dollars one lookup probably costs on your key (null when the model's price isn't known), and
        // this month's lookups on this device with what they cost.
        estimateEach: K.provider.lookupEstimate(settings),
        spend: K.wishlist.spendThisMonth(settings),
      };
    },
    // The same row for one save, for its own page: null when it isn't on the Wish List (bought, hidden,
    // not something to buy). Nothing is looked up.
    async wishRow(id) {
      const [settings, secret, cols] = [await store.getSettings(), await store.getSecret('aiApiKey'), await store.getCollections()];
      const item = await store.getItem(id);
      const on = !!item && K.wishlist.onWishList(item);
      return {
        row: on ? wishRow(item, K.wishlist.dealSummary(item), new Map(cols.map((c) => [c.id, c.name]))) : null,
        keyReady: !!K.provider.usableKey(settings, secret),
        searchReady: K.provider.supportsWebLookup(settings),
      };
    },
    // What each product's card says about its deals ("Now $36.99 at Brewhaus"), by save id. Only saves
    // with a line are listed (shared/wishlist.js dealLine).
    async dealLines() {
      const out = {};
      for (const item of listItems()) {
        if (!item.deals) continue;
        const line = K.wishlist.dealLine(item);
        if (line) out[item.id] = line;
      }
      return out;
    },
    // Find deals for one save, with your key (you asked). Throws the provider's error; the save's last
    // results stay. Each store page the search found is read once without cookies (__native.fetchPage).
    async findDeals(id) {
      const r = await K.wishlist.findDeals(store, id, { fetchShopPage: aiDeps.fetchShopPage });
      return { state: r.summary.state, offers: r.skipped ? 0 : r.summary.offers.length, usage: r.item.deals?.usage || null };
    },
    async setWishHidden(ids, hidden) { await K.wishlist.setWishHidden(store, ids, hidden); },
    // "Not the same item": takes the offer off and skips that store for this save from now on. Returns
    // what restoreOffer needs for Undo, or null.
    async removeOffer(id, url) {
      const checkedAt = (await store.getItem(id))?.deals?.checkedAt || '';
      const offer = await K.wishlist.removeOffer(store, id, url);
      return offer ? { offer, checkedAt } : null;
    },
    async restoreOffer(id, undoJSON) {
      const undo = typeof undoJSON === 'string' ? JSON.parse(undoJSON) : undoJSON;
      await K.wishlist.restoreOffer(store, id, undo?.offer, undo?.checkedAt || '');
    },
    async setWishName(id, name) { await K.wishlist.setWishName(store, id, name); },
    // A workout's goals with their progress (goals.js goalProgress), and today's check-ins so a second
    // tap on Done today can take today back off the goal.
    async goals(itemId) {
      const goals = await store.getGoals({ itemId });
      const today = K.goals.localDay();
      return Promise.all(goals.map(async (g) => {
        const checkins = await store.getCheckins(g.id);
        return { goal: g, progress: K.goals.goalProgress(g, checkins),
          today: checkins.filter((c) => K.goals.localDay(new Date(c.at)) === today).map((c) => c.id) };
      }));
    },
  };

  // Calls `path` (e.g. "store.importJSON" or "KeepsakeCore.kinds.kindOf") with JSON arguments and
  // reports the JSON result. The only way Swift runs shared code: no string-built scripts.
  globalThis.__call = function (path, argsJSON, ok, fail) {
    running++;
    Promise.resolve().then(() => {
      const parts = path.split('.');
      let self = globalThis;
      for (const p of parts.slice(0, -1)) self = self[p];
      const fn = self[parts[parts.length - 1]];
      if (typeof fn !== 'function') throw new Error(`No function ${path}`);
      return fn.apply(self, JSON.parse(argsJSON));
    }).finally(() => { if (!--running) parsedPrefs = null; }).then(
      (v) => ok(v === undefined ? 'null' : JSON.stringify(v)),
      (e) => fail(String((e && e.message) || e) + (e && e.name ? `|${e.name}` : '')),
    );
  };
})();
