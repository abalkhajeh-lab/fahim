// Lists the voices in your ElevenLabs account for Fahim's voice picker.
// Env: ELEVENLABS_API_KEY, APP_PASSCODE
export default async function handler(req, res) {
  const pass = process.env.APP_PASSCODE;
  if (pass && req.headers['x-fahim-pass'] !== pass) { res.status(401).json({ error: 'passcode required' }); return; }
  const key = (process.env.ELEVENLABS_API_KEY || '').trim();
  const azure = !!((process.env.AZURE_SPEECH_KEY || '').trim() && (process.env.AZURE_SPEECH_REGION || '').trim());
  if (!key) { res.status(200).json({ eleven: false, azure, voices: [] }); return; }
  try {
    const out = []; let token = null;
    for (let page = 0; page < 3; page++) {
      const u = new URL('https://api.elevenlabs.io/v2/voices');
      u.searchParams.set('page_size', '100'); u.searchParams.set('include_total_count', 'false');
      if (token) u.searchParams.set('next_page_token', token);
      const r = await fetch(u, { headers: { 'xi-api-key': key } });
      if (!r.ok) { res.status(502).json({ error: r.status === 401 ? 'ElevenLabs rejected the API key' : 'ElevenLabs error ' + r.status, code: 'eleven_error' }); return; }
      const j = await r.json();
      for (const v of j.voices || []) out.push({ id: v.voice_id, name: v.name, category: v.category, preview: v.preview_url, labels: v.labels || {} });
      if (!j.has_more || !j.next_page_token) break; token = j.next_page_token;
    }
    res.status(200).json({ eleven: true, azure, voices: out });
  } catch (e) { res.status(502).json({ error: 'Could not reach ElevenLabs', code: 'eleven_error' }); }
}
