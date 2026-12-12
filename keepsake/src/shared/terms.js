// How a save's text becomes words, beyond the plain tokenizer in categorizer.js: a light suffix
// stemmer, topical emoji as words, everyday words in other languages, a small glossary from other
// languages into the words the built-in topics know, and long hashtags split into known words.
// Used through the sorter's switches (categorizer.js LAB). The app ships the glossary, the everyday
// foreign words and the hashtag splitter (SHIPPED); the stemmer and topical emoji stay lab only.

// --- light suffix stemmer ------------------------------------------------------------------------
// Runs after the plural stripper. Only -ing and -ed: they carry the same topic as the bare word
// ("cooking", "cooked" → "cook"; "baking", "baked" → "bake"; "running" → "run"). -er and -ly are left
// alone: "burger", "paper", "summer", "family" and "supply" would lose letters that make them words.
// The stem must keep a vowel and three letters ("spring", "string", "red", "bed" are left as they are).
const VOWEL = /[aeiouy]/;
const DOUBLE = /([b-df-hj-km-np-rtv-xz])\1$/; // a doubled consonant, not ll / ss / zz (fall, kiss, buzz)
const CVC = /(?:^|[^aeiou])[aeiou][b-df-hj-np-tvz]$/; // "bak", "hik", "cod": a short stem that had an e
export function lightSuffix(w) {
  let s = null;
  if (w.length > 5 && w.endsWith('ing')) s = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ied')) return `${w.slice(0, -3)}y`;
  else if (w.length > 4 && w.endsWith('ed') && !w.endsWith('eed')) s = w.slice(0, -2);
  if (s === null || s.length < 3 || !VOWEL.test(s)) return w;
  if (DOUBLE.test(s)) return s.slice(0, -1); // running → run, shopping → shop
  if (s.length >= 6 && s.endsWith('ll')) return s.slice(0, -1); // travelling → travel
  if (s.length <= 4 && CVC.test(s)) return `${s}e`; // baking → bake, hiking → hike, coding → code
  return s;
}

// --- topical emoji ----------------------------------------------------------------------------------
// Emoji that say what a post is about, as the word the built-in topics use. Reactions and mood (✨🔥😍)
// say nothing and are left out; laughing faces are their own switch (they turn up in every kind of post).
export const EMOJI_WORDS = {
  '🍝': 'pasta', '🍕': 'pizza', '🍔': 'burger', '🌮': 'taco', '🌯': 'burrito', '🍣': 'sushi', '🍜': 'ramen',
  '🍛': 'curry', '🍲': 'stew', '🥘': 'cooking', '🍳': 'cooking', '🥗': 'salad', '🍞': 'bread', '🥐': 'pastry',
  '🥖': 'bread', '🧁': 'baking', '🍰': 'dessert', '🎂': 'cake', '🍪': 'cookies', '🍩': 'donut', '🥞': 'breakfast',
  '🧇': 'breakfast', '🥩': 'steak', '🍗': 'chicken', '🥟': 'dumplings', '🍱': 'food', '🍽': 'food', '🥄': 'food',
  '☕': 'coffee', '🍷': 'wine', '🍸': 'cocktail', '🍹': 'cocktail', '🍺': 'beer',
  '🏋': 'weightlifting', '🏃': 'running', '🧘': 'yoga', '🚴': 'cycling', '🏊': 'swimming', '🤸': 'workout',
  '✈': 'flight', '🧳': 'luggage', '🏝': 'travel', '🏖': 'beach', '🗺': 'travel', '🏔': 'mountains', '⛰': 'mountains',
  '🏕': 'camping', '⛺': 'camping', '🥾': 'hiking', '🚐': 'van',
  '🤖': 'ai', '🐍': 'python', '👩‍💻': 'coding', '👨‍💻': 'coding', '🧑‍💻': 'coding',
  '💰': 'money', '💵': 'money', '💸': 'money', '🤑': 'money',
  '🎵': 'music', '🎶': 'music', '🎸': 'guitar', '🎹': 'piano', '🥁': 'drums', '🎤': 'singing',
  '🎨': 'art', '🖌': 'painting', '🖼': 'art', '🧶': 'knitting', '🪡': 'sewing',
  '🪴': 'plants', '🌱': 'plants', '🌻': 'flowers', '🌷': 'flowers',
  '📚': 'books', '📖': 'reading', '🎬': 'film', '🍿': 'movie',
  '🏡': 'home', '🏠': 'home', '🛋': 'furniture',
  '🐶': 'dog', '🐕': 'dog', '🐱': 'cat', '🐈': 'cat', '👶': 'baby', '🍼': 'baby',
  '💄': 'makeup', '💅': 'nails', '👗': 'dress', '👟': 'sneakers', '👠': 'heels',
};
export const LAUGH_WORDS = { '😂': 'funny', '🤣': 'funny', '😹': 'funny', '💀': 'funny' };
const emojiPattern = (map) => new RegExp(Object.keys(map).sort((a, b) => b.length - a.length).join('|'), 'gu');
const EMOJI_RE = emojiPattern(EMOJI_WORDS);
const ALL_EMOJI = { ...EMOJI_WORDS, ...LAUGH_WORDS };
const ALL_EMOJI_RE = emojiPattern(ALL_EMOJI);
// The words a text's topical emoji stand for, each once.
export function emojiWords(text, { laugh = false } = {}) {
  const map = laugh ? ALL_EMOJI : EMOJI_WORDS;
  const re = laugh ? ALL_EMOJI_RE : EMOJI_RE;
  const out = new Set();
  for (const m of String(text || '').matchAll(re)) out.add(map[m[0]]);
  return [...out];
}
// The same text with each topical emoji spelled out (" pasta "), for the inline switch.
export function spellEmoji(text, { laugh = false } = {}) {
  const map = laugh ? ALL_EMOJI : EMOJI_WORDS;
  return String(text || '').replace(laugh ? ALL_EMOJI_RE : EMOJI_RE, (m) => ` ${map[m]} `);
}

