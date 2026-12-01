// Device grid (option B): the /grid page asks /api/grid, which turns the page's query string into a `serp`
// compare call. Compare reads saved searches only, so opening the page never searches Google.
// Kept free of the HTTP server so the same two functions can back a Vercel function later (docs/DEVICE-GRID.md).

const DEVICES = ['desktop', 'mobile', 'tablet'];
const SESSIONS = ['signed_out', 'signed_in', 'signed_in_unpersonalized'];
const list = (v, allowed, dflt) => {
  if (v == null || v === '') return dflt;
  const xs = [...new Set(String(v).split(',').map(s => s.trim()).filter(Boolean))];
  return xs.length && xs.length <= allowed.length && xs.every(x => allowed.includes(x)) ? xs : null;
};

// URLSearchParams → arguments for the gateway's serp tool, or null when invalid.
export function gridArgs(params) {
  const query = String(params.get('q') || '').trim();
  if (query.length < 2 || query.length > 300) return null;
  const devices = list(params.get('devices'), DEVICES, ['desktop', 'mobile', 'tablet']);
  const sessions = list(params.get('sessions'), SESSIONS, ['signed_out']);
  if (!devices || !sessions) return null;
  const n = devices.length * sessions.length;
  if (n < 2 || n > 6) return null;
  const args = { action: 'compare', query, devices, sessions };
  const location = params.get('location');
  if (location != null && location !== '') { const l = location.trim(); if (l.length < 2 || l.length > 80) return null; args.location = l; }
  const language = params.get('language');
  if (language != null && language !== '') { if (!/^[a-z]{2}$/.test(language)) return null; args.language = language; }
  return args;
}

// The part of a compare answer the page shows: conditions, pages with their ranks, overlap and notes.
export function gridView(r) {
  if (!r || r.error || !Array.isArray(r.conditions) || !Array.isArray(r.pages)) return r;
  return { status: r.status, query: r.query, overlap_top: r.overlap_top ?? null, notes: r.notes || [],
    conditions: r.conditions.map(c => ({ condition: c.condition, status: c.status, fetched_at: c.fetched_at ?? null })),
    pages: r.pages.slice(0, 100).map(p => ({ url: p.url, title: p.title || '', ranks: p.ranks || [], in_all: Boolean(p.in_all), ...(p.url_exact === false ? { url_exact: false } : {}) })) };
}
