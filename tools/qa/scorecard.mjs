#!/usr/bin/env node
// One scorecard for automatic placement: you save a post from Instagram, and it lands in the right
// collection or Lifestyle view without you. Run it before and after any change to the sorter.
//
//   node tools/qa/scorecard.mjs --export <library export .json>
//        [--since YYYY-MM-DD]     score saves made on or after this day (default: the newest fifth)
//        [--baseline <file>]      compare with a saved scorecard; exit 1 when it got worse
//        [--write <file>]         save this scorecard (scores only, nothing from your library)
//        [--json]
//
// How it scores. The export is cut in two by time. The older saves teach a fresh sorter where things go
// (categorizer.learnFromSaves, the lesson a library gives once). The newer saves are then shared one by
// one, oldest first, through the shipped capture as the Share sheet runs it (no AI, no network), and each
// is scored against where it sits in the export today: the Lifestyle view of its kind, or its collection.
// After each one the person does what they would: keeps it, moves it, or changes its kind, and the
// sorter learns from that before the next save arrives. Nothing here looks ahead: a save is never
// scored by a sorter that has seen it.
//
// The truth is where a save sits now. Saves you placed or checked yourself (moved, kind changed, kept
// on the share card) are the firm part of it and are also scored on their own ("checked by you");
// the rest were placed by the app and never corrected.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sharedProduct, libraryFor } from './lib/firstpass.mjs';
import { saveCapture } from '../../keepsake/src/shared/capture.js';
import { kindOf, hasOwnView, LIFESTYLE } from '../../keepsake/src/shared/kinds.js';
import { learnFromSaves, emptyPrefs } from '../../keepsake/src/shared/categorizer.js';

const isInstagram = (url) => /^https?:\/\/(www\.)?instagram\.com\//i.test(String(url || ''));
const checkedByYou = (i) => i.categorizationSource === 'manual' || !!i.filingConfirmed || (i.userFields || []).some((f) => f === 'collectionId' || f === 'kind');

// Every Instagram save in the export that has a place today, oldest first.
export function casesFrom(data) {
  const cols = Array.isArray(data.collections) ? data.collections : Object.values(data.collections || {});
  const items = Array.isArray(data.items) ? data.items : Object.values(data.items || {});
  const colName = new Map(cols.map((c) => [c.id, c.name]));
  const cases = [];
  const skipped = { notInstagram: 0, noCaption: 0, inReview: 0 };
  for (const i of items) {
    if (i.deletedAt || i.categorizationSource === 'sample') continue;
    if (!isInstagram(i.url)) { skipped.notInstagram++; continue; }
    const ig = i.instagram || {};
    if (!ig.caption) { skipped.noCaption++; continue; }
    const kind = kindOf(i);
    const want = hasOwnView(kind) ? { view: kind } : i.collectionId && !i.needsReview && colName.has(i.collectionId) ? { collection: colName.get(i.collectionId) } : null;
    if (!want) { skipped.inReview++; continue; }
    cases.push({
      id: i.id, at: String(i.createdAt || ''), want, checked: checkedByYou(i),
      evidence: { url: i.url, caption: ig.caption, creator: ig.creator || '', hashtags: ig.hashtags || [], location: ig.location || '' },
    });
  }
  cases.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const library = { collections: cols.map((c) => ({ id: c.id, name: c.name, keywords: c.keywords || [], aliases: c.aliases || [], taxonomyKey: c.taxonomyKey || null })) };
  return { cases, library, skipped };
}

// The day the newest fifth of the saves starts.
export const defaultSince = (cases) => (cases.length ? cases[Math.floor(cases.length * 0.8)].at.slice(0, 10) : '');

// The iPhone Share sheet's three tiles (ios/KeepsakeKit Library.swift `picks`, ported): the sorter's
// ranking (its `alternatives`, ones that exist and that it found evidence for), with the collection you
// used last as the third tile, then your recent ones and the places you file to most.
export function iphonePicks(likely, destinations, counts, recent, limit = 3) {
  const out = [];
  const add = (id) => { if (destinations.includes(id) && !out.includes(id)) out.push(id); };
  const ranked = likely.filter((id) => destinations.includes(id));
  const lead = recent.length ? Math.max(1, limit - 1) : ranked.length;
  ranked.slice(0, lead).forEach(add);
  if (recent[0]) add(recent[0]);
  ranked.slice(lead).forEach(add);
  recent.slice(1).forEach(add);
  const used = destinations.filter((d) => (counts[d] || 0) > 0).sort((a, b) => (counts[b] - counts[a]) || a.localeCompare(b));
  for (const d of used) if (!out.includes(d)) out.push(d);
  const o = out.slice(0, limit);
  return o.length < 2 ? [] : o;
}

