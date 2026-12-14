// Fahim's background agent: runs on the server on a schedule, with the app closed.
// Each run looks at the user's day, and only when something needs attention (morning plan, an appointment
// coming up, overdue tasks, tomorrow's appointments in the evening) it wakes Claude, which decides what to say,
// may add a prep task, and sends a push notification to the phone.
//
// Called by: Vercel Cron (vercel.json) and the GitHub Actions workflow (hourly), with
//   Authorization: Bearer <CRON_SECRET>
// or by hand: POST /api/agent?force=1 with the same Authorization header (runs even if nothing is due).
// Env: CRON_SECRET, plus what chat, storage and push already need. Optional FAHIM_TZ (default Asia/Dubai),
// FAHIM_CITY (default Al Ain, for the morning weather).
import { KEY, runAgent } from './_lib/claude.js';
import { P, redis, readAll, putDocs, newId, storeConfigured, seal, unseal } from './_lib/store.js';
import { getSession, safeEqual } from './_lib/auth.js';
import { pushAll, pushConfigured } from './_lib/push.js';
import { calendarConfigured, syncCalendar } from './_lib/gcal.js';

const TZ = (process.env.FAHIM_TZ || 'Asia/Dubai').trim();
const CITY = (process.env.FAHIM_CITY || 'Al Ain').trim();
const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

function localNow(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23'
  }).formatToParts(d).map(x => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return { date, hour: +p.hour, minute: +p.minute, mins: +p.hour * 60 + +p.minute, weekday: DAYS[wd] || '' };
}
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const t12 = t => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); if (!m) return ''; const h = +m[1]; return (h % 12 || 12) + ':' + m[2] + (h < 12 ? ' صباحاً' : ' مساءً'); };
const toMins = t => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
const okDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

async function authorized(req) {
  const cron = (process.env.CRON_SECRET || '').trim();
  if (cron && typeof req.headers.authorization === 'string' && safeEqual(req.headers.authorization, 'Bearer ' + cron)) return true;
  // Or a signed-in app session (no passcode in headers any more).
  return !!(await getSession(req).catch(() => null));
}

// What needs attention right now. Cheap and deterministic, so Claude is only called when it matters.
function dueTriggers(now, data, sent) {
  const t = now.date, tm = addDays(t, 1);
  const open = data.tasks.filter(x => !x.done);
  const out = [];
  if (now.hour >= 7 && now.hour < 11 && !sent.morning) out.push({ key: 'morning', why: 'خطة الصبح: ملخص اليوم (المواعيد والمهام والطقس)' });
  for (const a of data.appts) {
    if (a.date !== t) continue;
    const m = toMins(a.time); if (m == null) continue;
    const left = m - now.mins;
    if (left > 0 && left <= 120 && !sent['soon-' + a.id]) out.push({ key: 'soon-' + a.id, why: `موعد "${a.title}" بعد ${left} دقيقة` });
  }
  const late = open.filter(x => okDate(x.date) && x.date < t);
  if (now.hour >= 12 && now.hour < 20 && late.length && !sent.overdue) out.push({ key: 'overdue', why: `${late.length} مهام متأخرة` });
  const tmAppts = data.appts.filter(a => a.date === tm), tmTasks = open.filter(x => x.date === tm);
  if (now.hour >= 20 && now.hour < 23 && (tmAppts.length || tmTasks.length) && !sent.evening) out.push({ key: 'evening', why: 'تجهيز لبكرة: مواعيد أو مهام بكرة' });
  return out;
}

function snapshot(now, data) {
  const t = now.date, wk = addDays(t, 7);
  const appts = data.appts.filter(a => okDate(a.date) && a.date >= t && a.date <= wk)
    .sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')))
    .map(a => ({ id: a.id, title: a.title, date: a.date, time: a.time || '', time_12: t12(a.time), place: a.place || '' }));
  const tasks = data.tasks.filter(x => !x.done && (!okDate(x.date) || x.date <= wk))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .slice(0, 60).map(x => ({ id: x.id, text: x.text, date: x.date, overdue: okDate(x.date) && x.date < t }));
  const mem = data.mem.slice(-30).map(x => ({ item: x.item, info: x.location }));
  // Emails the app marked as waiting for the user's reply (last 3 days).
  const emails_need_reply = (data.mail || []).filter(x => x && x.needs_reply && x.t > Date.now() - 3 * 864e5)
    .slice(0, 8).map(x => ({ from: x.sender_ar || String(x.from || '').replace(/\s*<[^>]*>$/, ''), about: x.title_ar || x.subject, why: x.reply_why || '' }));
  return { appts, tasks, mem, emails_need_reply };
}

