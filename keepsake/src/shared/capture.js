// Internet Binder capture rules: what a page (or a share) becomes when you save it. Its kind and that kind's
// details, where it's filed, and the save itself. Shared by the Chrome extension's background worker
// and the iOS Share Extension (through JavaScriptCore), so a page saved on either is the same save.
// Pure apart from the store passed in; the after-save work (AI tidy, Lifestyle fill-in) is the caller's,
// through the enrich/fill hooks.

import { classify, learnFromCorrection, learnedKindOf, isSocialHost, AUTO_FILE_CONFIDENCE } from './categorizer.js';
import { parsePrice, sanitizeText, sanitizeUrl, nowIso, prettyRetailer, hostnameOf } from './util.js';
import { parsePostBundle } from '../instagram/post.js';
import { isXPost, parseXPost, xPostRecord, xPostUrl } from './xPost.js';
import { parseLink, mergeLinkRead, productSpecs, stockStatus } from './linkReader.js';
import { screenshotFacts } from './screenshot.js';
import { isKind, kindInfo, hasOwnView, kindChangePatch, shoppingKindFor, detailsForKind, sanitizeDetails, placeFromText, addressFromLine, genericTitle, kindFromSchemaTypes, recipeFromSchema, recipeFromText, workoutFromText, looksLikeWorkout, isWorkoutPost, isRecipePost, recipeOrWorkout, placeFromSchema, placeFromMapsUrl, placeFromProfile, placeFromHome, videoPlatform, videoFromCapture, articleFromCapture, isYouTube, titleSite, mediaFromSchema, bookFromSchema } from './kinds.js';
import { stateCode } from './places.js';
import { guessTopics, hasTopic } from './topics.js';
import { aiAvailable, usableKey } from '../ai/provider.js';
import { makeItem } from './storage.js';
import { normalizeUrl } from './url.js';

// Lifestyle kinds whose details are filled in after the save (AI or Lookups, when turned on).
export const FILLED_KINDS = ['place', 'media', 'book', 'recipe', 'workout'];
const MUSIC_TYPE = /^music\.(song|album|playlist|musician)$/i;