const tally = () => ({ saves: 0, right: 0, review: 0, wrong: 0 });
const add = (t, landed) => { t.saves++; t[landed]++; };
const rate = (n, d) => (d ? Math.round((n / d) * 1000) / 1000 : null);
const rates = (t) => ({ saves: t.saves, right: rate(t.right, t.saves), review: rate(t.review, t.saves), wrong: rate(t.wrong, t.saves) });

export async function score(data, { since = '' } = {}) {
  const { cases, library, skipped } = casesFrom(data);
  const from = since || defaultSince(cases);
  const past = cases.filter((c) => c.at.slice(0, 10) < from);
  const fresh = cases.filter((c) => c.at.slice(0, 10) >= from);
  const idOf = new Map(library.collections.map((c) => [c.name, c.id]));

  // What the library had taught the sorter by that day.
  // `checked`: you placed or checked it yourself. The app's lesson ignores it (a save you moved taught
  // the sorter when you moved it); the lab's learnCheckedWeight / learnAutoWeight read it.
  const lessons = past.map((c) => ({ ...sharedProduct(c.evidence, 'page'), host: 'www.instagram.com', collectionId: c.want.collection ? idOf.get(c.want.collection) : null, kind: c.want.view || 'link', checked: c.checked }));
  const prefs = learnFromSaves(lessons, emptyPrefs());
  const { store } = await libraryFor({ collections: library.collections, prefs });

  const all = tally(); const checked = tally(); const views = tally(); const filing = tally();
  const picks = { waiting: 0, first: 0, top3: 0, phoneFirst: 0, phoneTop3: 0 };
  // Where each save sits, in time order, for the iPhone's counts and recent collections.
  const placeOf = (c) => (c.want.collection ? idOf.get(c.want.collection) : `kind:${c.want.view}`);
  const timeline = past.map((c) => ({ at: c.at, place: placeOf(c) }));
  const destinations = [...library.collections.map((c) => c.id), ...LIFESTYLE().map((k) => `kind:${k.value}`)];
  const byPlace = new Map();
  for (const c of fresh) {
    const r = await saveCapture(store, sharedProduct(c.evidence, 'page'), { source: 'share-sheet', instant: true });
    if (!r.ok || !r.item) continue;
    const item = r.item;
    const kind = kindOf(item);
    const inView = hasOwnView(kind);
    const inReview = !inView && (item.needsReview || !item.collectionId);
    const wantId = c.want.collection ? idOf.get(c.want.collection) : null;
    const right = c.want.view ? inView && kind === c.want.view : !inView && !inReview && item.collectionId === wantId;
    const landed = right ? 'right' : inReview ? 'review' : 'wrong';
    add(all, landed);
    if (c.checked) add(checked, landed);
    add(c.want.view ? views : filing, landed);
    const place = c.want.view ? `${c.want.view} (view)` : c.want.collection;
    if (!byPlace.has(place)) byPlace.set(place, tally());
    add(byPlace.get(place), landed);
    if (wantId && inReview) {
      // The tiles the share card offers when the sorter is not sure.
      const cl = r.classification || {};
      const offered = [cl.suggested, ...(cl.alternatives || [])].filter(Boolean).map((a) => a.collectionId).filter((x, n, list) => x && list.indexOf(x) === n);
      picks.waiting++;
      if (offered[0] === wantId) picks.first++;
      if (offered.slice(0, 3).includes(wantId)) picks.top3++;
      const likely = (cl.alternatives || []).filter((a) => !a.isNew && !a.prior).map((a) => a.collectionId).filter(Boolean);
      const counts = {};
      for (const t of timeline) counts[t.place] = (counts[t.place] || 0) + 1;
      const recent = [];
      for (const t of [...timeline].sort((a, b) => b.at.localeCompare(a.at))) {
        if (!t.place.startsWith('kind:') && !recent.includes(t.place)) recent.push(t.place);
        if (recent.length >= 3) break;
      }
      const tiles = iphonePicks(likely, destinations, counts, recent);
      if (tiles[0] === wantId) picks.phoneFirst++;
      if (tiles.includes(wantId)) picks.phoneTop3++;
    }
    timeline.push({ at: c.at, place: placeOf(c) });
    // What the person does next, and what the sorter learns from it.
    if (right) { if (wantId) await store.confirmFiling(item.id); continue; }
    if (c.want.view) await store.updateItem(item.id, { kind: c.want.view, collectionId: null, needsReview: false });
    else {
      if (inView) await store.updateItem(item.id, { kind: 'link' });
      await store.moveItems([item.id], wantId, { learn: inReview || inView ? 'strong' : 'light' });
    }
  }
  return {
    format: 'scorecard-1',
    since: from,
    learnedFrom: past.length,
    placed: rates(all),
    checkedByYou: rates(checked),
    lifestyleViews: rates(views),
    collections: rates(filing),
    picks: { waiting: picks.waiting, firstRight: rate(picks.first, picks.waiting), inTopThree: rate(picks.top3, picks.waiting), iphoneFirstRight: rate(picks.phoneFirst, picks.waiting), iphoneInTopThree: rate(picks.phoneTop3, picks.waiting) },
    byPlace: Object.fromEntries([...byPlace].sort((a, b) => b[1].saves - a[1].saves).map(([k, t]) => [k, { saves: t.saves, right: t.right, review: t.review, wrong: t.wrong }])),
    skipped,
  };
}

