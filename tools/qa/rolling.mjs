#!/usr/bin/env node
// The sorter over a library's whole history, as it happened: every save after the first import day, in the
// order it was made, on the clock of the day it was made, among the collections that existed by then.
// scorecard.mjs gives one number for one window; this keeps every save's row, so two sorters can be
// compared save by save (how many went from right to wrong and back), and wrong filings grouped by cause.
//
//   node tools/qa/rolling.mjs --export <library export .json> [--from YYYY-MM-DD] [--to YYYY-MM-DD]
//        [--variants shipped,idea,...]  names from sorter-variants.mjs, or a JSON object of LAB switches
//                                       laid over SHIPPED; the first is what the others are compared with
//        [--teach-kinds]                see Kinds below
//        [--words]                      with --causes: the single sorter words behind each
//        [--causes]                     the wrong filings of the first variant, one line each: places,
//                                       confidence and the kinds of evidence, never a save's text
//
// Different from the scorecard on purpose:
//   - Labels. "Yours" are saves you placed or checked: moved by you, kind picked by you, or kept with Done.
//     The rest sit where the app put them and nobody said otherwise: they are scored apart ("unchecked"),
//     and teach nothing here, as they taught nothing in the app.
//   - Clock. A move is fresh for a few weeks (recentLessons). The scorecard runs a month in a second, so
//     every move stays brand new; here each save meets moves as old as they were.
//   - Kinds. Putting a save in a Lifestyle view, or taking one out, is saved as the apps save it (by 'kind':
//     ios-bridge.js put, dashboard.js putItems), which teaches the sorter nothing about kinds. --teach-kinds
//     replays it as if it did (by 'user').
//   - Collections appear on the day they were made (or first used), so nothing is filed into a
//     collection that didn't exist yet. The first save into a new one can only be right in Review.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { casesFrom, iphonePicks } from './scorecard.mjs';
import { sharedProduct, libraryFor } from './lib/firstpass.mjs';
import { saveCapture } from '../../keepsake/src/shared/capture.js';
import { kindOf, hasOwnView, LIFESTYLE } from '../../keepsake/src/shared/kinds.js';
import { learnFromSaves, emptyPrefs, setSorterLab, SHIPPED } from '../../keepsake/src/shared/categorizer.js';
import { VARIANTS } from './sorter-variants.mjs';

// The app reads the time with new Date() and Date.now(); inside `at` both say the save's own time.
const RealDate = globalThis.Date;
let clock = null;
class SavedDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(clock ?? RealDate.now()); }
  static now() { return clock ?? RealDate.now(); }
}

const day = (at) => at.slice(0, 10);
const evidenceOf = (reason) => [/learned/.test(reason) && 'learned', /you file posts from/.test(reason) && 'account', /You file posts like this/.test(reason) && 'learned kind', /“[^”]*”(?! \(learned\))/.test(reason) && 'built-in'].filter(Boolean).join('+') || 'rules';

