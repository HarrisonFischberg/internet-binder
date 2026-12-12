// A made-up library at the size of a real one (about 1,400 Instagram saves), for the learning
// experiments in the sorter lab: whether learned weights saturate, how big prefs get, how long a save
// takes, and whether a big collection drowns a small one. It is a model, not anyone's library: the
// collections are the wide suite's, each with a topic vocabulary, recurring accounts (a few post most of
// a collection), hashtags, everyday filler words shared by every collection, and some posts that mix two
// topics. Sizes are skewed the way real libraries are (one collection holds a fifth of the saves, the
// smallest a handful). A share of saves are marked as placed by the person (categorizationSource
// 'manual'), the rest as placed by the app and never corrected.
//
//   node tools/qa/lib/biglib.mjs [--n 1400] [--seed 1] [--topic 0.22] [--noise 0.15] [--out /tmp/biglib.json]
// --topic: the share of a caption's words from its topic (higher: easier to sort); --noise: the share of
// saves kept somewhere other than their topic.
// Deterministic for a seed.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const TOPICS = {
  AI: { size: 0.2, words: 'prompt prompts model claude chatgpt gpt agent agents llm automation workflow openai anthropic gemini assistant chatbot training dataset tokens context reasoning copilot cursor midjourney image generator', tags: 'ai chatgpt promptengineering artificialintelligence claude aitools machinelearning automation' },
  Food: { size: 0.13, words: 'pasta sauce garlic butter crispy dinner lunch bread pizza noodles chicken salad spicy cheese dessert chocolate baking flavor restaurant brunch tacos ramen sandwich dumplings', tags: 'food foodie foodporn dinner yummy eats homecooking delicious' },
  Funny: { size: 0.12, words: 'meme joke hilarious relatable laughing comedy prank sketch dad cat dog roommate awkward chaos crying dying bestie funniest skit parody literally husband wife monday', tags: 'funny memes comedy lol relatable humor funnyvideos jokes' },
  'Nice products': { size: 0.1, words: 'gadget amazon finds product review unboxing desk setup lamp charger organizer bottle backpack keyboard headphones speaker mug wallet gift', tags: 'amazonfinds gadgets musthave tiktokmademebuyit productreview giftideas' },
  Home: { size: 0.085, words: 'living room bedroom decor interior shelf rug sofa paint wall kitchen renovation apartment cozy furniture curtains lighting storage closet makeover diy', tags: 'homedecor interiordesign homeinspo diy apartmenttherapy cozyhome' },
  Style: { size: 0.07, words: 'outfit jacket jeans sneakers dress fashion wardrobe capsule linen boots coat denim layering thrift vintage accessories tailored', tags: 'ootd fashion style outfitideas streetstyle mensfashion' },
  Travel: { size: 0.065, words: 'trip flight hotel beach island itinerary passport backpacking airport mountains lisbon tokyo italy roadtrip hostel hidden villa sunset', tags: 'travel wanderlust travelgram vacation traveltips explore' },
  Coding: { size: 0.045, words: 'javascript python react code developer programming bug terminal git api frontend backend typescript css database server rust vscode', tags: 'coding programming developer javascript webdev python' },
  Music: { size: 0.035, words: 'guitar song album chords piano band concert vinyl playlist singer producer beat drums bass synth lyrics', tags: 'music guitar musician newmusic piano producer' },
  Money: { size: 0.03, words: 'budget savings invest investing debt credit retirement stocks index frugal paycheck taxes income budgeting emergency fund', tags: 'personalfinance money investing budgeting financialfreedom' },
  Health: { size: 0.025, words: 'fibre protein sleep gut hormones dietitian vitamins inflammation stress anxiety hydration blood sugar habits doctor', tags: 'health wellness nutrition guthealth selfcare' },
  Art: { size: 0.022, words: 'painting watercolor sketch drawing canvas acrylic illustration artist brush gallery portrait ceramics pottery', tags: 'art artist painting drawing illustration watercolor' },
  Gardening: { size: 0.015, words: 'plants monstera soil tomatoes seeds compost balcony garden pruning succulents watering houseplants raised', tags: 'gardening plants houseplants plantsofinstagram garden' },
  'Business ideas': { size: 0.011, words: 'startup business side hustle revenue clients pricing founder customers marketing launch profit brand ecommerce', tags: 'entrepreneur business sidehustle startup smallbusiness' },
  Parenting: { size: 0.008, words: 'toddler kids baby parents tantrum bedtime daycare newborn mom dad preschool phrases calm', tags: 'parenting momlife toddler parentingtips kids' },
};
// Filler every caption draws on (beyond the sorter's own list of everyday words), ranked as people use it.
const FILLER = ('honestly finally perfect amazing obsessed favorite simple easy quick tips hack secret mistake trick ideas ' +
  'today tonight weekend morning everyday small little huge whole new old real true wait until watch till end ' +
  'thank thanks friends family home life world best ever guide minutes hours steps three five ways reasons start ' +
  'stop change changed works working idea happy fun cute beautiful vibes energy goals mood season summer winter fall spring ' +
  'game changer level nobody everybody seriously crazy wild obsessed save later tried trying sure')
  .split(/\s+/);
