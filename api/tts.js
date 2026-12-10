// Emirati voice (Hamdan) through Microsoft Azure Speech.
// Env: AZURE_SPEECH_KEY, AZURE_SPEECH_REGION (e.g. uaenorth), optional AZURE_VOICE (default ar-AE-HamdanNeural), APP_PASSCODE
const esc = s => String(s).replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

export default async function handler(req, res) {
  const key = (process.env.AZURE_SPEECH_KEY || '').trim();
  const region = (process.env.AZURE_SPEECH_REGION || '').trim().toLowerCase().replace(/\s+/g, '');
  const voice = (process.env.AZURE_VOICE || 'ar-AE-HamdanNeural').trim();
  if (req.method === 'GET') { res.status(200).json({ configured: !!(key && region), voice }); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
  const pass = process.env.APP_PASSCODE;
  if (pass && req.headers['x-fahim-pass'] !== pass) { res.status(401).json({ error: 'passcode required' }); return; }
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
