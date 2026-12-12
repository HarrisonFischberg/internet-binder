// The switches the app ships (categorizer.js SHIPPED) are the lab's r2-nb-soft, and the lab's `base` ({})
// is still the engine from before they shipped, so before/after comparisons stay honest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as cat from '../keepsake/src/shared/categorizer.js';
import { VARIANTS } from '../tools/qa/sorter-variants.mjs';
import { sorterAnswers, hashOf } from './helpers/sorter-answers.mjs';

// Before anything here calls setSorterLab: the engine exactly as the app loads it.
const fresh = sorterAnswers(cat);

// The same answers from categorizer.js at 34d01f8 (LAB empty, before SHIPPED), by tests/helpers/sorter-answers.mjs.
const BEFORE_SHIPPED = 'd847d643d0bc59ad';

test('SHIPPED is the r2-nb-soft variant, switch for switch, and the lab names it `shipped`', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(cat.SHIPPED)), VARIANTS['r2-nb-soft']);
  assert.equal(VARIANTS.shipped, cat.SHIPPED);
  assert.ok(Object.isFrozen(cat.SHIPPED) && Object.isFrozen(cat.SHIPPED.lesson));
  assert.deepEqual(JSON.parse(JSON.stringify(cat.LAB)), VARIANTS['r2-nb-soft'], 'what the app starts with');
});

test('the app engine answers exactly as the lab’s r2-nb-soft on the wide and challenge fixtures', () => {
  try {
    cat.setSorterLab(VARIANTS['r2-nb-soft']);
    const lab = sorterAnswers(cat);
    assert.equal(lab.length, fresh.length);
    const diff = lab.findIndex((a, i) => a !== fresh[i]);
    assert.equal(diff, -1, diff >= 0 ? `#${diff}\n  app ${fresh[diff]}\n  lab ${lab[diff]}` : '');
    assert.notEqual(hashOf(fresh), BEFORE_SHIPPED, 'and not as the engine before it');
  } finally {
    cat.setSorterLab(cat.SHIPPED);
  }
});

test('setSorterLab({}) is the engine before SHIPPED, answer for answer; SHIPPED brings the app engine back', () => {
  try {
    cat.setSorterLab({});
    assert.equal(hashOf(sorterAnswers(cat)), BEFORE_SHIPPED);
  } finally {
    cat.setSorterLab(cat.SHIPPED);
  }
  assert.deepEqual(sorterAnswers(cat), fresh);
});