// Match only known music routes. No page read or catalog query is needed.
function musicType(url) {
  const spotify = String(url || '').match(/^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album)\/[a-z0-9]{10,30}(?:[/?#]|$)/i);
  if (spotify) return 'music.' + (spotify[1].toLowerCase() === 'track' ? 'song' : spotify[1].toLowerCase());
  const apple = String(url || '').match(/^https?:\/\/music\.apple\.com\/(?:[a-z]{2}\/)?(album|song)\/(?:[^/?#]+\/)?\d+\/?(?:\?([^#]*))?(?:#.*)?$/i);
  if (apple) return apple[1].toLowerCase() === 'song' || /(?:^|&)i=\d+(?:&|$)/.test(apple[2] || '') ? 'music.song' : 'music.album';
  return '';
}

// Accept one complete offer, not a dollar amount in a review, comparison or list.
// Save the source post and the linked listing separately. Never fetch the listing here.
function captionOffer(product) {
  if (!(product.isInstagram || product.isXPost) || product.instagram?.products?.length) return null;
  const text = String(product.instagram?.caption || product.description || '').trim();
  const m = text.match(/^(?:shop|buy|get)\s+(?:(?:this|these|the)\s+)?([\p{L}][\p{L} \d'-]{2,70}?)\s+for\s+([$£€]\s*\d{1,6}(?:\.\d{2})?)\s+(?:at|from|on)\s+(https?:\/\/[^\s]+)$/iu);
  if (!m || /\b(?:or|and|off|discount|save|from|gift card|shipping|credit|subscription|month|year)\b/i.test(m[1])) return null;
  const shopUrl = sanitizeUrl(m[3].replace(/[.,!…]+$/u, ''));
  const price = parsePrice(m[2]);
  if (!shopUrl || isSocialHost(hostnameOf(shopUrl)) || !price?.amount) return null;
  return { shopUrl, shopTitle: m[1], ...price };
}

export function normalizeProduct(raw) {
  const p = { ...(raw || {}) };
  // An Instagram post: read its own caption, creator and location (src/instagram/post.js) and keep them,
  // so the save knows what the post says even when the page's title is just "Instagram".
  if (p.isInstagram && p.igBundle && !p.instagram) {
    const post = parsePostBundle(p.igBundle, p.canonicalUrl || p.url);
    if (post.ok || post.location) {
      p.instagram = { caption: post.caption, creator: post.creator, location: post.location || p.igLocation?.name || '', hashtags: post.hashtags, postedAt: post.postedAt, links: post.links, products: post.products,
        place: post.place, originalImage: post.image, linkInBio: post.linkInBio, postType: post.type };
      if (!p.image && post.image) p.image = post.image;
      if (!p.hashtags?.length && post.hashtags.length) p.hashtags = post.hashtags;
      // One explicit tag can name an otherwise unnamed share. Never pick a winner
      // from a carousel, turn the whole post into a listing or replace its URL.
      if (post.products.length === 1 && !post.caption && (!p.title || genericTitle(p.title) || p.title === p.url)) p.title = post.products[0].name;
      if (post.caption && (!p.description || p.description.length < post.caption.length || p.description === p.igBundle.meta?.['og:description'])) p.description = post.caption;
      if (post.location && !p.igLocation?.name) p.igLocation = { name: post.location };
    }
  }
  delete p.igBundle;
  // A post on X: its text, creator, date, pictures and links from X's embed data (src/shared/xPost.js),
  // kept in the same post record an Instagram post has, so the rest of the app reads both alike.
  if (!p.isXPost && isXPost(p.canonicalUrl || p.url)) p.isXPost = true;
  if (p.isXPost && p.xBundle && !p.instagram) {
    const post = parseXPost(p.xBundle, p.canonicalUrl || p.url);
    if (post.ok) {
      p.instagram = xPostRecord(post);
      if (post.caption && (!p.description || p.description.length < post.caption.length)) p.description = post.caption;
      if (!p.title || genericTitle(p.title) || /^\S+ on X\b|\bon X: |^X$/.test(p.title) || p.title === p.url) p.title = post.title;
      if (post.image && !p.image) p.image = post.image;
      if (post.images.length && !p.images?.length) p.images = post.images;
      if (post.hashtags.length && !p.hashtags?.length) p.hashtags = post.hashtags;
    } else p.xRead = 'none';
  }
  if (p.isXPost) {
    const clean = xPostUrl(p.canonicalUrl || p.url);
    if (clean) { p.url = clean; p.canonicalUrl = clean; }
    if (!p.retailer) p.retailer = 'X';
  }
  delete p.xBundle;
  // A link shared from another app (TikTok, YouTube, Reddit, Bluesky, Pinterest, Threads, Facebook, or any
  // page): what the site publishes about it (src/shared/linkReader.js). A post keeps the same post record.
  if (p.linkBundle && !p.isInstagram && !p.isXPost) Object.assign(p, mergeLinkRead(p, parseLink(p.linkBundle, p.linkUrl || p.canonicalUrl || p.url)));
  if (p.specFields) {
    const specs = productSpecs(p.specFields);
    if (specs.length) p.specs = specs;
    delete p.specFields;
  }
  delete p.linkBundle;
  delete p.linkUrl;
  // A screenshot: what its text, read on the device, says it is (src/shared/screenshot.js).
  if (p.ocr) {
    const { text, ...facts } = screenshotFacts(p.ocr);
    p.isScreenshot = true;
    if (text) Object.assign(p, facts);
    // Nothing but the clock and buttons in it: a picture, not a save named "9:41".
    else { p.title = 'Picture'; delete p.description; }
  }
  delete p.ocr;
  // Keep the published media type available to the normal collection scorer.
  // A streaming service can also carry podcasts, so its name alone is insufficient.
  if (!p.media?.ogType || p.media.ogType === 'music') {
    const type = musicType(p.canonicalUrl || p.url);
    if (type) p.media = { ...p.media, ogType: type };
  }
  if (!p.schemaCategory && MUSIC_TYPE.test(p.media?.ogType)) p.schemaCategory = p.media.ogType.replace('.', ' ');
  if (p.price === null || p.price === undefined || p.price === '' || Number.isNaN(Number(p.price))) {
    const parsed = parsePrice(p.priceText || p.price, p.currency);
    if (parsed) {
      p.price = parsed.amount;
      p.currency = p.currency || parsed.currency;
    } else {
      p.price = null;
    }
  } else if (typeof p.price === 'string') {
    const parsed = parsePrice(p.price, p.currency);
    p.price = parsed ? parsed.amount : null;
    p.currency = p.currency || (parsed ? parsed.currency : '');
  }
  p.currency = sanitizeText(p.currency, 8).toUpperCase();
  return p;
}

// What a video, article or link is about, guessed locally from its title, channel or site and description.
export function topicsFor(kind, product, details) {
  if (!['video', 'article', 'link'].includes(kind)) return {};
  const topics = guessTopics({ title: product.title, channel: details.channel || details.siteName || product.siteName || '', description: product.description, hashtags: product.hashtags });
  if (MUSIC_TYPE.test(product.media?.ogType) && !topics.includes('Music')) {
    topics.unshift('Music');
    topics.splice(3);
  }
  return topics.length ? { topics, topicsBy: 'guess' } : {};
}

// Why a save of this kind went where it did (shown as the categorization reason).
const KIND_REASON = {
  recipe: (d) => (d.ingredients?.length ? `Recipe: ${d.ingredients.length} ingredients found` : 'Recipe page'),
  media: (d) => (d.format === 'series' ? 'TV series' : 'Film'),
  book: (d) => (d.author ? `Book by ${d.author}` : 'Book'),
  video: (d) => (d.platform ? `Video on ${d.platform}` : 'Video page'),
  article: (d) => (d.readingMinutes ? `Article, ${d.readingMinutes} min read` : 'Article'),
  place: (d) => (d.locality ? `Place in ${d.locality}` : 'Place page'),
  workout: (d) => (d.exercises?.length ? `Workout: ${d.exercises.length} exercises found` : 'Workout page'),
};

// Exercises from a caption, or from a workout page's list lines. Only when the text talks about
// training too, so a recipe's "2 x 400 g tins" never turns into a workout.
export function workoutOf(product) {
  const about = `${product.title || ''} ${product.description || ''}`;
  if (!looksLikeWorkout(about) && !isWorkoutPost(about)) return null;
  const post = product.isInstagram || product.isXPost || product.isPost || product.isScreenshot;
  const source = post ? 'caption' : 'page';
  // Instagram puts the caption in the page title as well as the description, and either may be cut
  // short: read the longer one first.
  const texts = post ? [product.title, product.description].filter(Boolean).sort((a, b) => b.length - a.length) : [product.description];
  const fromCaption = texts.map((t) => workoutFromText(t, { source })).find(Boolean) || null;
  if (fromCaption) return fromCaption;
  return Array.isArray(product.workoutLines) && product.workoutLines.length ? workoutFromText(product.workoutLines.slice(0, 150).join('\n'), { source: 'page' }) : null;
}

// Only individual trail pages, never searches, lists or reviews. A slug can still
// supply the trail and state when a share arrives offline with just the URL.
function trailPage(product) {
  let u;
  try { u = new URL(product.url); } catch { return null; }
  if (!/^(?:www\.)?alltrails\.com$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?trail\/([^/]+)\/([^/]+)\/([^/]+)\/?$/i);
  if (!m) return null;
  const slug = (part) => part.replace(/-/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const country = /^(?:us|united-states)$/.test(m[1]) ? 'United States' : slug(m[1]);
  const region = slug(m[2]);
  const title = String(product.title || '').split(/\s+[|–—-]\s+|,\s+/)[0].trim();
  const name = !title || /^(?:https?:|(?:www\.)?alltrails\b)/i.test(title) ? slug(m[3]) : title;
  return { name: sanitizeText(name, 120), country, region, category: 'Hiking trail', source: 'page' };
}

const shortMapLink = (url) => /^https?:\/\/(?:maps\.app\.goo\.gl\/|goo\.gl\/maps\/|maps\.apple\.com\/(?:place\?|p\/))[^/?#]/i.test(url || '');

function mapPage(product) {
  const link = placeFromMapsUrl(product.url);
  if (!link && !shortMapLink(product.url)) return null;
  const details = link || { source: 'maps-link' };
  // Public Google Maps cards commonly say "Name · street, city, state ZIP".
  const [title, where] = String(product.title || '').replace(/\s+[-–|]\s+(?:Google|Apple) Maps$/i, '').split(/\s+·\s+/);
  const parsed = addressFromLine(where);
  if (!details.address && parsed?.address && parsed.region && stateCode(parsed.region)) Object.assign(details, parsed);
  if (!details.name && title && !genericTitle(title) && !/^(?:https?:|maps\b|apple maps\b|maps\.app\.)/i.test(title)) details.name = sanitizeText(title, 120);
  const category = String(product.description || '').match(/^[★☆\d.\s()]+\s*·\s*([\p{L} &-]{3,40})$/u);
  if (category) details.category = category[1].trim();
  return details;
}

// The place's address, pin, hours… from the page's structured data, or from a maps link.
export function placeOf(product) {
  const fromPage = placeFromSchema(product.place);
  const trail = trailPage(product);
  const fromLink = mapPage(product);
  if (fromPage) {
    // A map card can publish the street while the URL holds the actual venue pin.
    if (fromLink) {
      if (Number.isFinite(fromLink.lat) && Number.isFinite(fromLink.lng)) {
        fromPage.lat = fromLink.lat;
        fromPage.lng = fromLink.lng;
      }
      fromPage.name = fromLink.name;
      fromPage.category ||= fromLink.category;
    }
    if (typeof product.place.name === 'string' && product.place.name.trim()) fromPage.name = sanitizeText(product.place.name, 120);
    if (trail) {
      fromPage.country ||= trail.country;
      fromPage.region ||= trail.region;
      fromPage.category = trail.category;
      fromPage.name ||= trail.name;
    }
    return fromPage;
  }
  if (trail) return trail;
  if (fromLink) return fromLink;
  // A business's Instagram profile or Facebook page: what its bio and intro say.
  const fromProfile = placeFromProfile(product.profile);
  if (fromProfile) return fromProfile;
  // The page's own address block; its name is the site's ("Saigon Sandwich", not "Home | Saigon Sandwich").
  const pp = product.pagePlace;
  if (pp?.address) {
    // On a site's home page the site's name; elsewhere (a review of one venue) the page title's first part.
    let home = false;
    try { home = new URL(product.url).pathname.replace(/\/+$/, '') === ''; } catch { /* not a URL */ }
    const site = String(product.siteName || '').trim();
    const parts = String(product.title || '').split(/\s+[|–—-]\s+/).map((x) => x.trim()).filter((x) => x && !/^(?:home|welcome|index)$/i.test(x));
    const name = (home && site) || parts[0] || site;
    return { address: pp.address, locality: pp.locality, region: pp.region, postalCode: pp.postalCode, phone: pp.phone, hours: pp.hours, source: 'page', ...(name ? { name } : {}) };
  }
  // A business's home page with no address: its name and area; a lookup finds the rest.
  const fromHome = placeFromHome(product.home);
  if (fromHome) return fromHome;
  // A post or page that names the place in its caption or location tag.
  const { details, title } = detailsForKind('place', { type: product.isInstagram || product.isPost || product.isXPost || product.isScreenshot ? 'instagram' : '', userFields: product.userFields, title: product.title, description: product.description, url: product.url, instagram: { caption: product.instagram?.caption || product.description, location: product.igLocation?.name || product.instagram?.location || '', place: product.instagram?.place } });
  return title ? { ...details, name: title } : details;
}

// A post about AI or code, with nothing about eating, staying or visiting.
const VISIT_WORDS = /\b(?:restaurants?|caf[eé]s?|bars?|bakery|hotel|museum|park|beach|trail|hike|visit|menu|brunch|dinner|eat|drinks?|stay|open (?:daily|until)|hours)\b/i;
const offTopicForPlace = (text) => hasTopic({ description: text }, ['AI', 'Programming']) && !VISIT_WORDS.test(text);

// What a capture is: what the page says about itself first (structured data), then what we can tell.
export function kindOfCapture(product) {
  if (isKind(product.kind)) return product.kind;
  // Anything on YouTube is a video (your choice: one place for everything you save from there).
  if (isYouTube(product.url)) return 'video';
  // A title's page on a film or book site (Letterboxd, IMDb, Goodreads…): a film/show or a book.
  const site = titleSite(product.url);
  if (site) return site.kind;
  if (placeFromMapsUrl(product.url) || shortMapLink(product.url) || trailPage(product)) return 'place';
  const fromTypes = kindFromSchemaTypes(product.schemaTypes);
  // A video or article that lists exercises is a workout; other structured kinds are what they say.
  if ((fromTypes === 'video' || fromTypes === 'article') && workoutOf(product)) return 'workout';
  if (fromTypes && fromTypes !== 'product') return fromTypes;
  if (product.recipe) return 'recipe';
  if (!fromTypes && product.place?.name && placeFromSchema(product.place)) return 'place';
  // An Instagram post or a post on X: a recipe or workout in the caption, a place when it's tagged with
  // a location or names one with 📍; otherwise a link.
  // A screenshot's text is read the same way: it is most often a post, or a page's words with no data.
  if (product.isInstagram || product.isXPost || product.isPost || product.isScreenshot) {
    const found = recipeOrWorkout(product.description, workoutOf(product));
    if (found) return found.kind;
    if (captionOffer(product)) return 'product';
    const about = `${product.title || ''}\n${product.description || ''}`;
    // A location tag is where it was posted from; on a post about AI or code it says nothing about a place.
    if (product.igLocation?.name && !offTopicForPlace(about)) return 'place';
    // A workout whose routine is only in the video: a Workout with no exercises listed (nothing made up).
    if (isWorkoutPost(about)) return 'workout';
    if (placeFromText(product.description) || placeFromText(product.title)) return 'place';
    // A business's profile (an address, or "Donuts · Open 24/7" in its bio).
    if (placeFromProfile(product.profile)) return 'place';
    // A recipe whose recipe is a comment away: a Recipe with no ingredients listed.
    if (isRecipePost(about)) return 'recipe';
    // A pin of a recipe page (its schema.org Recipe came with it).
    if (product.recipe) return 'recipe';
    // A TikTok or a Reddit video is still a video, as it was before its caption was read.
    return product.isPost && videoPlatform(product.url) ? 'video' : 'link';
  }
  if (!fromTypes && product.price === null && !product.priceText && workoutOf(product)) return 'workout';
  if (!fromTypes && product.screen) return 'media';
  if (!fromTypes && product.book) return 'book';
  // A page with a visitable address block: a business's own site, or a review of one venue (Time Out,
  // The Infatuation). It has the address, and opening hours or a phone and "menu", "visit us"…
  // (Prices on the page are its menu, not a product's price.)
  const pp = product.pagePlace;
  // A listing's own "Address" block with its city counts too (a venue review's details).
  if (!fromTypes && pp?.address && (pp.hours?.length || (pp.phone && pp.visit) || (pp.labeled && pp.locality))) return 'place';
  // A Facebook page for a business (its intro has an address, area, category or opening status).
  if (placeFromProfile(product.profile)) return 'place';
  // A business's home page that says what it is (a bakery, a skate shop) and where to find it.
  if (!fromTypes && placeFromHome(product.home)) return 'place';
  // A video site's watch page, or a page that calls itself a video or an article (og:type). Facebook and
  // Instagram call every page a video; only their video addresses are videos.
  const og = String(product.media?.ogType || '').toLowerCase();
  let host = '';
  try { host = new URL(product.url).hostname; } catch { /* not a URL */ }
  if (/(^|\.)(?:facebook|instagram)\.com$/i.test(host) && !/\/(?:watch|videos?|reels?)\b/i.test(product.url)) return 'link';
  if (!fromTypes && (videoPlatform(product.url) || /^video\./.test(og))) return 'video';
  if (!fromTypes && og === 'article') return 'article';
  if (fromTypes === 'product' || product.price !== null || product.priceText) return 'product';
  if (MUSIC_TYPE.test(og)) return 'link';
  // A post on X, Reddit, Pinterest, Threads… with no price and no product data is a post, not a product.
  if (isSocialHost(host)) return 'link';
  return product.sparse ? 'link' : 'product';
}

// What a capture is and its kind's details. Also tidies the product for that kind (a film's year out of
// its title, a maps link's name, no price on anything but a product). Used by the save and by the
// popup's "where would this go?" question, so both agree.
export function captureFacts(product) {
  const kind = kindOfCapture(product);
  const details = kind === 'recipe' ? recipeFromSchema(product.recipe) || recipeFromText(product.description) || {}
    : kind === 'workout' ? workoutOf(product) || {}
      : kind === 'place' ? placeOf(product)
        : kind === 'video' ? videoFromCapture(product.media || {}, product.url)
          : kind === 'media' ? mediaFromSchema(product.screen) || { format: titleSite(product.url)?.format || 'film' }
            : kind === 'book' ? bookFromSchema(product.book) || {}
              : kind === 'article' ? articleFromCapture({ ...(product.media || {}), siteName: product.media?.siteName || product.siteName }) : {};
  // The site's own path knows film from series (Rotten Tomatoes /tv/, TMDB /tv/…) when the data doesn't.
  if (kind === 'media' && titleSite(product.url)?.format && !product.screen) details.format = titleSite(product.url).format;
  // "The Matrix (1999)": the year belongs in the details, not the title.
  if (kind === 'media') {
    const y = String(product.title || '').match(/^(.*\S)\s*\((\d{4})(?:[–-]\s*(?:\d{4})?)?\)\s*$/);
    if (y) {
      product.title = y[1];
      if (!details.year) details.year = Number(y[2]);
    }
  }
  // A maps link's page title is the app's ("Google Maps"); the place's name is in the link.
  if (kind === 'place' && details.name) {
    const fromShare = product.isInstagram || product.isPost || product.isXPost || product.isScreenshot;
    const weak = genericTitle(product.title) || product.title === product.url || /^(?:home|welcome)\b|\|\s*home$/i.test(product.title);
    const identified = product.place?.name || details.source === 'maps-link' || details.category === 'Hiking trail' || product.pagePlace || product.profile || product.home;
    if (!(product.userFields || []).includes('title') && (fromShare || weak || identified)) product.title = details.name;
    delete details.name;
  }
  // A video's site by its own name ("YouTube", not "Youtube" from the address).
  if (kind === 'video' && details.platform) product.retailer = details.platform;
  if (kind === 'product') {
    const offer = captionOffer(product);
    if (offer) {
      if (!product.title || genericTitle(product.title) || product.title === product.description || product.title === product.description?.split(offer.shopUrl)[0].trim()) {
        product.title = offer.shopTitle.replace(/^./, (c) => c.toUpperCase());
      }
      if (product.price == null) {
        product.price = offer.amount;
        product.currency = offer.currency;
      }
      Object.assign(details, { shopUrl: offer.shopUrl, shopTitle: offer.shopTitle, source: 'page' });
    }
  }
  if (kind !== 'product') {
    // A price on a recipe or article page is an ad or a cookbook, not this save's price.
    product.price = null;
    product.priceText = '';
  }
  return { kind, details };
}

// Where a capture goes. Collections are for shopping: the local categorizer files products and links.
// Everything else (recipes, places, videos…) lives in its Lifestyle view and never gets a collection.
export function classifyCapture(product, kind, details, ctx) {
  // Only something to buy may start one of the built-in shopping collections ("Home Decor", "Technology"):
  // a post about a couch-to-5K plan once made a new Home Decor collection for itself.
  const classification = classify(product, kind === 'product' ? ctx : { ...ctx, settings: { ...(ctx.settings || {}), autoCreateCollections: false }, prefs: { ...(ctx.prefs || {}), autoCreateCollections: false } });
  if (hasOwnView(kind)) {
    return { collectionId: null, collectionName: kindInfo(kind).plural, isNew: false, isInbox: false, shelf: kind, confidence: 0.9, alternatives: classification.alternatives || [],
      reason: (KIND_REASON[kind] || (() => kindInfo(kind).label))(details), kind };
  }
  return { ...classification, kind };
}

// The page's own data (what shops and recipe sites publish for search engines) already says what the save
// is and everything its card shows, so it is finished as it is saved: nothing waits on AI and nothing is
// sent to it. A recipe with its ingredients and steps; a place with its street, city and state; a product
// with its name and price that the sorter filed without doubt. Anything less still gets the AI reading
// it got before, and Fix with AI reads any save again when you ask.
export function pageSaysEnough(product, kind, details, classification) {
  if (product.isInstagram || product.isXPost || product.isPost) return false;
  if (kind === 'recipe') return !!product.recipe && details.source === 'page' && (details.ingredients?.length || 0) >= 2 && (details.steps?.length || 0) >= 1;
  if (kind === 'place') return !!product.place && !!(details.address && details.locality && details.region);
  if (kind === 'product') {
    const structured = product.structuredProduct || kindFromSchemaTypes(product.schemaTypes) === 'product';
    return !!structured && !!product.title && !genericTitle(product.title) && product.price !== null && product.price !== undefined
      && !classification.isInbox && classification.confidence >= AUTO_FILE_CONFIDENCE;
  }
  return false;
}

// A product's card, from its own shop page: brand, category, stock, and the page as its shop page.
export function pageProductDetails(product) {
  const url = product.canonicalUrl || product.url || '';
  const crumbs = Array.isArray(product.breadcrumbs) ? product.breadcrumbs.filter(Boolean) : [];
  return sanitizeDetails('product', {
    brand: product.brand || '',
    model: product.sku || '',
    specs: product.specs,
    category: product.schemaCategory || product.productType || (crumbs.length > 1 ? crumbs[crumbs.length - 2] : ''),
    shopUrl: url,
    shopName: product.retailer || product.siteName || prettyRetailer(hostnameOf(url)),
    shopTitle: product.title || '',
    shopDescription: product.description || '',
    availability: stockStatus(product.availability),
    source: 'page',
  });
}

// A picture attached to a URL is supplementary evidence. Keep the URL, page identity,
// caption and populated fields. Never add the raw OCR or a second image to the linked save.
function supplementFromScreenshot(product, base, ocr) {
  if (!ocr || !product.url) return base;
  const shot = normalizeProduct({ ocr, sparse: true });
  const { kind, details } = captureFacts(shot);
  if (kind !== base.kind && (base.kind !== 'link' || product.instagram?.products?.length)) return base;
  const fields = [];
  const merged = { ...base.details };
  if (kind === 'product' && shot.price > 0 && product.price == null && !product.priceText) {
    if (product.currency && product.currency !== shot.currency) return base;
    product.price = shot.price;
    product.currency = shot.currency;
    fields.push('price');
  } else if (kind === 'recipe' || kind === 'workout') {
    for (const key of kind === 'recipe' ? ['ingredients', 'steps'] : ['exercises']) {
      if (!merged[key]?.length && details[key]?.length) {
        merged[key] = details[key];
        fields.push(key);
      }
    }
  }
  if (!fields.length) return base;
  if (!product.title || genericTitle(product.title) || product.title === product.url) product.title = shot.title;
  return { kind, details: { ...merged, source: merged.source || 'screenshot', screenshotFields: fields } };
}

// The save you already have for what was captured, as the caller hears about it; null when it's new.
async function alreadySaved(store, product) {
  const existing = await store.findByUrl(product.canonicalUrl || product.url);
  return existing ? duplicateOf(store, existing) : null;
}

async function duplicateOf(store, existing) {
  const col = existing.collectionId ? await store.getCollection(existing.collectionId) : null;
  return { ok: true, duplicate: true, existing: { id: existing.id, title: existing.title, collectionId: existing.collectionId, collectionName: col ? col.name : '' } };
}

// instant: saved with no preview (on-page button, right-click). Then a local pick below
// AUTO_FILE_CONFIDENCE goes to Review with that pick as the suggestion, like the toolbar.
// deferAi: part of a bulk import (open tabs). Nothing goes to your AI provider now; the save is flagged
// (needsAi) for Run AI on imported saves, which you start yourself.
// confirmed: you were shown where it goes (the toolbar's "Where does it live?") and saved it there.
export async function saveCapture(store, rawProduct, options = {}, hooks = {}) {
  const product = normalizeProduct(rawProduct);
  // A capture is always a new save: an id from the caller (a page's content script) would overwrite that save.
  delete product.id;
  if (!options.force) {
    const duplicate = await alreadySaved(store, product);
    if (duplicate) return duplicate;
  }
  const plan = await planCapture(store, product, options);
  const item = await store.addItem(plan.fields);
  return settleCapture(store, item, plan, options, hooks);
}

// What a capture becomes: every field of its save, and where it goes. Nothing is written except a built-in
// collection the sorter starts for it (bare: not even that). saveCapture and finishCapture both save
// exactly this, so a save written in two steps is the save one step would have made.
async function planCapture(store, product, { collectionId = null, classification: given = null, note = '', instant = false, deferAi = false } = {}, { bare = false } = {}) {
  let [collections, prefs, settings] = await Promise.all([store.getCollections(), store.getPrefs(), store.getSettings()]);
  if (bare) {
    prefs = { ...prefs, autoCreateCollections: false };
    settings = { ...settings, autoCreateCollections: false };
  }
  const attached = product.attachedOCR;
  delete product.attachedOCR;
  let { kind, details } = supplementFromScreenshot(product, captureFacts(product), attached);
  if (product.isScreenshot && details.source === 'caption') details.source = 'screenshot';
  // A post the rules found nothing in: the kind you give posts like it (a mobility tip → Workouts).
  const taught = kind === 'link' && !collectionId ? learnedKindOf(product, prefs) : null;
  if (taught) ({ kind, details } = captureFacts({ ...product, kind: taught.kind }));
  let classification = given || classifyCapture(product, kind, details, { collections, prefs, settings });
  // Only the link came through (Instagram showed its login page): Review, named for what it is, and
  // saying why, rather than a guess from an address. (QA: 0 of 214 link-only shares can be filed right.)
  if (product.isInstagram && kind === 'link' && !product.description && !product.instagram?.caption && !given) {
    if (!product.title) product.title = /\/reels?\//.test(product.url || '') ? 'Instagram reel' : 'Instagram post';
    if (classification.isInbox && !product.instagram?.products?.length) {
      const reason = product.igRead === 'off' ? 'Reading Instagram posts is off in Settings, so only the link was saved'
        : 'Only the link came through. Instagram did not share a caption to sort by.';
      classification = { ...classification, reason };
    }
  }
  if (product.isXPost && kind === 'link' && !product.description && !product.instagram?.caption && !given) {
    if (!product.title || product.title === product.url) product.title = 'Post on X';
    const why = product.xRead === 'off' ? 'Reading posts on X is off in Settings, so only the link was saved'
      : product.xRead === 'none' ? 'X had nothing for this post (it may be deleted or private), so only the link was saved'
        : 'Only the link came through (X didn’t share the post’s text), so there was nothing to sort by';
    if (classification.isInbox) classification = { ...classification, reason: why };
  }
  if (product.isPost && kind === 'link' && !product.description && !product.instagram?.caption && !given) {
    const site = product.retailer || 'the site';
    const why = product.linkRead === 'off' ? 'Reading links you share is off in Settings, so only the link was saved'
      : product.linkRead === 'none' ? `${site} had nothing for this post (it may be deleted or private), so only the link was saved`
        : `Only the link came through (${site} didn’t share the post’s text), so there was nothing to sort by`;
    if (classification.isInbox) classification = { ...classification, reason: why };
  }
  if (taught && !given) classification = { ...classification, reason: `You file posts like this in ${kindInfo(kind).plural} (${taught.words.map((w) => `“${w}”`).join(', ')}, learned)` };

  // With AI on, the save is stored first with the local result and marked "finishing details"; your
  // provider then works out what it is (a product may turn out to be a recipe) and tidies it (tidySave).
  // Nothing waits on the network. Lifestyle saves get the same reading from their fill-in (fillSave).
  const aiWanted = !deferAi && !FILLED_KINDS.includes(kind) && !collectionId && aiAvailable(settings, usableKey(settings, await store.getSecret('aiApiKey')));

  if (instant && !collectionId && !classification.isInbox && classification.confidence < AUTO_FILE_CONFIDENCE) {
    const pick = { collectionId: classification.collectionId, collectionName: classification.collectionName, taxonomyKey: classification.taxonomyKey, isNew: classification.isNew };
    classification = { ...classification, collectionId: null, collectionName: 'Review', taxonomyKey: null, isNew: false, isInbox: true, suggested: pick, reason: `Not sure (${Math.round(classification.confidence * 100)}%) — maybe ${pick.collectionName}: ${classification.reason}` };
  }

  // What the page itself published is enough: saved complete, with no AI reading to wait for or pay for.
  const fromPage = !deferAi && pageSaysEnough(product, kind, details, classification);
  // Filing confidence controls follow-up work, never retention of facts from the merchant.
  // A social offer already has its own separate shop link.
  if (kind === 'product' && !details.shopUrl && !product.isPost && !product.isInstagram && !product.isXPost
      && (product.structuredProduct || kindFromSchemaTypes(product.schemaTypes) === 'product'
        || product.sku || product.specs?.length || product.brand || product.availability)) {
    details = { ...pageProductDetails(product), ...(details.screenshotFields ? { screenshotFields: details.screenshotFields } : {}) };
  }

  let targetId = collectionId;
  if (typeof targetId === 'string' && targetId.startsWith('new:')) {
    const col = await store.ensureCollectionForTaxonomy(targetId.slice(4));
    targetId = col ? col.id : null;
  }
  const userChose = !!targetId && targetId !== classification.collectionId;
  if (!targetId) {
    if (classification.isNew) {
      const col = await store.ensureCollectionForTaxonomy(classification.taxonomyKey);
      targetId = col ? col.id : null;
      if (col) classification = { ...classification, collectionId: col.id, collectionName: col.name };
    } else {
      targetId = classification.collectionId;
    }
  }
  const fields = {
    ...product,
    note,
    collectionId: targetId,
    originalTitle: product.originalTitle || product.title,
    kind,
    details,
    ...topicsFor(kind, product, details),
    captureState: aiWanted && !fromPage ? 'pending' : 'complete',
    ...(fromPage ? { understoodAt: nowIso() } : {}),
    needsAi: !!deferAi,
    confidence: userChose ? 1 : classification.confidence,
    categorizationSource: userChose ? 'manual' : 'local',
    categorizationReason: userChose ? 'Chosen by you' : classification.reason,
    needsReview: !userChose && classification.isInbox,
  };
  return { fields, kind, targetId, userChose, classification, aiWanted: aiWanted && !fromPage };
}

// Once the save is written: what your choice teaches the sorter, the collection's cover, and the work queued after it.
async function settleCapture(store, item, { kind, targetId, userChose, classification, aiWanted }, { learn = 'light', confirmed = false } = {}, { enrich = () => {}, fill = () => {} } = {}) {
  const collection = targetId ? await store.getCollection(targetId) : null;
  if (userChose && learn && item.originalTitle) {
    // Overriding the suggestion is a correction worth learning from.
    const prefs2 = await store.getPrefs();
    await store.setPrefs(learnFromCorrection(item, classification.isInbox ? null : classification.collectionId, targetId, prefs2, { strong: learn === 'strong' }));
  } else if (confirmed && learn && targetId && !userChose) {
    // You were shown where it would go and saved it there.
    await store.confirmFiling(item.id);
  }
  if (collection && !collection.coverImage && item.image) {
    await store.updateCollection(collection.id, { coverImage: item.image });
  }
  if (aiWanted) enrich(item.id);
  if (FILLED_KINDS.includes(kind)) fill(item.id);
  return { ok: true, item, collection, classification: { ...classification, collectionId: targetId, collectionName: collection ? collection.name : classification.collectionName } };
}

// --- saved first, read after (the iPhone's Share Sheet) ---------------------------------------------
// A link shared from another app says little until its page is read, which takes seconds and may never
// finish (iOS can stop the share sheet at any moment). So the bare link is saved at once (startCapture)
// and the same save is completed when the page is read (finishCapture). The caller does the writing
// (ios-bridge.js), because each step has to land in one go with its note of what is still to be read.

// The bare link as a save, not written yet: { ok, item, … }, or the save it duplicates. Filed only where
// the sorter is sure from what little there is; it teaches nothing, starts no collection and queues no AI.
export async function startCapture(store, rawProduct, options = {}) {
  const product = normalizeProduct(rawProduct);
  delete product.id;
  const duplicate = await alreadySaved(store, product);
  if (duplicate) return duplicate;
  const plan = await planCapture(store, product, options, { bare: true });
  const { fields } = plan;
  if (!fields.title) fields.title = `${prettyRetailer(hostnameOf(fields.canonicalUrl || fields.url)) || 'Shared'} link`;
  if (fields.needsReview && !product.description) fields.categorizationReason = 'Only the link so far, so there was nothing to sort by';
  // Never "finishing details" (pending): on any device that means waiting for the AI tidy, and there is nothing to tidy.
  const item = makeItem({ ...fields, captureState: 'complete', understoodAt: null });
  const collection = item.collectionId ? await store.getCollection(item.collectionId) : null;
  return { ok: true, item, collection, classification: { ...plan.classification, collectionId: item.collectionId, collectionName: collection ? collection.name : plan.classification.collectionName } };
}

// Completes a save made by startCapture, now that its page was read. base: that save as it was written;
// current: as it is now. Returns what to write, and `settle(learn)` to call once it is written:
//   { item }                       the save, complete: what saveCapture would have made, plus whatever you did since
//   { twin, carry(twinNow) }       the link led to a post you already have: this save goes, and carry gives
//                                  that one with what you did here (null: nothing to add)
export async function finishCapture(store, base, current, rawProduct, options = {}, hooks = {}) {
  const product = normalizeProduct(rawProduct);
  delete product.id;
  // Only a link that turned out to be another address: two saves of one address are iCloud's (a second
  // device saved it too), which merges them; removing this one here could leave neither.
  const key = normalizeUrl(product.canonicalUrl || product.url);
  if (key && key !== base.urlKey) {
    const twin = (await store.db.byIndex('items', 'urlKey', key)).find((i) => !i.deletedAt && i.id !== current.id);
    if (twin) {
      return {
        twin,
        carry: (now) => keepEdits(base, current, now, { joinNote: true }),
        settle: async (saved, learn) => { await teachMove(store, saved, twin.collectionId, learn); return duplicateOf(store, saved); },
      };
    }
  }
  // You already filed it: no built-in collection is started for the sorter's own idea.
  const plan = await planCapture(store, product, options, { bare: filedByYou(base, current) });
  const planned = makeItem({ ...plan.fields, id: current.id, createdAt: current.createdAt });
  // Nothing to call it after all: it keeps the name it was saved under.
  if (planned.title === 'Untitled item') planned.title = base.title;
  const item = keepEdits(base, current, planned) || planned;
  return {
    item,
    settle: async (saved, learn) => {
      // You put it somewhere that makes it another kind: posts like it are that.
      if (filedByYou(base, current) && saved.kind !== planned.kind) await store.learnKindMove(saved, planned.kind, saved.kind);
      if (saved.collectionId === planned.collectionId) return settleCapture(store, saved, { ...plan, kind: saved.kind }, options, hooks);
      // Where you put it, not where the sorter would have: your move is the lesson, and the collection keeps its cover.
      await teachMove(store, saved, planned.collectionId, learn);
      const collection = saved.collectionId ? await store.getCollection(saved.collectionId) : null;
      return { ok: true, item: saved, collection, classification: { ...plan.classification, collectionId: saved.collectionId, collectionName: collection ? collection.name : '' } };
    },
  };
}

// A move made while the save was still a bare link teaches now, from what the save really says.
async function teachMove(store, item, from, learn) {
  if (!learn || !item.collectionId || item.collectionId === from || !item.title) return;
  await store.setPrefs(learnFromCorrection(item, from || null, item.collectionId, await store.getPrefs(), { strong: learn === 'strong' }));
}

// The same value, whatever order iCloud wrote its fields back in; missing and null are the same.
function same(a, b) {
  if (a === b || (a ?? null) === (b ?? null)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same(a[k], b[k]));
}

const FILING_FIELDS = ['needsReview', 'categorizationSource', 'categorizationReason', 'confidence', 'filing', 'filingConfirmed'];
const URL_FIELDS = ['url', 'canonicalUrl', 'sourceUrl', 'urlKey', 'host'];
// Decided below, or not anyone's edit.
const NOT_COPIED = new Set([...FILING_FIELDS, ...URL_FIELDS, 'id', 'createdAt', 'updatedAt', 'originalTitle', 'type', 'kind', 'details', 'collectionId', 'previousCollections', 'userFields', 'topicsBy']);
// Yours alone: AI never writes these.
const YOURS = new Set(['note', 'favorite', 'purchased', 'status', 'archived', 'openedAt', 'wishHidden', 'wishName', 'dealSkip', 'deals', 'relatedItemId']);

// An AI read the bare link meanwhile (Fix with AI, or another device's own sweep). What it made of an
// address counts for less than the page itself; what you did by hand still counts.
const readByAi = (base, current) => !!current.understoodAt && current.understoodAt !== base.understoodAt;
const refiled = (base, current) => ['collectionId', 'needsReview'].some((k) => !same(base[k], current[k]));
const filedByYou = (base, current) => (current.userFields || []).includes('collectionId') || (refiled(base, current) && !readByAi(base, current));

// `onto` with everything that was done to the save between base and current, as if it had been done to
// `onto` itself; null when nothing was. One rule for all of it: a field that changed keeps its change.
function keepEdits(base, current, onto, { joinNote = false } = {}) {
  const yours = new Set(current.userFields || []);
  const ai = readByAi(base, current);
  const next = { ...onto };
  let changed = false;
  for (const k of new Set([...Object.keys(base), ...Object.keys(current)])) {
    if (NOT_COPIED.has(k)) continue;
    if (!yours.has(k) && (same(base[k], current[k]) || (ai && !YOURS.has(k)))) continue;
    next[k] = k === 'note' && joinNote && onto.note && current.note && onto.note !== current.note ? `${onto.note}\n${current.note}` : current[k];
    if (k === 'topics') next.topicsBy = current.topicsBy;
    changed = true;
  }
  if (yours.has('url')) { for (const k of URL_FIELDS) next[k] = current[k]; changed = true; }

  const rekinded = yours.has('kind') || (!ai && current.kind !== base.kind);
  const moved = filedByYou(base, current) || (ai && refiled(base, current) && onto.needsReview);
  if (rekinded && hasOwnView(current.kind)) {
    // Put in a Lifestyle view: that kind, its details worked out from all the save now says.
    const { title, ...patch } = kindChangePatch(next, current.kind, { yours: yours.has('kind') });
    Object.assign(next, patch, title && !yours.has('title') ? { title } : {}, { collectionId: null, needsReview: false });
    changed = true;
  } else if (moved || rekinded) {
    // In a collection, or back to Review: something to file, so never a Lifestyle kind.
    const kind = yours.has('kind') ? current.kind : hasOwnView(next.kind) ? shoppingKindFor(next) : next.kind;
    if (kind !== next.kind) Object.assign(next, { kind, details: {} });
    for (const k of FILING_FIELDS) if (!same(base[k], current[k])) next[k] = current[k];
    next.needsReview = current.needsReview;
    next.collectionId = current.collectionId;
    next.previousCollections = [...(onto.previousCollections || []), ...(onto.collectionId && onto.collectionId !== current.collectionId ? [onto.collectionId] : []),
      ...(current.previousCollections || []).filter((c) => c !== base.collectionId)].slice(-20);
    changed = true;
  }
  // Details you filled in on the bare link (an ingredient, an address), beside what the page says.
  if (!ai && !rekinded && next.kind === current.kind && !same(base.details, current.details)) {
    next.details = { ...next.details };
    for (const [k, v] of Object.entries(current.details || {})) if (!same(base.details?.[k], v)) next.details[k] = v;
    changed = true;
  }
  if (!changed) return null;
  return makeItem({ ...next, id: onto.id, createdAt: onto.createdAt, userFields: [...new Set([...(onto.userFields || []), ...(next.userFields || []), ...yours])] });
}
