// Fahim standalone runtime: replaces the Claude artifact runtime (window.claude.use)
// with a small Vercel backend (/api/chat) and the browser's own speech features.
(function () {
  const PASS_KEY = 'fahim-pass';
  const getPass = () => { try { return localStorage.getItem(PASS_KEY) || ''; } catch (e) { return ''; } };
  const setPass = v => { try { localStorage.setItem(PASS_KEY, v); } catch (e) {} };
  let askingPass = null;


  // In-page passcode box (window.prompt is unreliable in iPhone home-screen apps).
  function askPass() {
    return new Promise(resolve => {
      const wrap = document.createElement('div');
      wrap.setAttribute('style', 'position:fixed;inset:0;z-index:99;background:rgba(27,38,36,.45);display:grid;place-items:center;padding:20px');
      wrap.innerHTML = '<form style="background:#fff;border-radius:24px;padding:22px;max-width:340px;width:100%;display:grid;gap:12px;font:16px/1.5 \'IBM Plex Sans Arabic\',sans-serif;text-align:center">'
        + '<b style="font-size:18px">رمز فهيم السري</b><span style="color:#5B6764;font-size:14px">Enter your Fahim passcode</span>'
        + '<input type="password" autocomplete="current-password" style="font-size:18px;padding:12px 16px;border-radius:999px;border:1.5px solid #E6E0D6;text-align:center">'
        + '<button style="min-height:48px;border:0;border-radius:999px;background:#0E6B66;color:#fff;font-weight:600;font-size:16px">دخول / OK</button>'
        + '<button type="button" data-x style="border:0;background:none;color:#5B6764">إلغاء / Cancel</button></form>';
      document.body.appendChild(wrap);
      const inp = wrap.querySelector('input');
      const done = v => { wrap.remove(); resolve(v); };
      wrap.querySelector('form').onsubmit = e => { e.preventDefault(); done(inp.value.trim()); };
      wrap.querySelector('[data-x]').onclick = () => done('');
      setTimeout(() => inp.focus(), 50);
    });
  }

  async function callApi(body) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-fahim-pass': getPass() },
        body: JSON.stringify(body)
      });
      if (r.status === 401) {
        if (!askingPass) askingPass = askPass().then(v => {
          if (v) setPass(v);
          askingPass = null;
          return !!v;
        });
        if (!(await askingPass)) throw { code: 'not_granted' };
        continue;
      }
      if (r.status === 429) throw { code: 'rate_limited' };
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw { code: j.code || 'server_error', message: j.error || ('HTTP ' + r.status) };
      return j;
    }
    throw { code: 'not_granted' };
  }

  async function postJson(url, body) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fahim-pass': getPass() }, body: JSON.stringify(body) });
      if (r.status === 401) {
        if (!askingPass) askingPass = askPass().then(v => { if (v) setPass(v); askingPass = null; return !!v; });
        if (!(await askingPass)) throw { code: 'not_granted' };
        continue;
      }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw { code: j.code || 'server_error', message: j.error || ('HTTP ' + r.status) };
      return j;
    }
    throw { code: 'not_granted' };
  }

  // Listen to the room for a few seconds and identify the song (AudD, via /api/song).
  window.fahimSong = async function (secs) {
    if (!navigator.mediaDevices || !window.MediaRecorder) throw { code: 'unsupported', message: 'Recording is not supported in this browser' };
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
    catch (e) { throw { code: 'not_granted', message: 'Microphone permission denied' }; }
    const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find(t => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    const stopped = new Promise(r => { rec.onstop = r; });
    rec.start();
    await new Promise(r => setTimeout(r, (secs || 10) * 1000));
    rec.stop(); await stopped;
    stream.getTracks().forEach(t => t.stop());
    const blob = new Blob(chunks, { type: rec.mimeType || mime || 'audio/mp4' });
    const b64 = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1] || ''); fr.onerror = rej; fr.readAsDataURL(blob); });
    return postJson('/api/song', { audio: b64, type: blob.type });
  };

  // sample(promptOrMessages, {tools, modelTier, onText}) -> {text}
  async function sample(input, opts) {
    opts = opts || {};
    const messages = typeof input === 'string'
      ? [{ role: 'user', content: input }]
      : (Array.isArray(input) ? input : [input]).map(m => ({ role: m.role || 'user', content: m.content }));
    const local = (opts.tools || []).filter(t => t && t.name && t.name !== 'web_search');
    const byName = new Map(local.map(t => [t.name, t]));
    const toolDefs = local.map(t => ({
      name: t.name,
      description: String(t.description || '').slice(0, 1024),
      input_schema: t.inputSchema && t.inputSchema.type ? t.inputSchema : { type: 'object', properties: {} }
    }));
    let text = '';
    for (let step = 0; step < 12; step++) {
      const res = await callApi({ messages, tools: toolDefs, tier: opts.modelTier || 'default' });
      const content = Array.isArray(res.content) ? res.content : [];
      messages.push({ role: 'assistant', content });
      const t = content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
      if (t) text = t;
      if (res.stop_reason === 'pause_turn') continue;
      if (res.stop_reason !== 'tool_use') break;
      const uses = content.filter(b => b.type === 'tool_use');
      if (!uses.length) break;
      const results = await Promise.all(uses.map(async u => {
        const tool = byName.get(u.name);
        if (!tool) return { type: 'tool_result', tool_use_id: u.id, is_error: true, content: 'Unknown tool' };
        try {
          const out = await tool.execute(u.input || {});
          return { type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out === undefined ? { ok: true } : out).slice(0, 30000) };
        } catch (e) {
          return { type: 'tool_result', tool_use_id: u.id, is_error: true, content: String((e && e.message) || e || 'error') };
        }
      }));
      messages.push({ role: 'user', content: results });
    }
    if (opts.onText) try { opts.onText({ text }); } catch (e) {}
    return { text };
  }


  // Drops hesitation sounds (اااا، وااا، آه، إمم، uh, um) and cut-off words ("ال- الإعلام" → "الإعلام"),
  // since they only mean the speaker is forming the sentence.
  function cleanFillers(t) {
    let s = ' ' + String(t || '') + ' ';
    const filler = /(^|[\s،,.…؟?!])(?:و?[اأآإ]{2,}[هح]*|و?[اأآإ]ه+|و?إ?[اأ]?مم+|هم{2,}|ا?ممم*|uh+|uhm+|um+|umm+|erm+|ah+|eh+)(?=[\s،,.…؟?!]|$)[،,.…]*/giu;
    for (let i = 0; i < 3; i++) s = s.replace(filler, '$1');
    s = s.replace(/(^|\s)[؀-ۿA-Za-z]{1,6}-(?=\s)/g, '$1');
    return s.replace(/\s+([،,.؟?!])/g, '$1').replace(/([،,])\s*[،,]+/g, '$1').replace(/\s{2,}/g, ' ').replace(/^[\s،,.…]+/, '').trim();
  }
  window.fahimCleanFillers = cleanFillers;

  // Browser speech recognition, shaped like the artifact "dictation" capability.
  function makeDictation() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return null;
    let lang = 'ar-SA';
    try { if (localStorage.getItem('fahim-lang') === 'en') lang = 'en-US'; } catch (e) {}
    const hp = [], hf = [], hs = [];
    let rec = null, stopReq = false;
    const emit = (arr, v) => arr.forEach(f => { try { f(v); } catch (e) {} });
    return {
      onPartial: f => hp.push(f),
      onFinal: f => hf.push(f),
      onState: f => hs.push(f),
      start() {
        return new Promise((resolve, reject) => {
          if (rec) { resolve(); return; }
          stopReq = false;
          const r = new SR();
          rec = r;
          r.lang = lang; r.continuous = true; r.interimResults = true;
          let started = false;
          r.onstart = () => { started = true; emit(hs, { state: 'listening' }); resolve(); };
          r.onresult = ev => {
            let interim = '';
            for (let i = ev.resultIndex; i < ev.results.length; i++) {
              const res = ev.results[i];
              if (res.isFinal) { const c = cleanFillers(res[0].transcript); if (c) emit(hf, { text: c }); }
              else interim += res[0].transcript;
            }
            if (interim) emit(hp, { text: cleanFillers(interim) });
          };
          r.onerror = ev => {
            const c = ev.error === 'not-allowed' || ev.error === 'service-not-allowed' ? 'not_granted' : ev.error;
            if (!started) { rec = null; reject({ code: c }); }
          };
          r.onend = () => {
            const was = rec === r; rec = null;
            if (started && was) emit(hs, { state: 'idle', reason: stopReq ? 'stopped' : (document.hidden ? 'hidden' : 'ended') });
          };
          try { r.start(); } catch (e) { rec = null; reject({ code: 'start_failed', message: String(e) }); }
        });
      },
      stop() { stopReq = true; if (rec) try { rec.stop(); } catch (e) {} return Promise.resolve(); }
    };
  }


  const VKEY = 'fahim-voice';
  const getVoice = () => { try { return JSON.parse(localStorage.getItem(VKEY) || 'null'); } catch (e) { return null; } };
  let activeVoice = null; // {type:'eleven', id, name} or {type:'azure'}

  // Emirati voice (Azure "Hamdan") or a chosen ElevenLabs voice via /api/tts, shaped like the artifact "tts" capability.
  // Arabic goes to Hamdan; English uses the phone's own voice.
  function makeTTS() {
    const audio = new Audio();
    audio.setAttribute('playsinline', '');
    const SILENT = 'data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA//tQxAADB8AhSmxhIIEVCSiJrDCQBTcu3UrAIwUdkRgQbFAZC1CQEwTJ9mjRvBA4UOLD8nKVOWfh+UlK3z/177OXrfOdKl7pyn3Xf//WreyTRUoAWgBgkOAGbZHBgG1OF6zM82DWbZaUmMBptgQhGjsyYqc9ae9XFz280948NMBWInljyzsNRFLPWdnZGWrddDsjK1unuSrVN9jJsK8KuQtQCtMBjCEtImISdNKJOopIpBFpNSMbIHCSRpRR5iakjTiyzLhchUUBwCgyKiweBv/7UsQbg8isVNoMPMjAAAA0gAAABEVFGmgqK////9bP/6XCykxBTUUzLjEwMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq';
    let unlocked = false;
    const unlock = () => {
      if (unlocked) return; unlocked = true;
      audio.src = SILENT; audio.play().catch(() => { unlocked = false; });
    };
    ['touchend', 'click', 'keydown'].forEach(ev => document.addEventListener(ev, unlock, { capture: true, passive: true }));
    const hs = [];
    const emit = st => hs.forEach(f => { try { f({ state: st }); } catch (e) {} });
    let run = 0, playing = false, ssUtter = null;
    // Tells you once why Fahim's voice failed, instead of going quiet.
    const ttsShown = {};
    function ttsFail(code) {
      if (ttsShown[code]) return; ttsShown[code] = 1;
      const en = (() => { try { return localStorage.getItem('fahim-lang') === 'en'; } catch (e) { return false; } })();
      const M = {
        tts_permission: ['صوت فهيم موقف: مفتاح ElevenLabs ما فيه صلاحية Text to Speech. فعّلها من إعدادات المفتاح.', 'Fahim’s voice is off: the ElevenLabs key lacks the Text to Speech permission.'],
        voices_permission: ['صوت فهيم موقف: مفتاح ElevenLabs ما فيه صلاحية Voices (Read). فعّلها من إعدادات المفتاح.', 'Fahim’s voice is off: the ElevenLabs key lacks the Voices (Read) permission.'],
        voice_not_found: ['ما لقيت صوت فهيم في حساب ElevenLabs. اختر صوت من زر 🎙️.', 'Couldn’t find Fahim’s voice in ElevenLabs. Pick one with the 🎙️ button.'],
        tts_quota: ['رصيد ElevenLabs خلص، فأرد كتابة بس.', 'ElevenLabs credits ran out, so I’ll reply in text.'],
        tts_auth: ['مفتاح ElevenLabs مرفوض، تأكد منه في Vercel.', 'The ElevenLabs key was rejected; check it in Vercel.'],
        not_configured: ['ما فيه مفتاح صوت في Vercel.', 'No voice key is set in Vercel.'],
        passcode: ['أدخل رمز الدخول عشان يشتغل الصوت.', 'Enter the passcode to turn on the voice.'],
        tts_failed: ['ما قدرت أطلع الصوت، أرد كتابة.', 'Couldn’t play the voice, replying in text.']
      };
      const m = M[code] || M.tts_failed;
      try { window.toast && window.toast(m[en ? 1 : 0]); } catch (e) {}
    }
    async function fetchClip(text, rate) {
      const r = await fetch('/api/tts', { method: 'POST', headers: { 'content-type': 'application/json', 'x-fahim-pass': getPass() }, body: JSON.stringify(Object.assign({ text, rate }, activeVoice && activeVoice.type === 'eleven' ? { voice_id: activeVoice.id } : {})) });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        ttsFail(j.code || (r.status === 401 ? 'passcode' : 'tts_failed'));
        throw { code: 'tts_failed', status: r.status };
      }
      return URL.createObjectURL(await r.blob());
    }
    function playUrl(url, my) {
      return new Promise(res => {
        if (my !== run) { res(); return; }
        audio.onended = () => res(); audio.onerror = () => res();
        audio.src = url; audio.play().catch(() => res());
      });
    }
    function speakDevice(text, my) {
      return new Promise(res => {
        const ss = window.speechSynthesis; if (!ss || my !== run) { res(); return; }
        const u = new SpeechSynthesisUtterance(text); u.lang = 'en-US'; ssUtter = u;
        u.onend = u.onerror = () => res(); ss.speak(u);
      });
    }
    return {
      onState: f => hs.push(f),
      active: () => playing,
      async speak(input, opts) {
        const items = (Array.isArray(input) ? input : [Object.assign({ text: input }, opts || {})]).filter(x => x && x.text);
        const my = ++run; playing = true; emit('speaking');
        try {
          const ar = items.map(x => (activeVoice && activeVoice.type === 'eleven') || (x.language || (opts && opts.language)) !== 'en');
          const clips = items.map((x, i) => ar[i] ? fetchClip(x.text, x.rate || (opts && opts.rate) || 1) : null);
          clips.forEach(p => p && p.catch(() => {}));
          for (let i = 0; i < items.length; i++) {
            if (my !== run) break;
            if (!ar[i]) { await speakDevice(items[i].text, my); continue; }
            let url; try { url = await clips[i]; } catch (e) { if (i === 0) throw e; break; }
            await playUrl(url, my); URL.revokeObjectURL(url);
          }
        } finally { if (my === run) { playing = false; emit('idle'); } }
      },
      async stop() { run++; playing = false; try { audio.pause(); } catch (e) {} try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) {} emit('idle'); },
      async pause() { audio.pause(); try { window.speechSynthesis && window.speechSynthesis.pause(); } catch (e) {} },
      async resume() { audio.play().catch(() => {}); try { window.speechSynthesis && window.speechSynthesis.resume(); } catch (e) {} }
    };
  }
  let ttsP = null;
  function getTTS() {
    if (!ttsP) ttsP = fetch('/api/tts').then(r => r.json()).then(j => {
      const pref = getVoice();
      if (pref && pref.type === 'device') throw { code: 'not_available' };
      if (pref && pref.type === 'eleven' && j.eleven) activeVoice = pref;
      else if (!pref && j.eleven) activeVoice = { type: 'eleven', id: 'default', name: 'Khalifa' };
      else if (j.azure) activeVoice = { type: 'azure' };
      else throw { code: 'not_available' };
      return makeTTS();
    });
    return ttsP;
  }


  // Voice picker: phone voice, Hamdan (Azure), or any voice in your ElevenLabs account.
  async function openVoicePicker() {
    const ar = (() => { try { return localStorage.getItem('fahim-lang') !== 'en'; } catch (e) { return true; } })();
    const T = (a, e) => ar ? a : e;
    const wrap = document.createElement('div');
    wrap.setAttribute('style', 'position:fixed;inset:0;z-index:98;background:rgba(27,38,36,.45);display:grid;place-items:center;padding:16px');
    wrap.innerHTML = '<div style="background:#fff;border-radius:24px;padding:18px;max-width:440px;width:100%;max-height:85vh;display:flex;flex-direction:column;gap:10px;font:15px/1.5 \'IBM Plex Sans Arabic\',sans-serif" dir="' + (ar ? 'rtl' : 'ltr') + '">'
      + '<div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:18px">' + T('اختر صوت فهيم', 'Choose Fahim’s voice') + '</b><button data-close style="border:0;background:none;font-size:24px;min-width:44px;min-height:44px">×</button></div>'
      + '<input data-q placeholder="' + T('ابحث…', 'Search…') + '" style="font-size:16px;padding:10px 16px;border-radius:999px;border:1.5px solid #E6E0D6">'
      + '<div data-list style="overflow-y:auto;display:grid;gap:6px">' + T('يحمّل…', 'Loading…') + '</div></div>';
    document.body.appendChild(wrap);
    const list = wrap.querySelector('[data-list]');
    const prev = new Audio();
    const close = () => { prev.pause(); wrap.remove(); };
    wrap.querySelector('[data-close]').onclick = close;
    wrap.onclick = e => { if (e.target === wrap) close(); };
    let data;
    try { data = await postJsonGet('/api/voices'); } catch (e) { list.textContent = T('ما قدرت أجيب الأصوات', 'Couldn’t load voices') + (e && e.message ? ' (' + e.message + ')' : ''); return; }
    const dflt = data.eleven ? (data.voices || []).find(v => /khalifa|خليفة/i.test(v.name)) : null;
    const cur = getVoice() || (dflt ? { type: 'eleven', id: dflt.id } : data.azure ? { type: 'azure' } : { type: 'device' });
    const opts = [{ type: 'device', name: T('صوت الجوال', 'Phone voice'), sub: T('مجاني، بدون إنترنت', 'Free, built in') }];
    if (data.azure) opts.push({ type: 'azure', name: T('حمدان (إماراتي)', 'Hamdan (Emirati)'), sub: 'Microsoft Azure' });
    for (const v of data.voices || []) opts.push({ type: 'eleven', id: v.id, name: v.name, preview: v.preview, sub: 'ElevenLabs' + [v.labels.accent, v.labels.gender, v.labels.language].filter(Boolean).map(x => ' · ' + x).join('') });
    const isCur = o => o.type === cur.type && (o.type !== 'eleven' || o.id === cur.id);
    const esc = x => String(x || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const draw = q => {
      q = (q || '').toLowerCase();
      list.innerHTML = opts.map((o, i) => (!q || (o.name + ' ' + o.sub).toLowerCase().includes(q)) ? '<div style="display:flex;gap:8px;align-items:center;padding:8px 10px;border-radius:16px;border:1.5px solid ' + (isCur(o) ? '#0E6B66' : '#E6E0D6') + '">'
        + '<div style="flex:1;min-width:0"><b>' + esc(o.name) + (isCur(o) ? ' ✓' : '') + '</b><div style="font-size:12.5px;color:#5B6764;overflow-wrap:anywhere">' + esc(o.sub) + '</div></div>'
        + (o.preview ? '<button data-play="' + i + '" style="min-width:44px;min-height:44px;border-radius:999px;border:1.5px solid #E6E0D6;background:#F7F4EE">▶</button>' : '')
        + '<button data-pick="' + i + '" style="min-height:44px;padding:0 16px;border:0;border-radius:999px;background:#0E6B66;color:#fff;font-weight:600">' + T('اختر', 'Use') + '</button></div>' : '').join('')
        + (data.eleven ? '' : '<div style="font-size:13px;color:#5B6764;padding:6px">' + T('لأصوات ElevenLabs أضف ELEVENLABS_API_KEY في Vercel.', 'For ElevenLabs voices, add ELEVENLABS_API_KEY in Vercel.') + '</div>');
    };
    draw('');
    wrap.querySelector('[data-q]').oninput = e => draw(e.target.value);
    list.onclick = e => {
      const pl = e.target.closest('[data-play]'); if (pl) { prev.src = opts[+pl.dataset.play].preview; prev.play().catch(() => {}); return; }
      const pk = e.target.closest('[data-pick]'); if (!pk) return;
      const o = opts[+pk.dataset.pick];
      try { localStorage.setItem(VKEY, JSON.stringify(o.type === 'eleven' ? { type: 'eleven', id: o.id, name: o.name } : { type: o.type })); } catch (err) {}
      location.reload();
    };
  }
  async function postJsonGet(url) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await fetch(url, { headers: { 'x-fahim-pass': getPass() } });
      if (r.status === 401) {
        if (!askingPass) askingPass = askPass().then(v => { if (v) setPass(v); askingPass = null; return !!v; });
        if (!(await askingPass)) throw { code: 'not_granted' };
        continue;
      }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw { code: j.code || 'server_error', message: j.error || ('HTTP ' + r.status) };
      return j;
    }
    throw { code: 'not_granted' };
  }
  document.addEventListener('DOMContentLoaded', () => {
    const row = document.querySelector('.brief .row'); if (!row) return;
    const b = document.createElement('button');
    b.className = 'pill ghost'; b.type = 'button'; b.id = 'vpick';
    const en = (() => { try { return localStorage.getItem('fahim-lang') === 'en'; } catch (e) { return false; } })();
    const v = getVoice();
    b.textContent = '🎙️ ' + (v && v.type === 'eleven' ? v.name : !v ? (en ? 'Voice' : 'صوت فهيم') : v && v.type === 'device' ? (en ? 'Phone voice' : 'صوت الجوال') : (en ? 'Voice' : 'صوت فهيم'));
    b.onclick = openVoicePicker;
    row.appendChild(b);
  });


  // Phone dictation: records with the mic and transcribes on the server (/api/stt).
  // Splits speech at pauses, so chat ends by itself after you stop talking and long lectures keep going.
  function makeRecDictation() {
    const hp = [], hf = [], hs = [];
    const emit = (arr, v) => arr.forEach(f => { try { f(v); } catch (e) {} });
    let stream = null, ctx = null, an = null, rec = null, timer = 0, on = false, stopReason = 'stopped';
    let noVad = false, segStart = 0, lastVoice = 0, lastPing = 0, spoke = false, queue = Promise.resolve(), pending = 0;
    const mime = () => ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
    function transcribe(blob) {
      pending++;
      const p = new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1] || ''); fr.onerror = rej; fr.readAsDataURL(blob); })
        .then(b64 => postJson('/api/stt', { audio: b64, type: blob.type }))
        .catch(e => { sttFail(e && e.code); return { text: '' }; });
      queue = queue.then(() => p).then(r => { const c = r && cleanFillers(r.text); if (c) emit(hf, { text: c }); }).finally(() => { pending--; });
    }
    // Shows a short message instead of putting the raw error in the message box (it used to get sent as a chat message).
    let lastErr = '';
    function sttFail(code) {
      const en = (() => { try { return localStorage.getItem('fahim-lang') === 'en'; } catch (e) { return false; } })();
      const M = {
        stt_permission: ['تحويل الصوت لنص موقف: مفتاح ElevenLabs ما فيه صلاحية Speech to Text. فعّلها من إعدادات المفتاح، وإلين ذاك اكتب لي كتابة.', 'Voice input is off: the ElevenLabs key lacks the Speech to Text permission. Enable it in the key settings; meanwhile, type to me.'],
        stt_auth: ['مفتاح ElevenLabs مرفوض، تأكد منه في Vercel. وإلين ذاك اكتب لي كتابة.', 'The ElevenLabs key was rejected; check it in Vercel. Meanwhile, type to me.'],
        stt_quota: ['رصيد ElevenLabs خلص، فما أقدر أسمعك الحين. اكتب لي كتابة.', 'ElevenLabs credits ran out, so I can’t hear you now. Type to me instead.'],
        stt_busy: ['خدمة الصوت مشغولة، عيد كلامك بعد شوي.', 'The voice service is busy, say it again in a moment.'],
        not_granted: ['ما عندي إذن، أدخل رمز الدخول وجرب مرة ثانية.', 'No access, enter the passcode and try again.'],
        stt_error: ['ما وصلني كلامك، جرب مرة ثانية.', 'I didn’t catch that, try again.']
      };
      const k = M[code] ? code : 'stt_error';
      const fatal = k === 'stt_permission' || k === 'stt_auth' || k === 'stt_quota' || k === 'not_granted';
      if (k !== lastErr || !fatal) { try { window.toast && window.toast(M[k][en ? 1 : 0]); } catch (e) {} }
      lastErr = k;
      if (fatal && on) { stopReason = 'stt_error'; finish(); }
    }
    function newSegment() {
      const m = mime();
      // 32 kbps is plenty for speech and keeps each upload to the transcriber small on mobile data.
      const r = new MediaRecorder(stream, Object.assign({ audioBitsPerSecond: 32000 }, m ? { mimeType: m } : {}));
      const chunks = []; const hadSpeech = { v: false };
      r.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
      r.onstop = () => { if (hadSpeech.v && chunks.length) transcribe(new Blob(chunks, { type: r.mimeType || m || 'audio/mp4' })); };
      r._speech = hadSpeech;
      r.start(); rec = r; segStart = Date.now(); spoke = false; lastVoice = Date.now();
    }
    function cutSegment(restart) {
      const r = rec; rec = null;
      if (r && r.state !== 'inactive') { r._speech.v = spoke; r.stop(); }
      if (restart && on) newSegment();
    }
    function loop() {
      if (!on) return;
      const buf = new Float32Array(an.fftSize); an.getFloatTimeDomainData(buf);
      let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length), now = Date.now();
      if (noVad || rms > 0.015) { if (!spoke || now - lastPing > 1000) { emit(hp, { text: '…' }); lastPing = now; } spoke = true; lastVoice = now; }
      if ((!noVad && spoke && now - lastVoice > 1200) || now - segStart > 25000) cutSegment(true);
      timer = setTimeout(loop, 100);
    }
    async function finish() {
      on = false; clearTimeout(timer); cutSegment(false);
      if (stream) stream.getTracks().forEach(t => t.stop()); stream = null;
      if (ctx) ctx.close().catch(() => {}); ctx = null;
      await new Promise(r => setTimeout(r, 50));
      await queue;
      emit(hs, { state: 'idle', reason: stopReason });
    }
    document.addEventListener('visibilitychange', () => { if (document.hidden && on) { stopReason = 'hidden'; finish(); } });
    return {
      onPartial: f => hp.push(f), onFinal: f => hf.push(f), onState: f => hs.push(f),
      async start() {
        if (on) return;
        const AC = window.AudioContext || window.webkitAudioContext;
        ctx = new AC(); const resumed = ctx.resume().catch(() => {}); // created inside the tap, as iPhone requires
        try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
        catch (e) { ctx.close().catch(() => {}); ctx = null; throw { code: 'not_granted' }; }
        await resumed; noVad = ctx.state !== 'running';
        an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(stream).connect(an);
        on = true; stopReason = 'stopped'; lastErr = ''; newSegment();
        emit(hs, { state: 'listening' }); loop();
      },
      stop() { if (on) finish(); return Promise.resolve(); }
    };
  }
  // Shared storage (/api/db): the phone and the computer read and write the same data.
  // Pulls every 15 seconds while the app is open (and right away when you come back to it), so a task added
  // on one shows up on the other. Only collections that changed are downloaded again.
  const DB_COLS = ['tasks', 'appts', 'mem', 'notes', 'mail', 'wx'];
  function makeDb() {
    const subs = {};
    let rev = '', crev = {}, data = null, gen = 0, pending = 0, started = false;
    const snap = col => ({ metadata: { fromCache: false }, docs: (data[col] || []).map(d => ({ id: d.id, data: () => Object.assign({}, d) })) });
    const fire = () => { for (const col in subs) subs[col].forEach(s => { try { s.cb(snap(col)); } catch (e) {} }); };
    async function send(ops) {
      pending++; gen++;
      for (const o of ops) {
        if (!data) break;
        const arr = (data[o.col] = (data[o.col] || []).filter(x => x.id !== o.id));
        if (o.op === 'set') arr.push(Object.assign({}, o.doc, { id: o.id }));
      }
      try {
        const before = rev;
        const r = await postJson('/api/db', { ops });
        if (before !== '' && before !== '-1' && String(+before + 1) === String(r.rev)) { rev = String(r.rev); if (r.crev) crev = r.crev; if (pending === 1) fire(); }
        else rev = '-1'; // someone else saved too: the next pull fetches what changed (only those collections)
      } finally { pending--; setTimeout(pull, 300); }
    }
    // First run with an empty server: upload what this device already has, so nothing is lost.
    async function seedIfEmpty() {
      if (DB_COLS.some(c => c !== 'wx' && (data[c] || []).length)) return false;
      let local = null; try { local = JSON.parse(localStorage.getItem('sec-cache') || 'null'); } catch (e) {}
      if (!local) return false;
      const ops = [];
      for (const c of DB_COLS) for (const d of (Array.isArray(local[c]) ? local[c] : [])) if (d && d.id) ops.push({ op: 'set', col: c, id: String(d.id), doc: d });
      if (!ops.length) return false;
      for (let i = 0; i < ops.length; i += 200) await send(ops.slice(i, i + 200));
      return true;
    }
    async function pull() {
      if (pending || (document.hidden && data)) return;
      const my = gen;
      try {
        const j = await postJsonGet('/api/db?rev=' + encodeURIComponent(rev) + (data && rev ? '&c=' + encodeURIComponent(JSON.stringify(crev)) : ''));
        if (my !== gen || pending) return;
        if (j.data) {
          const first = data === null;
          data = j.partial && data ? Object.assign({}, data, j.data) : j.data;
          rev = String(j.rev); crev = j.crev || {};
          if (first && await seedIfEmpty()) return;
          fire();
        }
      } catch (e) {
        if (data === null) for (const col in subs) subs[col].forEach(s => { try { s.err && s.err(e); } catch (x) {} });
      }
    }
    function start() {
      if (started) return; started = true;
      pull();
      setInterval(pull, 15000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); });
      window.addEventListener('focus', pull);
    }
    return {
      collection(col) {
        return {
          onSnapshot(cb, err) {
            (subs[col] = subs[col] || []).push({ cb, err });
            if (data) setTimeout(() => cb(snap(col)), 0);
            start();
            return () => { subs[col] = (subs[col] || []).filter(s => s.cb !== cb); };
          },
          doc(id) {
            id = String(id);
            return {
              set: obj => send([{ op: 'set', col, id, doc: obj }]),
              delete: () => send([{ op: 'del', col, id }])
            };
          }
        };
      },
      _import: send
    };
  }
  let dbP = null;
  function getDb() {
    if (!dbP) dbP = fetch('/api/db?probe=1').then(r => r.json()).then(j => j.configured ? makeDb() : null).catch(() => null);
    return dbP;
  }
  // One-time import: open the app with #import and pick the JSON file exported from the Claude version.
  if (location.hash === '#import') {
    window.addEventListener('load', () => {
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
      const b = document.createElement('button'); b.textContent = 'استيراد بيانات فهيم (ملف JSON)';
      b.setAttribute('style', 'position:fixed;z-index:99;top:12px;left:50%;transform:translateX(-50%);padding:14px 22px;border-radius:999px;border:0;background:#116B63;color:#fff;font:16px sans-serif');
      b.onclick = () => inp.click();
      inp.onchange = async () => {
        try {
          const j = JSON.parse(await inp.files[0].text());
          const db = await getDb(); if (!db) throw new Error('storage not set up');
          const ops = [];
          for (const c of DB_COLS) for (const d of (Array.isArray(j[c]) ? j[c] : [])) if (d && d.id) ops.push({ op: 'set', col: c, id: String(d.id), doc: d });
          for (let i = 0; i < ops.length; i += 100) await db._import(ops.slice(i, i + 100));
          b.textContent = 'تم استيراد ' + ops.length + ' عنصر ✓';
          setTimeout(() => { history.replaceState(null, '', location.pathname); location.reload(); }, 1500);
        } catch (e) { b.textContent = 'ما قدرت أستورد: ' + ((e && e.message) || e); }
      };
      document.body.appendChild(b);
    });
  }

  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function getDictation() {
    const native = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
    const useRec = (isIOS || !native) && navigator.mediaDevices && window.MediaRecorder;
    if (!useRec) return Promise.resolve(makeDictation());
    return fetch('/api/stt').then(r => r.json()).then(j => j.configured ? makeRecDictation() : makeDictation()).catch(() => makeDictation());
  }

  window.claude = {
    use(name) {
      if (name === 'sample') return Promise.resolve(sample);
      if (name === 'dictation') return getDictation();
      if (name === 'tts') return getTTS();
      if (name === 'db') return getDb();
      // mcp (Gmail, Calendar, weather) and desktop are Claude-only:
      // the app falls back to on-device storage and the browser's voice.
      return Promise.reject({ code: 'not_available' });
    }
  };

  // Push notifications from the background agent. iPhone needs the app added to the home screen
  // and a tap on the button (the permission prompt must come from a tap).
  const b64ToBytes = s => { const b = atob((s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, c => c.charCodeAt(0)); };
  async function setupPush() {
    const btn = document.getElementById('pushb');
    if (!btn || !('serviceWorker' in navigator) || !('PushManager' in window) || !window.Notification) return;
    const cfg = await fetch('/api/push').then(r => r.json()).catch(() => null);
    if (!cfg || !cfg.configured || !cfg.publicKey) return;
    const reg = await navigator.serviceWorker.ready;
    const existing = await reg.pushManager.getSubscription().catch(() => null);
    // Already on: send the subscription again, in case the server lost it.
    if (existing && Notification.permission === 'granted') { postJson('/api/push', { subscription: existing.toJSON() }).catch(() => {}); return; }
    if (Notification.permission === 'denied') return;
    const en = () => document.documentElement.lang === 'en';
    btn.textContent = en() ? '🔔 Turn on Fahim alerts' : '🔔 فعّل تنبيهات فهيم';
    btn.hidden = false;
    btn.onclick = async () => {
      try {
        if (await Notification.requestPermission() !== 'granted') { btn.textContent = en() ? 'Alerts are blocked in settings' : 'التنبيهات مقفلة من الإعدادات'; return; }
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(cfg.publicKey) });
        await postJson('/api/push', { subscription: sub.toJSON() });
        btn.textContent = en() ? 'Alerts on ✓' : 'التنبيهات شغالة ✓';
        setTimeout(() => { btn.hidden = true; }, 2500);
      } catch (e) { btn.textContent = en() ? "Couldn't turn on alerts" : 'ما قدرت أفعّل التنبيهات'; }
    };
  }

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').then(() => setupPush()).catch(() => {});
    });
  }
})();
