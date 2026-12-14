// Web Push: notifications that reach the phone even when Fahim is closed.
// Env: VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY (make them once with: npx web-push generate-vapid-keys).
// Optional VAPID_SUBJECT (mailto: or https: address of the app owner).
import { sendNotification } from 'web-push';
import { P, redis, seal, unseal } from './store.js';

const PUB = () => (process.env.VAPID_PUBLIC_KEY || '').trim();
const PRIV = () => (process.env.VAPID_PRIVATE_KEY || '').trim();
export const pushConfigured = () => !!(PUB() && PRIV());
export const publicKey = PUB;

const subKey = endpoint => {
  let h = 0;
  for (let i = 0; i < endpoint.length; i++) h = (h * 31 + endpoint.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + endpoint.length.toString(36);
};

export async function saveSubscription(sub) {
  if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys) throw new Error('bad subscription');
  const clean = { endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh || ''), auth: String(sub.keys.auth || '') } };
  await redis([['HSET', P + 'push', subKey(sub.endpoint), seal(JSON.stringify(clean))]]);
}

export async function removeSubscription(endpoint) {
  if (typeof endpoint === 'string' && endpoint) await redis([['HDEL', P + 'push', subKey(endpoint)]]);
}
export const removeAllSubscriptions = () => redis([['DEL', P + 'push']]);

// Sends to every phone/computer that turned notifications on. Returns how many got it.
export async function pushAll({ title, body, url = '/' }) {
  if (!pushConfigured()) return 0;
  const [subs] = await redis([['HVALS', P + 'push']]);
  const opts = {
    TTL: 6 * 3600,
    vapidDetails: { subject: (process.env.VAPID_SUBJECT || 'https://fahim.app').trim(), publicKey: PUB(), privateKey: PRIV() }
  };
  const payload = JSON.stringify({ title: String(title || 'فهيم').slice(0, 80), body: String(body || '').slice(0, 400), url });
  let sent = 0;
  for (const s of subs || []) {
    let sub; try { sub = JSON.parse(unseal(s)); } catch (e) { continue; }
    try { await sendNotification(sub, payload, opts); sent++; }
    catch (e) {
      // 404/410: the phone dropped this subscription, forget it.
      if (e && (e.statusCode === 404 || e.statusCode === 410)) await redis([['HDEL', P + 'push', subKey(sub.endpoint)]]).catch(() => {});
      else console.error('push', e && (e.statusCode || e.message));
    }
  }
  return sent;
}