// One row per save: { id, at, yours, want, got, landed: right|review|wrong, rank and phoneRank (of the wanted
// collection among the tiles, and among the iPhone's three; 0 first, -1 not there), confidence, reason }.
export async function rolling(data, { to = '9999', learnFrom = (lessons) => lessons, teachKinds = false } = {}) {
  const { cases, library } = casesFrom(data);
  const first = day(cases[0].at);
  const past = cases.filter((c) => day(c.at) === first);
  const fresh = cases.filter((c) => day(c.at) > first && day(c.at) < to);
  const cols = Array.isArray(data.collections) ? data.collections : Object.values(data.collections || {});
  const idOf = new Map(cols.map((c) => [c.name, c.id]));
  // The kind each save is stored with: an imported post in a collection is often still a 'product', and that
  // is what the app's one lesson from the library saw (so it never learned "this isn't a workout" from it).
  const kindNow = new Map((Array.isArray(data.items) ? data.items : Object.values(data.items || {})).map((i) => [i.id, i.kind || 'product']));
  const born = new Map(cols.map((c) => [c.id, String(c.createdAt || '')]));
  for (const c of past) if (c.want.collection) born.set(idOf.get(c.want.collection), '');
  const rows = [];
  // Where each save so far sits, for the iPhone's own tiles (last used, most used).
  const placeOf = (c) => (c.want.collection ? idOf.get(c.want.collection) : `kind:${c.want.view}`);
  const placed = past.map(placeOf);
  globalThis.Date = SavedDate;
  try {
    clock = RealDate.parse(past[past.length - 1].at);
    const lessons = past.map((c) => ({ ...sharedProduct(c.evidence, 'page'), host: 'www.instagram.com', collectionId: c.want.collection ? idOf.get(c.want.collection) : null, kind: c.want.view || kindNow.get(c.id), checked: c.checked }));
    const exists = new Set(library.collections.filter((c) => day(born.get(c.id)) <= first).map((c) => c.id));
    const { store, db } = await libraryFor({ collections: library.collections.filter((c) => exists.has(c.id)), prefs: learnFromSaves(learnFrom(lessons), emptyPrefs()) });
    const make = async (c) => {
      exists.add(c.id);
      const [like] = await db.all('collections');
      await db.put('collections', [{ ...like, ...c, sortOrder: exists.size }]);
    };
    for (const c of fresh) {
      clock = RealDate.parse(c.at);
      for (const l of library.collections) if (!exists.has(l.id) && born.get(l.id) <= c.at) await make(l);
      const r = await saveCapture(store, sharedProduct(c.evidence, 'page'), { source: 'share-sheet', instant: true });
      if (!r.ok || !r.item) continue;
      const item = r.item;
      const kind = kindOf(item);
      const inView = hasOwnView(kind);
      const inReview = !inView && (item.needsReview || !item.collectionId);
      const wantId = c.want.collection ? idOf.get(c.want.collection) : null;
      const isNew = !!wantId && !exists.has(wantId);
      const right = c.want.view ? inView && kind === c.want.view : isNew ? inReview : !inView && !inReview && item.collectionId === wantId;
      const cl = r.classification || {};
      const tiles = [cl.suggested, ...(cl.alternatives || [])].filter(Boolean).map((a) => a.collectionId).filter((x, n, l) => x && l.indexOf(x) === n);
      const counts = {};
      for (const x of placed) counts[x] = (counts[x] || 0) + 1;
      const recent = [...new Set(placed.filter((x) => !x.startsWith('kind:')).reverse())].slice(0, 3);
      const likely = (cl.alternatives || []).filter((a) => !a.isNew && !a.prior).map((a) => a.collectionId).filter(Boolean);
      const phone = iphonePicks(likely, [...exists, ...LIFESTYLE().map((k) => `kind:${k.value}`)], counts, recent);
      placed.push(placeOf(c));
      rows.push({
        id: c.id, at: c.at, yours: c.checked, want: c.want.view ? `${c.want.view} (view)` : c.want.collection, view: !!c.want.view, isNew,
        got: inView ? `${kind} (view)` : inReview ? 'Review' : library.collections.find((x) => x.id === item.collectionId)?.name || 'new collection',
        landed: right ? 'right' : inReview ? 'review' : 'wrong', rank: wantId ? tiles.indexOf(wantId) : -1, phoneRank: wantId ? phone.indexOf(wantId) : -1,
        confidence: cl.confidence, reason: String(cl.reason || ''), pick: tiles[0] ? library.collections.find((x) => x.id === tiles[0])?.name : null,
      });
      if (isNew) await make(library.collections.find((x) => x.id === wantId));
      // What you did next. A save nobody checked is only put where it sits, with no lesson.
      const learn = c.checked ? (inReview || inView ? 'strong' : 'light') : false;
      const by = c.checked ? { by: teachKinds ? 'user' : 'kind' } : { by: 'undo' };
      if (c.want.view) { if (!right) await store.updateItem(item.id, { kind: c.want.view, collectionId: null, needsReview: false }, by); } else if (item.collectionId === wantId && !inView) { if (c.checked) await store.confirmFiling(item.id); } else {
        if (inView) await store.updateItem(item.id, { kind: 'link' }, by);
        await store.moveItems([item.id], wantId, { learn });
      }
    }
  } finally {
    globalThis.Date = RealDate;
    clock = null;
  }
  return rows;
}

