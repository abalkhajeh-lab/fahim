// Fahim's sign-in: one owner, a passcode (APP_PASSCODE), and optionally a 6-digit code from an
// authenticator app (two-step verification, turned on from the app's 🔒 menu).
//
// - The passcode never stays on the phone. Signing in gives the browser a session cookie that page
//   scripts can't read (HttpOnly), that is sent only over HTTPS (Secure) and only by Fahim's own pages
//   (SameSite=Strict, __Host- prefix), and that expires after 30 days.
// - Sessions are listed in Redis, so "sign out of all devices" really ends them. Changing APP_PASSCODE
//   (or SESSION_SECRET) also ends every session at once.
// - Wrong passcodes are rate limited: 5 tries per IP per 15 minutes, 20 tries in total per hour.
// - Every endpoint fails closed: with no APP_PASSCODE set, nothing that costs money or shows data answers.
import crypto from 'node:crypto';
import { P, redis, redisConfigured, seal, unseal } from './store.js';

const PASS = () => (process.env.APP_PASSCODE || '').trim();
export const authConfigured = () => !!PASS();
export const COOKIE = '__Host-fahim';
const SESSION_DAYS = 30;
const IP_TRIES = 5, IP_WINDOW = 15 * 60;
const ALL_TRIES = 20, ALL_WINDOW = 60 * 60;

const sha = s => crypto.createHash('sha256').update(String(s)).digest();
// Compares secrets in constant time (hashing first makes the lengths equal), so timing leaks nothing.
export const safeEqual = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const signKey = () => sha('fahim-session|' + PASS() + '|' + (process.env.SESSION_SECRET || '').trim());
const sign = s => crypto.createHmac('sha256', signKey()).update(s).digest('base64url');

export function clientIp(req) {
  // Vercel sets these itself (a client can't spoof x-real-ip there).
  return String(req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0] || '').trim() || 'unknown';
}

function readCookie(req) {
  for (const part of String(req.headers.cookie || '').split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === COOKIE) return part.slice(i + 1);
  }
  return '';
}

const cookieHeader = (value, maxAge) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

export const clearCookie = res => res.setHeader('Set-Cookie', cookieHeader('', 0));

// Blocks requests that another website makes on the user's behalf (CSRF).
function sameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin;
  if (origin) {
    try { if (new URL(origin).host !== req.headers.host) return false; } catch (e) { return false; }
  }
  return true;
}

// A short, readable name for the device, shown in the list of signed-in devices.
function deviceName(req) {
  const ua = String(req.headers['user-agent'] || '');
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'جهاز';
  const br = /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  const city = decodeURIComponent(String(req.headers['x-vercel-ip-city'] || ''));
  const country = String(req.headers['x-vercel-ip-country'] || '');
  return { device: [os, br].filter(Boolean).join(' · '), place: [city, country].filter(Boolean).join(', ') };
}

export async function getSession(req) {
  if (!authConfigured()) return null;
  const tok = readCookie(req);
  const m = /^v1\.([A-Za-z0-9_-]{20,64})\.(\d{10,13})\.([A-Za-z0-9_-]{43})$/.exec(tok);
  if (!m) return null;
  const [, id, exp, sig] = m;
  if (!safeEqual(sig, sign(`v1.${id}.${exp}`))) return null;
  if (+exp < Date.now()) return null;
  if (redisConfigured()) {
    const [rec] = await redis([['HGET', P + 'sessions', id]]);
    if (!rec) return null; // signed out, or "sign out of all devices"
  }
  return { id, exp: +exp };
}

// Use at the top of every endpoint that costs money or shows the user's data.
export async function requireAuth(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!authConfigured()) {
    res.status(503).json({ error: 'APP_PASSCODE is not set in Vercel, so Fahim stays locked', code: 'auth_not_configured' });
    return false;
  }
  if (req.method !== 'GET' && !sameOrigin(req)) { res.status(403).json({ error: 'cross-site request blocked', code: 'forbidden' }); return false; }
  let s = null;
  try { s = await getSession(req); } catch (e) { console.error('session check', e && e.message); }
  if (!s) { res.status(401).json({ error: 'sign in required', code: 'login_required' }); return false; }
  req.session = s;
  return true;
}

export async function createSession(req, res) {
  const id = crypto.randomBytes(24).toString('base64url');
  const exp = Date.now() + SESSION_DAYS * 86400e3;
  if (redisConfigured()) {
    const info = { created: Date.now(), exp, ...deviceName(req) };
    await redis([['HSET', P + 'sessions', id, seal(JSON.stringify(info))]]);
    pruneSessions().catch(() => {});
  }
  const body = `v1.${id}.${exp}`;
  res.setHeader('Set-Cookie', cookieHeader(`${body}.${sign(body)}`, SESSION_DAYS * 86400));
  return { id, exp };
}

async function pruneSessions() {
  const [raw] = await redis([['HGETALL', P + 'sessions']]);
  const old = [];
  for (const [id, info] of pairs(raw)) {
    let d = null; try { d = JSON.parse(unseal(info)); } catch (e) {}
    if (!d || d.exp < Date.now()) old.push(id);
  }
  if (old.length) await redis([['HDEL', P + 'sessions', ...old]]);
}

