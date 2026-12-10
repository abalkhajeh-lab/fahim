// Speech to text for the phone (iPhone home-screen apps can't use the browser's speech recognition).
// Uses ElevenLabs Scribe with the same ELEVENLABS_API_KEY. Env: APP_PASSCODE, optional ELEVENLABS_STT_MODEL.
export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };

export default async function handler(req, res) {
  const xi = (process.env.ELEVENLABS_API_KEY || '').trim();
  if (req.method === 'GET') { res.status(200).json({ configured: !!xi }); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
  const pass = process.env.APP_PASSCODE;
  if (pass && req.headers['x-fahim-pass'] !== pass) { res.status(401).json({ error: 'passcode required' }); return; }
  if (!xi) { res.status(500).json({ error: 'ELEVENLABS_API_KEY is not set in Vercel', code: 'not_configured' }); return; }
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  if (!body.audio) { res.status(400).json({ error: 'no audio' }); return; }
  const type = String(body.type || 'audio/mp4').split(';')[0];
  const ext = type.includes('webm') ? 'webm' : type.includes('ogg') ? 'ogg' : 'm4a';
  const fd = new FormData();
  fd.append('model_id', (process.env.ELEVENLABS_STT_MODEL || 'scribe_v2').trim());
  if (body.lang === 'ar' || body.lang === 'en') fd.append('language_code', body.lang);
  fd.append('tag_audio_events', 'false');
  fd.append('file', new Blob([Buffer.from(body.audio, 'base64')], { type }), 'speech.' + ext);
  try {
    const r = await fetch('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': xi }, body: fd });
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      console.error('ElevenLabs STT', r.status, t.slice(0, 500));
      const code = /missing_permission/i.test(t) ? 'stt_permission'
        : (r.status === 401 || r.status === 403) ? 'stt_auth'
        : r.status === 429 ? 'stt_busy'
        : /quota|credits/i.test(t) ? 'stt_quota' : 'stt_error';
      res.status(502).json({ error: 'ElevenLabs STT ' + r.status, code });
      return;
    }
    const j = await r.json();
    res.status(200).json({ text: String(j.text || '').trim() });
  } catch (e) { res.status(502).json({ error: 'Could not reach ElevenLabs', code: 'stt_error' }); }
}
