#!/usr/bin/env node
// A SYNTHETIC library export for the sorter lab's creator ideas (tools/qa/sorter-lab.mjs --export). Nothing
// here is anyone's real library: accounts, captions and dates are made up by a seeded generator, so the file
// is the same on every run.
//
//   node tools/qa/creator-stress.mjs [--out <file>] [--seed N] [--drift 0..1]   (default /tmp/creator-stress.json)
//   node tools/qa/creator-stress.mjs --by-type --variants base,creator-all [--seed N] [--drift 0.15]
//   node tools/qa/sorter-lab.mjs --variants base,... --suites real --export /tmp/creator-stress.json --since 2026-11-01
//
// Why it exists: the fixture suites have almost no account that posts twice, so they can't show whether
// "who posted it" is used well. This library has
//   loyal accounts     post only into one collection, with deliberately noisy captions (filler, words
//                      that lure to another collection, emoji only)
//   split accounts     post into two collections, about 65/35, captions mostly on topic
//   aggregators        repost into every collection; the caption, not the account, says where
//   one-off accounts   post once (the caption decides)
//   reposts            a repost account's post crediting a loyal account ("🎥 @thatchef"); belongs with it
// Saves from 2026-11-01 on are the scored part; the older ones are what the sorter learned from.

import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { casesFrom } from './scorecard.mjs';
import { sharedProduct, libraryFor } from './lib/firstpass.mjs';
import { saveCapture } from '../../keepsake/src/shared/capture.js';
import { kindOf, hasOwnView } from '../../keepsake/src/shared/kinds.js';
import { learnFromSaves, emptyPrefs, setSorterLab } from '../../keepsake/src/shared/categorizer.js';
import { VARIANTS } from './sorter-variants.mjs';

const TOPIC = {
  AI: ['This prompt makes ChatGPT write like a senior editor', 'Claude just shipped a new model and the benchmarks are wild', 'Five AI tools that replaced my whole research workflow', 'How I fine tuned a small language model on my notes', 'Stop using AI like Google search, give it a role and an example'],
  Coding: ['Three VS Code extensions every developer needs', 'Why your React component re-renders and how to fix it', 'Git rebase explained in sixty seconds', 'I rewrote our API in Rust and here is what happened', 'The Python one-liner that saved me an hour of debugging'],
  'Nice products': ['This desk lamp is the best thing I bought this year', 'Found the perfect leather wallet, minimal and slim', 'Unboxing the new mechanical keyboard, the switches feel amazing', 'This water bottle keeps ice for two days', 'The backpack that fits my whole life'],
  Home: ['Small living room makeover on a budget', 'How we styled our entryway with thrifted furniture', 'Bedroom refresh: new rug, linen bedding and warm lighting', 'Shelf styling tips for a cozy apartment', 'Our kitchen renovation before and after'],
  Style: ['Five ways to wear a white shirt this fall', 'Capsule wardrobe essentials for men', 'Outfit of the day: wide leg trousers and loafers', 'How to layer a trench coat', 'Thrift haul: vintage denim jacket and wool sweaters'],
  Funny: ['When the group chat goes silent after you send a meme', 'Me pretending to understand the plot twist', 'My dog judging my life choices again', 'Nobody: Me at 3am reorganizing the fridge', 'That one coworker who replies all to every email'],
  Music: ['Learning this guitar riff took me a week', 'Piano cover of my favourite song', 'Five albums that changed how I hear music', 'How to mix vocals in your home studio', 'Drum groove you can learn today'],
  'Business ideas': ['Side hustle idea: sell digital templates online', 'How I grew my small business to six figures', 'Startup idea nobody is building yet', 'Pricing your services as a freelancer', 'This small shop makes money with zero ads'],
  Money: ['How to build an emergency fund in six months', 'Index funds explained for beginners', 'My budget spreadsheet for paying off debt', 'Three savings accounts with the best interest rates', 'Retirement investing mistakes to avoid'],
  Gardening: ['How to grow tomatoes on a balcony', 'Repotting my monstera, root care tips', 'Compost at home in three easy steps', 'Seed starting guide for spring vegetables', 'Pruning roses the right way'],
  Parenting: ['Toddler bedtime tips that actually work', 'Montessori activities for a two year old', 'How we handle tantrums with gentle parenting', 'Baby sleep schedule for the first year', 'School lunch ideas my kids actually eat'],
  Art: ['Watercolor painting tutorial for beginners', 'My sketchbook tour, ink and gouache', 'How I paint skies in oil', 'Drawing hands is easier with this trick', 'Time lapse of my latest acrylic painting'],
};
const NOISE = ['Wait for the end', 'Part 2 of this series', 'Which one would you pick? 1 or 2', 'Huge announcement tomorrow', 'Swipe for the full breakdown', 'I can not believe this worked', 'Saving this for later', 'Tell me I am not the only one', 'Day 14 of posting every day', 'Honestly did not expect this', 'You asked, so here it is', 'Do you agree?'];
const EMOJI = ['🔥🔥🔥', '😍', '🙌✨', '👀', '💯'];
// A word that pulls toward another collection, in an account's otherwise filler caption.
const LURE = {
  AI: 'my budget', Coding: 'a funny meme', 'Nice products': 'my garden', Home: 'the guitar', Style: 'my money', Funny: 'rent and the budget',
  Music: 'my outfit', 'Business ideas': 'the kids', Money: 'a painting', Gardening: 'the AI', Parenting: 'my desk lamp', Art: 'the startup',
};
const COLS = Object.keys(TOPIC);
const SYL = ['ka', 'vo', 'lu', 'ne', 'mi', 'ra', 'so', 'tem', 'bri', 'dax', 'ol', 'yun', 'pe', 'zo'];
const slug = (s) => s.toLowerCase().replace(/[^a-z]+/g, '');

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

