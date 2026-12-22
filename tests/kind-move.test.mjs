// Moving a post into or out of a Lifestyle view, as the iPhone's picker does it, teaches what posts like it are.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../tools/perf/native.mjs';

const res = new URL('../ios/KeepsakeKit/Sources/KeepsakeKit/Resources/', import.meta.url);
const src = { coreSrc: readFileSync(new URL('keepsake-core.js', res), 'utf8'), bridgeSrc: readFileSync(new URL('ios-bridge.js', res), 'utf8') };

test('views.put teaches the kind both ways', async () => {
  const path = join(tmpdir(), `ib-kind-move-${process.pid}.sqlite`);
  const wipe = () => { for (const s of ['', '-wal', '-shm']) rmSync(path + s, { force: true }); };
  wipe();
  const env = open(path, src);
  try {
    await env.call('store.init');
    const post = { url: 'https://www.instagram.com/reel/KindMove123/', title: 'Kettlebell windmill flow', description: 'Kettlebell windmill flow', kind: 'link',
      instagram: { caption: 'Kettlebell windmill flow', creator: 'coach.example', hashtags: [] } };
    const item = await env.call('store.addItem', [post]);
    await env.call('views.put', [[item.id], 'kind:workout']);
    let kinds = (await env.call('store.getPrefs')).learnedKinds;
    assert.ok(kinds.kettlebell?.workout > 0, 'moving into Workouts teaches workout');
    const before = kinds.kettlebell.link || 0;
    const [col] = await env.call('store.getCollections');
    await env.call('views.put', [[item.id], col.id]);
    kinds = (await env.call('store.getPrefs')).learnedKinds;
    assert.ok((kinds.kettlebell?.link || 0) > before, 'moving it to a collection teaches that it is not one');
    assert.equal((await env.call('store.getItem', [item.id])).collectionId, col.id);
  } finally { env.db.close(); wipe(); }
});
