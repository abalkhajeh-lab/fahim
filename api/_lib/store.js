// Shared Upstash Redis helpers, used by /api/db (the app's sync), /api/push and the background agent.
// Files under api/_lib are helpers, not endpoints (Vercel skips paths that start with "_").
import crypto from 'node:crypto';

export const COLS = ['tasks', 'appts', 'mem', 'notes', 'mail', 'wx'];
export const P = 'fahim:';
const URL_ = () => (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/$/, '');
const TOKEN = () => (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();

export const redisConfigured = () => !!(URL_() && TOKEN());
export const storeConfigured = () => !!(redisConfigured() && (process.env.APP_PASSCODE || '').trim());

// Optional encryption at rest: with FAHIM_DATA_KEY set, every saved document is encrypted (AES-256-GCM)
// before it reaches Upstash, so someone who gets into the database sees only scrambled text.
// Documents saved before the key was set are still read, and re-saved encrypted the next time they are read.
const DATA_KEY = () => { const k = (process.env.FAHIM_DATA_KEY || '').trim(); return k ? crypto.createHash('sha256').update('fahim-data|' + k).digest() : null; };
const ENC = 'enc1:';
export function seal(str) {
  const key = DATA_KEY(); if (!key) return str;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(String(str), 'utf8'), c.final()]);
  return ENC + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}
export function unseal(str) {
  if (typeof str !== 'string' || !str.startsWith(ENC)) return str;
  const key = DATA_KEY(); if (!key) return null;
  try {
    const b = Buffer.from(str.slice(ENC.length), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch (e) { console.error('decrypt failed: FAHIM_DATA_KEY does not match the key the data was saved with'); return null; }
}
export const isSealed = s => typeof s === 'string' && s.startsWith(ENC);

export async function redis(cmds) {
  const r = await fetch(URL_() + '/pipeline', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + TOKEN(), 'content-type': 'application/json' },
    body: JSON.stringify(cmds)
  });
  if (!r.ok) throw new Error('redis ' + r.status + ' ' + (await r.text().catch(() => '')).slice(0, 200));
  const out = await r.json();
  return out.map(x => { if (x.error) throw new Error(x.error); return x.result; });
}

export const parse = s => { try { return JSON.parse(unseal(s)); } catch (e) { return null; } };

// Every collection, as the app sees it.
export async function readAll(cols = COLS) {
  const all = await redis(cols.map(c => ['HVALS', P + c]));
  const data = {};
  const migrate = [];
  cols.forEach((c, i) => {
    data[c] = (all[i] || []).map(s => {
      const d = parse(s);
      if (d && d.id != null && DATA_KEY() && !isSealed(s)) migrate.push(['HSET', P + c, String(d.id), seal(JSON.stringify(d))]);
      return d;
    }).filter(Boolean);
  });
  // Encrypt documents that were saved before FAHIM_DATA_KEY was set (once; no revision bump, the content is the same).
  if (migrate.length) await redis(migrate).catch(e => console.error('encrypt migration', e && e.message));
  return data;
}

// Save documents and bump the revisions (overall and this collection's), so open apps pull the change within seconds.
export async function putDocs(col, docs) {
  if (!COLS.includes(col) || !docs.length) return;
  const cmds = docs.map(d => ['HSET', P + col, String(d.id), seal(JSON.stringify(d))]);
  cmds.push(['HINCRBY', P + 'crev', col, 1], ['INCR', P + 'rev']);
  await redis(cmds);
}

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
