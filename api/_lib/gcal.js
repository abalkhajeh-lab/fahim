// Google Calendar, read-only, from the calendar's "Secret address in iCal format"
// (Google Calendar → Settings → your calendar → Integrate calendar). Env: GOOGLE_CALENDAR_ICS.
// Several calendars: separate the addresses with spaces or commas.
// Events from the last day to 60 days ahead are copied into Fahim's appointments (marked src: 'gcal'),
// so the app, the chat and the background agent all see them. Changes and deletions in Google Calendar
// are mirrored on the next sync; appointments you added in Fahim are never touched.
import crypto from 'node:crypto';
import IcalExpander from 'ical-expander';
import { P, redis, readAll, seal } from './store.js';

const TZ = () => (process.env.FAHIM_TZ || 'Asia/Dubai').trim();
const URLS = () => (process.env.GOOGLE_CALENDAR_ICS || '').split(/[\s,]+/).map(s => s.trim().replace(/^webcal:\/\//i, 'https://')).filter(s => /^https:\/\//i.test(s));
export const calendarConfigured = () => URLS().length > 0;

const pad = n => String(n).padStart(2, '0');
function local(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ(), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

async function events(from, to) {
  const out = [];
  for (const url of URLS()) {
    const r = await fetch(url, { headers: { accept: 'text/calendar' } });
    if (!r.ok) throw new Error('calendar ' + r.status);
    const ics = await r.text();
    const exp = new IcalExpander({ ics, maxIterations: 2000 });
    const { events: ev, occurrences: oc } = exp.between(from, to);
    const add = (e, start) => {
      if (String(e.component.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED') return;
      const allDay = start.isDate;
      const when = allDay ? { date: `${start.year}-${pad(start.month)}-${pad(start.day)}`, time: '' } : local(start.toJSDate());
      const id = 'gc-' + crypto.createHash('sha1').update(url + '|' + e.uid + '|' + start.toString()).digest('hex').slice(0, 16);
      out.push({ id, title: String(e.summary || '(بدون عنوان)').slice(0, 200), date: when.date, time: when.time, place: String(e.location || '').slice(0, 200) });
    };
    for (const e of ev) add(e, e.startDate);
    for (const o of oc) add(o.item, o.startDate);
  }
  return out;
}

// Mirrors the calendar into the appointments. Returns how many changed.
export async function syncCalendar() {
  if (!calendarConfigured()) return { skipped: 'not_configured' };
  const now = new Date();
  const from = new Date(now.getTime() - 864e5), to = new Date(now.getTime() + 60 * 864e5);
  const [fresh, data] = await Promise.all([events(from, to), readAll(['appts'])]);
  const mine = new Map(data.appts.filter(a => a && a.src === 'gcal').map(a => [a.id, a]));
  const today = local(now).date, cutoff = local(from).date;
  const cmds = [];
  let added = 0, changed = 0, removed = 0;
  const seen = new Set();
  for (const e of fresh) {
    if (seen.has(e.id)) continue; seen.add(e.id);
    const old = mine.get(e.id);
    if (old && old.title === e.title && old.date === e.date && old.time === e.time && old.place === e.place) continue;
    const doc = { ...e, created: old ? old.created : Date.now(), gcal: e.id, src: 'gcal' };
    cmds.push(['HSET', P + 'appts', e.id, seal(JSON.stringify(doc))]);
    old ? changed++ : added++;
  }
  // Gone from Google Calendar (only within the synced window, so old history stays).
  for (const [id, a] of mine) if (!seen.has(id) && a.date >= cutoff) { cmds.push(['HDEL', P + 'appts', id]); removed++; }
  if (cmds.length) { cmds.push(['HINCRBY', P + 'crev', 'appts', 1], ['INCR', P + 'rev']); await redis(cmds); }
  await redis([['SET', P + 'gcal:at', String(Date.now())]]);
  return { added, changed, removed, events: seen.size, today };
}
