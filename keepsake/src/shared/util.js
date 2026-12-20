// Shared utilities used by the popup, dashboard, background worker and tests.
// Nothing here touches the network. Everything that renders page-provided text
// goes through textContent (see `el`), never innerHTML.

export function uid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  (globalThis.crypto || { getRandomValues: (a) => a.map(() => Math.floor(Math.random() * 256)) }).getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function nowIso() {
  return new Date().toISOString();
}

// Remove control characters, collapse whitespace, clamp length. Applied to every
// string that originates from a web page or an import file before it is stored.
export function sanitizeText(value, max = 2000) {
  if (value === null || value === undefined) return '';
  let s = String(value);
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > max) s = s.slice(0, max).trim();
  return s;
}

// Pages often put HTML-encoded text in their structured data ("14&#215;8-inch", "Ben &amp;amp; Jerry's").
// Turns entities back into the characters they stand for, a few passes deep for double encoding.
// Pure (no DOM), so iOS/macOS can run the same rule. Unknown names are left as written.
const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  times: '×', divide: '÷', deg: '°', plusmn: '±', minus: '−', frac12: '½', frac14: '¼', frac34: '¾',
  frac13: '⅓', frac23: '⅔', frac15: '⅕', frac18: '⅛', sup1: '¹', sup2: '²', sup3: '³', micro: 'µ',
  ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
  laquo: '«', raquo: '»', prime: '′', Prime: '″', middot: '·', bull: '•', copy: '©', reg: '®', trade: '™',
  euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶', iexcl: '¡', iquest: '¿',
  agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å', aelig: 'æ', ccedil: 'ç',
  egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë', igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï',
  ntilde: 'ñ', ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø', oelig: 'œ',
  ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý', yuml: 'ÿ', szlig: 'ß',
  Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Auml: 'Ä', Aring: 'Å', AElig: 'Æ', Ccedil: 'Ç', Egrave: 'È', Eacute: 'É',
  Ecirc: 'Ê', Iacute: 'Í', Ntilde: 'Ñ', Oacute: 'Ó', Ouml: 'Ö', Oslash: 'Ø', OElig: 'Œ', Uacute: 'Ú', Uuml: 'Ü',
};
const ENTITY_RE = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,8}));/g;
export const hasEntities = (value) => typeof value === 'string' && /&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,8});/.test(value);
export function decodeEntities(value) {
  if (typeof value !== 'string' || !value.includes('&')) return value;
  let s = value;
  for (let pass = 0; pass < 3 && hasEntities(s); pass++) {
    const next = s.replace(ENTITY_RE, (m, dec, hex, name) => {
      if (name) return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : m;
      const code = dec ? Number(dec) : parseInt(hex, 16);
      // Control characters, surrogates and out-of-range code points stay as written.
      if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) || code < 32 && code !== 9 && code !== 10 && code !== 13) return m;
      return String.fromCodePoint(code);
    });
    if (next === s) break;
    s = next;
  }
  return s;
}

// Text imported from a page, made readable: entities decoded, tags dropped, stray spaces before
// punctuation removed ("salt , pepper"). Never rewrites words.
export function tidyImportedText(value, max = 2000) {
  if (value === null || value === undefined) return '';
  let s = decodeEntities(String(value));
  s = s.replace(/<[^>]*>/g, ' ');
  s = s.replace(/[\u00a0\u2007\u202f]/g, ' ').replace(/\s+([,.;:!?)])(?=\s|$)/g, '$1').replace(/\(\s+/g, '(');
  return sanitizeText(s, max);
}

