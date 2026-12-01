// Google location targeting. A location is a Google canonical place name ("Pittsburgh,Pennsylvania,United States");
// the browser route sends it as a uule parameter and the SERP APIs as their own location setting.
// "City, ST" with a US state code is expanded to the canonical form; anything else is used as given, with the
// spaces around commas removed. Google ignores names it doesn't know, so a capture records the name it sent.

const US_STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska',
  NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina',
  ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island',
  SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

// Returns the canonical name, or null when the input can't be a place name.
export function canonicalLocation(input) {
  if (typeof input !== 'string') return null;
  const parts = input.split(',').map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean);
  if (!parts.length || parts.some(p => !/^[\p{L}\p{M}0-9 .'’()-]+$/u.test(p))) return null;
  if (parts.length === 2 && /^[A-Za-z]{2}$/.test(parts[1]) && US_STATES[parts[1].toUpperCase()]) parts.splice(1, 1, US_STATES[parts[1].toUpperCase()], 'United States');
  const name = parts.join(',');
  // uule carries the name's length in one base64 character, so names are limited to 63 bytes.
  return Buffer.byteLength(name, 'utf8') <= 63 ? name : null;
}

// Google's uule value for a canonical name: a fixed prefix, the name's length as one base64 character, then the name in base64.
export function uule(name) {
  const n = Buffer.byteLength(name, 'utf8');
  if (n < 1 || n > 63) throw Error('invalid_location');
  return 'w+CAIQICI' + B64[n] + Buffer.from(name, 'utf8').toString('base64').replace(/=+$/, '');
}

// The country code a canonical name implies, used as gl when the caller gave none.
export function locationCountry(name) { return /,United States$/.test(name || '') ? 'us' : null; }
