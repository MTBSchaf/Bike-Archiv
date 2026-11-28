import { randomUUID } from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { PART_CATEGORIES, ValidationError } from './validation.mjs';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const MAX_REDIRECTS = 3;
const DEFAULT_TIMEOUT_MS = 6000;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const CACHE_TTL_MS = 15 * 60 * 1000;
const CACHE_MAX_ENTRIES = 150;

const UNWANTED_IMAGE_RE =
  /(favicon|logo|sprite|\/icons?\/|placeholder|avatar|banner-bg|\.svg(?:\?|$))/i;

const GENERIC_BIKE_URL_RE = /(\/status-160\/p\/199767|\/series\/|\/family\.php)/i;

const SMALL_PART_WORDS = [
  'schraube',
  'bolt',
  'lager',
  'bearing',
  'buchse',
  'bushing',
  'unterlegscheibe',
  'washer',
  'tülle',
  'port',
  'spacer',
  'kappe',
  'cap',
  'mutter',
  'nut',
  'ventilkappe',
  'felgenband',
  'nipple',
  'nippel',
  'speiche',
  'spoke',
  'flip-chip',
  'schaltauge',
  'hanger',
  'kettenschutz',
  'kettenstrebenschutz',
  'unterrohr',
  'dämpferverlängerung',
  'shock extension',
  'rocker-link',
  'wippe',
  'sattelklemme',
  'seat clamp',
];

const APPAREL_PENALTY_WORDS = [
  'hoodie',
  'jacket',
  'jacke',
  'jersey',
  'trikot',
  'glove',
  'handschuh',
  'pant',
  'hose',
  'shorts',
  'helmet',
  'helm',
  'shoe',
  'schuh',
  'sock',
  't-shirt',
  'shirt',
  'cap',
  'mütze',
  'goggle',
  'brille',
  'mud guard',
  'mudguard',
  'schutzblech',
  'fender',
];

const CATEGORY_KEYWORDS = [
  {
    category: 'Fahrwerk',
    keywords: [
      'fork',
      'federgabel',
      'gabel',
      'shock',
      'dämpfer',
      'suspension',
      'coil',
      'air spring',
      'damper',
      'fox 36',
      'fox 38',
      'fox 34',
      'float x',
      'lyrik',
      'zeb',
      'pike',
      'vivid',
      'super deluxe',
      'ohlins',
      'öhlins',
    ],
  },
  {
    category: 'Bremsen',
    keywords: [
      'brake',
      'bremse',
      'brems',
      'rotor',
      'bremsscheibe',
      'scheibe',
      'caliper',
      'bremssattel',
      'pad',
      'belag',
      'beläge',
      'lever',
      'bremshebel',
      'bleed',
      'entlüft',
      'centerline',
      'hs2',
      'code r',
      'code rsc',
      'maven',
      'magura',
      'mt7',
      'mt5',
      'saint',
      'deore',
      'mineral oil',
      'dot 5.1',
    ],
  },
  {
    category: 'Antrieb',
    keywords: [
      'derailleur',
      'schaltwerk',
      'shifter',
      'schalthebel',
      'cassette',
      'kassette',
      'chain',
      'kette',
      'crank',
      'kurbel',
      'chainring',
      'kettenblatt',
      'bottom bracket',
      'innenlager',
      'tretlager',
      'dub',
      'eagle',
      'transmission',
      'pedal',
      'chainguide',
      'kettenführung',
      'trigger',
    ],
  },
  {
    category: 'Laufräder & Reifen',
    keywords: [
      'wheel',
      'laufrad',
      'rim',
      'felge',
      'tire',
      'tyre',
      'reifen',
      'hub',
      'nabe',
      'spoke',
      'speiche',
      'nipple',
      'nippel',
      'tubeless',
      'valve',
      'ventil',
      'sealant',
      'dichtmilch',
      'butcher',
      'eliminator',
      'assegai',
      'minion',
      'magic mary',
      'big betty',
      'kryptotal',
    ],
  },
  {
    category: 'Cockpit & Sattel',
    keywords: [
      'handlebar',
      'lenker',
      'stem',
      'vorbau',
      'grip',
      'griff',
      'saddle',
      'sattel',
      'seatpost',
      'sattelstütze',
      'dropper',
      'vario',
      'headset',
      'steuersatz',
      'spacer',
      'manic',
      'reverb',
      'transfer',
      'oneup',
      'knuckleduster',
    ],
  },
  {
    category: 'Lager & Achsen',
    keywords: [
      'bearing',
      'kugellager',
      'lager',
      'axle',
      'steckachse',
      'achse',
      'thru-axle',
      'maxle',
      'enduro bearings',
    ],
  },
  {
    category: 'Schrauben & Kleinteile',
    keywords: [
      'screw',
      'bolt',
      'schraube',
      'washer',
      'unterlegscheibe',
      'nut',
      'mutter',
      'kleinteil',
      'hardware kit',
      'pivot kit',
    ],
  },
  {
    category: 'Rahmen',
    keywords: [
      'frame',
      'rahmen',
      'hanger',
      'schaltauge',
      'udh',
      'seat clamp',
      'sattelklemme',
      'chainstay',
      'kettenstrebe',
      'flip-chip',
      'rocker',
      'wippe',
    ],
  },
];

