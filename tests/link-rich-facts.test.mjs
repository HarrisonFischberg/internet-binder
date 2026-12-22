import test from 'node:test';
import assert from 'node:assert/strict';
import { pageFacts, parseLink, mergeLinkRead, stockStatus } from '../keepsake/src/shared/linkReader.js';

const ld = (obj) => `<script type = "application/ld+json">${JSON.stringify(obj)}</script>`;
const ref = (id) => ({ '@id': '#' + id });

test('a selected variant keeps its own purchase link, offer, images and useful specs', () => {
  const url = 'https://outfit.example/coat?variant=s&utm_source=share';
  const page = '<link rel="canonical" href="/coat">' + ld({
    '@type': 'ProductGroup', name: 'Rain shell', material: 'Cotton', hasVariant: [
      { url: '/coat?variant=m', size: 'M', offers: { price: 88 } },
      { url: '/coat?variant=s', size: 'S', color: 'Navy', sku: 'N-S', description: 'Folds into its own pocket',
        image: [{ url: '/front.jpg' }, '/back.jpg'], additionalProperty: { name: 'Pockets', value: 3 },
        offers: { priceSpecification: { price: '69,90', priceCurrency: 'eur' }, availability: 'https://schema.org/PreOrder' } },
    ],
  });
  const p = mergeLinkRead({ url }, parseLink({ page }, url));
  assert.equal(p.url, url);
  assert.equal(p.price, 69.9);
  assert.equal(p.currency, 'EUR');
  assert.ok(!p.availability);
  assert.equal(p.sku, 'N-S');
  assert.equal(p.description, 'Folds into its own pocket');
  assert.deepEqual(p.images, ['https://outfit.example/front.jpg', 'https://outfit.example/back.jpg']);
  assert.deepEqual(Object.fromEntries(p.specs.map((s) => [s.label, s.value])), { Colour: 'Navy', Material: 'Cotton', Size: 'S', Pockets: '3' });
  assert.equal(stockStatus('https://schema.org/SoldOut'), 'out_of_stock');
  assert.equal(stockStatus('in stock'), 'in_stock');
  assert.equal(stockStatus('BackOrder'), '');
});

test('article graph fills missing byline and photo without overwriting existing media', () => {
  const url = 'https://reader.example/story';
  const page = ld({ '@graph': [
    { '@type': 'NewsArticle', headline: 'Today', author: ref('writer'), image: ref('photo'), description: 'Local news coverage.' },
    { '@type': 'Person', ...ref('writer'), name: 'J. Parker' },
    { '@type': 'ImageObject', ...ref('photo'), contentUrl: '/cover.jpeg' },
  ] });
  const p = mergeLinkRead({ url, media: { wordCount: 510 } }, parseLink({ page }, url));
  assert.equal(p.media.author, 'J. Parker');
  assert.equal(p.media.wordCount, 510);
  assert.equal(p.image, 'https://reader.example/cover.jpeg');
  assert.equal(p.description, 'Local news coverage.');
  assert.equal(pageFacts('<title>Plain text</title>', url).image, '');
});

test('main venue resolves linked location data and relative menu, not a sibling branch', () => {
  const url = 'https://bistro.example/north';
  const graph = [
    { '@type': 'Restaurant', name: 'South' },
    { '@type': 'https://schema.org/CafeOrCoffeeShop', ...ref('north'), name: 'North', address: ref('address'), geo: ref('pin'), hasMenu: '/menu' },
    { '@type': 'PostalAddress', ...ref('address'), streetAddress: '1 North Street' },
    { '@type': 'GeoCoordinates', ...ref('pin'), latitude: 44, longitude: -81 },
  ];
  assert.equal(pageFacts(ld(graph), url).place, null);
  const facts = pageFacts(ld([{ '@type': 'WebPage', mainEntity: ref('north') }, ...graph]), url);
  assert.equal(facts.title, 'North');
  assert.equal(facts.place.address.streetAddress, '1 North Street');
  assert.equal(facts.place.geo.longitude, -81);
  assert.equal(facts.place.hasMenu, 'https://bistro.example/menu');
  assert.equal(facts.place['@type'], 'CafeOrCoffeeShop');
});

test('business contact tags and trail pages work without separate social previews', () => {
  const page = '<meta property="business:contact_data:street_address" content="52 West St"><meta property="business:contact_data:locality" content="Salem">';
  assert.equal(pageFacts(page).place.address.addressLocality, 'Salem');
  const trail = ld({ '@type': 'HikingTrail', name: 'Pine Loop', geo: { latitude: 44, longitude: -81 } });
  assert.equal(pageFacts(trail).place.name, 'Pine Loop');
});
