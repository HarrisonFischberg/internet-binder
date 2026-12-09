// The share sheet's AI read (src/shared/filing.js suggestHomes): asked while the three tiles are on
// screen, Claude Haiku on your key first and Apple's model only when Claude can't answer quickly. It
// never files the save; its answer is kept as the save's filing and reused by the tidy after the save.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestHomes, sheetAnswer, fileSave, filingInputMark, SHEET_MODEL } from '../keepsake/src/shared/filing.js';
import { createStore, memoryBackend, memoryRecordBackend } from '../keepsake/src/shared/storage.js';
import { setLocalModel } from '../keepsake/src/ai/provider.js';

const refFor = (userText, name) => JSON.parse(userText.slice(userText.indexOf('Collections: ') + 13)).find((c) => c.name === name)?.ref;
const answerFor = (userText, name) => JSON.stringify({ type: 'link', topic: 'AI agents', collection: refFor(userText, name), alsoFits: [refFor(userText, 'Funny')], evidence: ['Claude Code prompts'], needsReview: false });

async function library({ key = 'sk', model = 'claude-sonnet-5-5', preferKey = true, effort, kind = 'link' } = {}) {
  const store = createStore(memoryBackend(), memoryRecordBackend());
  await store.init();
  for (const c of await store.getCollections()) await store.deleteCollection(c.id);
  const made = async (name) => { const c = await store.createCollection({ name }); return c?.collection?.id || c?.id || c; };
  const ai = await made('AI');
  const fun = await made('Funny');
  await store.updateSettings({ ai: { on: true, provider: 'anthropic', model, preferKey, ...(effort ? { effort } : {}) } });
  if (key) await store.setSecret('aiApiKey', key);
  const item = await store.addItem({ type: 'instagram', kind, title: 'Claude Code prompts for AI agents', url: 'https://www.instagram.com/p/sheet1/', instagram: { caption: 'Claude Code prompts for AI agents' }, collectionId: null, needsReview: true });
  return { store, ai, fun, item };
}

// Claude on your key, as fetch sees it. reply(body) → the answer's collection name, or a Response-like.
function claude(reply) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(body);
    const out = await reply(body);
    if (typeof out !== 'string') return out;
    return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: 'text', text: answerFor(body.messages[0].content.map?.((c) => c.text).join('') ?? body.messages[0].content, out) }] }) };
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

function apple(name) {
  const asked = [];
  setLocalModel({ ready: () => true, respond: async ({ userText }) => { asked.push(userText); return answerFor(userText, name); } });
  return asked;
}

test('Claude Haiku answers first; the tiles get its pick and nothing is filed', async () => {
  const { store, ai, fun, item } = await library();
  const c = claude(() => 'AI');
  const asked = apple('Funny');
  try {
    const r = await suggestHomes(store, item.id, { examples: {} });
    assert.equal(r.by, 'claude');
    assert.deepEqual(r.ids, [ai, fun]);
    assert.equal(r.sure, true);
    assert.equal(c.calls.length, 1);
    assert.equal(c.calls[0].model, SHEET_MODEL, 'Haiku, whatever model Settings picked');
    assert.equal(asked.length, 0, 'Apple is not asked when Claude answers');
    const saved = await store.getItem(item.id);
    assert.equal(saved.collectionId, null, 'still waiting in Review');
    assert.equal(saved.needsReview, true);
    assert.equal(saved.filing.outcome, 'review');
    assert.equal(saved.filing.from, 'share');
    assert.equal(saved.filing.collectionId, ai);
  } finally { c.restore(); setLocalModel(null); }
});

test('Claude fails fast: Apple answers', async () => {
  const { store, fun, item } = await library();
  const c = claude(() => ({ ok: false, status: 500, headers: { get: () => null }, text: async () => '{"error":{"message":"down"}}' }));
  apple('Funny');
  try {
    const r = await suggestHomes(store, item.id, { examples: {} });
    assert.equal(r.by, 'apple');
    assert.equal(r.ids[0], fun);
    assert.equal((await store.getItem(item.id)).filing.by, 'apple');
  } finally { c.restore(); setLocalModel(null); }
});

