// Email and calendar for the phone app (in the Claude version these come from Claude's connectors).
// GET  → { mail, calendar }: what's set up.
// POST { tool, input } with tool = search_threads | get_thread | create_draft  → Gmail (see _lib/gmail.js)
// POST { tool: 'sync_calendar' }                                                → Google Calendar (see _lib/gcal.js)
import { requireAuth } from './_lib/auth.js';
import { storeConfigured } from './_lib/store.js';
import { gmailConfigured, searchThreads, getThread, createDraft } from './_lib/gmail.js';
import { calendarConfigured, syncCalendar } from './_lib/gcal.js';

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') { res.status(200).json({ mail: gmailConfigured(), calendar: calendarConfigured() && storeConfigured() }); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'GET or POST' }); return; }
  if (!(await requireAuth(req, res))) return;
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const tool = String(body.tool || ''), input = body.input && typeof body.input === 'object' ? body.input : {};
  try {
    if (tool === 'sync_calendar') {
      if (!calendarConfigured() || !storeConfigured()) { res.status(503).json({ error: 'calendar not set up', code: 'not_configured' }); return; }
      res.status(200).json(await syncCalendar());
      return;
    }
    if (!gmailConfigured()) { res.status(503).json({ error: 'GMAIL_USER and GMAIL_APP_PASSWORD are not set in Vercel', code: 'not_configured' }); return; }
    if (tool === 'search_threads') { res.status(200).json(await searchThreads(input)); return; }
    if (tool === 'get_thread') { res.status(200).json(await getThread(input)); return; }
    if (tool === 'create_draft') { res.status(200).json(await createDraft(input)); return; }
    res.status(400).json({ error: 'unknown tool', code: 'unknown_tool' });
  } catch (e) {
    const code = (e && e.code && typeof e.code === 'string' && !/^E[A-Z]/.test(e.code)) ? e.code : 'mail_error';
    console.error('mail', tool, code, e && e.message);
    res.status(code === 'not_found' || code === 'bad_id' || code === 'bad_recipient' ? 400 : 502).json({ error: String((e && e.message) || e).slice(0, 300), code });
  }
}