// Worse means: fewer saves placed right, or more placed wrong, by more than a point (noise on a few
// hundred saves is about that). byPlace is detail and is never compared.
export function compare(now, base, slack = 0.01) {
  const lines = [];
  let worse = false;
  for (const key of ['placed', 'checkedByYou', 'lifestyleViews', 'collections']) {
    const a = now[key]; const b = base[key];
    if (!a || !b || a.right === null || b.right === null) continue;
    const dr = a.right - b.right; const dw = a.wrong - b.wrong;
    const bad = dr < -slack || dw > slack;
    worse ||= bad;
    lines.push(`  ${key.padEnd(15)} right ${signed(dr)}  wrong ${signed(dw)}${bad ? '   WORSE' : ''}`);
  }
  return { worse, lines };
}

const pct = (n) => (n === null || n === undefined ? '   —  ' : `${(n * 100).toFixed(1)}%`.padStart(6));
const signed = (n) => `${n >= 0 ? '+' : ''}${(n * 100).toFixed(1)} pts`;
const row = (name, t) => `  ${name.padEnd(34)} ${String(t.saves).padStart(4)} saves   right ${pct(t.right)}   Review ${pct(t.review)}   wrong ${pct(t.wrong)}`;

export function report(s) {
  const out = [
    `Scorecard: Instagram saves from ${s.since} on, after learning from the ${s.learnedFrom} before`,
    row('Placed where it belongs', s.placed),
    row('  of those, checked by you', s.checkedByYou),
    row('Lifestyle views (recipe, workout…)', s.lifestyleViews),
    row('Collections', s.collections),
    `  Waiting in Review for a collection   ${String(s.picks.waiting).padStart(4)} saves   first tile right ${pct(s.picks.firstRight)}   right one in three tiles ${pct(s.picks.inTopThree)}`,
    `    as the iPhone Share sheet draws them (with your last-used and most-used)   first ${pct(s.picks.iphoneFirstRight)}   in three ${pct(s.picks.iphoneInTopThree)}`,
    '  By place (right / Review / wrong):',
    ...Object.entries(s.byPlace).map(([k, t]) => `    ${k.padEnd(28)} ${String(t.saves).padStart(4)}   ${t.right} / ${t.review} / ${t.wrong}`),
    `  Left out: ${s.skipped.notInstagram} not from Instagram, ${s.skipped.noCaption} with no caption, ${s.skipped.inReview} still in Review`,
  ];
  return out.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, list) => {
    if (a.startsWith('--')) acc.push([a.slice(2), list[i + 1] && !list[i + 1].startsWith('--') ? list[i + 1] : true]);
    return acc;
  }, []));
  if (!args.export) { console.error('--export <library export .json> is needed'); process.exit(2); }
  const s = await score(JSON.parse(readFileSync(args.export, 'utf8')), { since: args.since === true ? '' : args.since || '' });
  console.log(args.json ? JSON.stringify(s) : report(s));
  if (args.write) {
    // Scores only: collection names are yours, so the by-place detail stays on the screen.
    const { byPlace, skipped, ...scores } = s;
    mkdirSync(dirname(args.write), { recursive: true });
    writeFileSync(args.write, `${JSON.stringify(scores, null, 2)}\n`);
  }
  if (args.baseline) {
    const base = JSON.parse(readFileSync(args.baseline, 'utf8'));
    if (base.since !== s.since) console.log(`  (baseline scored saves from ${base.since}; this run from ${s.since}: compare with care)`);
    const c = compare(s, base);
    console.log(`Against ${args.baseline}:\n${c.lines.join('\n')}`);
    if (c.worse) process.exit(1);
  }
}