test('Claude too slow: the tiles stay as they were, Apple is too late to ask, and the late answer is kept', async () => {
  const { store, ai, item } = await library();
  const c = claude(() => new Promise((ok) => setTimeout(() => ok('AI'), 150)));
  const asked = apple('Funny');
  try {
    assert.equal(await suggestHomes(store, item.id, { examples: {}, deadlineMs: 40, fallbackMs: 20 }), null);
    assert.equal(asked.length, 0);
    await new Promise((ok) => setTimeout(ok, 200));
    const saved = await store.getItem(item.id);
    assert.equal(saved.collectionId, null, 'not filed');
    assert.equal(saved.filing.from, 'share', 'paid for, so kept for Review and the tidy');
    assert.equal(saved.filing.collectionId, ai);
    await fileSave(store, item.id, { scope: 'all', reuseSheet: true });
    assert.equal(c.calls.length, 1, 'the tidy uses it');
  } finally { c.restore(); setLocalModel(null); }
});

test('no key: Apple reads it; neither: nothing is asked', async () => {
  const { store, fun, item } = await library({ key: '' });
  apple('Funny');
  try {
    assert.equal((await suggestHomes(store, item.id, { examples: {} })).ids[0], fun);
  } finally { setLocalModel(null); }
  const none = await library({ key: '' });
  assert.equal(await suggestHomes(none.store, none.item.id, { examples: {} }), null);
});

test('Prefer my Claude key off: Apple alone reads it, as the tidy after the save would', async () => {
  const { store, fun, item } = await library({ preferKey: false });
  const c = claude(() => 'AI');
  apple('Funny');
  try {
    const r = await suggestHomes(store, item.id, { examples: {} });
    assert.equal(r.by, 'apple');
    assert.equal(r.ids[0], fun);
    assert.equal(c.calls.length, 0, 'nothing leaves the phone');
  } finally { c.restore(); setLocalModel(null); }
  // Without Apple's model, your key reads it, as the tidy after the save would.
  const no = await library({ preferKey: false });
  const c2 = claude(() => 'AI');
  try {
    assert.equal((await suggestHomes(no.store, no.item.id, { examples: {} })).by, 'claude');
  } finally { c2.restore(); }
});

test('a tile you tapped while it was thinking wins', async () => {
  const { store, fun, item } = await library();
  const c = claude(async () => { await store.updateItem(item.id, { collectionId: fun, needsReview: false, categorizationSource: 'manual' }); return 'AI'; });
  try {
    assert.equal(await suggestHomes(store, item.id, { examples: {} }), null);
    const saved = await store.getItem(item.id);
    assert.equal(saved.collectionId, fun);
    assert.equal(saved.filing, undefined);
  } finally { c.restore(); }
});

test('examples from the host stand in for the library', async () => {
  const { store, ai, item } = await library();
  const c = claude(() => 'AI');
  try {
    await suggestHomes(store, item.id, { examples: { [ai]: ['Agents that write code'] }, items: async () => { throw new Error('library read'); } });
    assert.match(JSON.stringify(c.calls[0]), /Agents that write code/);
  } finally { c.restore(); }
});

test('host examples: yours, and Instagram imports only from a collection of the same name', async () => {
  const { store, ai, fun, item } = await library();
  const c = claude(() => 'AI');
  try {
    await suggestHomes(store, item.id, { examples: {
      [ai]: [{ t: 'Mine about agents', mine: true, ig: '' }, { t: 'Imported from ai', mine: false, ig: 'ai' }],
      [fun]: [{ t: 'Imported from Memes', mine: false, ig: 'Memes' }],
    } });
    const sent = JSON.stringify(c.calls[0]);
    assert.match(sent, /Mine about agents/);
    assert.match(sent, /Imported from ai/);
    assert.doesNotMatch(sent, /Imported from Memes/);
  } finally { c.restore(); }
});

test('the tidy after the save reuses the answer instead of paying for it again', async () => {
  const { store, ai, item } = await library();
  const c = claude(() => 'AI');
  try {
    await suggestHomes(store, item.id, { examples: {} });
    await fileSave(store, item.id, { deviceOnly: false, scope: 'all', reuseSheet: true });
    assert.equal(c.calls.length, 1, 'one call per save, not two');
    assert.equal((await store.getItem(item.id)).collectionId, ai);
    const [entry] = await store.getAiLog();
    assert.equal(entry.changes[0].to, 'AI', 'the AI log names where it went');
  } finally { c.restore(); }
});

test('Fix with AI and other runs ask afresh, whatever the share sheet said', async () => {
  const { store, item } = await library();
  const c = claude(() => 'AI');
  try {
    await suggestHomes(store, item.id, { examples: {} });
    await fileSave(store, item.id, { scope: 'all' });
    assert.equal(c.calls.length, 2);
  } finally { c.restore(); }
});

