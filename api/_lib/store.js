// Shared Upstash Redis helpers, used by /api/db (the app's sync), /api/push and the background agent.
// Files under api/_lib are helpers, not endpoints (Vercel skips paths that start with "_").
export const COLS = ['tasks', 'appts', 'mem', 'notes', 'mail', 'wx'];
export const P = 'fahim:';
const URL_ = () => (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/$/, '');
const TOKEN = () => (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();

export const storeConfigured = () => !!(URL_() && TOKEN() && process.env.APP_PASSCODE);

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

const parse = s => { try { return JSON.parse(s); } catch (e) { return null; } };

// Every collection, as the app sees it.
export async function readAll(cols = COLS) {
  const all = await redis(cols.map(c => ['HVALS', P + c]));
  const data = {};
  cols.forEach((c, i) => { data[c] = (all[i] || []).map(parse).filter(Boolean); });
  return data;
}

// Save documents and bump the revisions (overall and this collection's), so open apps pull the change within seconds.
export async function putDocs(col, docs) {
  if (!COLS.includes(col) || !docs.length) return;
  const cmds = docs.map(d => ['HSET', P + col, String(d.id), JSON.stringify(d)]);
  cmds.push(['HINCRBY', P + 'crev', col, 1], ['INCR', P + 'rev']);
  await redis(cmds);
}

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