const wordsOf = (reason) => [...String(reason).matchAll(/“([^”]*)”/g)].map((m) => m[1]).filter((w) => !w.startsWith('@')).join(', ');
const count = (rows) => ({ n: rows.length, right: 0, review: 0, wrong: 0, ...Object.fromEntries(['right', 'review', 'wrong'].map((k) => [k, rows.filter((r) => r.landed === k).length])) });
// Save by save, b against a: [saves that changed, by "from>to"], e.g. { 'wrong>review': 3, 'right>review': 1 }.
export function paired(a, b) {
  const was = new Map(a.map((r) => [r.id, r]));
  const out = {};
  for (const r of b) {
    const w = was.get(r.id);
    if (w && w.landed !== r.landed) out[`${w.landed}>${r.landed}`] = (out[`${w.landed}>${r.landed}`] || 0) + 1;
  }
  return out;
}
const line = (name, rows) => {
  const t = count(rows);
  const wait = rows.filter((r) => r.landed === 'review' && !r.view);
  return `  ${name.padEnd(24)} ${String(t.n).padStart(4)}   right ${String(t.right).padStart(4)}   Review ${String(t.review).padStart(4)}   wrong ${String(t.wrong).padStart(4)}   tiles: first ${wait.filter((r) => r.rank === 0).length}, in three ${wait.filter((r) => r.rank >= 0 && r.rank < 3).length} of ${wait.length} (iPhone ${wait.filter((r) => r.phoneRank === 0).length}, ${wait.filter((r) => r.phoneRank >= 0).length})`;
};
const GROUPS = [['yours, collections', (r) => r.yours && !r.view], ['yours, views', (r) => r.yours && r.view], ['unchecked, collections', (r) => !r.yours && !r.view], ['unchecked, views', (r) => !r.yours && r.view]];

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, list) => {
    if (a.startsWith('--')) acc.push([a.slice(2), list[i + 1] && !list[i + 1].startsWith('--') ? list[i + 1] : true]);
    return acc;
  }, []));
  if (!args.export) { console.error('--export <library export .json> is needed'); process.exit(2); }
  const data = JSON.parse(readFileSync(args.export, 'utf8'));
  const names = String(args.variants && args.variants !== true ? args.variants : 'shipped').split(/,(?![^{]*\})/);
  let base = null;
  for (const name of names) {
    setSorterLab(name.startsWith('{') ? { ...SHIPPED, ...JSON.parse(name) } : VARIANTS[name]);
    const rows = (await rolling(data, { to: args.to || '9999', teachKinds: !!args['teach-kinds'] })).filter((r) => day(r.at) >= (args.from || ''));
    setSorterLab(SHIPPED);
    console.log(name);
    for (const [g, keep] of GROUPS) {
      console.log(line(g, rows.filter(keep)));
      if (base) console.log(`    against ${names[0]}: ${JSON.stringify(paired(base.filter(keep), rows.filter(keep)))}`);
    }
    if (args.causes && !base) for (const r of rows.filter((x) => x.landed === 'wrong')) console.log(`  ${day(r.at)} ${r.yours ? 'yours    ' : 'unchecked'} ${r.want} -> ${r.got}  ${r.confidence} ${evidenceOf(r.reason)}${args.words ? ` ${wordsOf(r.reason)}` : ''}`);
    base ||= rows;
  }
}
