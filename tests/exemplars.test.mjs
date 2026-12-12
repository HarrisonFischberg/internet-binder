// Lab only (categorizer.js LAB.exemplars): past saves kept whole, so the saves most like a new one can
// vote. Off in the app (not in SHIPPED); these check the store stays bounded and follows moves and merges.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setSorterLab, SHIPPED, emptyPrefs, learnFromCorrection, learnFromSaves, forgetCollection, exemplarVote, classify } from '../keepsake/src/shared/categorizer.js';

const post = (id, caption, creator = '') => ({ id, title: caption.split(/[.!?]/)[0], url: `https://www.instagram.com/p/${id}/`, instagram: { caption, creator, hashtags: [...caption.matchAll(/#(\w+)/g)].map((m) => m[1]) } });

test('exemplars are kept only with the lab switch, bounded, and replaced when a save moves again', () => {
  try {
    assert.equal(learnFromSaves([{ ...post('a', 'Sourdough starter feeding #sourdough #bread'), collectionId: 'food' }], emptyPrefs()).exemplars, undefined);
    setSorterLab({ exemplars: true, exCap: 3 });
    let prefs = learnFromSaves([1, 2, 3, 4].map((n) => ({ ...post(`p${n}`, `Sourdough loaf number ${n} crumb shot #sourdough #bread`), collectionId: 'food' })), emptyPrefs());
    assert.equal(prefs.exemplars.length, 3);
    assert.deepEqual(prefs.exemplars.map((e) => e.i), ['p2', 'p3', 'p4']);
    prefs = learnFromCorrection(post('p3', 'Sourdough loaf number 3 crumb shot #sourdough #bread'), 'food', 'baking', prefs);
    assert.deepEqual(prefs.exemplars.map((e) => [e.i, e.c, e.w || 0]), [['p2', 'food', 0], ['p4', 'food', 0], ['p3', 'baking', 1]]);
    const merged = forgetCollection(prefs, 'baking', 'food');
    assert.ok(merged.exemplars.every((e) => e.c === 'food'));
    assert.equal(forgetCollection(prefs, 'baking').exemplars.length, 2);
  } finally {
    setSorterLab(SHIPPED);
  }
});

test('the nearest past saves vote; one shared word is not a likeness', () => {
  try {
    setSorterLab({ exemplars: true });
    const prefs = learnFromSaves([
      { ...post('a', 'Ranch house kitchen remodel reveal #remodel #farmhouse'), collectionId: 'home' },
      { ...post('b', 'Farmhouse sink install before and after #remodel #farmhouse'), collectionId: 'home' },
      { ...post('c', 'Tomato seedlings hardening off #garden #seedlings'), collectionId: 'garden' },
    ], emptyPrefs());
    const cands = [{ id: 'home' }, { id: 'garden' }];
    const v = exemplarVote(post('q', 'Our farmhouse remodel bathroom week #remodel #farmhouse'), prefs.exemplars, cands);
    assert.equal(v.best[0], 'home');
    assert.equal(exemplarVote(post('r', 'Seedlings for a friend, nothing else in common here'), prefs.exemplars, cands), null);
    // A collection that no longer exists has no vote.
    assert.equal(exemplarVote(post('q', 'Our farmhouse remodel bathroom week #remodel #farmhouse'), prefs.exemplars, [{ id: 'garden' }]), null);
    // With every switch on, classify still answers the same shape.
    setSorterLab({ exemplars: true, exRerank: 0.5, exVeto: 0.6, exBoost: 8, exSmooth: 0.5 });
    const cl = classify(post('q', 'Our farmhouse remodel bathroom week #remodel #farmhouse'), { collections: [{ id: 'home', name: 'Home' }, { id: 'garden', name: 'Garden' }], prefs });
    assert.ok(Array.isArray(cl.alternatives));
  } finally {
    setSorterLab(SHIPPED);
  }
});