const GERMAN_QUERY_REPLACEMENTS = [
  [/\bfedergabel\b/gi, 'suspension fork'],
  [/\bdämpfer\b/gi, 'rear shock'],
  [/\bscheibenbremse\b/gi, 'disc brake'],
  [/\bbremsbeläge\b/gi, 'brake pads'],
  [/\bbremsscheibe\b/gi, 'brake rotor'],
  [/\bschaltwerk\b/gi, 'rear derailleur'],
  [/\bschalthebel\b/gi, 'shifter'],
  [/\bkassette\b/gi, 'cassette'],
  [/\bkurbelgarnitur\b/gi, 'crankset'],
  [/\bkurbel\b/gi, 'crankset'],
  [/\binnenlager\b/gi, 'bottom bracket'],
  [/\btretlager\b/gi, 'bottom bracket'],
  [/\bkette\b/gi, 'chain'],
  [/\breifen\b/gi, 'tire'],
  [/\bsteuersatz\b/gi, 'headset'],
  [/\blenker\b/gi, 'handlebar'],
  [/\bvorbau\b/gi, 'stem'],
  [/\bgriffe\b/gi, 'grips'],
  [/\bsattelstütze\b/gi, 'dropper seatpost'],
  [/\bsattel\b/gi, 'saddle'],
  [/\bsteckachse\b/gi, 'thru axle'],
  [/\bschaltauge\b/gi, 'derailleur hanger'],
];

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateIp(rawIp) {
  const ip = String(rawIp || '').trim().replace(/^\[|\]$/g, '');
  const zoneIdx = ip.indexOf('%');
  const cleanIp = zoneIdx >= 0 ? ip.slice(0, zoneIdx) : ip;
  const version = net.isIP(cleanIp);
  if (version === 4) {
    return isPrivateIpv4(cleanIp);
  }
  if (version === 6) {
    const lower = cleanIp.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice(7);
      if (net.isIP(mapped) === 4) {
        return isPrivateIpv4(mapped);
      }
      return true;
    }
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (/^fe[89ab][0-9a-f]:/i.test(lower) || /^fe[89ab][0-9a-f]$/i.test(lower)) return true;
    if (lower.startsWith('ff')) return true;
    return false;
  }
  return true;
}

export async function assertSafePublicUrl(rawUrl, { lookupFn = dns.lookup } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new ValidationError('URL ist erforderlich.');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ValidationError('Ungültige URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ValidationError('Nur http:// und https:// URLs sind erlaubt.');
  }
  if (parsed.username || parsed.password) {
    throw new ValidationError('URLs mit eingebetteten Zugangsdaten sind nicht erlaubt.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.home.arpa')
  ) {
    throw new ValidationError('Lokale oder interne Hostnamen sind nicht erlaubt.');
  }

  if (net.isIP(hostname) !== 0) {
    if (isPrivateIp(hostname)) {
      throw new ValidationError('Private oder lokale IP-Adressen sind nicht erlaubt.');
    }
    return parsed.toString();
  }

  let records;
  try {
    records = await lookupFn(hostname, { all: true });
  } catch {
    throw new ValidationError('Hostnamen-Auflösung fehlgeschlagen.');
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new ValidationError('Keine gültige IP-Adresse für den Hostnamen gefunden.');
  }

  for (const rec of records) {
    const addr = typeof rec === 'string' ? rec : rec?.address;
    if (!addr || isPrivateIp(addr)) {
      throw new ValidationError('Ziel-Adresse verweist auf ein privates oder lokales Netzwerk.');
    }
  }

  return parsed.toString();
}

