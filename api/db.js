// Fahim's shared storage, so the phone and the computer see the same tasks, appointments, notes and memories.
// Uses Upstash Redis (Vercel → Storage → Create → Upstash for Redis). Env, added for you by Vercel:
// KV_REST_API_URL + KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN). Needs APP_PASSCODE.
export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };

const COLS = ['tasks', 'appts', 'mem', 'notes', 'mail', 'wx'];
const P = 'fahim:';
const URL_ = () => (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/$/, '');
const TOKEN = () => (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();

// Upstash returns HGETALL as a flat [field, value, ...] list.
const hashObj = raw => {
  const o = {};
  if (Array.isArray(raw)) for (let i = 0; i + 1 < raw.length; i += 2) o[raw[i]] = String(raw[i + 1]);
  else if (raw && typeof raw === 'object') for (const k in raw) o[k] = String(raw[k]);
  return o;
};

async function redis(cmds) {
  const r = await fetch(URL_() + '/pipeline', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + TOKEN(), 'content-type': 'application/json' },
    body: JSON.stringify(cmds)
  });
  if (!r.ok) throw new Error('redis ' + r.status + ' ' + (await r.text().catch(() => '')).slice(0, 200));
  const out = await r.json();
  return out.map(x => { if (x.error) throw new Error(x.error); return x.result; });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const configured = !!(URL_() && TOKEN() && process.env.APP_PASSCODE);
  if (req.method === 'GET' && req.query.probe) { res.status(200).json({ configured }); return; }
  if (!configured) { res.status(503).json({ error: 'storage not set up', code: 'not_configured' }); return; }
  if (req.headers['x-fahim-pass'] !== process.env.APP_PASSCODE) { res.status(401).json({ error: 'passcode required' }); return; }
  try {
    if (req.method === 'GET') {
      const known = String(req.query.rev || '');
      const [rev, crevRaw] = await redis([['GET', P + 'rev'], ['HGETALL', P + 'crev']]);
      const cur = String(rev || '0');
      if (known && known === cur) { res.status(200).json({ rev: cur }); return; }
      // Send only the collections that changed since the app's last pull (the app passes its per-collection
      // counters in "c"), so a new task or a weather update doesn't re-download every lecture transcript.
      const crev = hashObj(crevRaw);
      let have = null;
      if (known && req.query.c) { try { have = JSON.parse(String(req.query.c)); } catch (e) { have = null; } }
      const cols = have && typeof have === 'object' ? COLS.filter(c => String(have[c] || 0) !== String(crev[c] || 0)) : COLS;
      const all = cols.length ? await redis(cols.map(c => ['HVALS', P + c])) : [];
      const data = {};
      cols.forEach((c, i) => { data[c] = (all[i] || []).map(s => { try { return JSON.parse(s); } catch (e) { return null; } }).filter(Boolean); });
      res.status(200).json({ rev: cur, crev, data, partial: cols.length < COLS.length });
      return;
    }
    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const ops = Array.isArray(body.ops) ? body.ops.slice(0, 500) : [];
      const cmds = [];
      for (const o of ops) {
        if (!o || !COLS.includes(o.col)) continue;
        const id = String(o.id || '').slice(0, 120);
        if (!id) continue;
        if (o.op === 'del') cmds.push(['HDEL', P + o.col, id]);
        else if (o.op === 'set' && o.doc && typeof o.doc === 'object') {
          const s = JSON.stringify({ ...o.doc, id });
          if (s.length > 900000) continue;
          cmds.push(['HSET', P + o.col, id, s]);
        }
      }
      if (!cmds.length) { res.status(400).json({ error: 'nothing to save' }); return; }
      // Bump the counter of each collection touched, then the overall revision (in this order, so a reader
      // that sees the new revision also sees which collections changed).
      for (const c of new Set(ops.filter(o => o && COLS.includes(o.col)).map(o => o.col))) cmds.push(['HINCRBY', P + 'crev', c, 1]);
      cmds.push(['INCR', P + 'rev'], ['HGETALL', P + 'crev']);
      const out = await redis(cmds);
      res.status(200).json({ rev: String(out[out.length - 2]), crev: hashObj(out[out.length - 1]) });
      return;
    }
    res.status(405).json({ error: 'GET or POST' });
  } catch (e) {
    console.error('db', e && e.message);
    res.status(502).json({ error: 'storage error', code: 'db_error' });
  }
}
