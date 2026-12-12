#!/usr/bin/env node
// A quick scorecard for collections only (lab, area nb): the same journey as tools/qa/scorecard.mjs (learn
// from the older saves, then sort the newer ones one by one, learning from each keep or move, a pick
// under AUTO_FILE_CONFIDENCE waiting in Review as an instant share would) but calling classify and the
// learn functions directly, with no store, so a 1,400-save library runs in seconds. Lifestyle views are
// left out. Besides right / wrong / Review and the tiles, it prints
//   rank1 / rank3     how often the sorter's first pick (filed or suggested), or one of its three, is right
//   @3/6/10%wrong     right placements if the saves were filed most-confident first until wrong reached
//                     3, 6 or 10% of them: how good the scores are, apart from where the threshold sits
//
//   node tools/qa/lab-nb/fastcard.mjs <export.json> <since YYYY-MM-DD> <variant,variant,...>
import { readFileSync } from 'node:fs';
import { casesFrom } from '../scorecard.mjs';
import { sharedProduct } from '../lib/firstpass.mjs';
import { classify, learnFromSaves, learnFromCorrection, learnFromConfirmation, emptyPrefs, setSorterLab, AUTO_FILE_CONFIDENCE } from '../../../keepsake/src/shared/categorizer.js';
import { VARIANTS } from '../sorter-variants.mjs';
const [file, since, vlist] = process.argv.slice(2);
const data = JSON.parse(readFileSync(file, 'utf8'));
const { cases, library } = casesFrom(data);
const past = cases.filter((c) => c.at.slice(0, 10) < since);
const fresh = cases.filter((c) => c.at.slice(0, 10) >= since && c.want.collection);
const idOf = new Map(library.collections.map((c) => [c.name, c.id]));
const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1).padStart(5) : '    -');
console.log(`${file.split('/').pop()}: learned ${past.length}, scored ${fresh.length}`);
for (const v of vlist.split(',')) {
  setSorterLab(VARIANTS[v]);
  let prefs = learnFromSaves(past.map((c) => ({ ...sharedProduct(c.evidence, 'page'), host: 'www.instagram.com', collectionId: c.want.collection ? idOf.get(c.want.collection) : null, kind: 'link' })), emptyPrefs());
  prefs.autoCreateCollections = false;
  const pts = [];
  const t = { r1: 0, r3: 0, n: 0, right: 0, wrong: 0, review: 0, wait: 0, first: 0, top3: 0, ms: 0 };
  for (const c of fresh) {
    const p = { ...sharedProduct(c.evidence, 'page'), host: 'www.instagram.com' };
    const want = idOf.get(c.want.collection);
    const t0 = performance.now();
    let r = classify(p, { collections: library.collections, prefs, settings: { autoCreateCollections: false } });
    if (!r.isInbox && r.confidence < AUTO_FILE_CONFIDENCE) r = { ...r, isInbox: true, suggested: { collectionId: r.collectionId }, collectionId: null };
    t.ms += performance.now() - t0;
    t.n++;
    { const off = [r.collectionId ? { collectionId: r.collectionId } : null, r.suggested, ...(r.alternatives || [])].filter(Boolean).map((a) => a.collectionId).filter((x, n, l) => x && l.indexOf(x) === n);
      pts.push([r.confidence, off[0] === want]);
      if (off[0] === want) t.r1++; if (off.slice(0, 3).includes(want)) t.r3++; }
    const review = r.isInbox || !r.collectionId;
    const right = !review && r.collectionId === want;
    if (right) t.right++; else if (review) t.review++; else t.wrong++;
    if (review) {
      const off = [r.suggested, ...(r.alternatives || [])].filter(Boolean).map((a) => a.collectionId).filter((x, n, l) => x && l.indexOf(x) === n);
      t.wait++; if (off[0] === want) t.first++; if (off.slice(0, 3).includes(want)) t.top3++;
    }
    if (right) prefs = learnFromConfirmation(p, want, prefs);
    else prefs = learnFromCorrection(p, review ? null : r.collectionId, want, prefs, { strong: review });
    prefs.autoCreateCollections = false;
  }
  setSorterLab({});
  pts.sort((a, b) => b[0] - a[0]);
  const at = (W) => { let ok = 0, bad = 0; for (const [, good] of pts) { if (good) ok++; else if (++bad > W * t.n) break; } return pct(ok, t.n); };
  t.curve = [0.03, 0.06, 0.1].map(at).join(' ');
  console.log(`  ${v.padEnd(22)} right ${pct(t.right, t.n)} wrong ${pct(t.wrong, t.n)} review ${pct(t.review, t.n)} | wait ${String(t.wait).padStart(4)} first ${pct(t.first, t.wait)} top3 ${pct(t.top3, t.wait)} | rank1 ${pct(t.r1, t.n)} rank3 ${pct(t.r3, t.n)} | @3/6/10%wrong ${t.curve} | ${(t.ms / t.n).toFixed(1)} ms`);
}
