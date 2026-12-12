#!/usr/bin/env node
// The share sheet's AI read, scored on your own saves: how often Claude's pick is the right first tile,
// how long it takes, and what it costs, for each way of asking (effort, thinking on or off). Run it
// before changing filing.js SHEET_READ, and keep the setting that is fastest without picking worse.
//
//   node tools/qa/sheet-read.mjs --export <library export .json> --env <.env.qa.local>
//        [--since YYYY-MM-DD]       score saves made on or after this day (default: the newest fifth)
//        [--limit 40]               saves the AI reads (each is read once per setting)
//        [--settings now,low,low-off,medium-off]
//        [--max-usd 0.50] [--max-requests 200]
//        [--write <file>]           save the scores (no titles or collection names)
//        [--json]
//        [--device <apple-model binary>]   score Apple's model on this Mac instead of Claude: nothing
//                                   is sent and no key is read. Build the helper first:
//                                   swiftc -O tools/qa/apple-model.swift -o /tmp/apple-model
//
// Without --env nothing is sent: it shows how many saves would be read, the sorter's first tile on
// them, and the most the run could cost.
//
// How it scores. As tools/qa/scorecard.mjs: the older saves teach a fresh sorter, the newer ones are
// shared one by one through the shipped capture, and after each the person files it where it sits in
// the export today, so the sorter and the examples learn before the next save. A save that lands in
// Review (where the share sheet asks the AI) is read by Claude Haiku once for each setting, in turn,
// with the setting that goes first rotating from save to save so a slow minute on the network doesn't
// fall on one setting. Its answer is the tiles' order: right when the first tile is where the save sits.
// The examples each collection shows the AI are the ones the share sheet reads (Library.filedExamples:
// saves you filed first, newest first), from the saves before this one only.
//
// Your key comes only from the --env file (chmod 600); nothing here prints or writes it.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { casesFrom, defaultSince } from './scorecard.mjs';
import { sharedProduct, libraryFor } from './lib/firstpass.mjs';
import { loadQaEnv, redact } from './lib/env.mjs';
import { recordNetwork } from './lib/network.mjs';
import { saveCapture } from '../../keepsake/src/shared/capture.js';
import { kindOf, hasOwnView } from '../../keepsake/src/shared/kinds.js';
import { learnFromSaves, emptyPrefs } from '../../keepsake/src/shared/categorizer.js';
import { suggestHomes, SHEET_READ } from '../../keepsake/src/shared/filing.js';
import { setLocalModel } from '../../keepsake/src/ai/provider.js';

// The ways of asking, by name. now: what ships (SHEET_READ).
export const SETTINGS = {
  now: SHEET_READ,
  low: { effort: 'low' },
  'low-off': { effort: 'low', thinking: 'off' },
  'medium-off': { effort: 'medium', thinking: 'off' },
};

// Haiku 5.5's list price, US$ per million tokens: input, output (cache reads a tenth, writes 1.25x).
const HAIKU = [0.1, 0.5];
// The most one read could cost: the instructions, the list and the save in, and as much out as the
// request allows (fileWithAI's 500, plus 8000 for thinking or 200 with it off: provider.js anthropicParams).
const mostPerRead = (read) => (3000 * HAIKU[0] + (500 + (read.thinking === 'off' ? 200 : 8000)) * HAIKU[1]) / 1e6;

const pctl = (list, p) => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const rate = (n, d) => (d ? Math.round((n / d) * 1000) / 1000 : null);

// The share sheet's examples, as Library.filedExamples reads them: per collection, yours first, newest first.
function examplesFrom(saves) {
  const by = {};
  const sorted = [...saves].sort((a, b) => (b.mine - a.mine) || b.at.localeCompare(a.at));
  for (const s of sorted) {
    if (!s.collectionId || !s.t || !(s.mine || s.ig)) continue;
    const list = (by[s.collectionId] ||= []);
    if (list.length < 6) list.push({ t: s.t, mine: s.mine, ig: s.ig });
  }
  return by;
}