export function stressExport(seed = 7, { drift = 0 } = {}) {
  const r = rng(seed);
  const pick = (l) => l[Math.floor(r() * l.length)];
  const items = [];
  let n = 0;
  const day0 = Date.parse('2026-08-01T00:00:00Z');
  const add = (creator, col, caption, type) => {
    n++;
    const at = new Date(day0 + Math.floor(r() * 120) * 864e5 + n * 1000).toISOString();
    items.push({ id: `cs-${type}-${n}`, url: `https://www.instagram.com/reel/CS${String(n).padStart(7, '0')}/`, createdAt: at, kind: 'link', collectionId: `c-${slug(col)}`, instagram: { caption, creator, hashtags: [] } });
  };
  const noisy = (col) => {
    const x = r();
    if (x < 0.45) return pick(TOPIC[col]);
    if (x < 0.75) return pick(NOISE);
    if (x < 0.85) return `${pick(NOISE)}, ${LURE[col]}`;
    return pick(EMOJI);
  };
  const loyal = [];
  COLS.forEach((col, i) => {
    for (const k of [0, 1]) {
      // Handles say nothing about the topic ("kavo.lune"), so only where you filed them can.
      const who = `${pick(SYL)}${pick(SYL)}${k ? '.' : '_'}${pick(SYL)}${i}`;
      loyal.push([who, col]);
      const posts = 4 + Math.floor(r() * 6);
      for (let p = 0; p < posts; p++) {
        // drift: now and then a loyal account posts something for another collection, and says so.
        if (r() < drift) { const other = pick(COLS.filter((c) => c !== col)); add(who, other, pick(TOPIC[other]), 'drift'); }
        else add(who, col, noisy(col), 'loyal');
      }
    }
  });
  for (let a = 0; a < 6; a++) {
    const [c1, c2] = [COLS[a * 2], COLS[a * 2 + 1]];
    const who = `split.account${a}`;
    for (let p = 0; p < 8; p++) {
      const col = r() < 0.65 ? c1 : c2;
      add(who, col, r() < 0.7 ? pick(TOPIC[col]) : pick(NOISE), 'split');
    }
  }
  for (const who of ['dailyfeed', 'viralhub', 'bestof.reels']) {
    for (let p = 0; p < 14; p++) {
      const col = pick(COLS);
      add(who, col, r() < 0.85 ? pick(TOPIC[col]) : pick(NOISE), 'aggregator');
    }
  }
  for (let o = 0; o < 40; o++) {
    const col = pick(COLS);
    add(`oneoff_${o}`, col, r() < 0.8 ? pick(TOPIC[col]) : pick(NOISE), 'oneoff');
  }
  for (let m = 0; m < 24; m++) {
    const [who, col] = pick(loyal);
    add(`repost.page${m % 4}`, col, `${r() < 0.5 ? pick(NOISE) : pick(EMOJI)} 🎥 @${who}`, 'repost');
  }
  return {
    format: 'synthetic-creator-stress',
    collections: COLS.map((c) => ({ id: `c-${slug(c)}`, name: c, keywords: [], aliases: [] })),
    items: items.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  };
}

