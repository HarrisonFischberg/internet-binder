#!/usr/bin/env node
// Searches the sorter's numeric knobs (categorizer.js LAB: field weights, keyword weights, learned-weight
// cap, lesson sizes, how many caption words are learned, recency, rivalry, the confidence constant) and
// prints scores only: knob names, values and percentages, never anything from the library.
//
//   node tools/qa/sorter-search.mjs                      synthetic suites (challenge, wide, warm)
//   node tools/qa/sorter-search.mjs --export <library export .json> [--since YYYY-MM-DD]
//        [--mode shortlist|descent|sweep|grid]   shortlist (default with --export): base, the lab's picks and
//                                     their neighbours; descent (default without): greedy one knob at a
//                                     time; sweep: every value of every knob, one at a time from base
//        [--grid "knob=v1,v2 knob=v1,v2"]   with --mode grid: every combination of these values
//        [--budget-min N]             stop starting new settings after N minutes (default 5 with --export,
//                                     30 without)
//        [--rounds N]                 descent rounds (default 2)
//        [--wrong-cost N]             a save filed wrong costs N right ones (default 2)
//        [--json]
//
// Guarding against overfitting: every setting is scored on two disjoint halves. A change is only taken
// in descent when it helps the "tune" half by at least --min-gain points AND does not lose more than
// --slack points on the "check" half. Synthetic: the wide cases split in two by a hash (cold and warm
// scored per half), the challenge set counts as check. Export: two time windows; tune = the saves just
// before --since (learned from the ones before them, the same number of saves as the check window),
// check = the saves from --since on (default: the newest fifth), learned from everything before.
//
// Utility per save (points out of 100): right +1, wrong -wrongCost, in Review with the right collection as
// first tile +0.2, in the top three +0.1. Columns: U (utility), R/W/Rv (right/wrong/review %), 1st/top3
// (% of saves waiting in Review whose first tile / three tiles hold the right collection).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { loadChallenge } from './lib/cases.mjs';
import { suiteCases, warmSuite, realSuite } from './sorter-lab.mjs';
import { setSorterLab } from '../../keepsake/src/shared/categorizer.js';
import { casesFrom } from './scorecard.mjs';

// The knobs and the values tried. The first value listed is not special; base is the shipped constant.
export const KNOBS = [
  ['confidenceK', [1.5, 2, 2.5, 3, 4, 5], 3],
  ['fieldWeights.caption', [0.6, 0.8, 1, 1.2, 1.5, 2], 1.2],
  ['fieldWeights.title', [2, 2.5, 3, 4, 5], 3],
  ['fieldWeights.creator', [1.5, 2, 3, 4, 5], 3],
  ['fieldWeights.description', [0.5, 0.75, 1, 1.5], 1], // a post's caption is also its description
  ['fieldWeights.alt', [1, 1.5, 2], 1.5],
  ['maxLearnedWeight', [3, 4, 6, 8, 12], 6],
  ['lesson.confirm', [0.25, 0.5, 0.75, 1], 0.5],
  ['lesson.strong', [2, 3, 4, 6], 3],
  ['lesson.light', [0.75, 1, 1.5], 1],
  ['captionTerms', [4, 8, 12, 16, 24], 12],
  ['titleTerms', [6, 8, 12, 16], 12],
  ['tagTerms', [4, 8, 12], 8],
  ['captionChars', [300, 600, 1000], 600],
  ['kwWeight.strong', [2, 3, 4, 5], 3],
  ['kwWeight.regular', [0.5, 1, 1.5, 2], 1],
  ['kwWeight.name', [2, 3, 4], 3],
  ['rivalIdentified', [0.35, 0.5, 0.65, 0.8], 0.5],
  ['rivalUnidentified', [0.1, 0.15, 0.25, 0.35], 0.15],
  ['minScore', [2, 3, 4], 3],
  ['recentWeight', [0, 1, 2, 3, 4], 2],
  ['recentHalfLifeDays', [7, 14, 30, 60], 30],
].map(([path, values, base]) => ({ path, values, base }));
const BASE = Object.fromEntries(KNOBS.map((k) => [k.path, k.base]));

