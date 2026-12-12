// Every answer the sorter gives on the wide and challenge fixtures (tools/qa/fixtures), cold and after
// learning the wide cases, with the words it learns from each: what tests/sorter-shipped.test.mjs compares
// between one set of switches and another, or against a hash taken from an earlier build.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { sharedProduct } from '../../tools/qa/lib/firstpass.mjs';

const fixture = (f) => JSON.parse(readFileSync(new URL(`../../tools/qa/fixtures/${f}`, import.meta.url), 'utf8'));

export function sorterAnswers(cat) {
  const out = [];
  const wide = fixture('firstpass-wide.json');
  const challenge = fixture('firstpass-challenge.json');
  const byName = new Map(wide.library.collections.map((c) => [c.name, c.id]));
  const saves = wide.cases.map((c) => {
    const a = c.expected.accept[0] || {};
    return { ...sharedProduct(c.evidence, 'page'), collectionId: (a.collection && byName.get(a.collection)) || null, kind: a.kind || 'link' };
  });
  const learned = cat.learnFromSaves(saves, cat.emptyPrefs());
  const { termStyle, ...words } = learned; // the marker only says how the words are written
  out.push(JSON.stringify(words));
  for (const [data, prefsList] of [[wide, [wide.library.prefs || cat.emptyPrefs(), learned]], [challenge, [null]]]) {
    for (const c of data.cases) {
      const lib = c.library || data.library;
      const p = sharedProduct(c.evidence, 'page');
      out.push(JSON.stringify(cat.salientTerms(p)));
      for (const prefs of prefsList) out.push(JSON.stringify(cat.classify(p, { collections: lib.collections, prefs: prefs || lib.prefs || cat.emptyPrefs(), now: Date.parse('2026-12-12T12:00:00Z') })));
    }
  }
  return out;
}
export const hashOf = (answers) => createHash('sha256').update(answers.join('\n')).digest('hex').slice(0, 16);
