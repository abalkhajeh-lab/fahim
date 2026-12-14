// Fahim's shared storage, so the phone and the computer see the same tasks, appointments, notes and memories.
// Uses Upstash Redis (Vercel → Storage → Create → Upstash for Redis). Env, added for you by Vercel:
// KV_REST_API_URL + KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN). Needs APP_PASSCODE.
import { COLS, P, redis, readAll, storeConfigured } from './_lib/store.js';

export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const configured = storeConfigured();
  if (req.method === 'GET' && req.query.probe) { res.status(200).json({ configured }); return; }
  if (!configured) { res.status(503).json({ error: 'storage not set up', code: 'not_configured' }); return; }
  if (req.headers['x-fahim-pass'] !== process.env.APP_PASSCODE) { res.status(401).json({ error: 'passcode required' }); return; }
  try {
    if (req.method === 'GET') {
      const known = String(req.query.rev || '');
      const [rev] = await redis([['GET', P + 'rev']]);
      const cur = String(rev || '0');
      if (known && known === cur) { res.status(200).json({ rev: cur }); return; }
      const data = await readAll();
      res.status(200).json({ rev: cur, data });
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
      cmds.push(['INCR', P + 'rev']);
      const out = await redis(cmds);
      res.status(200).json({ rev: String(out[out.length - 1]) });
      return;
    }
    res.status(405).json({ error: 'GET or POST' });
  } catch (e) {
    console.error('db', e && e.message);
    res.status(502).json({ error: 'storage error', code: 'db_error' });
  }
}