// The scorecard's loop (tools/qa/scorecard.mjs), tallied by the kind of account each save came from.
export async function byType(data, since) {
  const { cases, library } = casesFrom(data);
  const idOf = new Map(library.collections.map((c) => [c.name, c.id]));
  const past = cases.filter((c) => c.at.slice(0, 10) < since);
  const prefs = learnFromSaves(past.map((c) => ({ ...sharedProduct(c.evidence, 'page'), host: 'www.instagram.com', collectionId: idOf.get(c.want.collection), kind: 'link' })), emptyPrefs());
  const { store } = await libraryFor({ collections: library.collections, prefs });
  const out = {};
  let ms = 0; let n = 0;
  for (const c of cases.filter((x) => x.at.slice(0, 10) >= since)) {
    const t0 = performance.now();
    const r = await saveCapture(store, sharedProduct(c.evidence, 'page'), { source: 'share-sheet', instant: true });
    ms += performance.now() - t0; n++;
    const item = r.item;
    const inView = hasOwnView(kindOf(item));
    const inReview = !inView && (item.needsReview || !item.collectionId);
    const wantId = idOf.get(c.want.collection);
    const landed = !inView && !inReview && item.collectionId === wantId ? 'right' : inReview ? 'review' : 'wrong';
    const type = c.id.split('-')[1];
    const t = (out[type] ||= { n: 0, right: 0, wrong: 0, review: 0, first: 0 });
    t.n++; t[landed]++;
    if (inReview && [r.classification?.suggested, ...(r.classification?.alternatives || [])].filter(Boolean).map((a) => a.collectionId).filter(Boolean)[0] === wantId) t.first++;
    if (landed === 'right') { await store.confirmFiling(item.id); continue; }
    if (inView) await store.updateItem(item.id, { kind: 'link' });
    await store.moveItems([item.id], wantId, { learn: inReview || inView ? 'strong' : 'light' });
  }
  return { out, ms: ms / Math.max(1, n) };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href && process.argv.includes('--by-type')) {
  const v = process.argv.indexOf('--variants');
  const s = process.argv.indexOf('--since');
  const sd = process.argv.indexOf('--seed');
  const dr = process.argv.indexOf('--drift');
  const data = stressExport(sd > 0 ? Number(process.argv[sd + 1]) : 7, { drift: dr > 0 ? Number(process.argv[dr + 1]) : 0 });
  for (const name of (v > 0 ? process.argv[v + 1] : 'base').split(',')) {
    setSorterLab(VARIANTS[name]);
    const { out, ms } = await byType(data, s > 0 ? process.argv[s + 1] : '2026-10-15');
    setSorterLab({});
    const cells = Object.entries(out).sort().map(([k, t]) => `${k} ${t.n}: ${t.right}/${t.wrong}/${t.review} (1st ${t.first})`);
    console.log(`${name.padEnd(24)} ${cells.join(' | ')} | ${ms.toFixed(1)} ms`);
  }
} else if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const i = process.argv.indexOf('--out');
  const out = i > 0 ? process.argv[i + 1] : '/tmp/creator-stress.json';
  const sd = process.argv.indexOf('--seed');
  const dr = process.argv.indexOf('--drift');
  const data = stressExport(sd > 0 ? Number(process.argv[sd + 1]) : 7, { drift: dr > 0 ? Number(process.argv[dr + 1]) : 0 });
  writeFileSync(out, JSON.stringify(data, null, 1));
  console.log(`${data.items.length} synthetic saves, ${data.collections.length} collections → ${out}`);
}