// Like sanitizeText, but keeps line breaks (at most one blank line in a row): captions and descriptions,
// where the lines carry meaning ("📍 Name" then the address; "Ingredients:" then one per line).
export function sanitizeMultiline(value, max = 2000) {
  if (value === null || value === undefined) return '';
  let s = String(value).replace(/\r\n?/g, '\n');
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  s = s.replace(/[^\S\n]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (s.length > max) s = s.slice(0, max).trim();
  return s;
}

// Only allow http(s) URLs (and data: images for locally captured thumbnails).
export function sanitizeUrl(value, { allowData = false, max = 4000 } = {}) {
  if (!value) return '';
  const s = String(value).trim();
  if (s.length > (allowData ? 2_000_000 : max)) return '';
  if (allowData && /^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
  } catch {
    /* not a URL */
  }
  return '';
}

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

export function debounce(fn, wait) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

export function throttle(fn, wait) {
  let last = 0;
  let pending = null;
  return (...args) => {
    const now = Date.now();
    const remaining = wait - (now - last);
    if (remaining <= 0) {
      clearTimeout(pending);
      pending = null;
      last = now;
      fn(...args);
    } else if (!pending) {
      pending = setTimeout(() => {
        last = Date.now();
        pending = null;
        fn(...args);
      }, remaining);
    }
  };
}

// --- DOM helper (safe by construction) ------------------------------------
// el('div', { class: 'card', 'aria-label': 'x', onClick: fn }, ['text', childEl])
export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
    else if (key in node && typeof value !== 'string' && key !== 'value') node[key] = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

// --- Price parsing ----------------------------------------------------------
const CURRENCY_SYMBOLS = [
  ['CA$', 'CAD'], ['C$', 'CAD'], ['AU$', 'AUD'], ['A$', 'AUD'], ['NZ$', 'NZD'], ['HK$', 'HKD'], ['S$', 'SGD'], ['US$', 'USD'],
  ['R$', 'BRL'], ['MX$', 'MXN'], ['$', 'USD'], ['€', 'EUR'], ['£', 'GBP'], ['¥', 'JPY'], ['₹', 'INR'], ['₩', 'KRW'],
  ['₺', 'TRY'], ['₽', 'RUB'], ['zł', 'PLN'], ['kr', 'SEK'], ['Fr.', 'CHF'], ['CHF', 'CHF'], ['฿', 'THB'], ['₪', 'ILS'],
];
const CURRENCY_CODES = /\b(USD|EUR|GBP|CAD|AUD|NZD|JPY|CNY|INR|KRW|CHF|SEK|NOK|DKK|PLN|CZK|HUF|BRL|MXN|SGD|HKD|ZAR|TRY|RUB|ILS|THB|AED)\b/i;
const CURRENCY_DISPLAY = {
  USD: '$', EUR: '€', GBP: '£', JPY: '¥', CNY: '¥', INR: '₹', KRW: '₩', CAD: 'CA$', AUD: 'A$', NZD: 'NZ$', BRL: 'R$', MXN: 'MX$',
  SGD: 'S$', HKD: 'HK$', CHF: 'CHF ', SEK: 'kr ', NOK: 'kr ', DKK: 'kr ', PLN: 'zł ', TRY: '₺', ILS: '₪', THB: '฿', ZAR: 'R ', RUB: '₽', AED: 'AED ',
};

export function parsePrice(text, fallbackCurrency = '') {
  if (text === null || text === undefined) return null;
  if (typeof text === 'number' && Number.isFinite(text)) {
    return { amount: text, currency: fallbackCurrency || '' };
  }
  const s = String(text).replace(/\u00a0/g, ' ').trim();
  if (!s) return null;
  let currency = '';
  const codeMatch = s.match(CURRENCY_CODES);
  if (codeMatch) currency = codeMatch[1].toUpperCase();
  if (!currency) {
    for (const [symbol, code] of CURRENCY_SYMBOLS) {
      if (s.includes(symbol)) { currency = code; break; }
    }
  }
  // First number-looking token (supports 1,299.00 / 1.299,00 / 1 299,00 / 45).
  // The grouped form needs at least one separator, so a plain "1200" is read whole (not "120").
  // In a multi-buy offer the leading count is not the amount charged.
  const priceText = currency ? s.replace(/^\d+\s+for\s+/i, '') : s;
  const m = priceText.match(/(\d{1,3}(?:[ .,'’\u202f]\d{3})+(?:[.,]\d{1,2})?(?!\d)|\d+(?:[.,]\d{1,2})?)/);
  if (!m) return null;
  let raw = m[1].replace(/[ '’\u202f]/g, '');
  const lastComma = raw.lastIndexOf(',');
  const lastDot = raw.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    // whichever comes last is the decimal separator
    raw = lastComma > lastDot ? raw.replace(/\./g, '').replace(',', '.') : raw.replace(/,/g, '');
  } else if (lastComma > -1) {
    const after = raw.length - lastComma - 1;
    raw = after === 3 && (raw.match(/,/g) || []).length >= 1 && !/,\d{1,2}$/.test(raw) ? raw.replace(/,/g, '') : raw.replace(',', '.');
  } else if (lastDot > -1) {
    const after = raw.length - lastDot - 1;
    if (after === 3 && (raw.match(/\./g) || []).length > 1) raw = raw.replace(/\./g, '');
  }
  const amount = Number(raw);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1e9) return null;
  return { amount, currency: currency || fallbackCurrency || '' };
}

export function formatPrice(amount, currency) {
  if (amount === null || amount === undefined || amount === '' || !Number.isFinite(Number(amount))) return '';
  const n = Number(amount);
  const code = (currency || '').toUpperCase();
  if (code && /^[A-Z]{3}$/.test(code)) {
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: code, maximumFractionDigits: 2 }).format(n);
    } catch {
      /* unknown code, fall through */
    }
  }
  const sym = CURRENCY_DISPLAY[code] || (code ? code + ' ' : '');
  return sym + n.toLocaleString(undefined, { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 });
}

export function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function hostnameOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

// "shop.example.co.uk" -> "Example"
export function prettyRetailer(host) {
  if (!host) return '';
  const parts = host.replace(/^www\./, '').split('.');
  const generic = new Set(['com', 'net', 'org', 'co', 'uk', 'de', 'fr', 'ca', 'au', 'shop', 'store', 'www', 'us', 'io', 'eu', 'es', 'it', 'nl', 'jp']);
  const meaningful = parts.filter((p) => !generic.has(p));
  const base = meaningful[meaningful.length - 1] || parts[0];
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export function deepMerge(target, patch) {
  const out = Array.isArray(target) ? [...target] : { ...(target || {}) };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof out[k] === 'object' && out[k] && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function pluralize(n, one, many) {
  return n === 1 ? `${n} ${one}` : `${n} ${many || one + 's'}`;
}

// Groups (collections, Lifestyle views) with the most saves first; a tie goes A–Z by name.
// Returns a new array.
export function mostFirst(list, count, name) {
  return [...list].sort((a, b) => count(b) - count(a) || String(name(a)).localeCompare(String(name(b)), undefined, { sensitivity: 'base', numeric: true }));
}
