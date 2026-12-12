#!/usr/bin/env node
// What a library teaches the sorter, in numbers: run the once-per-library lesson (learnFromSaves) on an
// export's older saves, as the scorecard does, under each sorter-lab variant, and report how big prefs
// get and how many learned weights sit at the cap. Also times classify() alone on the newer saves (no
// storage, no capture), so the cost of a bigger prefs shows apart from the rest of a save.
//
//   node tools/qa/learning-stats.mjs --export <export.json> [--variants base,...] [--since YYYY-MM-DD]
// Counts only: nothing from the library is printed.
import { readFileSync } from 'node:fs';
import { casesFrom, defaultSince } from './scorecard.mjs';
import { sharedProduct } from './lib/firstpass.mjs';
import { setSorterLab, learnFromSaves, emptyPrefs, classify } from '../../keepsake/src/shared/categorizer.js';
import { VARIANTS } from './sorter-variants.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, list) => {
  if (a.startsWith('--')) acc.push([a.slice(2), list[i + 1] && !list[i + 1].startsWith('--') ? list[i + 1] : true]);
  return acc;
}, []));
const data = JSON.parse(readFileSync(args.export, 'utf8'));
const { cases, library } = casesFrom(data);
const from = args.since && args.since !== true ? args.since : defaultSince(cases);
const past = cases.filter((c) => c.at.slice(0, 10) < from);
const fresh = cases.filter((c) => c.at.slice(0, 10) >= from);
const idOf = new Map(library.collections.map((c) => [c.name, c.id]));
const collections = library.collections.map((c, i) => ({ ...c, sortOrder: i + 1 }));
const lessons = past.map((c) => ({ ...sharedProduct(c.evidence, 'page'), host: 'www.instagram.com', collectionId: c.want.collection ? idOf.get(c.want.collection) : null, kind: c.want.view || 'link', checked: c.checked }));
const variants = args.variants && args.variants !== true ? args.variants.split(',') : Object.keys(VARIANTS);

console.log(`learned from ${past.length} saves, classify timed on ${fresh.length}`);
console.log(`  ${'variant'.padEnd(26)}  terms entries  KB  app KB kinds KB at-cap(6) max-w  hapax  | classify ms`);
for (const v of variants) {
  setSorterLab(VARIANTS[v]);
  try {
    const prefs = learnFromSaves(lessons, emptyPrefs());
    const lk = prefs.learnedKeywords;
    const terms = Object.keys(lk).length;
    let entries = 0, atCap = 0, max = 0, hapax = 0;
    for (const e of Object.values(lk)) {
      const ws = Object.values(e);
      entries += ws.length;
      for (const w of ws) { if (w >= 6) atCap++; if (w > max) max = w; }
      if (ws.length === 1 && ws[0] <= 0.5) hapax++;
    }
    const bytes = JSON.stringify(prefs).length;
    // The app's collection ids are UUIDs (36 characters), not the export's short ones.
    const ids = new Map(library.collections.map((c, i) => [c.id, `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`]));
    const appBytes = JSON.stringify(Object.fromEntries(Object.entries(lk).map(([t, e]) => [t, Object.fromEntries(Object.entries(e).map(([k, w]) => [ids.get(k) || k, w]))]))).length;
    const products = fresh.map((c) => sharedProduct(c.evidence, 'page'));
    for (const p of products.slice(0, 20)) classify(p, { collections, prefs }); // warm up
    // As the app reads it: prefs comes fresh from storage for each save, so nothing cached on it helps.
    const copies = products.map(() => ({ ...prefs, learnedKeywords: { ...prefs.learnedKeywords } }));
    const t0 = performance.now();
    products.forEach((p, i) => classify(p, { collections, prefs: copies[i] }));
    const ms = (performance.now() - t0) / Math.max(1, products.length);
    console.log(`  ${v.padEnd(26)} ${String(terms).padStart(6)} ${String(entries).padStart(7)} ${(bytes / 1024).toFixed(0).padStart(4)} ${(appBytes / 1024).toFixed(0).padStart(7)} ${(JSON.stringify(prefs.learnedKinds).length / 1024).toFixed(0).padStart(8)} ${String(atCap).padStart(9)} ${max.toFixed(1).padStart(6)} ${String(hapax).padStart(6)}  | ${ms.toFixed(1).padStart(6)}`);
  } finally {
    setSorterLab({});
  }
}