const SYSTEM =
  'أنت فهيم، سكرتير شخصي يشتغل في الخلفية بدون ما يكلمك المستخدم. هذي جولة تلقائية: تشوف يوم المستخدم وتقرر وش يستاهل تنبهه عليه. ' +
  'تكلم بلهجة إماراتية طبيعية وقصيرة، مثل رسالة واتساب من سكرتير شاطر. ' +
  'لكل سبب في "أسباب التشغيل" أرسل إشعار واحد بأداة notify، بنفس key السبب، إلا إذا ما فيه شي مفيد يتقال. ' +
  'الإشعار: عنوان قصير وجملة أو جملتين بس. اذكر الأوقات بنظام 12 ساعة (صباحاً/مساءً) مثل time_12. لا تخترع مواعيد أو مهام مو موجودة. ' +
  'لو موعد يحتاج تجهيز واضح (أوراق، صيام، دفع، مشوار طويل) وما فيه مهمة له، تقدر تضيف مهمة تجهيز وحدة بأداة add_task. ما تحذف ولا تعدل شي. ' +
  'في خطة الصبح، لو فيه إيميلات تنتظر رده (emails_need_reply) اذكرها بجملة قصيرة: من مين وعن وش. ' +
  'لا تكرر إشعار انرسل اليوم. بعد ما تخلص، اكتب سطر واحد يلخص وش سويت.';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!(await authorized(req))) { res.status(401).json({ error: 'unauthorized' }); return; }
  if (!KEY || !storeConfigured()) { res.status(503).json({ error: 'needs ANTHROPIC_API_KEY, storage and APP_PASSCODE', code: 'not_configured' }); return; }
  const force = String(req.query.force || '') === '1';
  if (!pushConfigured() && !force) { res.status(200).json({ skipped: 'push not set up (VAPID keys)' }); return; }

  // One run at a time (Vercel Cron and GitHub Actions may fire together).
  const [lock] = await redis([['SET', P + 'agent:lock', '1', 'NX', 'EX', '240']]);
  if (lock !== 'OK') { res.status(200).json({ skipped: 'already running' }); return; }

  try {
    const now = localNow();
    const sentKey = P + 'agent:sent:' + now.date;
    // Pull the latest from Google Calendar first, so reminders use today's real schedule.
    if (calendarConfigured()) await syncCalendar().catch(e => console.error('calendar sync', e && e.message));
    const [data, [sentRaw]] = await Promise.all([readAll(['tasks', 'appts', 'mem', 'mail']), redis([['HGETALL', sentKey]])]);
    const sent = {};
    if (Array.isArray(sentRaw)) for (let i = 0; i < sentRaw.length; i += 2) sent[sentRaw[i]] = unseal(sentRaw[i + 1]) || '(sent)';
    else if (sentRaw && typeof sentRaw === 'object') for (const k in sentRaw) sent[k] = unseal(sentRaw[k]) || '(sent)';

    let triggers = dueTriggers(now, data, sent);
    if (!triggers.length && force) triggers = [{ key: 'manual-' + now.mins, why: 'تشغيل يدوي من المستخدم: لخص له وضعه الحين' }];
    if (!triggers.length) { res.status(200).json({ skipped: 'nothing due', at: now }); return; }

    const allowed = new Set(triggers.map(x => x.key));
    let notes = 0, added = 0;
    const tools = [
      {
        name: 'notify',
        description: 'أرسل إشعار للجوال. key لازم يكون واحد من مفاتيح أسباب التشغيل.',
        input_schema: { type: 'object', properties: { key: { type: 'string' }, title: { type: 'string' }, body: { type: 'string' } }, required: ['key', 'title', 'body'] },
        run: async ({ key, title, body }) => {
          if (!allowed.has(key)) return { error: 'key مو من أسباب التشغيل' };
          if (sent[key]) return { error: 'انرسل من قبل' };
          if (++notes > 4) return { error: 'وصلت الحد' };
          const delivered = await pushAll({ title, body });
          sent[key] = String(body).slice(0, 300);
          await redis([['HSET', sentKey, key, seal(sent[key])], ['EXPIRE', sentKey, String(3 * 86400)]]);
          return { ok: true, devices: delivered };
        }
      },
      {
        name: 'add_task',
        description: 'أضف مهمة تجهيز للمستخدم (مثل: جهز أوراق البنك). وحدة أو ثنتين بالكثير.',
        input_schema: { type: 'object', properties: { text: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD' } }, required: ['text', 'date'] },
        run: async ({ text, date }) => {
          if (++added > 2) return { error: 'وصلت الحد' };
          const x = { id: newId(), text: String(text).slice(0, 200), date: okDate(date) ? date : now.date, done: false, created: Date.now(), by: 'fahim' };
          await putDocs('tasks', [x]);
          return { ok: true, id: x.id };
        }
      }
    ];
    const extraTools = triggers.some(x => x.key === 'morning')
      ? [{ type: 'web_search_20260318', name: 'web_search', max_uses: 2 }] : [];

    const prompt =
      `الوقت الحين: ${now.weekday} ${now.date} الساعة ${t12(String(now.hour).padStart(2, '0') + ':' + String(now.minute).padStart(2, '0'))} (${TZ}). بكرة: ${addDays(now.date, 1)}.\n` +
      `أسباب التشغيل:\n${triggers.map(x => `- key=${x.key}: ${x.why}`).join('\n')}\n` +
      (extraTools.length ? `للصبح: دور طقس اليوم في ${CITY} بأداة web_search واذكره بجملة قصيرة.\n` : '') +
      `إشعارات انرسلت اليوم: ${JSON.stringify(sent)}\n` +
      `بيانات المستخدم:\n${JSON.stringify(snapshot(now, data))}`;

    const out = await runAgent({ system: SYSTEM, prompt, tools, extraTools, maxSteps: 8, effort: 'low' });
    // A reason Claude chose to skip counts as handled, so the next hourly run doesn't wake it again for it.
    const skipped = triggers.filter(x => !sent[x.key]).map(x => x.key);
    if (skipped.length) await redis([['HSET', sentKey, ...skipped.flatMap(k => [k, '(skipped)'])], ['EXPIRE', sentKey, String(3 * 86400)]]).catch(() => {});
    const log = { at: new Date().toISOString(), local: now, triggers: triggers.map(x => x.key), summary: out.text.slice(0, 500), calls: out.calls };
    await redis([['LPUSH', P + 'agent:log', seal(JSON.stringify(log))], ['LTRIM', P + 'agent:log', '0', '49']]).catch(() => {});
    res.status(200).json(log);
  } catch (e) {
    console.error('agent', e && e.message);
    res.status(502).json({ error: String((e && e.message) || e) });
  } finally {
    await redis([['DEL', P + 'agent:lock']]).catch(() => {});
  }
}