test('a tile you tapped first: the tidy asks nothing', async () => {
  const { store, fun, item } = await library();
  const c = claude(() => 'AI');
  try {
    await store.updateItem(item.id, { collectionId: fun, needsReview: false, categorizationSource: 'manual' });
    assert.equal(await fileSave(store, item.id, { scope: 'all', reuseSheet: true }), null);
    assert.equal(c.calls.length, 0);
  } finally { c.restore(); }
});

test('a note added after the read: the tidy asks again', async () => {
  const { store, item } = await library();
  const c = claude(() => 'AI');
  try {
    await suggestHomes(store, item.id, { examples: {} });
    await store.updateItem(item.id, { note: 'for the Funny board actually' });
    await fileSave(store, item.id, { scope: 'all', reuseSheet: true });
    assert.equal(c.calls.length, 2);
  } finally { c.restore(); }
});

test('products are left to the shopper', async () => {
  const { store, item } = await library({ kind: 'product' });
  const c = claude(() => 'AI');
  try {
    assert.equal(await suggestHomes(store, item.id, { examples: {} }), null);
    assert.equal(c.calls.length, 0);
  } finally { c.restore(); }
});

test('a resting phone keeps Apple’s model out of it', async () => {
  const { store, item } = await library({ key: '' });
  const asked = apple('Funny');
  try {
    assert.equal(await suggestHomes(store, item.id, { examples: {}, deviceAllowed: false }), null);
    assert.equal(asked.length, 0);
  } finally { setLocalModel(null); }
});

test('the read thinks no harder than the default', async () => {
  const { store, item } = await library({ effort: 'high' });
  const c = claude(() => 'AI');
  try {
    await suggestHomes(store, item.id, { examples: {} });
    assert.equal(c.calls[0].output_config?.effort, 'medium');
  } finally { c.restore(); }
});

test('a run on the device holds Claude’s reused answer to the sorter check, like Apple’s', async () => {
  const { store, fun, item } = await library();
  const c = claude(() => 'Funny');
  const asked = apple('AI');
  try {
    await suggestHomes(store, item.id, { examples: {} });
    // The run after the save on the device (fill.js tidySave without Prefer my Claude key).
    await fileSave(store, item.id, { deviceOnly: true, scope: 'review', reuseSheet: true });
    assert.equal(asked.length, 0, 'the device model is not asked again');
    const saved = await store.getItem(item.id);
    assert.equal(saved.collectionId, null, 'the sorter disagrees: it waits for you');
    assert.equal(saved.filing.collectionId, fun);
    assert.match(saved.categorizationReason, /Claude suggests/);
  } finally { c.restore(); setLocalModel(null); }
});

test('sheetAnswer: fresh, this version, the save unchanged, and Apple’s never stands in for your key', async () => {
  const { item } = await library();
  const at = new Date('2026-12-09T12:00:00Z');
  const version = (await import('../keepsake/src/ai/provider.js')).FILING_VERSION;
  const f = { from: 'share', version, by: 'apple', model: 'on-device', at: at.toISOString(), collectionId: 'c', evidence: ['x'], alsoFits: [], unsure: '', input: filingInputMark(item) };
  const as = (filing) => ({ ...item, filing });
  assert.equal(sheetAnswer(as(f), 'sk', at.getTime()), null);
  assert.equal(sheetAnswer(as(f), '', at.getTime()).onDevice, true);
  assert.equal(sheetAnswer(as({ ...f, by: 'anthropic' }), 'sk', at.getTime() + 25 * 3600e3), null);
  assert.equal(sheetAnswer(as({ ...f, by: 'anthropic', from: undefined }), 'sk', at.getTime()), null);
  assert.equal(sheetAnswer(as({ ...f, by: 'anthropic', version: 'old' }), 'sk', at.getTime()), null);
  assert.equal(sheetAnswer({ ...as({ ...f, by: 'anthropic' }), title: 'Renamed by you', userFields: ['title'] }, 'sk', at.getTime()), null);
  assert.equal(sheetAnswer({ ...as({ ...f, by: 'anthropic' }), title: 'Retitled by the tidy' }, 'sk', at.getTime()).collectionId, 'c', 'the tidy’s own title still reuses it');
  assert.equal(sheetAnswer(as({ ...f, by: 'anthropic', unsure: 'two fit' }), 'sk', at.getTime()).needsReview, true);
});
