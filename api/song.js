// Song recognition (like Shazam) through AudD: https://docs.audd.io/
// Env: AUDD_API_TOKEN (from dashboard.audd.io), APP_PASSCODE (same as chat)
export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
  const pass = process.env.APP_PASSCODE;
  if (pass && req.headers['x-fahim-pass'] !== pass) { res.status(401).json({ error: 'passcode required' }); return; }
  const token = (process.env.AUDD_API_TOKEN || '').trim();
  if (!token) { res.status(500).json({ error: 'AUDD_API_TOKEN is not set in Vercel', code: 'not_configured' }); return; }
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  if (!body.audio) { res.status(400).json({ error: 'no audio' }); return; }
  const type = String(body.type || 'audio/mp4').split(';')[0];
  const ext = type.includes('webm') ? 'webm' : type.includes('ogg') ? 'ogg' : type.includes('wav') ? 'wav' : 'm4a';
  const fd = new FormData();
  fd.append('api_token', token);
  fd.append('return', 'apple_music,spotify');
  fd.append('market', 'ae');
  fd.append('file', new Blob([Buffer.from(body.audio, 'base64')], { type }), 'clip.' + ext);
  try {
    const r = await fetch('https://api.audd.io/', { method: 'POST', body: fd });
    const j = await r.json();
    if (j.status !== 'success') { res.status(502).json({ error: 'AudD: ' + ((j.error && j.error.error_message) || 'error'), code: 'audd_error' }); return; }
    const x = j.result;
    if (!x || (Array.isArray(x) && !x.length)) { res.status(200).json({ found: false }); return; }
    res.status(200).json({
      found: true, title: x.title, artist: x.artist, album: x.album, release_date: x.release_date,
      song_link: x.song_link,
      apple_music: x.apple_music && x.apple_music.url,
      spotify: x.spotify && x.spotify.external_urls && x.spotify.external_urls.spotify
    });
  } catch (e) {
    res.status(502).json({ error: 'Could not reach AudD', code: 'audd_error' });
  }
}
