// GET: is push set up, and the public key the phone needs to subscribe.
// POST { subscription }: remember this device so the background agent can notify it.
import { storeConfigured } from './_lib/store.js';
import { requireAuth } from './_lib/auth.js';
import { pushConfigured, publicKey, saveSubscription } from './_lib/push.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const configured = pushConfigured() && storeConfigured();
  if (req.method === 'GET') {
    let key = '';
    if (configured) { try { key = await publicKey(); } catch (e) { console.error('vapid', e && e.message); } }
    res.status(200).json({ configured: !!key, publicKey: key });
    return;
  }
  if (req.method !== 'POST') { res.status(405).json({ error: 'GET or POST' }); return; }
  if (!configured) { res.status(503).json({ error: 'push not set up', code: 'not_configured' }); return; }
  if (!(await requireAuth(req, res))) return;
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    await saveSubscription(body.subscription);
    res.status(200).json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: String((e && e.message) || e) });
  }
}