export async function sheetRead(data, { since = '', limit = 40, settings = ['now', 'low', 'low-off', 'medium-off'], key = '', device = null, maxUsd = 0.5, maxRequests = 200, now = () => performance.now() } = {}) {
  // device: respond({ system, userText, maxTokens }) gives text, standing in for the phone's model. It is
  // scored alone, with no key in play, as the share sheet asks it when Claude isn't the reader.
  if (device) { key = ''; settings = ['apple']; }
  const { cases, library } = casesFrom(data);
  const from = since || defaultSince(cases);
  const past = cases.filter((c) => c.at.slice(0, 10) < from);
  const fresh = cases.filter((c) => c.at.slice(0, 10) >= from);
  const idOf = new Map(library.collections.map((c) => [c.name, c.id]));
  const rawItems = Array.isArray(data.items) ? data.items : Object.values(data.items || {});
  const raw = new Map(rawItems.map((i) => [i.id, i]));
  const exampleOf = (c, mine) => {
    const i = raw.get(c.id) || {};
    return { collectionId: c.want.collection ? idOf.get(c.want.collection) : null, t: String(i.title || ''), mine, ig: String(i.instagram?.collectionName || ''), at: c.at };
  };
  const known = past.map((c) => exampleOf(c, c.checked));

  const lessons = past.map((c) => ({ ...sharedProduct(c.evidence, 'page'), host: 'www.instagram.com', collectionId: c.want.collection ? idOf.get(c.want.collection) : null, kind: c.want.view || 'link' }));
  const prefs = learnFromSaves(lessons, emptyPrefs());
  const live = !!key || !!device;
  const { store } = await libraryFor({ collections: library.collections, prefs, settings: { ai: { on: live, provider: 'anthropic', preferKey: !!key } }, secret: key });
  if (device) setLocalModel({ ready: () => true, respond: device });

  const tallies = Object.fromEntries(settings.map((n) => [n, { reads: 0, answered: 0, firstRight: 0, topThree: 0, sure: 0, sureRight: 0, ms: [], errors: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 }]));
  const sorter = { reads: 0, firstRight: 0, topThree: 0 };
  // Every setting reads a save, or none does: a save starts only when the budget covers all of them at their most.
  const mostPerSave = device ? 0 : settings.reduce((sum, n) => sum + mostPerRead(SETTINGS[n]), 0);
  const net = key ? recordNetwork({ maxRequests, maxUsd, keys: { k: key } }) : null;
  // Tokens and cost of each request, put down to the setting that sent it (one request at a time).
  let current = null;
  const counted = globalThis.fetch;
  if (key) {
    globalThis.fetch = async (url, init) => {
      let res;
      try { res = await counted(url, init); } catch (e) { if (tallies[current] && !net.stopped) tallies[current].errors++; throw e; }
      if (!res.ok && tallies[current]) tallies[current].errors++;
      try {
        const u = (await res.clone().json()).usage || {};
        const t = tallies[current];
        if (t) {
          t.input += u.input_tokens || 0; t.output += u.output_tokens || 0;
          t.cacheRead += u.cache_read_input_tokens || 0; t.cacheWrite += u.cache_creation_input_tokens || 0;
          t.usd += ((u.input_tokens || 0) + (u.cache_read_input_tokens || 0) * 0.1 + (u.cache_creation_input_tokens || 0) * 1.25) * HAIKU[0] / 1e6 + (u.output_tokens || 0) * HAIKU[1] / 1e6;
        }
      } catch { /* not JSON */ }
      return res;
    };
  }
  let stopped = '';
  try {
    for (const c of fresh) {
      const r = await saveCapture(store, sharedProduct(c.evidence, 'page'), { source: 'share-sheet', instant: true });
      if (!r.ok || !r.item) continue;
      const item = r.item;
      const kind = kindOf(item);
      const inView = hasOwnView(kind);
      const inReview = !inView && (item.needsReview || !item.collectionId);
      const wantId = c.want.collection ? idOf.get(c.want.collection) : null;
      if (key && !stopped && wantId && inReview && sorter.reads < limit && kind !== 'product') {
        const spent = net.summary();
        if (spent.usd + mostPerSave > maxUsd) stopped = `cost budget ($${maxUsd}) would be passed by the next save`;
        else if (spent.requests + settings.length > maxRequests) stopped = `request budget (${maxRequests}) would be passed by the next save`;
      }
      // Once a live run stops, the sorter is scored on the same saves as the settings, and no more.
      if (wantId && inReview && sorter.reads < limit && kind !== 'product' && !(live && stopped)) {
        const cl = r.classification || {};
        const offered = [cl.suggested, ...(cl.alternatives || [])].filter(Boolean).map((a) => a.collectionId).filter((x, n, list) => x && list.indexOf(x) === n);
        sorter.reads++;
        if (offered[0] === wantId) sorter.firstRight++;
        if (offered.slice(0, 3).includes(wantId)) sorter.topThree++;
        if (live) {
          const examples = examplesFrom(known);
          const turn = sorter.reads % settings.length;
          for (const name of [...settings.slice(turn), ...settings.slice(0, turn)]) {
            const t = tallies[name];
            current = name;
            t.reads++;
            const started = now();
            // A failed request leaves the tiles as the sorter ordered them (suggestHomes answers null).
            const got = await suggestHomes(store, item.id, { examples, read: SETTINGS[name], deviceAllowed: !!device, deadlineMs: 60000, fallbackMs: device ? 60000 : 0 });
            if (net?.stopped) throw new Error(`QA budget passed mid-save: ${net.stopped}`); // can't happen: checked before the save
            t.ms.push(now() - started);
            {
              if (got?.ids?.length) {
                t.answered++;
                if (got.ids[0] === wantId) t.firstRight++;
                if (got.ids.slice(0, 3).includes(wantId)) t.topThree++;
                if (got.sure) { t.sure++; if (got.ids[0] === wantId) t.sureRight++; }
              }
            }
          }
          current = null;
          // Leave the save as the person would find it: no AI answer on it when they file it.
          await store.updateItem(item.id, { filing: null }, { by: 'machine' });
        }
      }
      // What the person does next, as in the scorecard.
      const right = c.want.view ? inView && kind === c.want.view : !inView && !inReview && item.collectionId === wantId;
      if (right) { if (wantId) await store.confirmFiling(item.id); } else if (c.want.view) await store.updateItem(item.id, { kind: c.want.view, collectionId: null, needsReview: false });
      else {
        if (inView) await store.updateItem(item.id, { kind: 'link' });
        await store.moveItems([item.id], wantId, { learn: inReview || inView ? 'strong' : 'light' });
      }
      if (wantId) known.push(exampleOf(c, true));
    }
  } finally {
    if (key) globalThis.fetch = counted;
    net?.restore();
    if (device) setLocalModel(null);
  }
  const scores = Object.fromEntries(Object.entries(tallies).map(([n, t]) => [n, {
    setting: SETTINGS[n], reads: t.reads, answered: t.answered,
    firstRight: rate(t.firstRight, t.reads), inTopThree: rate(t.topThree, t.reads),
    sure: rate(t.sure, t.reads), wrongWhenSure: t.sure ? rate(t.sure - t.sureRight, t.sure) : null,
    p50ms: pctl(t.ms, 0.5) === null ? null : Math.round(pctl(t.ms, 0.5)), p90ms: pctl(t.ms, 0.9) === null ? null : Math.round(pctl(t.ms, 0.9)),
    inTimeForTiles: rate(t.ms.filter((ms) => ms <= 4000).length, t.reads),
    errors: t.errors, tokens: { input: t.input, output: t.output, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite },
    usdPer100: t.reads ? Math.round((t.usd / t.reads) * 100 * 10000) / 10000 : null,
  }]));
  return {
    format: 'sheet-read-1', since: from, learnedFrom: past.length, live, reader: device ? 'apple' : 'claude',
    sorter: { reads: sorter.reads, firstRight: rate(sorter.firstRight, sorter.reads), inTopThree: rate(sorter.topThree, sorter.reads) },
    settings: scores, mostItCouldCost: Math.round(sorter.reads * mostPerSave * 10000) / 10000,
    spent: net ? net.summary().usd : 0,
    stopped,
  };
}

