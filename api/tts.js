// Fahim's voice: an ElevenLabs voice you pick (ELEVENLABS_API_KEY), or the Emirati Azure voice Hamdan.
// Env: AZURE_SPEECH_KEY, AZURE_SPEECH_REGION (e.g. uaenorth), optional AZURE_VOICE (default ar-AE-HamdanNeural), APP_PASSCODE
// Default ElevenLabs voice: ELEVENLABS_DEFAULT_VOICE (an id), else the first voice in the account named like "Khalifa".
let defaultVoiceId = null;
async function resolveDefault(xi) {
  if (process.env.ELEVENLABS_DEFAULT_VOICE) return process.env.ELEVENLABS_DEFAULT_VOICE.trim();
  if (defaultVoiceId) return defaultVoiceId;
  const u = new URL('https://api.elevenlabs.io/v2/voices');
  u.searchParams.set('search', process.env.ELEVENLABS_DEFAULT_NAME || 'Khalifa'); u.searchParams.set('page_size', '10'); u.searchParams.set('include_total_count', 'false');
  const r = await fetch(u, { headers: { 'xi-api-key': xi } });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    console.error('ElevenLabs voices', r.status, t.slice(0, 500));
    throw { code: /missing_permission/i.test(t) ? 'voices_permission' : 'eleven_error', status: r.status };
  }
  const j = await r.json();
  const v = (j.voices || [])[0];
  defaultVoiceId = v ? v.voice_id : null;
  return defaultVoiceId;
}
const esc = s => String(s).replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

export default async function handler(req, res) {
  const key = (process.env.AZURE_SPEECH_KEY || '').trim();
  const region = (process.env.AZURE_SPEECH_REGION || '').trim().toLowerCase().replace(/\s+/g, '');
  const voice = (process.env.AZURE_VOICE || 'ar-AE-HamdanNeural').trim();
  const xi = (process.env.ELEVENLABS_API_KEY || '').trim();
  if (req.method === 'GET') { res.status(200).json({ configured: !!(key && region) || !!xi, azure: !!(key && region), eleven: !!xi, voice }); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
  const pass = process.env.APP_PASSCODE;
  if (pass && req.headers['x-fahim-pass'] !== pass) { res.status(401).json({ error: 'passcode required' }); return; }
  const body0 = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  let vid = String(body0.voice_id || '').replace(/[^A-Za-z0-9]/g, '');
  if (vid === 'default' && xi) {
    try { vid = await resolveDefault(xi) || ''; }
    catch (e) { res.status(502).json({ error: 'ElevenLabs voices ' + (e.status || ''), code: e.code || 'eleven_error' }); return; }
    if (!vid) { res.status(502).json({ error: 'Default voice not found in the ElevenLabs account', code: 'voice_not_found' }); return; }
  }
  if (vid && xi) {
    const text = String(body0.text || '').slice(0, 2500).trim();
    if (!text) { res.status(400).json({ error: 'no text' }); return; }
    try {
      const r = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + vid + '?output_format=mp3_44100_128', {
        method: 'POST',
        headers: { 'xi-api-key': xi, 'content-type': 'application/json', accept: 'audio/mpeg' },
        body: JSON.stringify({ text, model_id: (process.env.ELEVENLABS_MODEL || 'eleven_v3').trim() })
      });
      if (!r.ok) {
        const t = await r.text().catch(() => '');
        console.error('ElevenLabs TTS', r.status, t.slice(0, 500));
        const code = /missing_permission/i.test(t) ? 'tts_permission'
          : /quota|credits/i.test(t) ? 'tts_quota'
          : (r.status === 401 || r.status === 403) ? 'tts_auth'
          : r.status === 404 ? 'voice_not_found' : 'eleven_error';
        res.status(502).json({ error: 'ElevenLabs TTS ' + r.status, code });
        return;
      }
      res.setHeader('Content-Type', 'audio/mpeg'); res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(Buffer.from(await r.arrayBuffer())); return;
    } catch (e) { res.status(502).json({ error: 'Could not reach ElevenLabs', code: 'eleven_error' }); return; }
  }
  if (!key || !region) { res.status(500).json({ error: 'AZURE_SPEECH_KEY / AZURE_SPEECH_REGION not set in Vercel', code: 'not_configured' }); return; }
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const text = String(body.text || '').slice(0, 2500).trim();
  if (!text) { res.status(400).json({ error: 'no text' }); return; }
  const rate = Math.max(0.7, Math.min(1.5, +body.rate || 1));
  const lang = voice.slice(0, 5);
  const ssml = `<speak version='1.0' xml:lang='${lang}'><voice xml:lang='${lang}' name='${esc(voice)}'><prosody rate='${Math.round((rate - 1) * 100)}%'>${esc(text)}</prosody></voice></speak>`;
  try {
    const r = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': key,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
        'User-Agent': 'Fahim'
      },
      body: ssml
    });
    if (!r.ok) {
      const msg = r.status === 401 ? 'Azure rejected the key, or the region does not match the key' : 'Azure error ' + r.status;
      res.status(502).json({ error: msg, code: 'azure_error' }); return;
    }
    const buf = Buffer.from(await r.arrayBuffer());
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(buf);
  } catch (e) {
    res.status(502).json({ error: 'Could not reach Azure', code: 'azure_error' });
  }
}
