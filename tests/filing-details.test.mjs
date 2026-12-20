import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { createStore, memoryBackend, memoryRecordBackend } from '../keepsake/src/shared/storage.js';
import { saveCapture } from '../keepsake/src/shared/capture.js';
import { planProduct } from '../keepsake/src/shared/understand.js';
import { searchFields, scoreFields } from '../keepsake/src/shared/search.js';

const extract = readFileSync(new URL('../keepsake/src/extract/extract.js', import.meta.url), 'utf8');
async function savePage(html, url) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  try {
    const store = createStore(memoryBackend(), memoryRecordBackend());
    const result = await saveCapture(store, JSON.parse(JSON.stringify(dom.window.eval(extract))), { instant: true });
    return store.getItem(result.item.id);
  } finally { dom.window.close(); }
}

test('live page to storage keeps the selected variant and searchable specs through a partial AI answer', async () => {
  const url = 'https://store.example/shell?variant=2&utm_source=share';
  const item = await savePage(`<link rel="canonical" href="/shell">
    <script type="application/ld+json">{"@type":"ProductGroup","name":"Shell","brand":"Alpine","hasVariant":[
      {"@type":"Product","url":"/shell?variant=1","offers":{"price":99}},
      {"@type":"Product","url":"/shell?variant=2","size":"XL","color":"Violet","sku":"AX-2",
       "offers":{"price":"69,90","priceCurrency":"EUR","availability":"https://schema.org/InStock"}}
    ]}</script>`, url);
  assert.equal(item.url, url);
  assert.equal(item.price, 69.9);
  assert.equal(item.details.availability, 'in_stock');
  assert.ok(scoreFields(searchFields(item), 'Violet Alpine AX-2 XL'));
  const { patch } = planProduct(item, { summary: 'A lightweight shell', confidence: 0.35 });
  assert.equal(patch.details.shopUrl, url);
  assert.deepEqual(patch.details.specs, item.details.specs);
});

test('live venue graph stores the selected branch, searchable address and direct menu', async () => {
  const item = await savePage(`<script type="application/ld+json">{"@graph":[
    {"@type":"WebPage","mainEntity":{"@id":"#north"}},
    {"@type":"CafeOrCoffeeShop","name":"South","address":"321 Main Street"},
    {"@id":"#north","@type":"CafeOrCoffeeShop","name":"North","hasMenu":"/menu","address":{"@id":"#a"}},
    {"@type":"PostalAddress","@id":"#a","streetAddress":"12 Pine St","addressLocality":"Denver","addressRegion":"CO","postalCode":"80202"}
  ]}</script>`, 'https://example.org/coffee');
  assert.equal(item.title, 'North');
  assert.equal(item.details.menuUrl, 'https://example.org/menu');
  assert.ok(scoreFields(searchFields(item), 'coffee pine CO 80202'));
});
