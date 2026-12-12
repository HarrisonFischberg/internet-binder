#!/usr/bin/env node
// Extra benches for the exemplar (nearest past saves) ideas in sorter-variants.mjs, beside sorter-lab.mjs.
//
//   node tools/qa/exemplars-bench.mjs [--variants base,exemplars-...] [--suites seq,seq-opaque,real-opaque,speed]
//        [--export <library export .json>] [--since YYYY-MM-DD]
//
// seq          the wide cases as a library export, scored by the scorecard five times, each time with a
//              different fifth as the newest saves (learn from the rest, then share them one by one,
//              learning from each correction). Every case is scored once, by a sorter that learned in order.
// seq-opaque   the same with collections that say nothing about themselves ("Shelf 03": no keywords, no
//              aliases, no built-in category): only what the library taught can place a save, as in a
//              library whose collection names are the person's own ("Interesting", "Roadtrip").
// real-opaque  the scorecard on --export with its collections made opaque the same way.
// diag         on --export (and on the seq rotations): how often a save has neighbours, and when the
//              neighbours and the words disagree, which was right. Counts only, nothing from the library.
// speed        ms per classify and prefs size with a library of 1,100 filed saves and 200 moves, built by
//              resampling the fixtures' captions (for cost only; says nothing about accuracy).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { loadChallenge } from './lib/cases.mjs';
import { sharedProduct } from './lib/firstpass.mjs';
import { score as scorecard, casesFrom, defaultSince } from './scorecard.mjs';
import { setSorterLab, learnFromSaves, learnFromCorrection, emptyPrefs, classify } from '../../keepsake/src/shared/categorizer.js';
import { VARIANTS } from './sorter-variants.mjs';

const hash = (s) => parseInt(createHash('sha256').update(s).digest('hex').slice(0, 8), 16);

