// Fahim backend: a thin proxy to the Claude API so the API key stays on the server.
// Env vars (set in Vercel → Project → Settings → Environment Variables):
//   ANTHROPIC_API_KEY  required
//   ANTHROPIC_WORKSPACE_ID  only if your key is scoped to the whole organization (wrkspc_...)
//   APP_PASSCODE       recommended: a code only you know, so strangers can't use your key
import Anthropic from '@anthropic-ai/sdk';

const RAW_KEY = process.env.ANTHROPIC_API_KEY || '';
// Tolerate copy-paste mistakes: spaces, line breaks, quotes, or "ANTHROPIC_API_KEY=" pasted into the value.
const KEY = RAW_KEY.trim().replace(/^ANTHROPIC_API_KEY\s*=\s*/i, '').replace(/^["'`]+|["'`]+$/g, '').trim();
const keyHint = () => '(key in Vercel starts with "' + KEY.slice(0, 10) + '…", ' + KEY.length + ' characters)';
const WS = (process.env.ANTHROPIC_WORKSPACE_ID || '').trim();
const client = new Anthropic({ apiKey: KEY || 'missing', ...(WS ? { defaultHeaders: { 'anthropic-workspace-id': WS } } : {}) });

const STANDALONE_NOTE =
  'This is the standalone phone version of Fahim. Gmail, Google Calendar and live AccuWeather are not connected here: ' +
  'if the user asks about email, say email is only available in the Claude version of Fahim. Appointments are saved in the app (not Google Calendar). ' +
  'When replying in Arabic, speak natural Emirati dialect (UAE), not Modern Standard Arabic, because replies are read aloud by an Emirati voice. ' +
  'For weather, news, prices and any current facts, use the web_search tool. Tasks, appointments, items and notes are saved on this phone.';

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
  const pass = process.env.APP_PASSCODE;
  if (pass && req.headers['x-fahim-pass'] !== pass) { res.status(401).json({ error: 'passcode required' }); return; }
  if (!KEY) { res.status(500).json({ error: 'ANTHROPIC_API_KEY is not set in Vercel', code: 'not_configured' }); return; }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (!messages.length) { res.status(400).json({ error: 'no messages' }); return; }
  const tier = body.tier;
  const userTools = (Array.isArray(body.tools) ? body.tools : []).slice(0, 40).map(t => ({
    name: String(t.name), description: String(t.description || ''), input_schema: t.input_schema || { type: 'object', properties: {} }
  }));
  const tools = [...userTools];
  if (tier !== 'quick') tools.push({ type: 'web_search_20260318', name: 'web_search', max_uses: tier === 'complex' ? 8 : 3 });

  const quick = tier === 'quick';
  const params = {
    // Haiku for quick jobs, Sonnet for normal chat, Opus only for complex tasks (fact-check, charts...), to keep costs down.
    model: quick ? 'claude-haiku-5-5' : tier === 'complex' ? 'claude-opus-5-5' : 'claude-sonnet-5-5',
    max_tokens: 16000,
    system: STANDALONE_NOTE,
    messages,
    output_config: { effort: quick ? 'low' : tier === 'complex' ? 'medium' : 'low' },
    // Prompt caching: the tools, the system note and Fahim's rules repeat on every call, and each tool step
    // resends the whole conversation. Cached input costs a tenth of the normal price.
    cache_control: { type: 'ephemeral' },
  };
  if (tools.length) params.tools = tools;

  try {
    const msg = quick
      ? await client.messages.create(params)
      : await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
    res.status(200).json({ content: msg.content, stop_reason: msg.stop_reason });
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) { res.status(429).json({ error: 'rate limited', code: 'rate_limited' }); return; }
    if (err instanceof Anthropic.AuthenticationError) { res.status(500).json({ error: 'Anthropic rejected the API key ' + keyHint() + '. Check that it was copied in full and is not expired or disabled in the Claude Console.', code: 'bad_key' }); return; }
    if (err instanceof Anthropic.APIError) { res.status(502).json({ error: 'Anthropic API error ' + err.status + ': ' + err.message + ' ' + keyHint(), code: 'api_error' }); return; }
    res.status(500).json({ error: String(err && err.message || err), code: 'server_error' });
  }
}
