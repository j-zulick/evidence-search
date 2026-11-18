// v1.6 — self-service sign-up for hosted deployments.
// POST /v1/signup {name, invite?} creates a client and returns its token once. Off unless
// RESEARCH_SIGNUP=invite (needs a valid invite code) or RESEARCH_SIGNUP=open.
//
// - Signed-up clients live in their own file (default <state>/signup-clients.json, same format as clients.json),
//   so they take effect at once with no restart, and the operator's clients.json is never written by the service.
//   The operator manages them with the same tool: clients.mjs --file <state>/signup-clients.json list|limits|revoke.
// - Invites are stored hashed (code_sha256) with a preset, limits, a use count and an expiry
//   (clients.mjs invite ... writes them and prints the code once).
// - Open sign-up is capped to the `simple` or `search` preset and a daily limit; it can never grant research or all.
// - Caps: RESEARCH_SIGNUP_MAX clients (default 100, and 500 including operator clients), 5 sign-ups per IP per hour.
// - A signed-up client can delete itself with POST /v1/signup/revoke and its own token.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';

const sha = s => createHash('sha256').update(s).digest('hex');
const OPEN_PRESETS = new Set(['simple', 'search']);

export function signupPolicy(env = {}, presets = {}) {
  const mode = env.RESEARCH_SIGNUP || 'off';
  if (!['off', 'invite', 'open'].includes(mode)) throw Error('invalid_signup_mode');
  if (mode === 'off') return null;
  const preset = env.RESEARCH_SIGNUP_PRESET || 'simple';
  if (!presets[preset]) throw Error('invalid_signup_preset');
  if (mode === 'open' && !OPEN_PRESETS.has(preset)) throw Error('open_signup_preset_must_be_simple_or_search');
  const perDay = Number(env.RESEARCH_SIGNUP_PER_DAY || 100);
  const max = Number(env.RESEARCH_SIGNUP_MAX || 100);
  if (!Number.isInteger(perDay) || perDay < 1 || perDay > 100000 || !Number.isInteger(max) || max < 1 || max > 500) throw Error('invalid_signup_limits');
  const state = env.RESEARCH_STATE_DIR || './state';
  return Object.freeze({ mode, preset, perDay, max, perIpPerHour: 5,
    clientsFile: env.RESEARCH_SIGNUP_CLIENTS_FILE || join(state, 'signup-clients.json'),
    invitesFile: env.RESEARCH_SIGNUP_INVITES_FILE || join(state, 'signup-invites.json') });
}

const readJson = (f, fallback) => { try { return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : fallback; } catch { return fallback; } };
const writeJson = (f, v) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f + '.tmp', JSON.stringify(v, null, 2) + '\n', { mode: 0o600 }); renameSync(f + '.tmp', f); };

export class SignupStore {
  // presets: name -> tool list (from clients.mjs); operatorIds: ids already taken in clients.json.
  constructor({ policy, presets, operatorIds = [], validTools = null, now = Date.now, token = () => randomBytes(32).toString('base64url') }) {
    this.policy = policy; this.presets = presets; this.operatorIds = new Set(operatorIds); this.validTools = validTools; this.now = now; this.token = token;
    this.list = readJson(policy.clientsFile, []).filter(c => /^[a-z0-9_-]{1,60}$/.test(c?.id) && /^[a-f0-9]{64}$/.test(c?.token_sha256) && Array.isArray(c.tools) && (!validTools || c.tools.every(t => validTools.includes(t))));
    this.ipWindows = new Map();
  }
  clients() { return this.list; }
  status() { return { enabled: true, mode: this.policy.mode, preset: this.policy.preset, clients: this.list.length, max: this.policy.max }; }

  #takeInvite(code) {
    const invites = readJson(this.policy.invitesFile, []);
    const h = sha(String(code || ''));
    const i = invites.findIndex(v => v.code_sha256 === h);
    if (i < 0) return { error: 'invalid_invite' };
    const v = invites[i];
    if (v.expires_at && Date.parse(v.expires_at) < this.now()) return { error: 'invite_expired' };
    if ((v.used || 0) >= (v.max_uses || 1)) return { error: 'invite_used_up' };
    invites[i] = { ...v, used: (v.used || 0) + 1 };
    return { invite: v, commit: () => writeJson(this.policy.invitesFile, invites) };
  }

  // Returns { code, payload } for the HTTP layer.
  signup(body, ip = 'unknown') {
    const now = this.now();
    let w = this.ipWindows.get(ip); if (!w || w.until < now) { w = { until: now + 3_600_000, count: 0 }; this.ipWindows.set(ip, w); }
    if (++w.count > this.policy.perIpPerHour) return { code: 429, payload: { error: 'too_many_signups', retry_after_s: Math.ceil((w.until - now) / 1000) } };
    const name = String(body?.name || '').trim().toLowerCase();
    if (!/^[a-z0-9_-]{3,40}$/.test(name)) return { code: 400, payload: { error: 'invalid_name', hint: '3-40 characters: a-z 0-9 _ -' } };
    const id = 'u-' + name;
    if (this.operatorIds.has(id) || this.list.some(c => c.id === id)) return { code: 409, payload: { error: 'name_taken' } };
    if (this.list.length >= this.policy.max || this.list.length + this.operatorIds.size >= 500) return { code: 503, payload: { error: 'signup_full' } };
    let preset = this.policy.preset, perDay = this.policy.perDay, commit = () => {};
    if (this.policy.mode === 'invite') {
      const r = this.#takeInvite(body?.invite);
      if (r.error) return { code: 403, payload: { error: r.error } };
      if (r.invite.preset && this.presets[r.invite.preset]) preset = r.invite.preset;
      if (Number.isInteger(r.invite.per_day)) perDay = r.invite.per_day;
      commit = r.commit;
    }
    const tools = this.presets[preset];
    const token = this.token();
    const client = { id, token_sha256: sha(token), tools: [...tools], limits: { per_day: perDay }, signup: { at: new Date(now).toISOString(), via: this.policy.mode } };
    commit();
    this.list = [...this.list, client];
    writeJson(this.policy.clientsFile, this.list);
    return { code: 201, payload: { status: 'ok', client_id: id, token, preset, tools: client.tools, limits: client.limits, note: 'The token is shown once. Store it now. Revoke it with POST /v1/signup/revoke.' } };
  }

  revoke(clientId) {
    const before = this.list.length;
    this.list = this.list.filter(c => c.id !== clientId);
    if (this.list.length === before) return { code: 404, payload: { error: 'not_a_signup_client' } };
    writeJson(this.policy.clientsFile, this.list);
    return { code: 200, payload: { status: 'revoked', client_id: clientId } };
  }
}

// Operator side: create an invite; returns { invites, code } (code shown once).
export function addInvite(invites, { preset = 'simple', perDay, uses = 1, days = 14, now = Date.now(), code = randomBytes(12).toString('base64url') } = {}) {
  if (!Number.isInteger(uses) || uses < 1 || uses > 1000 || !Number.isInteger(days) || days < 1 || days > 365) throw Error('invalid invite');
  const v = { code_sha256: sha(code), preset, max_uses: uses, used: 0, expires_at: new Date(now + days * 86_400_000).toISOString(), created_at: new Date(now).toISOString() };
  if (Number.isInteger(perDay)) v.per_day = perDay;
  return { invites: [...(Array.isArray(invites) ? invites : []), v], code };
}
