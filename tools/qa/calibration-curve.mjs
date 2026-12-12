#!/usr/bin/env node
// When to file and when to leave in Review: the right / wrong trade-off of one sorter variant as the bar
// for filing moves. Runs the lab's suites the way sorter-lab.mjs does (and the real suite the way
// scorecard.mjs does), records each save's confidence and whether the sorter's pick was right, then
// says what would have happened at each bar. No AI, no network; nothing from your library is printed.
//
//   node tools/qa/calibration-curve.mjs [--variant base] [--suites challenge,wide,warm,real]
//        [--export <library export .json>] [--since YYYY-MM-DD] [--dump <file.jsonl>]
//
// A save counts as filed at bar t when its confidence is at least t; below, it waits in Review (right
// only where a case accepts Review). Saves that land in a Lifestyle view don't depend on the bar.
// The app files at 0.75 (AUTO_FILE_CONFIDENCE) on the Share sheet. The real suite learns from each save
// as scorecard.mjs does, so only its 0.75 row is exactly what the scorecard says; the other rows are
// what the same saves would have done.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { loadChallenge } from './lib/cases.mjs';
import { sharedProduct, libraryFor, outcomeOf } from './lib/firstpass.mjs';
import { saveCapture } from '../../keepsake/src/shared/capture.js';
import { setSorterLab, learnFromSaves, emptyPrefs } from '../../keepsake/src/shared/categorizer.js';
import { kindOf, hasOwnView } from '../../keepsake/src/shared/kinds.js';
import { casesFrom, defaultSince } from './scorecard.mjs';
import { VARIANTS } from './sorter-variants.mjs';

export const BARS = [0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95];

let last = null;
const traced = (variant) => ({ ...variant, trace: (f) => { last = f; } });

async function coldCase(c, suite, out) {
  const { store } = await libraryFor({ collections: c.library.collections, prefs: c.library.prefs, items: c.library.items || [] });
  last = null;
  const r = await saveCapture(store, sharedProduct(c.evidence, 'page'), { source: 'share-sheet', instant: true });
  if (!r.ok || !r.item) return;
  const o = await outcomeOf(store, r.item.id);
  const want = c.expected.accept.filter((a) => a.collection).map((a) => a.collection);
  const viewOk = c.expected.accept.some((a) => a.kind && a.kind !== 'link' && a.kind === o.kind);
  out.push(record(suite, c.id, last, hasOwnView(o.kind), viewOk, want, !!c.expected.reviewOk));
}

function record(suite, id, f, view, viewRight, want, reviewOk) {
  const t = f || {};
  const pick = t.top || null;
  return { suite, id, view, viewRight, reviewOk, want, conf: t.confidence ?? 0, pick, pickRight: !!pick && want.includes(pick), f: t };
}

const foldOf = (id) => parseInt(createHash('sha256').update(`lab:${id}`).digest('hex').slice(0, 8), 16) % 5;

export async function collect({ variant = {}, suites = ['challenge', 'wide', 'warm'], exportData = null, since = '' } = {}) {
  const out = [];
  setSorterLab(traced(variant));
  try {
    const challenge = loadChallenge('firstpass-challenge.json');
    const wide = loadChallenge('firstpass-wide.json');
    if (suites.includes('challenge')) for (const c of challenge) await coldCase(c, 'challenge', out);
    if (suites.includes('wide')) for (const c of wide) await coldCase(c, 'wide', out);
    if (suites.includes('warm')) {
      for (let f = 0; f < 5; f++) {
        const teach = wide.filter((c) => foldOf(c.id) !== f && c.expected.accept.length);
        const lib = teach[0].library;
        const saves = teach.map((c) => {
          const a = c.expected.accept[0];
          const collectionId = a.collection ? lib.collections.find((x) => x.name === a.collection)?.id : null;
          return { ...sharedProduct(c.evidence, 'page'), host: new URL(c.evidence.url).hostname, collectionId, kind: a.kind || 'link' };
        }).filter((s) => s.collectionId || s.kind !== 'link');
        const prefs = learnFromSaves(saves, emptyPrefs());
        for (const c of wide.filter((x) => foldOf(x.id) === f)) await coldCase({ ...c, library: { ...c.library, prefs } }, 'warm', out);
      }
    }
    if (suites.includes('real') && exportData) await realCases(exportData, since, out);
  } finally {
    setSorterLab({});
  }
  return out;
}

