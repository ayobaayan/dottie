/*
  Dottie's Learning Worlds: family accounts API (Cloudflare Pages Function + D1).

  Every request to /api/... lands here. The D1 database must be bound to this
  Pages project with the variable name DB (see README, step 3).

  Routes
    GET    /api/session                 who is signed in
    POST   /api/signup                  { email, password }          -> { user, recoveryCode }
    POST   /api/signin                  { email, password }          -> { user }
    POST   /api/signout
    POST   /api/recover                 { email, code, password }    -> { user, recoveryCode }
    POST   /api/recovery-code           { password }                 -> { recoveryCode }
    PUT    /api/pin                     { pin_hash }
    GET    /api/children                                             -> [child]
    POST   /api/children                { name, game }               -> child
    GET    /api/children/:id                                         -> child | null
    PATCH  /api/children/:id            { name?, progress? }
    DELETE /api/children/:id

  Optional environment variable: ALLOW_SIGNUPS = "false" turns off new accounts.
*/

const COOKIE = 'dottie_session';
const SESSION_DAYS = 60;
const MAX_CHILDREN = 12;
const MAX_PROGRESS_CHARS = 500000;
const MAX_FAILED = 10;            // wrong passwords or codes before a pause
const LOCK_MINUTES = 15;
const PBKDF2_ITERATIONS = 100000; // the most Cloudflare Workers allow
const GAMES = ['little', 'discovery'];
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

class ApiError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
const fail = (status, message, code) => { throw new ApiError(status, message, code); };

/* ---------- small helpers ---------- */
const enc = new TextEncoder();
const now = () => Date.now();
const iso = t => new Date(t).toISOString();

