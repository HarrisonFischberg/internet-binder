#!/usr/bin/env node
// The sorter lab: scores sorter ideas (tools/qa/sorter-variants.mjs) side by side, with no AI and no
// network, the way the Share sheet files a save.
//
//   node tools/qa/sorter-lab.mjs [--variants base,idea,... | all | shortlist | round2] [--suites challenge,wide,warm,real]
//        [--export <library export .json>]   adds the real suite: the scorecard on your own library
//        [--since YYYY-MM-DD] [--json] [--verbose]
//        --variants shortlist: base, shipped, each branch's recommended variant and the combos (SHORTLIST in sorter-variants.mjs);
//        all of them on a big export takes a long while
//        base is the engine before SHIPPED (categorizer.js), shipped the engine as the app runs it, for before/after
//
// Suites
//   challenge  34 synthetic cases, cold library (nothing learned)          tools/qa/fixtures
//   wide       174 synthetic cases, cold library
//   warm       the wide cases in five folds: learn from four, score the fifth (a library that has
//              learned), all five folds added up
//   real       tools/qa/scorecard.mjs on your export: learn from the older saves, then share the newer
//              ones one by one, learning from each correction. Only this suite says what you will see.
//
// Columns: right = placed where it belongs (Review counts as right only where a case accepts it);
// wrong = filed somewhere it doesn't belong; review = left in Review; first / top3 = of the saves left in
// Review that have a right collection, how often the first tile, or one of the three, is it (real also
// gives them as the iPhone Share sheet draws its tiles, with your last-used and most-used collections);
// ms = time per save.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { loadChallenge, accepted } from './lib/cases.mjs';
import { sharedProduct, libraryFor, outcomeOf } from './lib/firstpass.mjs';
import { saveCapture } from '../../keepsake/src/shared/capture.js';
import { setSorterLab, SHIPPED, learnFromSaves, emptyPrefs } from '../../keepsake/src/shared/categorizer.js';
import { score as scorecard } from './scorecard.mjs';
import { VARIANTS, SHORTLIST, ROUND2 } from './sorter-variants.mjs';

const tally = () => ({ n: 0, right: 0, wrong: 0, review: 0, waiting: 0, first: 0, top3: 0, ms: 0 });

// One case, saved the way the Share sheet saves it, into a fresh library.
async function runCase(c, t, verbose) {
  const { store } = await libraryFor({ collections: c.library.collections, prefs: c.library.prefs, items: c.library.items || [] });
  const t0 = performance.now();
  const r = await saveCapture(store, sharedProduct(c.evidence, 'page'), { source: 'share-sheet', instant: true });
  t.ms += performance.now() - t0;
  t.n++;
  if (!r.ok || !r.item) { t.wrong++; return; }
  const o = await outcomeOf(store, r.item.id);
  const ok = accepted(c, o);
  if (ok) t.right++;
  else if (o.review) t.review++;
  else t.wrong++;
  const wantCols = c.expected.accept.filter((a) => a.collection).map((a) => a.collection);
  if (o.review && wantCols.length) {
    const cl = r.classification || {};
    const names = [cl.suggested, ...(cl.alternatives || [])].filter(Boolean).filter((a) => a.collectionId).map((a) => a.collectionName).filter((x, n, l) => l.indexOf(x) === n);
    t.waiting++;
    if (wantCols.includes(names[0])) t.first++;
    if (names.slice(0, 3).some((x) => wantCols.includes(x))) t.top3++;
  }
  if (verbose && !ok) console.log(`    ✗ ${c.id} → ${o.review ? 'Review' : o.collection || `kind:${o.kind}`} want ${JSON.stringify(c.expected.accept)}`);
}

export async function suiteCases(cases, verbose) {
  const t = tally();
  for (const c of cases) await runCase(c, t, verbose);
  return t;
}

// Five folds of the wide set: each fold scored by a sorter that learned from the other four.
export const foldOf = (id) => parseInt(createHash('sha256').update(`lab:${id}`).digest('hex').slice(0, 8), 16) % 5;
// `keep` picks which of the scored cases count (the search scores halves); all of them teach.
export async function warmSuite(cases, verbose, keep = () => true) {
  const t = tally();
  for (let f = 0; f < 5; f++) {
    const teach = cases.filter((c) => foldOf(c.id) !== f && c.expected.accept.length);
    const lib = teach[0].library;
    const saves = teach.map((c) => {
      const a = c.expected.accept[0];
      const collectionId = a.collection ? lib.collections.find((x) => x.name === a.collection)?.id : null;
      return { ...sharedProduct(c.evidence, 'page'), host: new URL(c.evidence.url).hostname, collectionId, kind: a.kind || 'link' };
    }).filter((s) => s.collectionId || s.kind !== 'link');
    const prefs = learnFromSaves(saves, emptyPrefs());
    for (const c of cases.filter((x) => foldOf(x.id) === f && keep(x))) await runCase({ ...c, library: { ...c.library, prefs } }, t, verbose);
  }
  return t;
}

