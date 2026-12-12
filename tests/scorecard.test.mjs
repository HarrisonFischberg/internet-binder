// The scorecard (tools/qa/scorecard.mjs) on a small made-up library: older saves teach, newer ones are scored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { casesFrom, defaultSince, score, compare, report } from '../tools/qa/scorecard.mjs';

const col = (id, name) => ({ id, name, keywords: [], aliases: [], taxonomyKey: null });
const post = (n, day, caption, place, more = {}) => ({
  id: `save-${String(n).padStart(3, '0')}`, url: `https://www.instagram.com/p/abc${n}/`, createdAt: `2026-11-${String(day).padStart(2, '0')}T10:00:00.000Z`,
  title: caption.slice(0, 40), kind: place.kind || 'link', collectionId: place.collectionId || null, needsReview: false,
  instagram: { caption, creator: more.creator || '', hashtags: [] }, userFields: [], categorizationSource: 'local', ...more,
});
const guitar = (n, day, more) => post(n, day, `Fingerstyle guitar lesson ${n}: pentatonic licks on a telecaster, with tabs for every riff`, { collectionId: 'c-guitar' }, more);
const stocks = (n, day, more) => post(n, day, `Dividend investing note ${n}: index funds, earnings season and my portfolio rebalancing`, { collectionId: 'c-stocks' }, more);

function library() {
  const items = [];
  for (let n = 1; n <= 8; n++) items.push(guitar(n, n), stocks(n + 20, n));
  items.push(guitar(40, 20, { categorizationSource: 'manual' }), stocks(41, 21), guitar(42, 22), stocks(43, 23));
  items.push(post(50, 24, 'Pasta night', { collectionId: null }, { needsReview: true }));
  items.push({ ...guitar(51, 24), url: 'https://example.com/a' }, { ...guitar(52, 24), instagram: { caption: '' } }, { ...guitar(53, 24), deletedAt: '2026-11-25T00:00:00.000Z' });
  return { collections: { a: col('c-guitar', 'Guitar'), b: col('c-stocks', 'Stocks') }, items: Object.fromEntries(items.map((i) => [i.id, i])) };
}

test('cases: Instagram saves with a place, oldest first; the rest are counted as left out', () => {
  const { cases, skipped } = casesFrom(library());
  assert.equal(cases.length, 20);
  assert.deepEqual(skipped, { notInstagram: 1, noCaption: 1, inReview: 1 });
  assert.ok(cases.every((c, n) => n === 0 || cases[n - 1].at <= c.at));
  assert.equal(cases.filter((c) => c.checked).length, 1);
  assert.equal(defaultSince(cases), '2026-11-20');
});

test('score: newer saves are scored by a sorter taught by the older ones', async () => {
  const s = await score(library());
  assert.equal(s.since, '2026-11-20');
  assert.equal(s.learnedFrom, 16);
  assert.equal(s.placed.saves, 4);
  assert.equal(s.collections.saves, 4);
  assert.equal(s.checkedByYou.saves, 1);
  assert.equal(s.placed.right + s.placed.review + s.placed.wrong, 1);
  assert.equal(s.placed.wrong, 0);
  assert.ok(s.placed.right >= 0.5, report(s));
  assert.match(report(s), /Placed where it belongs/);
});

test('compare: fewer right or more wrong than the baseline is worse; a small wobble is not', () => {
  const t = (right, wrong) => ({ saves: 100, right, review: 1 - right - wrong, wrong });
  const base = { placed: t(0.7, 0.1), checkedByYou: t(0.4, 0.2), lifestyleViews: t(0.9, 0.03), collections: t(0.4, 0.2) };
  assert.equal(compare(base, base).worse, false);
  assert.equal(compare({ ...base, collections: t(0.395, 0.205) }, base).worse, false);
  assert.equal(compare({ ...base, collections: t(0.45, 0.25) }, base).worse, true);
  assert.equal(compare({ ...base, placed: t(0.6, 0.1) }, base).worse, true);
  assert.equal(compare({ ...base, collections: t(0.5, 0.15) }, base).worse, false);
});