// scorecard.mjs's loop, recording each save.
async function realCases(data, since, out) {
  const { cases, library } = casesFrom(data);
  const from = since || defaultSince(cases);
  const past = cases.filter((c) => c.at.slice(0, 10) < from);
  const fresh = cases.filter((c) => c.at.slice(0, 10) >= from);
  const idOf = new Map(library.collections.map((c) => [c.name, c.id]));
  const lessons = past.map((c) => ({ ...sharedProduct(c.evidence, 'page'), host: 'www.instagram.com', collectionId: c.want.collection ? idOf.get(c.want.collection) : null, kind: c.want.view || 'link' }));
  const { store } = await libraryFor({ collections: library.collections, prefs: learnFromSaves(lessons, emptyPrefs()) });
  for (const c of fresh) {
    last = null;
    const r = await saveCapture(store, sharedProduct(c.evidence, 'page'), { source: 'share-sheet', instant: true });
    if (!r.ok || !r.item) continue;
    const item = r.item;
    const kind = kindOf(item);
    const inView = hasOwnView(kind);
    const inReview = !inView && (item.needsReview || !item.collectionId);
    const wantId = c.want.collection ? idOf.get(c.want.collection) : null;
    const right = c.want.view ? inView && kind === c.want.view : !inView && !inReview && item.collectionId === wantId;
    out.push(record('real', c.id, last, inView, inView && kind === c.want.view, c.want.collection ? [c.want.collection] : [], false));
    if (right) { if (wantId) await store.confirmFiling(item.id); continue; }
    if (c.want.view) await store.updateItem(item.id, { kind: c.want.view, collectionId: null, needsReview: false });
    else {
      if (inView) await store.updateItem(item.id, { kind: 'link' });
      await store.moveItems([item.id], wantId, { learn: inReview || inView ? 'strong' : 'light' });
    }
  }
}

// What each save does at bar t, by a confidence function (default: the recorded one).
export function outcomeAt(r, t, conf = (x) => x.conf) {
  if (r.view) return r.viewRight ? 'right' : 'wrong';
  if (conf(r) >= t && r.pick && !r.f.isInbox_hard) return r.pickRight ? 'right' : 'wrong';
  return r.reviewOk ? 'right' : 'review';
}

export function curve(records, conf, bars = BARS) {
  const suites = [...new Set(records.map((r) => r.suite))];
  const res = {};
  for (const s of suites) {
    const rs = records.filter((r) => r.suite === s);
    res[s] = bars.map((t) => {
      const n = { right: 0, wrong: 0, review: 0 };
      for (const r of rs) n[outcomeAt(r, t, conf)]++;
      return { t, n: rs.length, ...n };
    });
  }
  return res;
}

export function curveTable(res) {
  const lines = [];
  const pc = (k, n) => `${((k / n) * 100).toFixed(1)}`.padStart(5);
  for (const [s, rows] of Object.entries(res)) {
    lines.push(`${s} (${rows[0].n} saves)   bar: right / wrong / review`);
    lines.push(`  ${rows.map((r) => `${r.t.toFixed(2)}: ${pc(r.right, r.n)}/${pc(r.wrong, r.n)}`).join('  ')}`);
  }
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, list) => {
    if (a.startsWith('--')) acc.push([a.slice(2), list[i + 1] && !list[i + 1].startsWith('--') ? list[i + 1] : true]);
    return acc;
  }, []));
  const name = args.variant && args.variant !== true ? args.variant : 'base';
  if (!VARIANTS[name]) throw new Error(`no variant ${name}`);
  const suites = args.suites && args.suites !== true ? args.suites.split(',') : ['challenge', 'wide', 'warm', ...(args.export ? ['real'] : [])];
  const exportData = args.export ? JSON.parse(readFileSync(args.export, 'utf8')) : null;
  const records = await collect({ variant: VARIANTS[name], suites, exportData, since: args.since && args.since !== true ? args.since : '' });
  if (args.dump) writeFileSync(args.dump, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log(`${name}\n${curveTable(curve(records))}`);
}