export async function realSuite(data, since) {
  const t0 = performance.now();
  const s = await scorecard(data, { since });
  const ms = (performance.now() - t0) / Math.max(1, s.placed.saves);
  return {
    n: s.placed.saves, right: s.placed.right * s.placed.saves, wrong: s.placed.wrong * s.placed.saves, review: s.placed.review * s.placed.saves,
    waiting: s.picks.waiting, first: (s.picks.firstRight || 0) * s.picks.waiting, top3: (s.picks.inTopThree || 0) * s.picks.waiting, ms: ms * s.placed.saves,
    phoneFirst: (s.picks.iphoneFirstRight || 0) * s.picks.waiting, phoneTop3: (s.picks.iphoneInTopThree || 0) * s.picks.waiting,
    collections: s.collections, checkedByYou: s.checkedByYou, since: s.since, learnedFrom: s.learnedFrom,
  };
}

export async function runLab({ variants = Object.keys(VARIANTS), suites = ['challenge', 'wide', 'warm'], exportData = null, since = '', verbose = false } = {}) {
  const challenge = loadChallenge('firstpass-challenge.json');
  const wide = loadChallenge('firstpass-wide.json');
  const out = {};
  for (const v of variants) {
    if (!VARIANTS[v]) throw new Error(`no variant ${v}`);
    setSorterLab(VARIANTS[v]);
    const row = {};
    try {
      if (verbose) console.log(`  ${v}`);
      if (suites.includes('challenge')) row.challenge = await suiteCases(challenge, verbose);
      if (suites.includes('wide')) row.wide = await suiteCases(wide, verbose);
      if (suites.includes('warm')) row.warm = await warmSuite(wide, verbose);
      if (suites.includes('real') && exportData) row.real = await realSuite(exportData, since);
    } finally {
      setSorterLab(SHIPPED);
    }
    out[v] = row;
  }
  return out;
}

const p = (k, n) => (n ? `${((k / n) * 100).toFixed(1)}`.padStart(5) : '    —');
export function table(results) {
  const lines = [];
  const suites = [...new Set(Object.values(results).flatMap((r) => Object.keys(r)))];
  for (const s of suites) {
    const first = Object.values(results).find((r) => r[s]);
    lines.push(`${s} (${first[s].n} saves${first[s].since ? `, from ${first[s].since}, learned from ${first[s].learnedFrom}` : ''})`);
    lines.push(`  ${'variant'.padEnd(26)} right wrong review | waiting first  top3 |   ms${s === 'real' ? ' | coll right  wrong | iPhone first top3' : ''}`);
    for (const [v, r] of Object.entries(results)) {
      const t = r[s];
      if (!t) continue;
      const extra = s === 'real' ? ` |     ${p(t.collections.right * t.collections.saves, t.collections.saves)}  ${p(t.collections.wrong * t.collections.saves, t.collections.saves)} |       ${p(t.phoneFirst, t.waiting)} ${p(t.phoneTop3, t.waiting)}` : '';
      lines.push(`  ${v.padEnd(26)} ${p(t.right, t.n)} ${p(t.wrong, t.n)}  ${p(t.review, t.n)} | ${String(t.waiting).padStart(7)} ${p(t.first, t.waiting)} ${p(t.top3, t.waiting)} | ${(t.ms / Math.max(1, t.n)).toFixed(1).padStart(4)}${extra}`);
    }
  }
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, list) => {
    if (a.startsWith('--')) acc.push([a.slice(2), list[i + 1] && !list[i + 1].startsWith('--') ? list[i + 1] : true]);
    return acc;
  }, []));
  const variants = args.variants && args.variants !== true ? (args.variants === 'all' ? Object.keys(VARIANTS) : args.variants === 'shortlist' ? SHORTLIST : args.variants === 'round2' ? ROUND2 : args.variants.split(',')) : Object.keys(VARIANTS);
  const suites = args.suites && args.suites !== true ? args.suites.split(',') : ['challenge', 'wide', 'warm', ...(args.export ? ['real'] : [])];
  const exportData = args.export ? JSON.parse(readFileSync(args.export, 'utf8')) : null;
  const results = await runLab({ variants, suites, exportData, since: args.since && args.since !== true ? args.since : '', verbose: !!args.verbose });
  // Scores only: nothing from your library is printed (the real suite's by-place detail stays out).
  console.log(args.json ? JSON.stringify(results) : table(results));
}