const GENERIC_TAGS = 'lifehacks motivation inspiration tips explore reelitfeelit fyp dailyinspo weekendvibes'.split(/\s+/);

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
// A Zipf-like pick: index 0 most often.
const zipf = (r, n, s = 1.1) => {
  let total = 0; for (let i = 1; i <= n; i++) total += 1 / i ** s;
  let x = r() * total;
  for (let i = 1; i <= n; i++) { x -= 1 / i ** s; if (x <= 0) return i - 1; }
  return n - 1;
};

export function bigLibrary({ n = 1400, seed = 1, manualShare = 0.3, mixShare = 0.35, topicRate = 0.22, labelNoise = 0.15 } = {}) {
  const r = rng(seed);
  const names = Object.keys(TOPICS);
  const collections = names.map((name, i) => ({ id: `b${i}`, name, keywords: [], aliases: [] }));
  const vocab = Object.fromEntries(names.map((k) => [k, TOPICS[k].words.split(/\s+/)]));
  const tags = Object.fromEntries(names.map((k) => [k, TOPICS[k].tags.split(/\s+/)]));
  // Accounts: each collection has its own, a few of which post most of it; some post in two.
  const creators = Object.fromEntries(names.map((k, i) => [k, Array.from({ length: Math.max(3, Math.round(TOPICS[k].size * n / 5)) }, (_, j) => `acct${i}_${j}`)]));
  const pickTopic = () => { let x = r(); for (const k of names) { x -= TOPICS[k].size; if (x <= 0) return k; } return names[0]; };
  const items = [];
  const start = Date.parse('2026-01-01T00:00:00Z');
  const span = Date.parse('2026-12-01T00:00:00Z') - start;
  for (let i = 0; i < n; i++) {
    const topic = pickTopic();
    const other = r() < mixShare ? names[Math.floor(r() * names.length)] : null;
    const cross = r() < 0.08 ? names[Math.floor(r() * names.length)] : topic;
    const creator = creators[cross][zipf(r, creators[cross].length, 1.2)];
    const len = 10 + Math.floor(r() * 30);
    const words = [];
    for (let w = 0; w < len; w++) {
      const x = r();
      if (x < topicRate) words.push(vocab[topic][zipf(r, vocab[topic].length, 0.9)]);
      else if (other && x < topicRate * 1.8) words.push(vocab[other][zipf(r, vocab[other].length, 0.9)]);
      else words.push(FILLER[zipf(r, FILLER.length, 0.8)]);
    }
    const nt = r() < 0.4 ? 0 : Math.floor(r() * 6);
    const ht = [];
    for (let t = 0; t < nt; t++) ht.push(r() < 0.75 ? tags[topic][zipf(r, tags[topic].length, 1)] : GENERIC_TAGS[Math.floor(r() * GENERIC_TAGS.length)]);
    const caption = `${words.join(' ')} ${[...new Set(ht)].map((h) => `#${h}`).join(' ')}`.trim();
    const at = new Date(start + Math.floor(((i + r()) / n) * span)).toISOString();
    items.push({
      id: `bl${i}`, url: `https://www.instagram.com/p/BL${String(i).padStart(6, '0')}/`, createdAt: at, kind: 'link', title: words.slice(0, 8).join(' '),
      // Where the person keeps it: mostly its topic, sometimes somewhere of their own reasoning.
      collectionId: collections[names.indexOf(r() < labelNoise ? (other || pickTopic()) : topic)].id,
      categorizationSource: r() < manualShare ? 'manual' : 'local',
      instagram: { caption, creator, hashtags: [...new Set(ht)] },
    });
  }
  return { collections, items };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const a = process.argv.slice(2);
  const arg = (k, d) => (a.includes(`--${k}`) ? a[a.indexOf(`--${k}`) + 1] : d);
  const out = arg('out', '/tmp/biglib.json');
  writeFileSync(out, JSON.stringify(bigLibrary({ n: Number(arg('n', 1400)), seed: Number(arg('seed', 1)), topicRate: Number(arg('topic', 0.22)), labelNoise: Number(arg('noise', 0.15)) })));
  console.log(`wrote ${out}`);
}