// Settings worth scoring first on a real export, best guess first: the lab's weights-* variants
// (tools/qa/sorter-variants.mjs), then neighbours of the first one, including the knobs the synthetic data
// can't move (accounts repeat, long captions, recency). The budget cuts the tail.
export const SHORTLIST = [
  ['weights-s15', { 'lesson.strong': 1.5 }],
  ['weights-s15t25', { 'lesson.strong': 1.5, 'fieldWeights.title': 2.5 }],
  ['weights-k4s15', { 'lesson.strong': 1.5, confidenceK: 4 }],
  ['s15 strong=1', { 'lesson.strong': 1 }],
  ['s15 strong=2', { 'lesson.strong': 2 }],
  ['s15 creator=4.5', { 'lesson.strong': 1.5, 'fieldWeights.creator': 4.5 }],
  ['s15 captionTerms=6', { 'lesson.strong': 1.5, captionTerms: 6 }],
  ['s15 recentWeight=1', { 'lesson.strong': 1.5, recentWeight: 1 }],
  ['s15 maxLearned=4', { 'lesson.strong': 1.5, maxLearnedWeight: 4 }],
  ['s15 K=3.5', { 'lesson.strong': 1.5, confidenceK: 3.5 }],
  ['weights-t25r2', { 'fieldWeights.title': 2.5, 'kwWeight.regular': 2 }],
  ['s15 confirm=0.75', { 'lesson.strong': 1.5, 'lesson.confirm': 0.75 }],
];

// { 'fieldWeights.caption': 1, confidenceK: 2 } -> the LAB object.
export function labOf(knobs) {
  const lab = {};
  for (const [path, v] of Object.entries(knobs)) {
    if (BASE[path] === v) continue;
    const [a, b] = path.split('.');
    if (b) (lab[a] ||= {})[b] = v;
    else lab[a] = v;
  }
  return lab;
}
const diff = (knobs) => Object.entries(knobs).filter(([p, v]) => BASE[p] !== v).map(([p, v]) => `${p}=${v}`).join(' ') || 'base';

const tally = () => ({ n: 0, right: 0, wrong: 0, review: 0, waiting: 0, first: 0, top3: 0, ms: 0 });
const sum = (...ts) => ts.reduce((a, t) => { for (const k of Object.keys(a)) a[k] += t[k] || 0; return a; }, tally());
export const utility = (t, wrongCost = 2) => (t.n ? ((t.right - wrongCost * t.wrong + 0.2 * t.first + 0.1 * t.top3) / t.n) * 100 : 0);

// --- the two halves ----------------------------------------------------------------------------------

const halfOf = (id) => parseInt(createHash('sha256').update(`search:${id}`).digest('hex').slice(0, 8), 16) % 2;
function syntheticHalves() {
  const challenge = loadChallenge('firstpass-challenge.json');
  const wide = loadChallenge('firstpass-wide.json');
  const A = wide.filter((c) => halfOf(c.id) === 0);
  const B = wide.filter((c) => halfOf(c.id) === 1);
  // Each half's Instagram cases also as a small library, run through the scorecard (learn from the older
  // half, then share the rest one by one, learning from each move): the only synthetic test of the
  // lesson sizes and recency, which only corrections exercise.
  const libA = libraryOfCases(A); const libB = libraryOfCases(B);
  return {
    describe: `synthetic: tune = ${A.length} wide cases (cold + warm + ${libA.scored} as a library), check = ${B.length} other wide cases (cold + warm + ${libB.scored} as a library) + ${challenge.length} challenge`,
    async tune() { return sum(await suiteCases(A), await warmSuite(wide, false, (c) => halfOf(c.id) === 0), await realSuite(libA.data, libA.since)); },
    async check() { return sum(await suiteCases(B), await warmSuite(wide, false, (c) => halfOf(c.id) === 1), await realSuite(libB.data, libB.since), await suiteCases(challenge)); },
  };
}