const pct = (n) => (n === null || n === undefined ? '   —  ' : `${(n * 100).toFixed(1)}%`.padStart(6));
const ms = (n) => (n === null || n === undefined ? '    — ' : `${(n / 1000).toFixed(2)}s`.padStart(6));

export function report(s) {
  const out = [
    `Share sheet read: Instagram saves from ${s.since} on that landed in Review, after learning from the ${s.learnedFrom} before`,
    `  Sorter alone            ${String(s.sorter.reads).padStart(4)} saves   first tile right ${pct(s.sorter.firstRight)}   in three tiles ${pct(s.sorter.inTopThree)}`,
  ];
  if (!s.live) {
    out.push(`  Nothing was sent (no --env). A live run reads each save once per setting: at most $${s.mostItCouldCost.toFixed(3)}.`);
    return out.join('\n');
  }
  for (const [name, t] of Object.entries(s.settings)) {
    out.push(`  ${s.reader === 'apple' ? 'Apple, on this Mac     ' : `Claude Haiku, ${name.padEnd(10)}`} ${String(t.reads).padStart(4)} reads   first tile right ${pct(t.firstRight)}   in three ${pct(t.inTopThree)}   wrong when sure ${pct(t.wrongWhenSure)}   p50 ${ms(t.p50ms)}  p90 ${ms(t.p90ms)}   in time ${pct(t.inTimeForTiles)}   $${(t.usdPer100 ?? 0).toFixed(3)}/100${t.errors ? `   ${t.errors} errors` : ''}`);
  }
  out.push('  (in time: answered within 4 seconds, before most taps on a tile. Cache reads, by setting: ' + Object.entries(s.settings).map(([n, t]) => `${n} ${t.tokens.cacheRead}`).join(', ') + ' tokens)');
  out.push(s.reader === 'apple' ? '  Nothing was sent. A Mac answers faster than a phone, so read the times as a floor.' : `  Spent about $${s.spent.toFixed(4)} in all.`);
  if (s.stopped) out.push(`  Stopped early: ${s.stopped}`);
  return out.join('\n');
}

