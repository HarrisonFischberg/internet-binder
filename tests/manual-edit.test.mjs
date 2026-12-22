import test from 'node:test';
import assert from 'node:assert/strict';
import { makeItem } from '../keepsake/src/shared/storage.js';
import { planUnderstanding, wantsWebRecipe } from '../keepsake/src/shared/understand.js';

test('an explicitly cleared recipe stays empty after reload and automatic reads', () => {
  const item = makeItem(makeItem({ title: 'Chili', url: 'https://example.com/chili', kind: 'recipe',
    userFields: ['details'], details: { ingredients: [], steps: [], source: 'you' } }));
  assert.equal(wantsWebRecipe(item), false);
  for (const kind of ['recipe', 'workout']) {
    const result = planUnderstanding(item, { kind, title: '', confidence: 1, details: { ingredients: ['beans'] } });
    assert.equal(result.kind, 'recipe');
    assert.equal(result.patch.details, undefined);
  }
});

test('manual exercise names bypass extraction filters and retain numeric ranges', () => {
  const item = makeItem({ title: 'Routine', url: 'https://example.com/workout', kind: 'workout',
    userFields: ['details'], details: { exercises: [{ name: '深蹲', reps: 8, repsMax: 12 }], source: 'you' } });
  assert.equal(item.details.exercises[0].name, '深蹲');
  assert.equal(item.details.exercises[0].repsMax, 12);
});