// Synthetic cases as a library export, one save a day in a fixed (hashed) order; the newer half is scored.
function libraryOfCases(cases) {
  const ig = cases.filter((c) => /instagram\.com\//.test(c.evidence.url) && c.evidence.caption && c.expected.accept[0]);
  const lib = ig[0]?.library || { collections: [] };
  const order = [...ig].sort((a, b) => halfOf(`order:${a.id}`) - halfOf(`order:${b.id}`) || createHash('sha256').update(a.id).digest('hex').localeCompare(createHash('sha256').update(b.id).digest('hex')));
  const day = (n) => new Date(Date.UTC(2026, 0, 1) + n * 864e5).toISOString();
  const items = order.map((c, n) => {
    const a = c.expected.accept[0];
    const collectionId = a.collection ? lib.collections.find((x) => x.name === a.collection)?.id || null : null;
    return { id: `s-${n}`, url: c.evidence.url, createdAt: day(n), type: 'instagram', ...(a.kind ? { kind: a.kind } : {}), collectionId, categorizationSource: 'manual', instagram: { caption: c.evidence.caption, creator: c.evidence.creator || '', hashtags: c.evidence.hashtags || [] } };
  });
  const half = Math.floor(items.length / 2);
  return { data: { collections: lib.collections, items }, since: day(half).slice(0, 10), scored: items.length - half };
}

// The export cut at a day: only what had been saved before it.
function before(data, day) {
  const items = Array.isArray(data.items) ? data.items : Object.values(data.items || {});
  return { ...data, items: items.filter((i) => String(i.createdAt || '').slice(0, 10) < day) };
}
function exportHalves(data, since) {
  const { cases } = casesFrom(data);
  const days = cases.map((c) => c.at.slice(0, 10));
  const from = since || days[Math.floor(days.length * 0.8)] || '';
  const nCheck = days.filter((d) => d >= from).length;
  const firstCheck = days.findIndex((d) => d >= from);
  // The tune window: as many saves just before `from`, still learning from at least 40% of those before it.
  const start = Math.max(Math.floor(firstCheck * 0.4), firstCheck - nCheck);
  const tuneFrom = days[start] || from;
  const early = before(data, from);
  const nTune = days.filter((d) => d >= tuneFrom && d < from).length;
  return {
    describe: `export: tune = ${nTune} saves before ${from} (learned from ${days.length - nCheck - nTune}), check = ${nCheck} saves from ${from} (learned from ${days.length - nCheck})`,
    tuneWindow: tuneFrom < from,
    async tune() { return tuneFrom < from ? realSuite(early, tuneFrom) : tally(); },
    async check() { return realSuite(data, from); },
  };
}

async function evaluate(halves, knobs) {
  setSorterLab(labOf(knobs));
  try {
    const t0 = performance.now();
    const tune = await halves.tune();
    const check = await halves.check();
    return { knobs: { ...knobs }, tune, check, sec: (performance.now() - t0) / 1000 };
  } finally {
    setSorterLab({});
  }
}

const f1 = (x) => x.toFixed(1).padStart(5);
const pc = (k, n) => (n ? f1((k / n) * 100) : '    —');
const cols = (t, wc) => `${f1(utility(t, wc))} ${pc(t.right, t.n)} ${pc(t.wrong, t.n)} ${pc(t.review, t.n)} ${pc(t.first, t.waiting)} ${pc(t.top3, t.waiting)}`;
const header = () => `  ${'setting'.padEnd(60)} |     U     R     W    Rv   1st  top3 (tune) |     U     R     W    Rv   1st  top3 (check)`;
const line = (name, r, wc) => `  ${name.slice(0, 60).padEnd(60)} | ${cols(r.tune, wc)}        | ${cols(r.check, wc)}`;

export async function search({ data = null, since = '', mode, grid = '', budgetMin, rounds = 2, wrongCost = 2, minGain, slack, log = console.log } = {}) {
  const halves = data ? exportHalves(data, since) : syntheticHalves();
  mode ||= data ? 'shortlist' : 'descent';
  budgetMin ??= data ? 5 : 30;
  // One case on the synthetic halves is ~0.5 points; on a few hundred real saves, ~0.3.
  minGain ??= data ? 0.5 : 0.6;
  slack ??= data ? 0.5 : 0.6;
  const deadline = Date.now() + budgetMin * 60e3;
  log(halves.describe);
  log(`mode ${mode}, budget ${budgetMin} min, wrong costs ${wrongCost}, take a change at +${minGain} tune and > -${slack} check`);
  log(header());
  const results = [];
  let per = 0;
  const run = async (name, knobs) => {
    if (per && Date.now() + per * 1000 > deadline) return null;
    const r = await evaluate(halves, knobs);
    per = Math.max(per, r.sec);
    results.push({ name, ...r });
    log(line(name, r, wrongCost));
    return r;
  };
  const base = await run('base', { ...BASE });
  const U = (r, h) => utility(r[h], wrongCost);

  if (mode === 'grid') {
    // Every combination of the values given: --grid "confidenceK=3,4 lesson.strong=2,3".
    const axes = String(grid || '').split(/\s+/).filter(Boolean).map((a) => { const [p, vs] = a.split('='); return [p, vs.split(',').map(Number)]; });
    for (const [p] of axes) if (!(p in BASE)) throw new Error(`no knob ${p}`);
    let combos = [{}];
    for (const [p, vs] of axes) combos = combos.flatMap((c) => vs.map((v) => ({ ...c, [p]: v })));
    for (const c of combos) if (!(await run(diff({ ...BASE, ...c }), { ...BASE, ...c }))) break;
  } else if (mode === 'sweep') {
    // Every value of every knob, one at a time from base: which knobs matter at all.
    for (const knob of KNOBS) for (const v of knob.values) if (v !== knob.base && !(await run(`${knob.path}=${v}`, { ...BASE, [knob.path]: v }))) break;
  } else if (mode === 'shortlist') {
    for (const [name, k] of SHORTLIST) if (!(await run(`${name} (${diff({ ...BASE, ...k })})`, { ...BASE, ...k }))) break;
  } else {
    let cur = base;
    for (let round = 0; round < rounds; round++) {
      let changed = false;
      for (const knob of KNOBS) {
        let bestHere = null;
        for (const v of knob.values) {
          if (cur.knobs[knob.path] === v) continue;
          const r = await run(`${knob.path}=${v}`, { ...cur.knobs, [knob.path]: v });
          if (!r) break;
          const gain = U(r, 'tune') - U(cur, 'tune');
          const keep = U(r, 'check') - U(cur, 'check');
          if (gain >= minGain && keep > -slack && (!bestHere || U(r, 'tune') > U(bestHere, 'tune'))) bestHere = r;
        }
        if (bestHere) {
          cur = bestHere;
          changed = true;
          log(`  -> take ${knob.path}=${cur.knobs[knob.path]}   now: ${diff(cur.knobs)}`);
        }
        if (Date.now() > deadline) break;
      }
      if (!changed || Date.now() > deadline) break;
    }
    log(`descent ends at: ${diff(cur.knobs)}`);
    log(line('final', cur, wrongCost));
    log(line('base', base, wrongCost));
  }
  if (Date.now() > deadline) log(`(stopped at the ${budgetMin}-minute budget)`);
  if (mode !== 'descent') {
    // The setting that does best on its worse half: helps on both, or it isn't a pick.
    const d = (r) => [U(r, 'tune') - U(base, 'tune'), U(r, 'check') - U(base, 'check')];
    const rank = (r) => { const [t, c] = d(r); return Math.min(t, c) * 100 + t + c; };
    const best = results.filter((r) => r.name !== 'base' && Math.min(...d(r)) >= 0 && d(r)[0] + d(r)[1] > 0).sort((a, b) => rank(b) - rank(a))[0];
    log(best ? `pick: ${diff(best.knobs)}  (U ${d(best).map((x) => `${x >= 0 ? '+' : ''}${x.toFixed(1)}`).join(' tune, ')} check; no worse on either half)` : 'pick: base (nothing helped without hurting a half)');
  }
  return results.map((r) => ({ name: r.name, setting: diff(r.knobs), tune: { U: utility(r.tune, wrongCost), ...r.tune }, check: { U: utility(r.check, wrongCost), ...r.check } }));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, list) => {
    if (a.startsWith('--')) acc.push([a.slice(2), list[i + 1] && !list[i + 1].startsWith('--') ? list[i + 1] : true]);
    return acc;
  }, []));
  const num = (k) => (args[k] !== undefined && args[k] !== true ? Number(args[k]) : undefined);
  const data = args.export ? JSON.parse(readFileSync(args.export, 'utf8')) : null;
  const results = await search({
    data, since: args.since && args.since !== true ? args.since : '', mode: args.mode && args.mode !== true ? args.mode : undefined,
    grid: args.grid && args.grid !== true ? args.grid : '', budgetMin: num('budget-min'), rounds: num('rounds'), wrongCost: num('wrong-cost') ?? 2, minGain: num('min-gain'), slack: num('slack'),
    log: args.json ? () => {} : console.log,
  });
  if (args.json) console.log(JSON.stringify(results));
}