// --- everyday words in other languages ----------------------------------------------------------------
// Spanish, Portuguese, French, Italian and German function words, as normalizeText leaves them (no accents).
// They are never learned, like COMMON_WORDS: "para", "como", "pour" turned up in every Spanish or French post.
// Left out on purpose: words that are also topical English words (son, die, dove, pain, art, sale).
export const FOREIGN_COMMON = new Set((
  // es
  'que los las del por para con una uno unos unas como mas pero sus este esta esto estos estas ese esa eso muy sin sobre ' +
  'tambien todo todos toda todas cuando donde hay ser son esta estan fue hacer hace tiene tengo tus mis nos les ella ellos ' +
  'aqui asi solo cada mejor mejores hoy ahora entre hasta desde porque mucho mucha muchos tan algo nada siempre nunca vez ' +
  'puedes quieres vamos tienes eres estoy soy era sera hola gracias aca alla dia dias ' +
  // pt
  'nao com umas uns pelo pela pelos pelas seu sua seus suas isso isto essa muito muita muitos sem tem ter sao foi voce voces ' +
  'assim meu minha melhor agora ate pra pro tudo nada sempre nunca vai vou fica aqui obrigado obrigada ' +
  // fr
  'les des une pour avec dans sur pas plus mais comme est sont ont qui quoi tout tous toute toutes cette ces ses leur leurs ' +
  'nous vous ils elles tres sans aussi faire fait etre avoir bien ici voici votre vos notre mon mes ton tes encore aujourd ' +
  'merci jour jours ' +
  // it
  'che non per della delle dei degli nel nella sono piu anche questo questa questi tutto tutti molto senza sulla sul fare ' +
  'oggi ancora quando perche grazie ' +
  // de
  'der das und mit fur von den dem des ein eine einen einem einer ist sind auf aus bei nach wie auch nicht noch nur sehr mehr ' +
  'oder aber wenn dann schon hier jetzt heute dass sich ich wir ihr sie mein dein unser zum zur beste besten'
).split(/\s+/).filter(Boolean));

