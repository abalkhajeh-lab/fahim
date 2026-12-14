// Sign in / sign out and the security settings of Fahim. See api/_lib/auth.js for how it works.
//   GET                          → { configured, authed, twofa, ... }
//   POST { action: 'login', passcode, code? }
//   POST { action: 'logout', endpoint? }          (endpoint: this device's push subscription, to stop its alerts)
//   POST { action: 'logout-all' }                 (every device, and every device's alerts)
//   POST { action: 'logout-device', id }          (one device from the list)
//   POST { action: '2fa-setup' } → { secret, uri }   then   POST { action: '2fa-enable', code }
//   POST { action: '2fa-disable', code }
import {
  authConfigured, getSession, requireAuth, createSession, clearCookie, listSessions, endSession, endAllSessions,
  endSessionByPrefix, clientIp, loginBlocked, loginFailed, loginSucceeded, checkPasscode, passcodeWeak,
  getTwofa, setTwofa, useTotp, totpMatch, newTotpSecret, totpUri
} from './_lib/auth.js';
import { P, redis, redisConfigured } from './_lib/store.js';
import { pushAll, pushConfigured, removeSubscription, removeAllSubscriptions } from './_lib/push.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const alert = (title, body) => { if (pushConfigured() && redisConfigured()) return pushAll({ title, body }).catch(() => {}); };
const where = req => {
  const ua = String(req.headers['user-agent'] || '');
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : 'جهاز';
  const city = decodeURIComponent(String(req.headers['x-vercel-ip-city'] || ''));
  return os + (city ? ' في ' + city : '');
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    const configured = authConfigured();
    let s = null;
    try { s = await getSession(req); } catch (e) { console.error('session', e && e.message); }
    if (!s) { res.status(200).json({ configured, authed: false }); return; }
    const tf = await getTwofa().catch(() => null);
    res.status(200).json({
      configured, authed: true, exp: s.exp,
      twofa: !!tf, twofaAvailable: redisConfigured(),
      weak: passcodeWeak(), sessions: await listSessions(s.id).catch(() => [])
    });
    return;
  }
  if (req.method !== 'POST') { res.status(405).json({ error: 'GET or POST' }); return; }
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const action = String(body.action || '');

  if (action === 'login') {
    if (!authConfigured()) { res.status(503).json({ error: 'APP_PASSCODE is not set in Vercel', code: 'auth_not_configured' }); return; }
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') { res.status(403).json({ code: 'forbidden' }); return; }
    const ip = clientIp(req);
    const blocked = await loginBlocked(ip);
    if (blocked) { res.status(429).json({ error: 'too many tries', code: 'locked', minutes: blocked.minutes }); return; }
    const fail = async code => {
      const n = await loginFailed(ip).catch(() => null);
      await sleep(700); // slows down guessing
      if (n && n.ipCount === 5) alert('⚠️ محاولات دخول خاطئة', `أحد حاول يدخل فهيم ٥ مرات برمز غلط (${where(req)}). قفلته ربع ساعة.`);
      res.status(401).json({ error: 'wrong passcode or code', code });
    };
    if (!checkPasscode(body.passcode)) { await fail('wrong_passcode'); return; }
    const tf = await getTwofa();
    if (tf) {
      if (!body.code) { res.status(401).json({ error: 'code required', code: 'need_2fa' }); return; }
      if (!(await useTotp(tf, body.code))) { await fail('wrong_code'); return; }
    }
    await loginSucceeded(ip).catch(() => {});
    await createSession(req, res);
    alert('🔐 دخول جديد لفهيم', `تم تسجيل الدخول من ${where(req)}. إذا مو أنت، افتح فهيم ← 🔒 الأمان ← اطلع من كل الأجهزة، وغيّر الرمز.`);
    res.status(200).json({ ok: true });
    return;
  }

  // Everything below needs a signed-in session.
  if (!(await requireAuth(req, res))) return;
  const sid = req.session.id;
  try {
    if (action === 'logout') {
      await endSession(sid);
      if (body.endpoint) await removeSubscription(String(body.endpoint)).catch(() => {});
      clearCookie(res);
      res.status(200).json({ ok: true });
      return;
    }
    if (action === 'logout-all') {
      await endAllSessions();
      await removeAllSubscriptions().catch(() => {});
      clearCookie(res);
      res.status(200).json({ ok: true });
      return;
    }
    if (action === 'logout-device') {
      res.status(200).json({ ok: await endSessionByPrefix(String(body.id || '')) });
      return;
    }
    if (action === '2fa-setup') {
      if (!redisConfigured()) { res.status(503).json({ error: 'needs shared storage (Upstash)', code: 'not_configured' }); return; }
      if (await getTwofa()) { res.status(409).json({ error: 'already on', code: 'already_on' }); return; }
      const secret = newTotpSecret();
      await redis([['SET', P + 'auth:totp:pending:' + sid, secret, 'EX', '900']]);
      res.status(200).json({ secret, uri: totpUri(secret) });
      return;
    }
    if (action === '2fa-enable') {
      const [secret] = await redis([['GET', P + 'auth:totp:pending:' + sid]]);
      if (!secret) { res.status(400).json({ error: 'setup expired, start again', code: 'expired' }); return; }
      const step = totpMatch(secret, body.code);
      if (step < 0) { res.status(400).json({ error: 'wrong code', code: 'wrong_code' }); return; }
      await setTwofa({ secret, last: step, since: Date.now() });
      await redis([['DEL', P + 'auth:totp:pending:' + sid]]);
      res.status(200).json({ ok: true });
      return;
    }
    if (action === '2fa-disable') {
      const tf = await getTwofa();
      if (!tf) { res.status(200).json({ ok: true }); return; }
      if (totpMatch(tf.secret, body.code) < 0) { res.status(400).json({ error: 'wrong code', code: 'wrong_code' }); return; }
      await setTwofa(null);
      res.status(200).json({ ok: true });
      return;
    }
    res.status(400).json({ error: 'unknown action' });
  } catch (e) {
    console.error('auth', e && e.message);
    res.status(502).json({ error: 'storage error', code: 'db_error' });
  }
}
