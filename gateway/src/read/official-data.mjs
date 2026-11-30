// Official data that a page reader handles badly, read from the publisher's public API instead.
//
// NHTSA vehicle recalls. NHTSA's recall pages need JavaScript to show the list (seen live: the page read with no recall
// list), and its public API answers with JSON too long for one page budget (29 recalls for a 2021 F-150). Research
// reads https://api.nhtsa.gov/recalls/recallsByVehicle?make=…&model=…&modelYear=… once per model year. The reader turns the JSON into one short
// block per recall, newest first, using NHTSA's own words: campaign number, report date, component and the
// summary's opening sentence. The text is derived the same way on every read, so a live re-check finds the same
// quote; the raw JSON is what the WARC capture keeps.

export const NHTSA_RECALLS = /^https:\/\/api\.nhtsa\.gov\/recalls\/recallsByVehicle\?/i;
const SUMMARY_CHARS = 240;

const dmy = s => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s || '')); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (t.length <= n) return t;
  const end = t.slice(0, n).search(/[.!?](?=\s)[^.!?]*$/);   // the last sentence end inside the limit
  return end > 60 ? t.slice(0, end + 1) : t.slice(0, t.lastIndexOf(' ', n)) + ' …';
};

// url, raw JSON text -> { title, text } or null (not an NHTSA recall answer)
export function officialText(url, body) {
  if (!NHTSA_RECALLS.test(String(url))) return null;
  let j; try { j = JSON.parse(body); } catch { return null; }
  if (!j || !Array.isArray(j.results)) return null;
  const q = new URL(url).searchParams;
  const what = [q.get('make'), q.get('model'), q.get('modelYear')].filter(Boolean).map(s => s.toUpperCase()).join(' ');
  const rows = j.results.filter(r => r && r.NHTSACampaignNumber)
    .map(r => ({ id: String(r.NHTSACampaignNumber), date: dmy(r.ReportReceivedDate), component: String(r.Component || '').trim(), summary: clip(r.Summary, SUMMARY_CHARS) }))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || a.id.localeCompare(b.id));
  const head = `NHTSA recalls for ${what}: ${rows.length} campaign${rows.length === 1 ? '' : 's'} (newest first).`;
  const blocks = rows.map(r => `Campaign ${r.id} (reported ${r.date || 'date not given'}) - ${r.component || 'component not given'}\n${r.summary}`);
  return { title: `NHTSA recalls: ${what}`, text: [head, ...blocks].join('\n\n') };
}

// A read result -> the reshaped text, or null. The JSON comes from the raw response when the native reader fetched it,
// or from the reader's text when a fallback did (seen live: the API refused the native reader, and Firecrawl returned the
// JSON inside a Markdown code fence, with no raw body).
export function officialFromRead(url, rawBody, text) {
  if (!NHTSA_RECALLS.test(String(url))) return null;
  const fromRaw = rawBody ? officialText(url, String(rawBody)) : null;
  if (fromRaw) return fromRaw;
  const t = String(text || '').trim().replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/, '');
  return officialText(url, t);
}

// Research: direct reads for a vehicle-recall question that names a make, a model and model years.
const MAKES = ['Acura', 'Audi', 'BMW', 'Buick', 'Cadillac', 'Chevrolet', 'Chrysler', 'Dodge', 'Ford', 'GMC', 'Honda', 'Hyundai', 'Infiniti', 'Jeep', 'Kia', 'Lexus',
  'Lincoln', 'Mazda', 'Mercedes-Benz', 'Mitsubishi', 'Nissan', 'Porsche', 'Ram', 'Rivian', 'Subaru', 'Tesla', 'Toyota', 'Volkswagen', 'Volvo'];
const MAX_YEARS = 3;

export function vehicleOf(objective = '') {
  const o = String(objective);
  if (!/\brecalls?\b/i.test(o)) return null;
  const mk = MAKES.find(m => new RegExp(`\\b${m.replace('-', '[- ]')}\\b`, 'i').test(o));
  if (!mk) return null;
  const after = o.slice(o.search(new RegExp(`\\b${mk.replace('-', '[- ]')}\\b`, 'i')) + mk.length).trim();
  const model = (after.match(/^([A-Za-z0-9][A-Za-z0-9-]*)/) || [])[1];
  if (!model || /^(recalls?|trucks?|cars?|vehicles?|models?)$/i.test(model)) return null;
  const years = new Set();
  for (const m of o.matchAll(/\b((?:19|20)\d{2})\s*(?:-|–|to|through)\s*((?:19|20)\d{2})\b/g)) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (b >= a && b - a < 10) for (let y = a; y <= b; y++) years.add(y);
  }
  for (const m of o.matchAll(/\b((?:19|20)\d{2})\b/g)) years.add(Number(m[1]));
  const ys = [...years].filter(y => y >= 1990 && y <= 2035).sort((a, b) => a - b).slice(0, MAX_YEARS);
  return ys.length ? { make: mk, model, years: ys } : null;
}

