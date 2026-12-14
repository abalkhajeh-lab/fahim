// Web Push: notifications that reach the phone even when Fahim is closed.
// Keys: VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY from Vercel if set. Otherwise Fahim makes a pair the first
// time it needs one and keeps it (encrypted) in Redis, so nothing has to be set up by hand.
// Optional VAPID_SUBJECT (mailto: or https: address of the app owner).
import { sendNotification, generateVAPIDKeys } from 'web-push';
import { P, redis, redisConfigured, seal, unseal } from './store.js';

const PUB = () => (process.env.VAPID_PUBLIC_KEY || '').trim();
const PRIV = () => (process.env.VAPID_PRIVATE_KEY || '').trim();
export const pushConfigured = () => !!(PUB() && PRIV()) || redisConfigured();

let cached = null;
export async function vapidKeys() {
  if (PUB() && PRIV()) return { publicKey: PUB(), privateKey: PRIV() };
  if (cached) return cached;
  const fresh = generateVAPIDKeys();
  // SET NX: if two requests race, both end up with the one pair that was saved first.
  const [, saved] = await redis([['SET', P + 'vapid', seal(JSON.stringify(fresh)), 'NX'], ['GET', P + 'vapid']]);
  cached = JSON.parse(unseal(saved));
  return cached;
}
export const publicKey = async () => (await vapidKeys()).publicKey;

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
  if (!subs || !subs.length) return 0;
  const keys = await vapidKeys();
  const opts = {
    TTL: 6 * 3600,
    vapidDetails: { subject: (process.env.VAPID_SUBJECT || 'https://fahim.app').trim(), publicKey: keys.publicKey, privateKey: keys.privateKey }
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
