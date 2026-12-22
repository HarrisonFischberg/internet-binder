import test from 'node:test';
import assert from 'node:assert/strict';
import { captureFacts } from '../keepsake/src/shared/capture.js';
import { placeFromMapsUrl, detailsForKind, sanitizeDetails } from '../keepsake/src/shared/kinds.js';
import { placeState, placeNamed } from '../keepsake/src/shared/places.js';

test('Maps shares and later moves preserve the correct branch and true pin', () => {
  const url = 'https://maps.apple.com/place?name=Branch+Cafe&address=12+Main+St%2C+Denver%2C+CO+80202%2C+USA&coordinate=39.74,-104.99&ll=39,-105';
  const item = { url, title: url };
  const { kind, details } = captureFacts(item);
  assert.equal(kind, 'place');
  assert.equal(item.title, 'Branch Cafe');
  assert.deepEqual([details.address, details.locality, details.region, details.postalCode, details.country, details.lat, details.lng],
    ['12 Main St', 'Denver', 'CO', '80202', 'USA', 39.74, -104.99]);
  assert.equal(detailsForKind('place', { url }).details.postalCode, '80202');
  assert.equal(placeFromMapsUrl('https://www.google.com/maps/place/Branch+Cafe/@39,-104,17z').lat, null);
  assert.equal(placeFromMapsUrl('https://www.google.com/maps/place/%E0%A4%A'), null);
  assert.equal(placeFromMapsUrl('https://maps.google.com/?q=12.3,45.6').lat, 12.3);
});

test('short Google Maps link uses the venue card without inventing coordinates', () => {
  const item = { url: 'https://maps.app.goo.gl/abcde', title: 'Rose Cafe · 12 Main St, Portland, OR 97209', description: '★★★★★ · Coffee shop' };
  const { kind, details } = captureFacts(item);
  assert.equal(kind, 'place');
  assert.equal(item.title, 'Rose Cafe');
  assert.deepEqual([details.locality, details.category, details.postalCode], ['Portland', 'Coffee shop', '97209']);
  assert.equal(placeNamed({ title: 'Apple Maps' }), false);
  assert.equal(placeNamed({ title: '茶屋' }), true);
});

test('structured venue details persist with safe links and preserve user titles', () => {
  const place = { '@type': 'CafeOrCoffeeShop', name: 'Branch Cafe', address: '10 Main St, Austin, TX 78701',
    url: 'https://cafe.example/', hasMenu: { url: 'https://cafe.example/menu' }, telephone: ['123', '456'] };
  const item = { title: 'Welcome', place };
  const { kind, details } = captureFacts(item);
  assert.equal(kind, 'place');
  assert.equal(item.title, 'Branch Cafe');
  const d = sanitizeDetails(kind, details);
  assert.deepEqual([d.locality, d.phone, d.website, d.menuUrl], ['Austin', '123', place.url, place.hasMenu.url]);
  assert.equal(sanitizeDetails(kind, { menuUrl: 'javascript:fail()' }).menuUrl, undefined);
  const custom = { place, title: 'My breakfast spot', userFields: ['title'] };
  captureFacts(custom);
  assert.equal(custom.title, 'My breakfast spot');
});

test('AllTrails offline shares identify individual trails and their state', () => {
  const item = { url: 'https://www.alltrails.com/trail/us/colorado/bear-lake-loop', sparse: true };
  const { kind, details } = captureFacts(item);
  assert.equal(kind, 'place');
  assert.equal(item.title, 'Bear Lake Loop');
  assert.equal(details.category, 'Hiking trail');
  assert.equal(placeState({ details }).code, 'CO');
  assert.equal(captureFacts({ url: 'https://www.alltrails.com/explore', price: null, sparse: true }).kind, 'link');
});

test('the business name and ZIP survive a three-line social caption', () => {
  const item = { isInstagram: true, title: 'The best coffee in town!', description: '📍 Coffee 42\n10 Main St\nDenver, CO 80202' };
  const { kind, details } = captureFacts(item);
  assert.equal(kind, 'place');
  assert.equal(item.title, 'Coffee 42');
  assert.deepEqual([details.address, details.locality, details.region, details.postalCode], ['10 Main St', 'Denver', 'CO', '80202']);
});

test('a chain branch in the wrong state or on the wrong street cannot be auto-confirmed', async () => {
  const { placeClues, resolvePlace } = await import('../keepsake/src/shared/placeResolve.js');
  const clues = placeClues({ title: 'Branch Cafe', details: { address: '12 Main St', locality: 'Portland', region: 'OR' } });
  const branch = { name: 'Branch Cafe', address: '12 Main St', locality: 'Portland', region: 'Oregon' };
  const match = (overrides) => resolvePlace(clues, { osm: [{ ...branch, ...overrides }] }).outcome;
  assert.equal(match({}), 'verified');
  assert.equal(match({ region: 'ME' }), 'review');
  assert.equal(match({ address: '22 Main St' }), 'review');
});

test('a map card with an address also keeps the precise pin from the shared link', () => {
  const item = {
    url: 'https://www.google.com/maps/place/Elm+Coffee/@40,-110,10z/data=!3d39.7!4d-104.9',
    place: { '@type': 'CafeOrCoffeeShop', name: 'Elm Coffee', address: { streetAddress: '42 Elm Road' } },
  };
  const { details } = captureFacts(item);
  assert.deepEqual([details.lat, details.lng, details.address], [39.7, -104.9, '42 Elm Road']);
});

test('a web listing cannot borrow the pin of a different branch in the same city', async () => {
  const { checkCandidate, placeClues } = await import('../keepsake/src/shared/placeResolve.js');
  const clues = placeClues({ title: 'Central', details: { locality: 'Denver', region: 'CO' } });
  const candidate = { source: 'web', name: 'Central', locality: 'Denver', address: '20 Elm St' };
  const osm = [{ name: 'Central', raw: { city: 'Denver', road: 'Elm Street', house_number: '10' }, lat: 39, lng: -105 }];
  assert.equal(checkCandidate(candidate, clues, { osm }).pin, null);
});
