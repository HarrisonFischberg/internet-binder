// tools/qa/sheet-read.mjs: the share sheet's AI read scored on a library export, one read per setting,
// with nothing sent without a key and the run kept inside its budget. Claude is a stand-in here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sheetRead, report, SETTINGS } from '../tools/qa/sheet-read.mjs';

const caps = {
  'c-ai': ['Claude Code prompts for agents #ai', 'New LLM benchmark explained #ai', 'Prompt engineering tips #chatgpt'],
  'c-food': ['Best tacos in Denver #food', 'Ramen spot on Colfax #denverfood', 'Brunch at Snooze #brunch'],
  'c-fun': ['Cat falls off couch lol', 'Dad joke of the day', 'This guy cannot parallel park'],
};
function exportOf() {
  const items = [];
  let n = 0;
  for (let round = 0; round < 6; round++) {
    for (const [c, list] of Object.entries(caps)) {
      const cap = `${list[round % 3]} v${round}`;
      items.push({ id: `i${n}`, url: `https://www.instagram.com/p/x${n}/`, title: cap.slice(0, 30), instagram: { caption: cap }, collectionId: c, createdAt: `2026-11-${String(1 + n).padStart(2, '0')}T10:00:00Z`, categorizationSource: n % 2 ? 'manual' : 'auto' });
      n++;
    }
  }
  return { collections: [{ id: 'c-ai', name: 'AI' }, { id: 'c-food', name: 'Food spots' }, { id: 'c-fun', name: 'Funny' }], items };
}

// Claude, picking by keyword; with thinking on it writes a lot more, as a real think can.
function fakeClaude() {
  const bodies = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const b = JSON.parse(opts.body);
    bodies.push(b);
    const list = JSON.parse(b.messages[0].content[0].text.slice('Collections: '.length));
    const save = b.messages[0].content[1].text;
    const pick = /taco|ramen|brunch/i.test(save) ? 'Food spots' : /claude|llm|prompt/i.test(save) ? 'AI' : 'Funny';
    const evidence = save.split('\n').find((l) => l.startsWith('Caption: ')).slice(9, 30);
    return new Response(JSON.stringify({ model: 'claude-haiku-5-5', usage: { input_tokens: 900, output_tokens: b.thinking ? 80 : 4000 }, content: [{ type: 'text', text: JSON.stringify({ type: 'link', topic: pick, collection: list.find((c) => c.name === pick).ref, alsoFits: [], evidence: [evidence], needsReview: false }) }] }), { status: 200 });
  };
  return { bodies, restore: () => { globalThis.fetch = real; } };
}

test('without a key nothing is sent: the sorter is scored and the most the run could cost is shown', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('nothing may be sent'); };
  try {
    const s = await sheetRead(exportOf(), { since: '2026-11-10' });
    assert.equal(s.live, false);
    assert.ok(s.sorter.reads >= 1);
    assert.ok(s.mostItCouldCost > 0);
    assert.match(report(s), /Nothing was sent/);
  } finally { globalThis.fetch = real; }
});

test('each save in Review is read once per setting, as that setting asks', async () => {
  const c = fakeClaude();
  try {
    const s = await sheetRead(exportOf(), { since: '2026-11-10', key: 'sk-test-00000000000000' });
    const n = s.sorter.reads;
    assert.ok(n >= 1);
    assert.equal(c.bodies.length, n * 4);
    for (const name of Object.keys(SETTINGS)) {
      assert.equal(s.settings[name].reads, n);
      assert.equal(s.settings[name].firstRight, 1);
      assert.ok(s.settings[name].usdPer100 > 0);
    }
    assert.equal(c.bodies.filter((b) => b.thinking?.type === 'disabled').length, n * 2, 'two of the four settings turn thinking off');
    assert.ok(c.bodies.every((b) => b.model === 'claude-haiku-5-5'));
    assert.ok(s.settings['low-off'].usdPer100 < s.settings.now.usdPer100);
    const text = report(s);
    assert.match(text, /low-off/);
    assert.doesNotMatch(JSON.stringify(s), /Denver|Claude Code prompts/, 'no titles or captions in the scores');
    assert.doesNotMatch(JSON.stringify(s) + text, /sk-test/, 'never the key');
    assert.ok(s.spent > 0);
  } finally { c.restore(); }
});

test('the run stops before a save it cannot afford to read with every setting', async () => {
  const c = fakeClaude();
  try {
    const s = await sheetRead(exportOf(), { since: '2026-11-03', key: 'sk-test-00000000000000', maxUsd: 0.02 });
    assert.match(s.stopped, /budget/);
    assert.ok(s.spent <= 0.02, `spent ${s.spent}`);
    const reads = Object.values(s.settings).map((t) => t.reads);
    assert.ok(reads[0] >= 2 && reads.every((r) => r === reads[0]), 'every setting read the same saves');
    assert.equal(s.sorter.reads, reads[0], 'the sorter is scored on those saves too');
    const capped = await sheetRead(exportOf(), { since: '2026-11-03', key: 'sk-test-00000000000000', maxRequests: 9 });
    assert.match(capped.stopped, /request budget/);
    assert.ok(Object.values(capped.settings).every((t) => t.reads === 2));
  } finally { c.restore(); }
});