export function officialCandidates(objective = '') {
  const v = vehicleOf(objective);
  if (!v) return [];
  return v.years.map(y => ({
    url: `https://api.nhtsa.gov/recalls/recallsByVehicle?make=${encodeURIComponent(v.make.toUpperCase())}&model=${encodeURIComponent(v.model.toUpperCase())}&modelYear=${y}`,
    discovery: { engine: 'official_data', query: `NHTSA recalls ${v.make} ${v.model} ${y}`, rank: 1, title: `NHTSA recalls: ${v.make} ${v.model} ${y}`, published_date: null },
  }));
}

// A listing page for another place: the question names a city ("in Sarasota, Florida") and the address names a
// different "<city>-<state>" (".../hudson-fl", "Used-Cars-in-Machesney-Park-IL"). Seen live: listings for the server's
// area filled the page budget.
// Every state code counts, but the codes that are also common address words (IN, OR, ME, OK, CO, DE, LA, …) only
// when the word before them is a place-like word of 4+ letters that is not a common address word: "atlanta-ga"
// counts, "sign-in", "near-me", "check-in", "opt-in" and "drive-in" never do. Seen live: an Atlanta, GA listing page
// got through when GA was left out entirely.
const STATES = 'ak|az|ca|ct|fl|ia|il|ks|ky|md|mi|mn|ms|mt|nc|nd|nh|nj|nm|nv|ny|pa|ri|sc|sd|tn|tx|ut|va|vt|wa|wi|wv|wy|dc';
const AMBIGUOUS = 'al|ar|co|de|ga|hi|id|in|la|ma|me|mo|ne|oh|ok|or';
const ADDRESS_WORDS = new Set(['sign', 'log', 'login', 'logon', 'opt', 'check', 'near', 'contact', 'made', 'plug', 'built', 'drive', 'walk', 'drop',
  'roll', 'tie', 'carry', 'dine', 'shop', 'add', 'about', 'email', 'call', 'text', 'help', 'home', 'save', 'find', 'tell', 'join', 'trade', 'book',
  'more', 'demo', 'start', 'share', 'follow', 'like', 'view', 'show', 'come', 'take', 'make', 'give', 'pay', 'ask', 'try', 'rate', 'love', 'meet',
  'only', 'what', 'where', 'when', 'who', 'how', 'why', 'this', 'that', 'free', 'best', 'cheap', 'used', 'cars', 'sale', 'deals', 'offers', 'search']);
const NAMED_STATES = { alabama: 'al', alaska: 'ak', arizona: 'az', arkansas: 'ar', california: 'ca', colorado: 'co', connecticut: 'ct', delaware: 'de', florida: 'fl', georgia: 'ga',
  hawaii: 'hi', idaho: 'id', illinois: 'il', indiana: 'in', iowa: 'ia', kansas: 'ks', kentucky: 'ky', louisiana: 'la', maine: 'me', maryland: 'md', massachusetts: 'ma', michigan: 'mi',
  minnesota: 'mn', mississippi: 'ms', missouri: 'mo', montana: 'mt', nebraska: 'ne', nevada: 'nv', ohio: 'oh', oklahoma: 'ok', oregon: 'or', pennsylvania: 'pa', tennessee: 'tn',
  texas: 'tx', utah: 'ut', vermont: 'vt', virginia: 'va', washington: 'wa', wisconsin: 'wi', wyoming: 'wy' };

export function placeOf(objective = '') {
  const m = /\b(?:in|near|around)\s+([A-Z][a-z]+(?:\s[A-Z][a-z]+)?),\s*([A-Z]{2}\b|[A-Z][a-z]+)/.exec(String(objective));
  if (!m) return null;
  const st = m[2].length === 2 ? m[2].toLowerCase() : NAMED_STATES[m[2].toLowerCase()];
  return st ? { city: m[1].toLowerCase().replace(/\s+/g, '-'), state: st } : null;
}

export function otherPlace(url, place) {
  if (!place) return false;
  let path = ''; try { const u = new URL(url); path = decodeURIComponent(u.pathname + u.search).toLowerCase().replace(/[_+ ]/g, '-'); } catch { return false; }
  const re = new RegExp(`(?:^|[/=-])((?:[a-z]+-){0,3}?[a-z]+)-(${STATES}|${AMBIGUOUS})(?=$|[/_?&.-])`, 'g');
  let seen = false;
  for (const m of path.matchAll(re)) {
    const slug = m[1].replace(/^(?:used-cars-in|cars-for-sale-in|used|in|cars|shopping)-/, '');
    if (!slug || slug.length < 3) continue;
    if (new RegExp(`^(?:${AMBIGUOUS})$`).test(m[2])) {
      const last = slug.split('-').pop();
      if (last.length < 4 || ADDRESS_WORDS.has(last)) continue;   // "sign-in", "near-me": not a place
    }
    if (m[2] === place.state && (slug === place.city || slug.endsWith('-' + place.city) || slug.startsWith(place.city))) return false;   // the place asked for
    seen = true;
  }
  return seen;
}
