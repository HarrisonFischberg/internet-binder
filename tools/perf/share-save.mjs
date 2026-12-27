// What a share costs, and when it is safe, on the app's own bundle and bridge (native.mjs):
//
//   node --no-warnings tools/perf/share-save.mjs [--export <an Internet Binder export.json>] [--read 273]
//
// One step (the page is read, then the save is written) against two (the bare link is written, then the
// same save is completed). --read: how long the page takes to answer, in ms. Without --export, a made-up
// library of 1,500 saves. Prints times and counts only, never anything from a save.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from './native.mjs';
import { bundle } from '../../ios/tools/bundle-core.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const src = { coreSrc: bundle(), bridgeSrc: readFileSync(new URL('../../ios/KeepsakeKit/Sources/KeepsakeKit/Resources/ios-bridge.js', import.meta.url), 'utf8') };
const dir = mkdtempSync(join(tmpdir(), 'ib-share-'));
const path = join(dir, 'library.sqlite');
const READ = Number(arg('read', 273));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const ms = (n) => `${n.toFixed(0)} ms`;
const address = (n) => `https://www.instagram.com/reel/Measure${n}/`;
const bare = (n) => ({ url: address(n), canonicalUrl: address(n), isInstagram: true, sparse: true });
const full = (n) => ({ ...bare(n), sparse: false, title: 'Brown butter pasta', igBundle: { meta: {}, scripts: [{ type: 'application/json', text: JSON.stringify({ code: `Measure${n}`, owner: { username: 'mia' }, caption: { pk: 1, text: 'Brown butter pasta\nIngredients\n- 350 g rigatoni\n- 90 g butter\nMethod\n1. Boil.\n2. Brown the butter.' }, display_url: 'https://scontent.example/p.jpg' }) }] } });
const OPTIONS = { source: 'share-sheet', instant: true };

let asked = 0;
const read = async (n) => { asked++; await wait(READ); return full(n); };
// A share sheet in a fresh process: its own context on the same file.
const start = async () => { const t = performance.now(); const env = open(path, src); await env.call('store.init'); return [env, t]; };
const saved = (env, n) => env.db.prepare('SELECT COUNT(*) AS n FROM item WHERE urlKey = ? AND deletedAt IS NULL').get(`instagram.com/reel/Measure${n}`).n;

try {
  const [fill] = await start();
  const file = arg('export');
  if (file) await fill.call('store.importJSON', [JSON.parse(readFileSync(file, 'utf8')), { mode: 'replace' }]);
  else {
    const words = ['pasta recipe', 'leg workout', 'cafe in Denver', 'AI agent tips', 'desk lamp', 'trail run'];
    await fill.call('store.addItems', [Array.from({ length: 1500 }, (_, i) => ({ url: `https://www.instagram.com/p/Filler${i}/`, title: `${words[i % 6]} ${i}`, description: `${words[i % 6]} `.repeat(20), kind: i % 6 ? 'link' : 'recipe' }))]);
  }
  await fill.call('backfillFacts');
  console.log(`library: ${fill.db.prepare('SELECT COUNT(*) AS n FROM item').get().n} saves; the page takes ${READ} ms`);

  const one = [], durable = [], complete = [], again = [];
  for (let i = 0; i < 9; i++) {
    let [env, t] = await start();
    await env.call('capture', [await read(i), OPTIONS]);
    one.push(performance.now() - t);
    env.db.close();

    [env, t] = await start();
    const n = 100 + i;
    // The read starts with the engine, as canReadAtOnce allows; in Swift it starts before it.
    const page = read(n);
    const { item } = await env.call('waiting.begin', [bare(n), OPTIONS, { url: address(n) }]);
    durable.push(performance.now() - t);
    if (saved(env, n) !== 1) throw new Error('not in the library');
    await env.call('waiting.finish', [item.id, await page]);
    complete.push(performance.now() - t);
    env.db.close();

    [env, t] = await start();
    const before = asked;
    const dup = await env.call('waiting.begin', [bare(n), OPTIONS, { url: address(n) }]);
    again.push(performance.now() - t);
    if (!dup.duplicate || asked !== before) throw new Error('a duplicate asked the network');
    env.db.close();
  }
  console.log(`one step:  in the library after ${ms(median(one))} (nothing before that)`);
  console.log(`two steps: link in the library after ${ms(median(durable))}, complete after ${ms(median(complete))}`);
  console.log(`already saved: answered after ${ms(median(again))}, 0 requests`);

  {
    const [sheet] = await start();
    const { item } = await sheet.call('waiting.begin', [bare(500), OPTIONS, { url: address(500) }]);
    sheet.db.close(); // stopped by iOS with the read still out
    const [app] = await start();
    const before = app.db.prepare('SELECT kind, title FROM item WHERE key = ?').get(item.id);
    const early = await app.call('waiting.claim');
    const lease = await app.call('waiting.soon');
    app.db.exec(`UPDATE setting SET value = json_set(value, '$.next', 0) WHERE key LIKE 'keepsake_ios_waiting:%'`);
    const claim = await app.call('waiting.claim');
    await app.call('waiting.finish', [claim.id, await read(500)]);
    const after = app.db.prepare('SELECT kind, title FROM item WHERE key = ?').get(item.id);
    console.log(`stopped between the steps: kept as "${before.kind}"; the app ${early ? 'took it at once' : `leaves it to the sheet for ${Math.round(lease / 1000)} s`}, then finishes it as "${after.kind}"; ${saved(app, 500)} save, ${await app.call('waiting.soon') < 0 ? 'nothing waiting' : 'still waiting'}`);

    const undone = await app.call('waiting.begin', [bare(501), OPTIONS, { url: address(501) }]);
    const page = read(501);
    await app.call('views.undoSave', [undone.item.id]);
    const r = await app.call('waiting.finish', [undone.item.id, await page]);
    console.log(`undone during the read: ${r.gone && saved(app, 501) === 0 ? 'stays undone' : 'CAME BACK'}`);
    app.db.close();
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
