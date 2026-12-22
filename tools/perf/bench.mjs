// How long the iPhone app's shared code takes on a real library, and how much it reads to do it.
//
//   npm run perf -- --export <an Internet Binder export.json> [--repo <another checkout>] [--label name]
//
// Runs the same bundle the app ships (ios/KeepsakeKit/.../Resources) in Node, on a SQLite stand-in for
// RecordDatabase (native.mjs), filled from the export: a cold start, the lists and searches the screens
// ask for, and a Share Sheet save in a fresh process. Each line is the time and the megabytes that crossed
// from SQLite into JavaScript. `--repo` points at another checkout (main, say) for a before and after.
// Node's engine compiles JavaScript and the iPhone's (JavaScriptCore inside an app) does not, so read
// these as "which calls are heavy, and by how much did a change move them", not as phone timings.
import { readFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { open } from './native.mjs';
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const repo = arg('repo', join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
const exportPath = arg('export');
const label = arg('label', 'run');
if (!exportPath) { console.error('usage: npm run perf -- --export <export.json> [--repo <checkout>] [--label name]'); process.exit(2); }
const res = join(repo, 'ios/KeepsakeKit/Sources/KeepsakeKit/Resources');
const src = { coreSrc: readFileSync(join(res, 'keepsake-core.js'), 'utf8'), bridgeSrc: readFileSync(join(res, 'ios-bridge.js'), 'utf8') };
const dbPath = join(tmpdir(), `ib-perf-${label}.sqlite`);
const wipe = () => { for (const s of ['', '-wal', '-shm']) if (existsSync(dbPath + s)) rmSync(dbPath + s); };
wipe();

const fmt = (m) => Object.entries(m.calls).filter(([, v]) => v.bytes > 20000 || v.ms > 2).map(([k, v]) => `${k}×${v.n} ${(v.bytes / 1e6).toFixed(2)}MB ${v.ms.toFixed(0)}ms`).join(', ');
const rows = [];
async function step(env, name, fn, { quiet } = {}) {
  env.meter.reset();
  global.gc?.();
  const t = performance.now();
  let out, err = '';
  try { out = await fn(); } catch (e) { err = e.message; }
  const ms = performance.now() - t;
  const bytes = Object.values(env.meter.calls).reduce((a, v) => a + v.bytes, 0);
  rows.push({ name, ms: +ms.toFixed(1), MB: +(bytes / 1e6).toFixed(2), err });
  if (!quiet) console.log(`${name.padEnd(34)} ${ms.toFixed(0).padStart(6)} ms  ${(bytes / 1e6).toFixed(2).padStart(7)} MB read  ${err ? 'ERR ' + err : ''} ${fmt(env.meter)}`);
  return out;
}

// 1. Fill the library from the export (as Import on the phone does).
let env = open(dbPath, src);
await env.call('store.init');
const payload = JSON.parse(readFileSync(exportPath, 'utf8'));
await step(env, 'import export (replace)', () => env.call('store.importJSON', [payload, { mode: 'replace' }]));
// Settle one-time housekeeping, as a phone that has run this build before.
for (const p of ['store.purgeTrash', 'backfillFacts', 'store.learnFromLibrary', 'undoWishStamps']) await step(env, `first-run ${p}`, () => env.call(p));
env.db.close();

// 2. A later cold start: app launch path.
env = open(dbPath, src);
console.log(`\n-- cold open (${label}); core parse+run ${env.loadMs.toFixed(0)} ms, bundle ${(src.coreSrc.length / 1024).toFixed(0)} KB`);
await step(env, 'store.init', () => env.call('store.init'));
for (const p of ['store.purgeTrash', 'backfillFacts', 'store.learnFromLibrary', 'undoWishStamps']) await step(env, `tidy ${p}`, () => env.call(p));
await step(env, 'views.finishSaves', () => env.call('views.finishSaves'));
await step(env, 'views.widgetSnapshot', () => env.call('views.widgetSnapshot'));
await step(env, 'views.dealLines', () => env.call('views.dealLines'));
await step(env, 'views.wishList (first)', () => env.call('views.wishList'));
await step(env, 'views.wishList (again)', () => env.call('views.wishList'));
await step(env, 'views.review', () => env.call('views.review'));
await step(env, 'views.places', () => env.call('views.places'));
await step(env, 'views.ofKind recipe', () => env.call('views.ofKind', ['recipe']));
await step(env, 'views.destinations', () => env.call('views.destinations'));
for (const q of ['c', 'ch', 'chi', 'chicken', 'coffe maker']) await step(env, `views.search "${q}"`, () => env.call('views.search', [q]));
const review = await env.call('views.review');
if (review[0]) await step(env, 'views.suggestions', () => env.call('views.suggestions', [review[0].id]));
if (review[0]) await step(env, 'views.detail', () => env.call('views.detail', [review[0].id]));
const cols = await env.call('store.getCollections');
if (review[0] && cols[0]) await step(env, 'views.put (file one save)', () => env.call('views.put', [[review[0].id], cols[0].id, 'strong']));
await step(env, 'views.wishList (after a write)', () => env.call('views.wishList'));
// The list itself after one save changed, on its own (collections aren't read, nothing is formatted).
const one = (await env.call('views.ofKind', ['recipe']))[0] || review[0];
if (one) {
  await env.call('store.updateItem', [one.id, { note: 'perf' }]);
  await step(env, 'list after one save', () => env.call('views.ofKind', ['no-such-kind']));
}
if (review[1]) await step(env, 'store.deleteItems (trash one)', () => env.call('store.deleteItems', [[review[1].id]]));
if (review[1]) await step(env, 'store.restoreItems', () => env.call('store.restoreItems', [[review[1].id]]));
await step(env, 'store.getTrash', () => env.call('store.getTrash'));
await step(env, 'store.exportJSON', () => env.call('store.exportJSON'));
env.db.close();

// 3. The share sheet: a fresh process, init, then one capture, then Done.
env = open(dbPath, src);
console.log(`\n-- share sheet (${label})`);
await step(env, 'share: store.init', () => env.call('store.init'));
await step(env, 'share: views.destinations', () => env.call('views.destinations'));
const cap = await step(env, 'share: capture instagram link', () => env.call('capture', [{ sparse: true, url: 'https://www.instagram.com/reel/DXbench123/', canonicalUrl: 'https://www.instagram.com/reel/DXbench123/', title: 'Chef on Instagram: "Crispy chili chicken thighs with rice, ready in 25 minutes"', description: 'Crispy chili chicken thighs with rice. Ingredients: 6 chicken thighs, 2 tbsp chili crisp, 1 cup rice.', isInstagram: true }, { source: 'share-sheet', instant: true }]));
await step(env, 'share: capture product page', () => env.call('capture', [{ url: 'https://www.example-shop.com/products/pour-over-kettle', canonicalUrl: 'https://www.example-shop.com/products/pour-over-kettle', title: 'Gooseneck Pour Over Kettle 1L', description: 'Stainless steel gooseneck kettle for pour over coffee.', price: 39.99, currency: 'USD', retailer: 'Example Shop' }, { source: 'share-sheet', instant: true }]));
await step(env, 'share: capture duplicate', () => env.call('capture', [{ sparse: true, url: 'https://www.instagram.com/reel/DXbench123/', canonicalUrl: 'https://www.instagram.com/reel/DXbench123/', isInstagram: true }, { source: 'share-sheet', instant: true }]));
const id = cap?.item?.id;
if (id) await step(env, 'share: views.confirmFiling', () => env.call('views.confirmFiling', [id]));
if (id) await step(env, 'share: views.put (pick a tile)', () => env.call('views.put', [[id], cols[1].id, 'strong']));
env.db.close();
wipe();
if (process.argv.includes('--json')) console.log('\nJSON ' + JSON.stringify({ label, rows }));