function json(data, status = 200, extra = {}) {
  const h = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  for (const [k, v] of Object.entries(extra)) h.append(k, v);
  return new Response(JSON.stringify(data), { status, headers: h });
}
function b64(bytes) { let s = ''; for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b); return btoa(s); }
function b64url(bytes) { return b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function randomBytes(n) { return crypto.getRandomValues(new Uint8Array(n)); }
async function sha256(str) { return b64(await crypto.subtle.digest('SHA-256', enc.encode(str))); }
async function pbkdf2(password, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: PBKDF2_ITERATIONS }, key, 256);
  return b64(bits);
}
function sameText(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
function newRecoveryCode() {
  const r = randomBytes(16);
  let c = '';
  for (let i = 0; i < 16; i++) c += CODE_ALPHABET[r[i] % 32]; // 256 is a multiple of 32, so no bias
  return c.match(/.{4}/g).join('-');
}
const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const codeHash = (userId, code) => sha256('dottie-recovery:' + userId + ':' + normCode(code));

function cookieValue(request, name) {
  const all = request.headers.get('Cookie') || '';
  for (const part of all.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}
const sessionCookie = (token, maxAge) => `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

async function body(request) {
  if (!/^application\/json\b/i.test(request.headers.get('Content-Type') || '')) fail(415, 'Requests must be JSON.');
  const text = await request.text();
  if (text.length > MAX_PROGRESS_CHARS + 10000) fail(413, 'That is too much data to save at once.');
  try { const v = JSON.parse(text || '{}'); return v && typeof v === 'object' ? v : {}; } catch { fail(400, 'Invalid request.'); }
}

function checkEmail(email) {
  email = String(email || '').trim();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Please enter a valid email address.');
  return email;
}
function checkPassword(pw) {
  pw = String(pw || '');
  if (pw.length < 8) fail(400, 'Passwords need at least 8 characters.');
  if (pw.length > 200) fail(400, 'That password is too long.');
  return pw;
}
function checkName(name) {
  name = String(name || '').trim();
  if (!name) fail(400, 'Please type a name.');
  if (name.length > 40) fail(400, 'Names can be up to 40 characters.');
  return name;
}

const publicUser = u => ({ id: u.id, email: u.email, user_metadata: { pin_hash: u.pin_hash || '' } });
const publicChild = c => {
  let progress = {};
  try { progress = JSON.parse(c.progress || '{}'); } catch {}
  return { id: c.id, name: c.name, game: c.game, progress, created_at: iso(c.created_at), updated_at: iso(c.updated_at) };
};

/* ---------- sessions ---------- */
async function startSession(env, userId) {
  const token = b64url(randomBytes(32));
  const expires = now() + SESSION_DAYS * 864e5;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND expires_at < ?').bind(userId, now()),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(await sha256(token), userId, expires)
  ]);
  return sessionCookie(token, SESSION_DAYS * 86400);
}

async function currentUser(request, env) {
  const token = cookieValue(request, COOKIE);
  if (!token) return null;
  const th = await sha256(token);
  const row = await env.DB.prepare(
    'SELECT u.*, s.expires_at AS s_exp FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?'
  ).bind(th, now()).first();
  if (!row) return null;
  // Keep active families signed in: renew once less than half the session time is left.
  if (row.s_exp - now() < SESSION_DAYS * 864e5 / 2) {
    await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').bind(now() + SESSION_DAYS * 864e5, th).run();
    row._renew = sessionCookie(token, SESSION_DAYS * 86400);
  }
  return row;
}
async function requireUser(request, env) {
  const u = await currentUser(request, env);
  if (!u) fail(401, 'Please sign in again.', 'signed_out');
  return u;
}

/* ---------- wrong-password pauses ---------- */
function checkLock(u) {
  if (u && u.locked_until > now()) fail(429, `Too many tries. Please wait ${Math.ceil((u.locked_until - now()) / 60000)} minutes and try again.`);
}
async function noteFailure(env, u) {
  if (!u) return;
  const failed = (u.failed || 0) + 1;
  if (failed >= MAX_FAILED) await env.DB.prepare('UPDATE users SET failed = 0, locked_until = ? WHERE id = ?').bind(now() + LOCK_MINUTES * 60000, u.id).run();
  else await env.DB.prepare('UPDATE users SET failed = ? WHERE id = ?').bind(failed, u.id).run();
}
async function passwordMatches(u, password) {
  // Unknown emails still pay for a hash, so response times don't reveal which emails have accounts.
  const h = await pbkdf2(password, u ? u.pass_salt : 'no-such-user');
  return !!u && sameText(h, u.pass_hash);
}

/* ---------- route handlers ---------- */
async function signup(request, env) {
  if (String(env.ALLOW_SIGNUPS || '').toLowerCase() === 'false') fail(403, 'New family accounts are turned off on this site.');
  const b = await body(request);
  const email = checkEmail(b.email), password = checkPassword(b.password);
  if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first())
    fail(409, 'There is already an account with that email. Try signing in instead.');
  const id = crypto.randomUUID(), salt = b64(randomBytes(16)), code = newRecoveryCode();
  try {
    await env.DB.prepare('INSERT INTO users (id, email, pass_hash, pass_salt, recovery_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, email, await pbkdf2(password, salt), salt, await codeHash(id, code), now()).run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e && e.message))) fail(409, 'There is already an account with that email. Try signing in instead.');
    throw e;
  }
  const cookie = await startSession(env, id);
  return json({ user: publicUser({ id, email, pin_hash: '' }), recoveryCode: code }, 200, { 'Set-Cookie': cookie });
}

async function signin(request, env) {
  const b = await body(request);
  const email = String(b.email || '').trim(), password = String(b.password || '');
  const u = email ? await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first() : null;
  checkLock(u);
  if (!(await passwordMatches(u, password))) { await noteFailure(env, u); fail(400, 'That email and password don\'t match.'); }
  if (u.failed) await env.DB.prepare('UPDATE users SET failed = 0 WHERE id = ?').bind(u.id).run();
  const cookie = await startSession(env, u.id);
  return json({ user: publicUser(u) }, 200, { 'Set-Cookie': cookie });
}

async function signout(request, env) {
  const token = cookieValue(request, COOKIE);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
}

async function recover(request, env) {
  const b = await body(request);
  const email = String(b.email || '').trim(), password = checkPassword(b.password);
  const u = email ? await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first() : null;
  checkLock(u);
  const ok = !!u && sameText(await codeHash(u.id, b.code), u.recovery_hash);
  if (!ok) { await noteFailure(env, u); fail(400, 'That email and recovery code don\'t match.'); }
  const salt = b64(randomBytes(16)), code = newRecoveryCode();
  // New password and a fresh recovery code; every other signed-in device is signed out.
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pass_hash = ?, pass_salt = ?, recovery_hash = ?, failed = 0, locked_until = 0 WHERE id = ?')
      .bind(await pbkdf2(password, salt), salt, await codeHash(u.id, code), u.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id)
  ]);
  const cookie = await startSession(env, u.id);
  return json({ user: publicUser(u), recoveryCode: code }, 200, { 'Set-Cookie': cookie });
}

async function recoveryCode(request, env, u) {
  const b = await body(request);
  checkLock(u);
  if (!(await passwordMatches(u, String(b.password || '')))) { await noteFailure(env, u); fail(400, 'That password isn\'t right.'); }
  const code = newRecoveryCode();
  await env.DB.prepare('UPDATE users SET recovery_hash = ?, failed = 0 WHERE id = ?').bind(await codeHash(u.id, code), u.id).run();
  return json({ recoveryCode: code });
}

async function setPin(request, env, u) {
  const b = await body(request);
  const h = String(b.pin_hash ?? '');
  if (!/^(-?\d{1,12})?$/.test(h)) fail(400, 'Invalid PIN.');
  await env.DB.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').bind(h, u.id).run();
  return json({ ok: true });
}

async function listChildren(env, u) {
  const { results } = await env.DB.prepare('SELECT * FROM children WHERE parent_id = ? ORDER BY created_at').bind(u.id).all();
  return json(results.map(publicChild));
}

async function addChild(request, env, u) {
  const b = await body(request);
  const name = checkName(b.name), game = String(b.game || '');
  if (!GAMES.includes(game)) fail(400, 'Please choose a game.');
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM children WHERE parent_id = ?').bind(u.id).first('n');
  if (n >= MAX_CHILDREN) fail(400, `A family can have up to ${MAX_CHILDREN} players.`);
  const c = { id: crypto.randomUUID(), parent_id: u.id, name, game, progress: '{}', created_at: now(), updated_at: now() };
  await env.DB.prepare('INSERT INTO children (id, parent_id, name, game, progress, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(c.id, c.parent_id, c.name, c.game, c.progress, c.created_at, c.updated_at).run();
  return json(publicChild(c));
}

async function getChild(env, u, id) {
  const c = await env.DB.prepare('SELECT * FROM children WHERE id = ? AND parent_id = ?').bind(id, u.id).first();
  return json(c ? publicChild(c) : null);
}

async function updateChild(request, env, u, id) {
  const b = await body(request);
  const sets = [], vals = [];
  if ('name' in b) { sets.push('name = ?'); vals.push(checkName(b.name)); }
  if ('progress' in b) {
    if (!b.progress || typeof b.progress !== 'object' || Array.isArray(b.progress)) fail(400, 'Invalid progress.');
    const p = JSON.stringify(b.progress);
    if (p.length > MAX_PROGRESS_CHARS) fail(413, 'This player\'s saved progress is too large.');
    sets.push('progress = ?'); vals.push(p);
  }
  if (!sets.length) fail(400, 'Nothing to change.');
  sets.push('updated_at = ?'); vals.push(now());
  const r = await env.DB.prepare(`UPDATE children SET ${sets.join(', ')} WHERE id = ? AND parent_id = ?`).bind(...vals, id, u.id).run();
  if (!r.meta.changes) fail(404, 'That player was not found.');
  return json({ ok: true });
}

async function deleteChild(env, u, id) {
  await env.DB.prepare('DELETE FROM children WHERE id = ? AND parent_id = ?').bind(id, u.id).run();
  return json({ ok: true });
}

/* ---------- tables (same as schema.sql), created automatically on first use ---------- */
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, pass_hash TEXT NOT NULL, pass_salt TEXT NOT NULL, recovery_hash TEXT NOT NULL, pin_hash TEXT NOT NULL DEFAULT '', failed INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE, expires_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id)`,
  `CREATE TABLE IF NOT EXISTS children (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE, name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40), game TEXT NOT NULL CHECK (game IN ('little', 'discovery')), progress TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS children_parent_idx ON children (parent_id)`
];
const createTables = env => env.DB.batch(SCHEMA.map(s => env.DB.prepare(s)));

/* ---------- router ---------- */
async function route(request, env, params) {
  const method = request.method;
  const parts = [].concat(params.path || []).filter(Boolean);
  const [a, id, extra] = parts;
  if (extra) fail(404, 'Not found.');

  if (a === 'session' && method === 'GET') {
    const u = await currentUser(request, env);
    return json({ user: u ? publicUser(u) : null }, 200, u && u._renew ? { 'Set-Cookie': u._renew } : {});
  }
  if (method === 'POST' && a === 'signup' && !id) return signup(request, env);
  if (method === 'POST' && a === 'signin' && !id) return signin(request, env);
  if (method === 'POST' && a === 'signout' && !id) return signout(request, env);
  if (method === 'POST' && a === 'recover' && !id) return recover(request, env);

  const u = await requireUser(request, env);
  if (method === 'POST' && a === 'recovery-code' && !id) return recoveryCode(request, env, u);
  if (method === 'PUT' && a === 'pin' && !id) return setPin(request, env, u);
  if (a === 'children' && !id) {
    if (method === 'GET') return listChildren(env, u);
    if (method === 'POST') return addChild(request, env, u);
  }
  if (a === 'children' && id) {
    if (method === 'GET') return getChild(env, u, id);
    if (method === 'PATCH') return updateChild(request, env, u, id);
    if (method === 'DELETE') return deleteChild(env, u, id);
  }
  fail(404, 'Not found.');
}

export async function onRequest({ request, env, params }) {
  try {
    if (!env.DB) fail(503, 'The family database is not connected yet. See README step 3 (Bindings).', 'setup');
    // Changes must come from this site's own pages (protects against other sites posting on a parent's behalf).
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const origin = request.headers.get('Origin');
      if (!origin || origin !== new URL(request.url).origin) fail(403, 'Request blocked.');
    }
    const spare = request.clone();
    try { return await route(request, env, params); }
    catch (e) {
      if (!/no such table/i.test(String(e && e.message))) throw e;
      await createTables(env);           // brand-new database: make the tables, then try once more
      return await route(spare, env, params);
    }
  } catch (e) {
    if (e instanceof ApiError) return json({ error: e.message, code: e.code }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on the server. Please try again.' }, 500);
  }
}
