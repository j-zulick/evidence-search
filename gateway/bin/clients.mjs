#!/usr/bin/env node
// Manage gateway clients (one token per user or app) with tool grants and daily limits. Tokens are printed once and
// only their SHA-256 is stored. The gateway reads the file at start-up, so restart it after a change.
//
//   node gateway/bin/clients.mjs add alice --preset search --per-day 300 --tool-limit google_search=40
//   node gateway/bin/clients.mjs add demo --preset search --per-day 50 --per-minute 10      # a public demo client
//   node gateway/bin/clients.mjs limits alice --per-day 500 --tool-limit research_start=10
//   node gateway/bin/clients.mjs list
//   node gateway/bin/clients.mjs revoke alice
//   node gateway/bin/clients.mjs invite --preset simple --per-day 100 --uses 5 --days 14   # sign-up invite
//
// File: --file <path> or RESEARCH_CLIENTS_FILE (default ./secrets/clients.json). Presets: simple, search, research, all.
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { toolSchemas } from '../src/platform.mjs';
import { validateLimits } from '../src/quotas.mjs';
import { addInvite } from '../src/signup.mjs';

const TOOLS = Object.keys(toolSchemas);
export const PRESETS = {
  simple: ['search', 'read', 'research', 'verify', 'status'],   // the five-tool front door
  public: ['search', 'status'],   // the public site's visitor client: also list it in RESEARCH_OPEN_ONLY_CLIENTS (open engines and YaCy only)
  core: ['search', 'serp', 'read', 'research', 'export', 'verify', 'crawl', 'track', 'status'],   // the nine core tools
  search: ['research_status', 'research_search', 'google_search', 'compare_search', 'duckduckgo_search', 'search_and_read', 'read_page', 'research_profile_search'],
  seo: ['research_status', 'google_search', 'compare_search', 'serp_features', 'geo_track_run', 'geo_report', 'read_page', 'page_changes'],   // search visibility and GEO
  research: ['research_status', 'research_search', 'google_search', 'compare_search', 'search_and_read', 'read_page', 'plan_research', 'research_start', 'research_progress', 'research_cancel', 'research_report', 'research_export', 'verify_citation', 'research_archive', 'page_changes', 'read_evidence'],
  all: TOOLS,
};

export function parseArgs(argv) {
  const [cmd, ...more] = argv; const id = more[0] && !more[0].startsWith('--') ? more.shift() : undefined; const rest = more;
  const o = { cmd, id, toolLimits: {} };
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i], v = rest[i + 1];
    if (k === '--file') { o.file = v; i++; }
    else if (k === '--preset') { o.preset = v; i++; }
    else if (k === '--tools') { o.tools = v.split(',').map(s => s.trim()).filter(Boolean); i++; }
    else if (k === '--per-day') { o.perDay = Number(v); i++; }
    else if (k === '--per-minute') { o.perMinute = Number(v); i++; }
    else if (k === '--uses') { o.uses = Number(v); i++; }
    else if (k === '--days') { o.days = Number(v); i++; }
    else if (k === '--tool-limit') { const [t, n] = String(v).split('='); o.toolLimits[t] = Number(n); i++; }
    else throw Error('unknown option ' + k);
  }
  return o;
}

export function apply(clients, o, { token = randomBytes(32).toString('base64url') } = {}) {
  const list = Array.isArray(clients) ? clients.slice() : [];
  const find = () => list.findIndex(c => c.id === o.id);
  const limitsFrom = (base = {}) => {
    const l = { ...base };
    if (Number.isFinite(o.perDay)) l.per_day = o.perDay;
    if (Number.isFinite(o.perMinute)) l.per_minute = o.perMinute;
    if (Object.keys(o.toolLimits).length) l.tools = { ...(base.tools || {}), ...o.toolLimits };
    if (!validateLimits(l, TOOLS)) throw Error('invalid limits');
    return Object.keys(l).length ? l : undefined;
  };
  if (o.cmd === 'invite') {
    if (!PRESETS[o.preset || 'simple']) throw Error('unknown preset');
    const r = addInvite(clients, { preset: o.preset || 'simple', perDay: Number.isFinite(o.perDay) ? o.perDay : undefined, uses: o.uses ?? 1, days: o.days ?? 14 });
    return { clients: r.invites, output: `Invite (${o.preset || 'simple'}, ${o.uses ?? 1} use(s), ${o.days ?? 14} days). Code (shown once): ${r.code}` };
  }
  if (o.cmd === 'list') return { clients: list, output: list.map(c => `${c.id}\t${c.tools.length} tools\t${JSON.stringify(c.limits || {})}`).join('\n') || '(no clients)' };
  if (!/^[a-z0-9_-]{1,60}$/.test(o.id || '')) throw Error('client id must be 1-60 of a-z 0-9 _ -');
  if (o.cmd === 'add') {
    if (find() >= 0) throw Error(`client ${o.id} exists (use limits, or revoke first)`);
    const tools = o.tools || PRESETS[o.preset || 'simple'];
    if (!tools || tools.some(t => !TOOLS.includes(t))) throw Error('unknown preset or tool');
    const c = { id: o.id, token_sha256: createHash('sha256').update(token).digest('hex'), tools };
    const l = limitsFrom(); if (l) c.limits = l;
    list.push(c);
    return { clients: list, output: `Added ${o.id} (${tools.length} tools${l ? ', limits ' + JSON.stringify(l) : ''}).\nToken (shown once, store it now): ${token}` };
  }
  const i = find(); if (i < 0) throw Error(`no client ${o.id}`);
  if (o.cmd === 'limits') { const l = limitsFrom(list[i].limits || {}); list[i] = { ...list[i], ...(l ? { limits: l } : {}) }; return { clients: list, output: `Limits for ${o.id}: ${JSON.stringify(l || {})}` }; }
  if (o.cmd === 'revoke') { list.splice(i, 1); return { clients: list, output: `Revoked ${o.id}.` }; }
  throw Error('commands: add, limits, list, revoke, invite');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const o = parseArgs(process.argv.slice(2));
    const file = o.file || (o.cmd === 'invite' ? process.env.RESEARCH_SIGNUP_INVITES_FILE || './state/signup-invites.json' : process.env.RESEARCH_CLIENTS_FILE || './secrets/clients.json');
    const current = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
    const { clients, output } = apply(current, o);
    if (o.cmd !== 'list') { writeFileSync(file + '.tmp', JSON.stringify(clients, null, 2) + '\n', { mode: 0o600 }); renameSync(file + '.tmp', file); }
    console.log(output);
    if (o.cmd !== 'list' && o.cmd !== 'invite') console.log('Restart the gateway to apply (sign-up clients and invites apply at once).');
  } catch (e) { console.error('clients: ' + e.message); process.exit(2); }
}
