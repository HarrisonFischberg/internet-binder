#!/usr/bin/env node
// A made-up library export at real scale (lab, area nb), to see how learned-word formulas behave once a
// sorter has learned from ~1,100 saves, which the synthetic suites never reach: 15 collections of Zipf
// sizes, made-up words (so no built-in keyword fires) drawn from each topic, its neighbouring topic and a
// shared everyday vocabulary, creators who mostly post one topic, and saves filed off-topic now and then.
// HARD=1 makes captions vaguer and filing less consistent. Prints the --since day of the newest fifth.
// Says nothing about real captions: use it for direction, the scorecard on a real export decides.
//
//   [HARD=1] node tools/qa/lab-nb/simlib.mjs <out.json> [seed] [saves]
import { writeFileSync } from 'node:fs';
const seed = Number(process.argv[3] || 1);
let s = seed * 2654435761 >>> 0;
const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
const names = ['AI', 'Coding', 'Food', 'Health', 'Travel', 'Nice products', 'Home', 'Style', 'Funny', 'Music', 'Business ideas', 'Money', 'Gardening', 'Parenting', 'Art'];
const nb = { AI: 'Coding', Coding: 'AI', Food: 'Health', Health: 'Food', Travel: 'Funny', 'Nice products': 'Style', Style: 'Nice products', Home: 'Gardening', Gardening: 'Home', Funny: 'Parenting', Parenting: 'Funny', Music: 'Art', Art: 'Music', 'Business ideas': 'Money', Money: 'Business ideas' };
const syl = ['ka', 'lo', 'mi', 'ter', 'van', 'dor', 'pel', 'qui', 'zan', 'bro', 'fen', 'gul', 'har', 'jin', 'kor', 'lum', 'nax', 'ov', 'pra', 'rud', 'sil', 'tov', 'ub', 'vex', 'wim', 'yor', 'zet'];
const seen = new Set();
const word = () => { for (;;) { const n = 2 + Math.floor(rnd() * 2); let w = ''; for (let i = 0; i < n; i++) w += syl[Math.floor(rnd() * syl.length)]; w += 'o'; if (!seen.has(w)) { seen.add(w); return w; } } };
const zipf = (n, a = 1) => { const w = Array.from({ length: n }, (_, i) => 1 / (i + 1) ** a); const t = w.reduce((x, y) => x + y); let c = 0; return w.map((x) => (c += x / t)); };
const pick = (arr, cdf) => { const r = rnd(); let lo = 0; while (cdf[lo] < r) lo++; return arr[lo]; };
const N = Number(process.argv[4] || 1400);
const H = process.env.HARD ? { gen: 0.7, top: 0.18, nbr: 0.08, home: 0.65, nbf: 0.15, cnb: 0.3 } : { gen: 0.5, top: 0.38, nbr: 0.07, home: 0.82, nbf: 0.12, cnb: 0.15 };
const sizes = zipf(names.length, 0.8);
const topical = Object.fromEntries(names.map((n) => [n, Array.from({ length: 160 }, word)]));
const tcdf = zipf(160, 1.0);
const generic = Array.from({ length: 500 }, word);
const gcdf = zipf(500, 1.0);
const creators = Object.fromEntries(names.map((n) => [n, Array.from({ length: 40 }, () => `${word()}_${n.slice(0, 2).toLowerCase()}`)]));
const ccdf = zipf(40, 1.1);
const cols = names.map((n, i) => ({ id: `c${i}`, name: n, keywords: [] }));
const items = [];
const start = Date.parse('2025-06-01');
for (let i = 0; i < N; i++) {
  const home = pick(names, sizes);
  // The creator: mostly one who posts this topic; sometimes one from the neighbouring topic.
  const cFrom = rnd() < H.cnb ? nb[home] : home;
  const creator = pick(creators[cFrom], ccdf);
  const len = 12 + Math.floor(rnd() * 30);
  const toks = [];
  for (let k = 0; k < len; k++) {
    const r = rnd();
    if (r < H.gen) toks.push(pick(generic, gcdf));
    else if (r < H.gen + H.top) toks.push(pick(topical[home], tcdf));
    else if (r < H.gen + H.top + H.nbr) toks.push(pick(topical[nb[home]], tcdf));
    else toks.push(pick(topical[names[Math.floor(rnd() * names.length)]], tcdf));
  }
  const tags = Array.from({ length: 2 + Math.floor(rnd() * 4) }, () => (rnd() < 0.7 ? pick(topical[home], tcdf) : pick(generic, gcdf)));
  // Where the person filed it: usually its topic; sometimes the neighbour, sometimes anywhere.
  const r = rnd();
  const filed = r < H.home ? home : r < H.home + H.nbf ? nb[home] : names[Math.floor(rnd() * names.length)];
  items.push({
    id: `s${i}`, url: `https://www.instagram.com/p/SIM${seed}x${i}/`, createdAt: new Date(start + i * 6 * 3600e3).toISOString(), kind: 'link',
    collectionId: cols.find((c) => c.name === filed).id,
    instagram: { caption: `${toks.join(' ')} ${tags.map((t) => `#${t}`).join(' ')}`, creator, hashtags: tags },
  });
}
writeFileSync(process.argv[2], JSON.stringify({ collections: cols, items }));
const cut = items[Math.floor(N * 0.8)].createdAt.slice(0, 10);
console.log(cut);