// Apple's model through tools/qa/apple-model.swift, kept running: one JSON line in, one out, in turn.
function appleModel(binary) {
  const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout });
  const waiting = [];
  const fail = (e) => { while (waiting.length) waiting.shift().reject(e); };
  lines.on('line', (line) => {
    const w = waiting.shift();
    if (!w) return;
    try { const r = JSON.parse(line); if (r.error) w.reject(new Error(r.error)); else w.resolve(String(r.text || '')); } catch (e) { w.reject(e); }
  });
  child.on('error', fail);
  child.on('exit', () => fail(new Error('the Apple model helper stopped')));
  return {
    respond: (req) => new Promise((resolve, reject) => { waiting.push({ resolve, reject }); child.stdin.write(JSON.stringify(req) + '\n'); }),
    close: () => child.stdin.end(),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, list) => {
    if (a.startsWith('--')) acc.push([a.slice(2), list[i + 1] && !list[i + 1].startsWith('--') ? list[i + 1] : true]);
    return acc;
  }, []));
  if (!args.export) { console.error('--export <library export .json> is needed'); process.exit(2); }
  const settings = String(args.settings || 'now,low,low-off,medium-off').split(',').map((x) => x.trim()).filter(Boolean);
  const unknown = settings.filter((n) => !SETTINGS[n]);
  if (unknown.length) { console.error(`Unknown setting: ${unknown.join(', ')}. Known: ${Object.keys(SETTINGS).join(', ')}`); process.exit(2); }
  let key = '';
  let keys = {};
  if (args.env) {
    const env = loadQaEnv(args.env);
    if (env.status.error) { console.error(env.status.error); process.exit(2); }
    if (!env.keys.ANTHROPIC_API_KEY) { console.error(`No ANTHROPIC_API_KEY in ${args.env}`); process.exit(2); }
    keys = env.keys;
    key = env.keys.ANTHROPIC_API_KEY;
  }
  const helper = args.device && args.device !== true ? appleModel(args.device) : null;
  try {
    const s = await sheetRead(JSON.parse(readFileSync(args.export, 'utf8')), {
      device: helper?.respond,
      since: args.since === true ? '' : args.since || '', limit: Number(args.limit || 40), settings, key,
      maxUsd: Number(args['max-usd'] || 0.5), maxRequests: Number(args['max-requests'] || 200),
    });
    console.log(args.json ? JSON.stringify(s) : report(s));
    if (args.write) {
      mkdirSync(dirname(args.write), { recursive: true });
      writeFileSync(args.write, `${JSON.stringify(s, null, 2)}\n`);
    }
  } catch (e) {
    console.error(redact(e?.stack || e, keys));
    process.exitCode = 1;
  } finally {
    helper?.close();
  }
}