async function readResponseBuffer(response, maxBytes) {
  if (!response.body) {
    const ab = await response.arrayBuffer();
    const buf = Buffer.from(ab);
    if (buf.length > maxBytes) {
      throw new ValidationError('Antwort überschreitet die maximale Größe.');
    }
    return buf;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new ValidationError('Antwort überschreitet die maximale Größe.');
        }
        chunks.push(Buffer.from(value));
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

export async function safeFetch(
  rawUrl,
  {
    fetchFn = globalThis.fetch,
    lookupFn = dns.lookup,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxBytes = MAX_HTML_BYTES,
    headers = {},
  } = {},
) {
  let currentUrl = await assertSafePublicUrl(rawUrl, { lookupFn });

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetchFn(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
        ...headers,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        throw new ValidationError('Ungültige Weiterleitung ohne Ziel-URL.');
      }
      if (hop >= MAX_REDIRECTS) {
        throw new ValidationError('Zu viele Weiterleitungen.');
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = await assertSafePublicUrl(nextUrl, { lookupFn });
      continue;
    }

    const buffer = await readResponseBuffer(response, maxBytes);
    return {
      url: currentUrl,
      status: response.status,
      ok: response.ok,
      contentType: response.headers.get('content-type') || '',
      buffer,
      text() {
        return buffer.toString('utf8');
      },
    };
  }

  throw new ValidationError('Zu viele Weiterleitungen.');
}

export function decodeHtmlEntities(input) {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#0?39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    });
}