// --- a small glossary from other languages ------------------------------------------------------------
// Everyday topical words in Spanish, Portuguese, French, Italian and German, to the English word a built-in
// topic or category knows. Words that are a place as often as a topic ("casa": "en casa" is at home, not
// Home) and family words ("mamá" in a joke is not Parenting) are left out.
const G = (en, words) => words.split(/\s+/).map((w) => [w, en]);
export const GLOSSARY = new Map([
  ...G('recipe', 'receta recetas receita receitas recette recettes ricetta ricette rezept rezepte'),
  ...G('food', 'comida comidas nourriture cibo essen'),
  ...G('cooking', 'cocina cocinar cozinha cozinhar cuisiner cucina cucinare kochen'),
  ...G('dessert', 'postre postres sobremesa sobremesas'),
  ...G('breakfast', 'desayuno desayunos fruhstuck colazione'),
  ...G('lunch', 'almuerzo almoco pranzo mittagessen'),
  ...G('dinner', 'cena cenas jantar abendessen'),
  ...G('bread', 'pao pan pane brot'),
  ...G('restaurant', 'restaurante restaurantes ristorante ristoranti'),
  ...G('travel', 'viaje viajes viajar viagem viagens viajando voyage voyages voyager viaggio viaggi reise reisen vacaciones ferias vacances vacanze urlaub'),
  ...G('beach', 'playa playas praia praias plage plages spiaggia spiagge'),
  ...G('flight', 'vuelo vuelos voo voos volo voli flug'),
  ...G('airport', 'aeropuerto aeroporto aeroport flughafen'),
  ...G('mountains', 'montana montanas montanha montanhas montagne montagnes montagna montagne'),
  ...G('hiking', 'senderismo trilha trilhas randonnee escursione wandern'),
  ...G('workout', 'entrenamiento entrenamientos treino treinos entrainement allenamento rutina rutinas'),
  ...G('gym', 'gimnasio gimnasios palestra fitnessstudio'),
  ...G('squat', 'sentadilla sentadillas agachamento agachamentos kniebeugen'),
  ...G('running', 'correr corrida laufen'),
  ...G('ai', 'ia ki'),
  ...G('programming', 'programacion programacao programmation programmazione programmierung'),
  ...G('developer', 'programador programadora programadores programmeur programmeuse programmatore programmierer desarrollador desarrolladores desenvolvedor desenvolvedores developpeur'),
  ...G('coding', 'codigo codigos codage'),
  ...G('money', 'dinero dinheiro soldi geld'),
  ...G('investing', 'inversion inversiones invertir investimento investimentos investir investissement investieren'),
  ...G('savings', 'ahorro ahorrar poupanca poupar epargne risparmio risparmiare sparen'),
  ...G('finance', 'finanzas financas finanza finanzen'),
  ...G('taxes', 'impuestos impostos impots steuern'),
  ...G('business', 'negocio negocios empresa empresas entreprise geschaft'),
  ...G('entrepreneur', 'emprendedor emprendedores emprender empreendedor empreendedorismo imprenditore unternehmer'),
  ...G('funny', 'gracioso graciosa engracado engracada drole divertente lustig'),
  ...G('music', 'musica musique musik'),
  ...G('song', 'cancion canciones cancao chanson chansons canzone'),
  ...G('art', 'arte'),
  ...G('drawing', 'dibujo dibujos desenho desenhos dessin dessins disegno'),
  ...G('painting', 'pintura peinture pittura malerei'),
  ...G('garden', 'jardin jardines jardim jardins giardino garten huerto horta potager'),
  ...G('plants', 'plantas plantes piante pflanzen'),
  ...G('decor', 'decoracion decoracao decoration decorazione'),
  ...G('furniture', 'muebles moveis meubles mobili mobel'),
  ...G('baby', 'bebe bebes neonato'),
  ...G('kids', 'ninos criancas enfants bambini kinder'),
  ...G('parenting', 'maternidad maternidade maternite paternidad crianza'),
  ...G('health', 'salud saude sante salute gesundheit'),
  ...G('sleep', 'sueno dormir sommeil sonno schlaf'),
  ...G('nutrition', 'nutricion nutricao nutrizione ernahrung'),
  ...G('anxiety', 'ansiedad ansiedade anxiete ansia'),
  ...G('book', 'libro libros livro livros livre livres buch bucher'),
  ...G('reading', 'lectura leitura lettura'),
  ...G('movie', 'pelicula peliculas filme filmes'),
]);
// Laughter typed out: "jajaja", "kkkkk", "mdr", "hahaha", "xd".
const LAUGHTER = /^(?:(?:ja){2,}j?|(?:je){2,}j?|(?:ha){2,}h?|(?:he){3,}|k{4,}|mdr+|ptdr|(?:xd)+|rsrs(?:rs)*|lol+|lmao+)$/;
// The English words a text's foreign words stand for, each once. `tokens` are the text's words.
export function glossWords(tokens, { laughter = true } = {}) {
  const out = new Set();
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const pair = i < tokens.length - 1 ? GLOSSARY.get(`${t} ${tokens[i + 1]}`) : null;
    if (pair) out.add(pair);
    const one = GLOSSARY.get(t);
    if (one) out.add(one);
    if (laughter && LAUGHTER.test(t)) out.add('funny');
  }
  return [...out];
}
// Two-word entries: "intelligence" and "artificial" alone are English already, so only the pair is glossed.
for (const p of ['inteligencia artificial', 'intelligence artificielle', 'intelligenza artificiale', 'kunstliche intelligenz']) GLOSSARY.set(p, 'artificial intelligence');

// --- long hashtags as known words ----------------------------------------------------------------------
// "#promptengineering", "#claudecode", "#homedecor", "#mealprep": one tag, two words the built-in topics
// know. A tag is split only when it is wholly two or three known words (each 2+ letters, "ai" included).
export function makeSplitter(vocab) {
  const words = new Set([...vocab].filter((w) => /^[a-z]{3,}$/.test(w) || w === 'ai'));
  const max = 3;
  const split = (tag, depth = 0) => {
    if (words.has(tag)) return [tag];
    if (depth >= max - 1) return null;
    for (let i = tag.length - 2; i >= 2; i--) {
      const head = tag.slice(0, i);
      if (!words.has(head)) continue;
      const rest = split(tag.slice(i), depth + 1);
      if (rest) return [head, ...rest];
    }
    return null;
  };
  return (tag) => {
    const t = String(tag || '').toLowerCase().replace(/[^a-z]/g, '');
    if (t.length < 5 || words.has(t)) return null;
    const parts = split(t);
    return parts && parts.length > 1 ? parts.join(' ') : null;
  };
}
