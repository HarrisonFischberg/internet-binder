// Hashtag splitting (sorter lab, categorizer.js "hashtags (lab)"): a squashed tag read as its words,
// and the shipped sorter unchanged while the lab switches are off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { segmentHashtag, classify, setSorterLab, SHIPPED, salientTerms } from '../keepsake/src/shared/categorizer.js';

test('squashed hashtags split into their words, from the built-in vocabulary', () => {
  assert.deepEqual(segmentHashtag('mealprepideas'), ['meal', 'prep', 'ideas']);
  assert.deepEqual(segmentHashtag('#legday'), ['leg', 'day']);
  assert.deepEqual(segmentHashtag('claudecode'), ['claude', 'code']);
  assert.deepEqual(segmentHashtag('dogsoftiktok'), ['dogs', 'of', 'tiktok']);
  assert.deepEqual(segmentHashtag('acrylicpainting'), ['acrylic', 'painting']);
  assert.deepEqual(segmentHashtag('meal_prep'), ['meal', 'prep']);
});

test('a word, an unreadable tag or a split that tells nothing stays whole', () => {
  for (const t of ['travel', 'vanlife', 'potatoes', 'relatable', 'therapist', 'mexico', 'fyp']) assert.equal(segmentHashtag(t), null, t);
});

test('words of your own split a tag the built-in words cannot', () => {
  assert.equal(segmentHashtag('zorbleflips'), null);
  assert.deepEqual(segmentHashtag('zorbleflips', (w) => w === 'zorble' || w === 'flips'), ['zorble', 'flips']);
});

test('with the lab switches off (the engine before SHIPPED), sorting and learning are exactly as before', () => {
  const post = {
    title: 'Glute day', host: 'www.instagram.com', isInstagram: true,
    instagram: { caption: 'Glute day #legday #mealprepideas #fyp', creator: 'coach', hashtags: ['legday', 'mealprepideas', 'fyp'] },
  };
  const ctx = { collections: [{ id: 'f', name: 'Food' }, { id: 'w', name: 'Fitness' }], prefs: {} };
  setSorterLab({});
  const before = [JSON.stringify(classify(post, ctx)), JSON.stringify(salientTerms(post))];
  setSorterLab({ hashtagField: true, hashtagSegment: true, hashtagGeneric: true, hashtagLearn: true });
  const lab = JSON.stringify(salientTerms(post));
  setSorterLab({});
  assert.deepEqual([JSON.stringify(classify(post, ctx)), JSON.stringify(salientTerms(post))], before);
  assert.ok(lab.includes('meal prep'), lab);
  setSorterLab(SHIPPED);
});