function stripHtmlTags(raw) {
  return decodeHtmlEntities(String(raw || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function isUnwantedImageUrl(url) {
  if (!url || typeof url !== 'string') return true;
  const trimmed = url.trim();
  if (!trimmed) return true;
  return UNWANTED_IMAGE_RE.test(trimmed);
}

function resolveAbsoluteHttpUrl(candidate, baseUrl) {
  if (!candidate || typeof candidate !== 'string') return '';
  const trimmed = candidate.trim();
  if (!trimmed) return '';
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return '';
    return resolved.toString();
  } catch {
    return '';
  }
}

export function inferPartCategory(text, fallback = 'Sonstiges') {
  const haystack = String(text || '').toLowerCase();
  for (const entry of CATEGORY_KEYWORDS) {
    if (entry.keywords.some((kw) => haystack.includes(kw))) {
      return entry.category;
    }
  }
  return PART_CATEGORIES.includes(fallback) ? fallback : 'Sonstiges';
}

function collectJsonLdNodes(node, out = []) {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdNodes(item, out);
    return out;
  }
  if (typeof node === 'object') {
    out.push(node);
    if (Array.isArray(node['@graph'])) {
      collectJsonLdNodes(node['@graph'], out);
    }
  }
  return out;
}

function pickJsonLdImage(rawImage, baseUrl) {
  const candidates = [];
  if (typeof rawImage === 'string') {
    candidates.push(rawImage);
  } else if (Array.isArray(rawImage)) {
    for (const item of rawImage) {
      if (typeof item === 'string') candidates.push(item);
      else if (item && typeof item === 'object' && typeof item.url === 'string') {
        candidates.push(item.url);
      }
    }
  } else if (rawImage && typeof rawImage === 'object' && typeof rawImage.url === 'string') {
    candidates.push(rawImage.url);
  }
  for (const c of candidates) {
    const abs = resolveAbsoluteHttpUrl(c, baseUrl);
    if (abs && !isUnwantedImageUrl(abs)) {
      return abs;
    }
  }
  return '';
}

function extractMetaContent(html, attrName, attrValue) {
  const escaped = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const p1 = new RegExp(
    `<meta[^>]*${attrName}=["']${escaped}["'][^>]*content=["']([^"']+)["']`,
    'i',
  );
  const p2 = new RegExp(
    `<meta[^>]*content=["']([^"']+)["'][^>]*${attrName}=["']${escaped}["']`,
    'i',
  );
  const match = html.match(p1) || html.match(p2);
  return match ? decodeHtmlEntities(match[1]).trim() : '';
}

function appendUniqueSpec(specs, seen, label, value) {
  const cleanLabel = stripHtmlTags(label).slice(0, 120);
  const cleanValue = stripHtmlTags(value).slice(0, 300);
  if (!cleanLabel || !cleanValue) return;
  const key = `${cleanLabel.toLowerCase()}::${cleanValue.toLowerCase()}`;
  if (seen.has(key) || specs.length >= 20) return;
  seen.add(key);
  specs.push({ label: cleanLabel, value: cleanValue });
}

export function extractProductMetadataFromHtml(html, pageUrl) {
  const sourceHtml = String(html || '');
  const ldNodes = [];
  const scriptRe =
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of sourceHtml.matchAll(scriptRe)) {
    try {
      const parsed = JSON.parse(match[1].trim());
      collectJsonLdNodes(parsed, ldNodes);
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  const productNode = ldNodes.find((n) => {
    const t = n?.['@type'];
    if (Array.isArray(t)) return t.includes('Product') || t.includes('ProductGroup');
    return t === 'Product' || t === 'ProductGroup';
  });

  const breadcrumbNode = ldNodes.find((n) => n?.['@type'] === 'BreadcrumbList');
  let subCategory = '';
  if (breadcrumbNode && Array.isArray(breadcrumbNode.itemListElement)) {
    const names = breadcrumbNode.itemListElement
      .map((el) => stripHtmlTags(el?.item?.name || el?.name || ''))
      .filter((n) => n && n.toLowerCase() !== 'home');
    if (names.length > 0) {
      subCategory = names[names.length - 1].slice(0, 120);
    }
  }

  let name = '';
  let brand = '';
  let partNumber = '';
  let specs = '';
  let imageUrl = '';
  let price = null;
  let currency = '';
  const structuredSpecs = [];
  const seenSpecs = new Set();

  if (productNode) {
    name = stripHtmlTags(productNode.name || '');
    if (typeof productNode.brand === 'string') {
      brand = stripHtmlTags(productNode.brand);
    } else if (productNode.brand && typeof productNode.brand === 'object') {
      brand = stripHtmlTags(productNode.brand.name || '');
    }
    partNumber = stripHtmlTags(
      productNode.mpn || productNode.sku || productNode.productID || '',
    );
    specs = stripHtmlTags(productNode.description || '').slice(0, 400);
    imageUrl = pickJsonLdImage(productNode.image, pageUrl);

    const rawOffers = Array.isArray(productNode.offers)
      ? productNode.offers[0]
      : productNode.offers;
    if (rawOffers && typeof rawOffers === 'object') {
      const offerPrice = rawOffers.price ?? rawOffers.lowPrice;
      const num = Number(String(offerPrice ?? '').replace(',', '.'));
      if (Number.isFinite(num) && num > 0 && num < 100000) {
        price = Math.round(num * 100) / 100;
      }
      if (typeof rawOffers.priceCurrency === 'string') {
        currency = rawOffers.priceCurrency.trim().slice(0, 8);
      }
    }

    if (Array.isArray(productNode.additionalProperty)) {
      for (const prop of productNode.additionalProperty) {
        if (prop && typeof prop === 'object') {
          appendUniqueSpec(
            structuredSpecs,
            seenSpecs,
            prop.name || prop.propertyID || '',
            prop.value ?? '',
          );
        }
      }
    }

    if (typeof productNode.color === 'string') {
      appendUniqueSpec(structuredSpecs, seenSpecs, 'Farbe', productNode.color);
    }
    if (typeof productNode.material === 'string') {
      appendUniqueSpec(structuredSpecs, seenSpecs, 'Material', productNode.material);
    }
    if (productNode.weight && typeof productNode.weight === 'object' && productNode.weight.value) {
      appendUniqueSpec(
        structuredSpecs,
        seenSpecs,
        'Gewicht',
        `${productNode.weight.value} ${productNode.weight.unitText || ''}`.trim(),
      );
    }
  }

  // Extract specification table rows if present
  const tableRowRe =
    /<tr[^>]*>\s*<t[hd][^>]*>([\s\S]{1,140}?)<\/t[hd]>\s*<td[^>]*>([\s\S]{1,280}?)<\/td>\s*<\/tr>/gi;
  for (const rowMatch of sourceHtml.matchAll(tableRowRe)) {
    const k = stripHtmlTags(rowMatch[1]);
    const v = stripHtmlTags(rowMatch[2]);
    if (k && v && k.length <= 60 && v.length <= 160 && !/[{}<>]/.test(k + v)) {
      appendUniqueSpec(structuredSpecs, seenSpecs, k, v);
    }
  }

  const ogTitle = extractMetaContent(sourceHtml, 'property', 'og:title');
  const ogDesc =
    extractMetaContent(sourceHtml, 'property', 'og:description') ||
    extractMetaContent(sourceHtml, 'name', 'description');
  const ogImg =
    extractMetaContent(sourceHtml, 'property', 'og:image') ||
    extractMetaContent(sourceHtml, 'name', 'twitter:image');
  const htmlTitleMatch = sourceHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const htmlTitle = htmlTitleMatch ? stripHtmlTags(htmlTitleMatch[1]) : '';

  if (!name) {
    name = ogTitle || htmlTitle;
    name = name.replace(/\s*[|–-]\s*(bike-components|SRAM|FOX|Bike-Mailorder).*$/i, '').trim();
  }
  if (!specs && ogDesc) {
    specs = stripHtmlTags(ogDesc).slice(0, 400);
  }
  if (!imageUrl && ogImg) {
    const absOg = resolveAbsoluteHttpUrl(ogImg, pageUrl);
    if (absOg && !isUnwantedImageUrl(absOg)) {
      imageUrl = absOg;
    }
  }

  if (partNumber) {
    appendUniqueSpec(structuredSpecs, seenSpecs, 'Hersteller-/Artikelnummer', partNumber);
  }

  const category = inferPartCategory(
    `${name} ${brand} ${subCategory} ${specs}`,
    'Sonstiges',
  );

  return {
    name: name.slice(0, 200),
    brand: brand.slice(0, 120),
    category,
    subCategory,
    partNumber: partNumber.slice(0, 120),
    specs,
    structuredSpecs,
    manufacturerUrl: pageUrl,
    imageUrl,
    price,
    currency,
  };
}

export function cleanPartQuery({ name = '', brand = '', partNumber = '' }) {
  let cleaned = String(name || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(für|mit|set|paar|stk|stück|vorne|hinten|links|rechts)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (brand && !cleaned.toLowerCase().includes(brand.toLowerCase())) {
    cleaned = `${brand} ${cleaned}`.trim();
  }

  let english = cleaned;
  for (const [pattern, replacement] of GERMAN_QUERY_REPLACEMENTS) {
    english = english.replace(pattern, replacement);
  }
  english = english.replace(/\s+/g, ' ').trim();

  const queries = [cleaned];
  if (english && english.toLowerCase() !== cleaned.toLowerCase()) {
    queries.push(english);
  }
  if (partNumber && !cleaned.toLowerCase().includes(partNumber.toLowerCase())) {
    queries.push(`${brand} ${partNumber}`.trim());
  }
  return [...new Set(queries.filter((q) => q.length >= 2))];
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

export function scoreCandidate(
  candidate,
  queryTokens,
  brandLower = '',
  targetCategory = '',
) {
  const titleLower = String(candidate.name || '').toLowerCase();
  const vendorLower = String(candidate.brand || '').toLowerCase();
  const combined = `${vendorLower} ${titleLower} ${String(candidate.specs || '').toLowerCase()}`;

  let matches = 0;
  for (const token of queryTokens) {
    if (combined.includes(token)) {
      matches += 1;
    }
  }
  if (queryTokens.length > 0 && matches === 0) {
    return -10;
  }

  let score = (matches / Math.max(1, queryTokens.length)) * 10;

  if (brandLower && (vendorLower.includes(brandLower) || titleLower.includes(brandLower))) {
    score += 3;
  }
  if (candidate.imageUrl && !isUnwantedImageUrl(candidate.imageUrl)) {
    score += 2;
  }
  if (targetCategory && targetCategory !== 'Sonstiges') {
    if (candidate.category === targetCategory) {
      score += 5;
    } else if (candidate.category && candidate.category !== 'Sonstiges') {
      score -= 4;
    }
  }

  const queryJoined = queryTokens.join(' ');
  for (const bad of APPAREL_PENALTY_WORDS) {
    if (titleLower.includes(bad) && !queryJoined.includes(bad)) {
      score -= 8;
    }
  }

  return score;
}

function parseBikeComponentsResults(html) {
  const results = [];
  const seenUrls = new Set();
  const cardRe =
    /<a[^>]*class="[^"]*product-item[^"]*"[^>]*href="(\/de\/[^"]+-p\d+\/)"[^>]*title="([^"]+)"([\s\S]{0,1400}?)<\/a>/gi;

  for (const match of html.matchAll(cardRe)) {
    const href = match[1];
    const title = decodeHtmlEntities(match[2]).trim();
    const inner = match[3] || '';
    const absUrl = `https://www.bike-components.de${href}`;
    if (!title || seenUrls.has(absUrl)) continue;
    seenUrls.add(absUrl);

    const imgMatch = inner.match(/\/assets\/p\/i\/[^/]+\/([a-f0-9]+\.(?:jpg|jpeg|webp|png))/i);
    let imageUrl = '';
    if (imgMatch) {
      const file = imgMatch[1].replace(/\.webp$/i, '.jpg');
      imageUrl = `https://www.bike-components.de/assets/p/i/640x480/${file}`;
    }

    const brandFromSlug = decodeURIComponent(href.split('/')[2] || '').replace(/-/g, ' ');
    const brand =
      brandFromSlug && title.toLowerCase().startsWith(brandFromSlug.toLowerCase())
        ? title.slice(0, brandFromSlug.length)
        : brandFromSlug;

    results.push({
      id: `bc:${href}`,
      name: title.slice(0, 200),
      brand: brand.slice(0, 120),
      category: inferPartCategory(title),
      subCategory: '',
      partNumber: '',
      specs: '',
      structuredSpecs: [],
      manufacturerUrl: absUrl,
      imageUrl,
      price: null,
      currency: 'EUR',
      source: 'bike-components.de',
    });
    if (results.length >= 10) break;
  }

  return results;
}

function parseShopifySuggestResults(jsonData, baseOrigin, sourceName, currency) {
  const products = jsonData?.resources?.results?.products;
  if (!Array.isArray(products)) return [];
  const results = [];
  for (const p of products) {
    if (!p || !p.title || !p.url) continue;
    const absUrl = resolveAbsoluteHttpUrl(p.url.split('?')[0], baseOrigin);
    if (!absUrl) continue;
    const rawImg = typeof p.image === 'string' ? p.image : p.featured_image?.url || '';
    const imageUrl =
      rawImg && !isUnwantedImageUrl(rawImg) ? resolveAbsoluteHttpUrl(rawImg, baseOrigin) : '';
    const numPrice = Number(String(p.price ?? '').replace(',', '.'));
    const price = Number.isFinite(numPrice) && numPrice > 0 ? Math.round(numPrice * 100) / 100 : null;
    const title = decodeHtmlEntities(String(p.title)).trim();
    const vendor = decodeHtmlEntities(String(p.vendor || '')).trim();
    const typeText = decodeHtmlEntities(String(p.type || '')).trim();

    results.push({
      id: `${sourceName}:${absUrl}`,
      name: title.slice(0, 200),
      brand: vendor.slice(0, 120),
      category: inferPartCategory(`${vendor} ${title} ${typeText}`),
      subCategory: typeText.slice(0, 120),
      partNumber: '',
      specs: '',
      structuredSpecs: [],
      manufacturerUrl: absUrl,
      imageUrl,
      price,
      currency,
      source: sourceName,
    });
  }
  return results;
}

export function createWebPartsService({
  fetchFn = globalThis.fetch,
  lookupFn = dns.lookup,
} = {}) {
  const searchCache = new Map();
  const detailsCache = new Map();

  function getCached(map, key) {
    const entry = map.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at > CACHE_TTL_MS) {
      map.delete(key);
      return null;
    }
    return entry.value;
  }

  function setCached(map, key, value) {
    if (map.size >= CACHE_MAX_ENTRIES) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
    map.set(key, { at: Date.now(), value });
  }

  async function fetchWebPartDetails({ url, fallback = {} }) {
    const cleanUrl = await assertSafePublicUrl(url, { lookupFn });
    const cached = getCached(detailsCache, cleanUrl);
    if (cached) {
      return mergeDetails(cached, fallback, cleanUrl);
    }

    const res = await safeFetch(cleanUrl, {
      fetchFn,
      lookupFn,
      timeoutMs: 6500,
      maxBytes: MAX_HTML_BYTES,
    });

    if (!res.ok) {
      throw new ValidationError(`Produktseite konnte nicht geladen werden (HTTP ${res.status}).`);
    }

    const html = res.text();
    const parsed = extractProductMetadataFromHtml(html, res.url);
    setCached(detailsCache, cleanUrl, parsed);
    return mergeDetails(parsed, fallback, res.url);
  }

  function mergeDetails(parsed, fallback, resolvedUrl) {
    const mergedName = parsed.name || String(fallback.name || '').trim() || 'Unbekanntes Teil';
    const mergedBrand = parsed.brand || String(fallback.brand || '').trim();
    const mergedCategory =
      parsed.category && parsed.category !== 'Sonstiges'
        ? parsed.category
        : PART_CATEGORIES.includes(fallback.category)
          ? fallback.category
          : inferPartCategory(`${mergedBrand} ${mergedName}`);
    const mergedImage =
      parsed.imageUrl && !isUnwantedImageUrl(parsed.imageUrl)
        ? parsed.imageUrl
        : fallback.imageUrl && !isUnwantedImageUrl(fallback.imageUrl)
          ? fallback.imageUrl
          : '';

    return {
      id: fallback.id || `url:${resolvedUrl}`,
      name: mergedName.slice(0, 200),
      brand: mergedBrand.slice(0, 120),
      category: mergedCategory,
      subCategory: parsed.subCategory || String(fallback.subCategory || '').slice(0, 120),
      partNumber: parsed.partNumber || String(fallback.partNumber || '').slice(0, 120),
      specs: parsed.specs || String(fallback.specs || '').slice(0, 400),
      structuredSpecs:
        parsed.structuredSpecs.length > 0
          ? parsed.structuredSpecs
          : Array.isArray(fallback.structuredSpecs)
            ? fallback.structuredSpecs
            : [],
      manufacturerUrl: resolvedUrl,
      imageUrl: mergedImage,
      price: parsed.price ?? fallback.price ?? null,
      currency: parsed.currency || fallback.currency || '',
      source: fallback.source || new URL(resolvedUrl).hostname.replace(/^www\./, ''),
    };
  }

  async function queryProviders(query) {
    const providers = [
      {
        name: 'bike-components.de',
        run: async () => {
          const url = `https://www.bike-components.de/de/s/?keywords=${encodeURIComponent(query)}`;
          const res = await safeFetch(url, { fetchFn, lookupFn, timeoutMs: 5500 });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return parseBikeComponentsResults(res.text());
        },
      },
      {
        name: 'bike-mailorder.com',
        run: async () => {
          const url = `https://www.bike-mailorder.com/search/suggest.json?q=${encodeURIComponent(query)}&resources[type]=product&resources[limit]=8`;
          const res = await safeFetch(url, {
            fetchFn,
            lookupFn,
            timeoutMs: 5500,
            headers: { Accept: 'application/json' },
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = JSON.parse(res.text());
          return parseShopifySuggestResults(
            data,
            'https://www.bike-mailorder.com',
            'bike-mailorder.com',
            'EUR',
          );
        },
      },
      {
        name: 'worldwidecyclery.com',
        run: async () => {
          const url = `https://www.worldwidecyclery.com/search/suggest.json?q=${encodeURIComponent(query)}&resources[type]=product&resources[limit]=8`;
          const res = await safeFetch(url, {
            fetchFn,
            lookupFn,
            timeoutMs: 5500,
            headers: { Accept: 'application/json' },
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = JSON.parse(res.text());
          return parseShopifySuggestResults(
            data,
            'https://www.worldwidecyclery.com',
            'Worldwide Cyclery',
            'USD',
          );
        },
      },
      {
        name: 'fanatikbike.com',
        run: async () => {
          const url = `https://www.fanatikbike.com/search/suggest.json?q=${encodeURIComponent(query)}&resources[type]=product&resources[limit]=8`;
          const res = await safeFetch(url, {
            fetchFn,
            lookupFn,
            timeoutMs: 5500,
            headers: { Accept: 'application/json' },
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = JSON.parse(res.text());
          return parseShopifySuggestResults(
            data,
            'https://www.fanatikbike.com',
            'Fanatik Bike',
            'USD',
          );
        },
      },
    ];

    const settled = await Promise.allSettled(providers.map((p) => p.run()));
    const combined = [];
    let successCount = 0;
    const sourcesChecked = [];

    settled.forEach((outcome, index) => {
      const providerName = providers[index].name;
      if (outcome.status === 'fulfilled') {
        successCount += 1;
        sourcesChecked.push(providerName);
        combined.push(...outcome.value);
      }
    });

    return {
      items: combined,
      offline: successCount === 0,
      sourcesChecked,
    };
  }

  async function searchWebParts({ query, category = 'all', limit = 16 }) {
    const trimmed = String(query || '').trim();
    if (/^https?:\/\//i.test(trimmed)) {
      const item = await fetchWebPartDetails({ url: trimmed });
      return {
        query: trimmed,
        results: item ? [item] : [],
        offline: false,
        sourcesChecked: [item.source],
      };
    }

    const cacheKey = `${trimmed.toLowerCase()}::${category}::${limit}`;
    const cached = getCached(searchCache, cacheKey);
    if (cached) return cached;

    const queries = cleanPartQuery({ name: trimmed });
    const primaryQuery = queries[0] || trimmed;
    let { items, offline, sourcesChecked } = await queryProviders(primaryQuery);

    if (items.length === 0 && queries.length > 1 && !offline) {
      const secondary = await queryProviders(queries[1]);
      items = secondary.items;
      sourcesChecked = [...new Set([...sourcesChecked, ...secondary.sourcesChecked])];
    }

    const queryTokens = tokenize(primaryQuery);
    const seen = new Set();
    const ranked = [];

    for (const item of items) {
      if (category && category !== 'all' && item.category !== category) {
        continue;
      }
      const dedupeKey = `${item.brand.toLowerCase()}::${item.name.toLowerCase()}`;
      if (seen.has(dedupeKey) || seen.has(item.manufacturerUrl)) {
        continue;
      }
      const score = scoreCandidate(item, queryTokens);
      if (score < 3) continue;
      seen.add(dedupeKey);
      seen.add(item.manufacturerUrl);
      ranked.push({ item, score });
    }

    ranked.sort((a, b) => b.score - a.score);
    const payload = {
      query: trimmed,
      results: ranked.slice(0, limit).map((r) => r.item),
      offline,
      sourcesChecked,
    };

    if (!offline) {
      setCached(searchCache, cacheKey, payload);
    }
    return payload;
  }

  async function findBestPartImage({
    name = '',
    brand = '',
    category = '',
    partNumber = '',
    manufacturerUrl = '',
  }) {
    const trimmedName = String(name || '').trim();
    if (!trimmedName) return null;

    const lowerName = trimmedName.toLowerCase();
    const isSmallHardware = SMALL_PART_WORDS.some((w) => lowerName.includes(w));
    const isGenericOverviewUrl = GENERIC_BIKE_URL_RE.test(manufacturerUrl || '');

    // 1. Try direct manufacturer URL if it is product-specific (not a generic bike/series overview page)
    if (manufacturerUrl && /^https?:\/\//i.test(manufacturerUrl) && !isGenericOverviewUrl) {
      try {
        const parsedUrl = new URL(manufacturerUrl);
        if (parsedUrl.pathname && parsedUrl.pathname !== '/') {
          const details = await fetchWebPartDetails({ url: manufacturerUrl });
          if (details?.imageUrl && !isUnwantedImageUrl(details.imageUrl)) {
            return { imageUrl: details.imageUrl, source: details.source };
          }
        }
      } catch {
        // Fallback to web search
      }
    }

    // 2. Search across online catalogs with cleaned queries (plus concise model-only fallback)
    const queryVariants = cleanPartQuery({ name: trimmedName, brand, partNumber });
    const coreWords = tokenize(queryVariants[0] || trimmedName).slice(0, 3).join(' ');
    if (coreWords && !queryVariants.some((q) => q.toLowerCase() === coreWords)) {
      queryVariants.push(coreWords);
    }
    const brandLower = String(brand || '').trim().toLowerCase();

    for (const q of queryVariants) {
      const searchRes = await searchWebParts({ query: q, category: 'all', limit: 10 });
      const queryTokens = tokenize(q);
      let best = null;
      let bestScore = 0;

      for (const candidate of searchRes.results) {
        if (!candidate.imageUrl || isUnwantedImageUrl(candidate.imageUrl)) continue;
        const sc = scoreCandidate(candidate, queryTokens, brandLower, category);
        if (sc > bestScore) {
          bestScore = sc;
          best = candidate;
        }
      }

      if (best && bestScore >= 7) {
        return { imageUrl: best.imageUrl, source: best.source };
      }
    }

    // 2b. If product search had no strong match and we skipped a series page, try its image as fallback (except small hardware on full-bike page)
    if (
      manufacturerUrl &&
      /^https?:\/\//i.test(manufacturerUrl) &&
      isGenericOverviewUrl &&
      !(isSmallHardware && /\/status-160\/p\/199767/i.test(manufacturerUrl))
    ) {
      try {
        const details = await fetchWebPartDetails({ url: manufacturerUrl });
        if (details?.imageUrl && !isUnwantedImageUrl(details.imageUrl)) {
          return { imageUrl: details.imageUrl, source: details.source };
        }
      } catch {
        // Ignore fallback error
      }
    }

    // 3. Fallback to Wikimedia Commons
    try {
      const wikiQuery = `${queryVariants[0] || trimmedName} bicycle`;
      const wikiUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(wikiQuery)}&gsrlimit=5&prop=imageinfo&iiprop=url|mime&iiurlwidth=640&format=json`;
      const res = await safeFetch(wikiUrl, { fetchFn, lookupFn, timeoutMs: 4500 });
      if (res.ok) {
        const data = JSON.parse(res.text());
        const pages = Object.values(data?.query?.pages || {});
        for (const page of pages) {
          const info = page?.imageinfo?.[0];
          const mime = info?.mime || '';
          const candidateUrl = info?.thumburl || info?.url || '';
          if (
            ['image/jpeg', 'image/png', 'image/webp'].includes(mime) &&
            candidateUrl &&
            !isUnwantedImageUrl(candidateUrl)
          ) {
            return { imageUrl: candidateUrl, source: 'Wikimedia Commons' };
          }
        }
      }
    } catch {
      // Ignore Wikimedia fallback failure
    }

    return null;
  }

  async function cacheRemoteImage(imageUrl, uploadsDir) {
    if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) {
      return imageUrl || '';
    }
    if (!uploadsDir) {
      return imageUrl;
    }

    try {
      const res = await safeFetch(imageUrl, {
        fetchFn,
        lookupFn,
        timeoutMs: 6500,
        maxBytes: MAX_IMAGE_BYTES,
        headers: {
          Accept: 'image/webp,image/png,image/jpeg,image/*;q=0.8',
        },
      });
      if (!res.ok) return imageUrl;

      const buf = res.buffer;
      let ext = null;
      if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        ext = 'jpg';
      } else if (
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      ) {
        ext = 'png';
      } else if (
        buf.length >= 12 &&
        buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buf.subarray(8, 12).toString('ascii') === 'WEBP'
      ) {
        ext = 'webp';
      }

      if (!ext) {
        return imageUrl;
      }

      fs.mkdirSync(uploadsDir, { recursive: true });
      const fileName = `${randomUUID()}.${ext}`;
      fs.writeFileSync(path.join(uploadsDir, fileName), buf);
      return `/uploads/${fileName}`;
    } catch {
      return imageUrl;
    }
  }

  return {
    searchWebParts,
    fetchWebPartDetails,
    findBestPartImage,
    cacheRemoteImage,
  };
}