function pairs(raw) {
  if (Array.isArray(raw)) { const out = []; for (let i = 0; i + 1 < raw.length; i += 2) out.push([raw[i], raw[i + 1]]); return out; }
  return raw && typeof raw === 'object' ? Object.entries(raw) : [];
}

export async function listSessions(currentId) {
  if (!redisConfigured()) return [];
  const [raw] = await redis([['HGETALL', P + 'sessions']]);
  return pairs(raw).map(([id, info]) => {
    let d = {}; try { d = JSON.parse(unseal(info)) || {}; } catch (e) {}
    return { id: id.slice(0, 8), current: id === currentId, device: d.device || '', place: d.place || '', created: d.created || 0 };
  }).filter(s => s.created).sort((a, b) => b.created - a.created);
}

export async function endSession(id) { if (redisConfigured() && id) await redis([['HDEL', P + 'sessions', id]]); }
export async function endAllSessions() { if (redisConfigured()) await redis([['DEL', P + 'sessions']]); }
export async function endSessionByPrefix(prefix) {
  if (!redisConfigured() || !/^[A-Za-z0-9_-]{8}$/.test(prefix || '')) return false;
  const [raw] = await redis([['HKEYS', P + 'sessions']]);
  const ids = (raw || []).filter(id => id.startsWith(prefix));
  if (ids.length) await redis([['HDEL', P + 'sessions', ...ids]]);
  return ids.length > 0;
}

// ---- Brute-force protection ----
const mem = new Map(); // fallback when Redis isn't set up (per server instance only)
async function counters(ip) {
  if (!redisConfigured()) return [mem.get('ip:' + ip) || 0, mem.get('all') || 0];
  const [a, b] = await redis([['GET', P + 'lf:ip:' + ip], ['GET', P + 'lf:all']]);
  return [+a || 0, +b || 0];
}
export async function loginBlocked(ip) {
  const [a, b] = await counters(ip);
  if (a >= IP_TRIES) return { minutes: Math.ceil(IP_WINDOW / 60) };
  if (b >= ALL_TRIES) return { minutes: Math.ceil(ALL_WINDOW / 60) };
  return null;
}
export async function loginFailed(ip) {
  if (!redisConfigured()) {
    mem.set('ip:' + ip, (mem.get('ip:' + ip) || 0) + 1); mem.set('all', (mem.get('all') || 0) + 1);
    setTimeout(() => mem.delete('ip:' + ip), IP_WINDOW * 1000).unref?.();
    return;
  }
  const out = await redis([['INCR', P + 'lf:ip:' + ip], ['INCR', P + 'lf:all']]);
  const cmds = [];
  if (+out[0] === 1) cmds.push(['EXPIRE', P + 'lf:ip:' + ip, String(IP_WINDOW)]);
  if (+out[1] === 1) cmds.push(['EXPIRE', P + 'lf:all', String(ALL_WINDOW)]);
  if (cmds.length) await redis(cmds);
  return { ipCount: +out[0], allCount: +out[1] };
}
export async function loginSucceeded(ip) {
  if (!redisConfigured()) { mem.delete('ip:' + ip); return; }
  await redis([['DEL', P + 'lf:ip:' + ip]]);
}
export const checkPasscode = given => authConfigured() && typeof given === 'string' && given.length <= 200 && safeEqual(given.trim(), PASS());
export const passcodeWeak = () => PASS().length < 10;

// ---- Two-step verification (TOTP, RFC 6238: the 6-digit codes of Google Authenticator, iPhone Passwords...) ----
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function b32encode(buf) {
  let bits = 0, val = 0, out = '';
  for (const byte of buf) { val = (val << 8) | byte; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function b32decode(s) {
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const ch of clean) { val = (val << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
export function totpAt(secret, counter) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', b32decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
// Returns the time step the code belongs to (±30 seconds of clock drift allowed), or -1.
export function totpMatch(secret, code, now = Date.now()) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return -1;
  const t = Math.floor(now / 30000);
  for (const d of [0, -1, 1]) if (safeEqual(totpAt(secret, t + d), c)) return t + d;
  return -1;
}
export const newTotpSecret = () => b32encode(crypto.randomBytes(20));
export const totpUri = secret => `otpauth://totp/${encodeURIComponent('Fahim')}?secret=${secret}&issuer=${encodeURIComponent('Fahim')}&algorithm=SHA1&digits=6&period=30`;

// FAHIM_2FA_OFF=1 in Vercel turns two-step verification off, as a way back in if the authenticator phone is lost.
const twofaOverride = () => /^(1|true|yes)$/i.test((process.env.FAHIM_2FA_OFF || '').trim());
export async function getTwofa() {
  if (!redisConfigured() || twofaOverride()) return null;
  const [raw] = await redis([['GET', P + 'auth:totp']]);
  if (!raw) return null;
  try { return JSON.parse(unseal(raw)); } catch (e) { return null; }
}
export async function setTwofa(v) {
  if (!v) { await redis([['DEL', P + 'auth:totp']]); return; }
  await redis([['SET', P + 'auth:totp', seal(JSON.stringify(v))]]);
}
// Accepts a code once only (a code someone overheard or saw can't be reused).
export async function useTotp(tf, code) {
  const step = totpMatch(tf.secret, code);
  if (step < 0 || step <= (tf.last || 0)) return false;
  await setTwofa({ ...tf, last: step });
  return true;
}