// The wide cases that name a collection or a view, as an export: one rotation puts fold `f` newest.
function wideExport(f) {
  const wide = loadChallenge('firstpass-wide.json');
  const lib = wide[0].library;
  const items = [];
  for (const c of wide) {
    const a = c.expected.accept.find((x) => x.collection || x.kind);
    if (!a || !/instagram\.com\//.test(c.evidence.url || '') || !c.evidence.caption) continue;
    const fold = hash(`lab:${c.id}`) % 5;
    const order = hash(`order:${c.id}`) % 1000;
    // Fold f last; the others before it, in a fixed shuffled order.
    const day = fold === f ? 20 + Math.floor(order / 100) : 1 + Math.floor(order / 60);
    const id = lib.collections.find((x) => x.name === a.collection)?.id || null;
    items.push({
      id: c.id, url: c.evidence.url, createdAt: `2026-11-${String(day).padStart(2, '0')}T00:00:${String(order % 60).padStart(2, '0')}.000Z`,
      kind: a.kind || 'link', collectionId: a.kind ? null : id,
      instagram: { caption: c.evidence.caption, creator: c.evidence.creator || '', hashtags: c.evidence.hashtags || [], location: c.evidence.location || '' },
    });
  }
  return { collections: lib.collections, items };
}

function opaque(data) {
  const cols = (Array.isArray(data.collections) ? data.collections : Object.values(data.collections || {}));
  return { ...data, collections: cols.map((c, n) => ({ id: c.id, name: `Shelf ${String(n + 1).padStart(2, '0')}`, keywords: [], aliases: [], taxonomyKey: null })) };
}

const tally = () => ({ n: 0, right: 0, wrong: 0, review: 0, waiting: 0, first: 0, top3: 0, ms: 0 });
function add(t, s, ms) {
  const n = s.collections.saves; // collections only: views are kind rules, not the sorter's pick
  t.n += n; t.right += s.collections.right * n; t.wrong += s.collections.wrong * n; t.review += s.collections.review * n;
  t.waiting += s.picks.waiting; t.first += (s.picks.firstRight || 0) * s.picks.waiting; t.top3 += (s.picks.inTopThree || 0) * s.picks.waiting; t.ms += ms;
}
async function seq(makeData) {
  const t = tally();
  for (let f = 0; f < 5; f++) {
    const t0 = performance.now();
    const s = await scorecard(makeData(f), { since: '2026-11-20' });
    add(t, s, performance.now() - t0);
  }
  return t;
}
async function real(data, since) {
  const t = tally();
  const t0 = performance.now();
  const s = await scorecard(data, { since });
  add(t, s, performance.now() - t0);
  return t;
}

// A big library for cost: the fixtures' posts, their words reshuffled, 1,100 filed and 200 moves.
function speed() {
  const wide = loadChallenge('firstpass-wide.json');
  const lib = wide[0].library;
  const posts = wide.filter((c) => c.evidence.caption && c.expected.accept[0]?.collection);
  const words = posts.map((c) => c.evidence.caption.split(/\s+/));
  const make = (n) => {
    const a = words[n % words.length]; const b = words[(n * 7 + 3) % words.length];
    const caption = [...a.slice(0, 1 + (n % a.length)), ...b.slice(n % b.length)].join(' ') + ` #tag${n % 97} #topic${n % 31}`;
    const col = lib.collections.find((x) => x.name === posts[n % posts.length].expected.accept[0].collection)?.id;
    return { p: { ...sharedProduct({ url: `https://www.instagram.com/p/X${n}/`, caption, creator: `acct${n % 150}` }, 'page'), host: 'www.instagram.com', id: `x${n}` }, col };
  };
  let prefs = learnFromSaves(Array.from({ length: 1100 }, (_, n) => { const { p, col } = make(n); return { ...p, collectionId: col, kind: 'link' }; }), emptyPrefs());
  for (let n = 1100; n < 1300; n++) { const { p, col } = make(n); prefs = learnFromCorrection(p, null, col, prefs, {}); }
  const queries = Array.from({ length: 200 }, (_, n) => make(5000 + n).p);
  // Each Share sheet save reads prefs afresh (a new process): a fresh copy per save, so no index is reused.
  const cold = (q) => classify(q, { collections: lib.collections, prefs: JSON.parse(JSON.stringify(prefs)), settings: { autoCreateCollections: false } });
  for (const q of queries.slice(0, 20)) cold(q);
  const t0 = performance.now();
  for (const q of queries) cold(q);
  const ms = (performance.now() - t0) / queries.length;
  const t1 = performance.now();
  for (let k = 0; k < queries.length; k++) JSON.parse(JSON.stringify(prefs));
  const parse = (performance.now() - t1) / queries.length;
  return { ms: ms - parse, prefsKB: JSON.stringify(prefs).length / 1024, exemplarsKB: JSON.stringify(prefs.exemplars || []).length / 1024, exemplars: (prefs.exemplars || []).length };
}

// Runs the scorecard with the neighbours watched (they change nothing: `probe` switches only keep them)
// and tells, for each save scored, what they said beside the words and the truth.
async function diag(runs, probeLab) {
  const D = { saves: 0, seen: 0, near: 0, knnRight: 0, wordsRight: 0, disagree: 0, disKnn: 0, disWords: 0, disNeither: 0,
    filedWrong: 0, filedRight: 0, vetoSaves: 0, vetoHurts: 0, vetoPointsRight: 0, review: 0, firstWords: 0, firstMixed: 0, knnOnly: 0 };
  for (const { data, since } of runs) {
    const { cases, library } = casesFrom(data);
    const from = since || defaultSince(cases);
    const idOf = new Map(library.collections.map((c) => [c.name, c.id]));
    const truth = new Map(cases.filter((c) => c.at.slice(0, 10) >= from && c.want.collection).map((c) => [c.evidence.url, idOf.get(c.want.collection)]));
    const seen = new Map();
    setSorterLab({ ...probeLab, exProbe: (r) => { if (truth.has(r.url) && !seen.has(r.url)) seen.set(r.url, r); } });
    await scorecard(data, { since: from });
    D.saves += truth.size;
    for (const [url, want] of truth) {
      const r = seen.get(url);
      if (!r) continue;
      D.seen++;
      const filed = r.confidence >= 0.75; // the Share sheet files at AUTO_FILE_CONFIDENCE
      if (filed) { if (r.top === want) D.filedRight++; else D.filedWrong++; } else {
        D.review++;
        if (r.top === want) D.firstWords++;
        const best = r.ranked[0]?.score || 1;
        const mixed = [...r.ranked].map((x) => ({ id: x.id, key: x.score / best + 0.5 * ((r.knn && r.knn.share.get(x.id)) || 0) })).sort((a, b) => b.key - a.key)[0]?.id;
        if (mixed === want) D.firstMixed++;
      }
      if (!r.knn) continue;
      D.near++;
      const [k, share] = r.knn.best;
      if (k === want) D.knnRight++;
      if (r.top === want) D.wordsRight++;
      if (k !== r.top) { D.disagree++; if (k === want) D.disKnn++; else if (r.top === want) D.disWords++; else D.disNeither++; }
      if (filed && k !== r.top && share >= 0.6 && r.knn.n >= 2 && !r.userScore) { if (r.top === want) D.vetoHurts++; else { D.vetoSaves++; if (k === want) D.vetoPointsRight++; } }
    }
  }
  return D;
}

const p = (k, n) => (n ? `${((k / n) * 100).toFixed(1)}`.padStart(5) : '    —');
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, list) => {
    if (a.startsWith('--')) acc.push([a.slice(2), list[i + 1] && !list[i + 1].startsWith('--') ? list[i + 1] : true]);
    return acc;
  }, []));
  const variants = args.variants && args.variants !== true ? args.variants.split(',') : Object.keys(VARIANTS);
  const suites = args.suites && args.suites !== true ? args.suites.split(',') : ['seq', 'seq-opaque', ...(args.export ? ['real-opaque'] : []), 'speed'];
  const exportData = args.export ? JSON.parse(readFileSync(args.export, 'utf8')) : null;
  for (const s of suites.filter((x) => x === 'diag')) {
    const probe = VARIANTS[variants.find((v) => VARIANTS[v].exemplars) || 'exemplars-veto'];
    const store = { exemplars: true, exK: probe.exK, exMoveW: probe.exMoveW, exSmooth: probe.exSmooth, exMinShared: probe.exMinShared };
    const runs = [...Array.from({ length: 5 }, (_, f) => ({ name: 'seq', data: wideExport(f), since: '2026-11-20' })), ...(exportData ? [{ name: 'export', data: exportData, since: args.since === true ? '' : args.since || '' }] : [])];
    for (const name of [...new Set(runs.map((r) => r.name))]) {
      const D = await diag(runs.filter((r) => r.name === name), store);
      setSorterLab({});
      console.log(`diag ${name} (neighbours as in ${JSON.stringify(store)})`);
      console.log(`  ${D.saves} saves for a collection, ${D.seen} with any word; ${D.near} (${p(D.near, D.seen).trim()}%) have neighbours`);
      console.log(`  with neighbours: the neighbours' pick right ${p(D.knnRight, D.near)}%, the words' pick right ${p(D.wordsRight, D.near)}%`);
      console.log(`  they disagree on ${D.disagree}: neighbours right ${D.disKnn}, words right ${D.disWords}, neither ${D.disNeither}`);
      console.log(`  filed (>= 0.75): ${D.filedRight} right, ${D.filedWrong} wrong; the veto would send ${D.vetoSaves} wrong ones to Review (${D.vetoPointsRight} with the right tile first) and ${D.vetoHurts} right ones`);
      console.log(`  left in Review: ${D.review}; first tile right by the words ${D.firstWords}, by words + neighbours ${D.firstMixed}`);
    }
  }
  for (const s of suites.filter((x) => x !== 'diag')) {
    console.log(s === 'speed' ? 'speed (1,100 filed + 200 moved, per save, prefs read afresh)' : `${s} (collections only)`);
    console.log(s === 'speed' ? `  ${'variant'.padEnd(26)}   ms  prefs KB  exemplars KB  exemplars` : `  ${'variant'.padEnd(26)} right wrong review | waiting first  top3 |    n`);
    for (const v of variants) {
      setSorterLab(VARIANTS[v]);
      try {
        if (s === 'speed') {
          const r = speed();
          console.log(`  ${v.padEnd(26)} ${r.ms.toFixed(1).padStart(4)}  ${r.prefsKB.toFixed(0).padStart(8)}  ${r.exemplarsKB.toFixed(0).padStart(12)}  ${String(r.exemplars).padStart(9)}`);
          continue;
        }
        const t = s === 'seq' ? await seq(wideExport) : s === 'seq-opaque' ? await seq((f) => opaque(wideExport(f))) : await real(opaque(exportData), args.since === true ? '' : args.since || '');
        console.log(`  ${v.padEnd(26)} ${p(t.right, t.n)} ${p(t.wrong, t.n)}  ${p(t.review, t.n)} | ${String(t.waiting).padStart(7)} ${p(t.first, t.waiting)} ${p(t.top3, t.waiting)} | ${String(t.n).padStart(4)}`);
      } finally {
        setSorterLab({});
      }
    }
  }
}
