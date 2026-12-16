// Fahim standalone runtime: replaces the Claude artifact runtime (window.claude.use)
// with a small Vercel backend (/api/chat) and the browser's own speech features.
(function () {
  // ---- Sign-in gate ----
  // Nothing of the app shows until the server confirms a signed-in session (an HttpOnly cookie that
  // page scripts can't read). The passcode itself is never stored on the device.
  try { localStorage.removeItem('fahim-pass'); } catch (e) {} // older versions kept the passcode here
  const isEn = () => { try { return localStorage.getItem('fahim-lang') === 'en'; } catch (e) { return false; } };
  const T = (ar, en) => (isEn() ? en : ar);
  document.documentElement.classList.add('fahim-locked');
  const lockCss = document.createElement('style');
  lockCss.textContent = 'html.fahim-locked body>*:not(#fahim-login){display:none!important}'
    + '#fahim-login{position:fixed;inset:0;z-index:100;background:#F4EFE6;display:grid;place-items:center;padding:24px;font:16px/1.5 \'IBM Plex Sans Arabic\',system-ui,sans-serif;color:#1B2624}'
    + '#fahim-login form,.fh-sheet>div{background:#fff;border-radius:24px;padding:24px;max-width:360px;width:100%;display:grid;gap:12px;text-align:center;box-shadow:0 10px 40px rgba(27,38,36,.12)}'
    + '#fahim-login input,.fh-sheet input{font-size:18px;padding:12px 16px;border-radius:999px;border:1.5px solid #E6E0D6;text-align:center;width:100%;box-sizing:border-box}'
    + '.fh-btn{min-height:48px;border:0;border-radius:999px;background:#0E6B66;color:#fff;font-weight:600;font-size:16px;padding:0 18px;cursor:pointer}'
    + '.fh-btn.ghost{background:transparent;color:#0E6B66;border:1.5px solid #0E6B66}.fh-btn.red{background:#B3261E}'
    + '.fh-msg{color:#B3261E;font-size:14px;min-height:1.2em}.fh-note{color:#5B6764;font-size:13px}'
    + '.fh-sheet{position:fixed;inset:0;z-index:99;background:rgba(27,38,36,.45);display:grid;place-items:center;padding:20px;font:15px/1.5 \'IBM Plex Sans Arabic\',system-ui,sans-serif;color:#1B2624}'
    + '.fh-sheet>div{max-height:90vh;overflow:auto;text-align:start}.fh-sheet h3{margin:4px 0;font-size:18px}.fh-sheet ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}'
    + '.fh-sheet li{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 12px;border:1px solid #E6E0D6;border-radius:14px}.fh-sheet code{direction:ltr;display:block;text-align:center;font-size:15px;word-break:break-all;background:#F4EFE6;border-radius:12px;padding:8px}';
  document.head.appendChild(lockCss);

  // Wipes what this device keeps of your data (on sign-out, or when the session ended elsewhere).
  function wipeLocal() {
    try { for (const k of Object.keys(localStorage)) if (k.startsWith('sec-')) localStorage.removeItem(k); } catch (e) {}
    try { sessionStorage.clear(); } catch (e) {}
  }

  let unlock;
  const authP = new Promise(r => { unlock = r; }); // resolves once signed in; every API call waits for it
  let authInfo = null;
  const whenReady = fn => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', fn) : fn());

  function showLogin(state) {
    whenReady(() => {
      document.documentElement.classList.add('fahim-locked');
      if (document.getElementById('fahim-login')) return;
      const wrap = document.createElement('div');
      wrap.id = 'fahim-login';
      wrap.innerHTML = '<form autocomplete="on">'
        + '<div style="font-size:40px">🔒</div>'
        + '<b style="font-size:20px">' + T('تسجيل الدخول إلى فهيم', 'Sign in to Fahim') + '</b>'
        + '<input type="text" name="username" autocomplete="username" value="Fahim" hidden>'
        + '<input type="password" name="password" autocomplete="current-password" placeholder="' + T('الرمز السري', 'Passcode') + '" required>'
        + '<input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="' + T('الرمز من تطبيق المصادقة', 'Code from your authenticator') + '" hidden>'
        + '<div class="fh-msg"></div>'
        + '<button class="fh-btn">' + T('دخول', 'Sign in') + '</button>'
        + '<div class="fh-note">' + T('الاتصال مشفّر، والرمز ما ينحفظ في الجهاز.', 'The connection is encrypted, and the passcode is not stored on this device.') + '</div>'
        + '</form>';
      document.body.appendChild(wrap);
      const f = wrap.querySelector('form'), pass = f.password, code = f.code, msg = wrap.querySelector('.fh-msg'), btn = f.querySelector('button');
      if (state === 'not_configured') {
        msg.textContent = T('فهيم مقفل: لازم تضيف APP_PASSCODE في Vercel وتسوي Redeploy.', 'Fahim is locked: add APP_PASSCODE in Vercel and redeploy.');
        btn.disabled = true; pass.disabled = true;
      } else if (state === 'expired') msg.textContent = T('انتهت الجلسة، سجّل دخول من جديد.', 'Your session ended, please sign in again.');
      else if (state === 'offline') msg.textContent = T('ما فيه اتصال. تأكد من النت وجرب.', 'No connection. Check the internet and try again.');
      setTimeout(() => pass.focus(), 60);
      f.onsubmit = async e => {
        e.preventDefault();
        btn.disabled = true; msg.textContent = '';
        try {
          const r = await fetch('/api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'login', passcode: pass.value, code: code.value.trim() || undefined }) });
          const j = await r.json().catch(() => ({}));
          if (r.ok) { pass.value = ''; location.reload(); return; }
          if (j.code === 'need_2fa') { code.hidden = false; code.focus(); msg.textContent = T('اكتب الرمز من تطبيق المصادقة.', 'Enter the code from your authenticator app.'); }
          else if (j.code === 'locked') msg.textContent = T('محاولات كثيرة. جرب بعد ' + j.minutes + ' دقيقة.', 'Too many tries. Try again in ' + j.minutes + ' minutes.');
          else if (j.code === 'wrong_code') { code.value = ''; msg.textContent = T('رمز المصادقة غلط أو مستخدم.', 'That code is wrong or already used.'); }
          else if (j.code === 'auth_not_configured') msg.textContent = T('لازم تضيف APP_PASSCODE في Vercel.', 'Add APP_PASSCODE in Vercel.');
          else { pass.value = ''; msg.textContent = T('الرمز غلط.', 'Wrong passcode.'); }
        } catch (err) { msg.textContent = T('ما فيه اتصال.', 'No connection.'); }
        btn.disabled = false;
      };
    });
  }

  function relogin() {
    wipeLocal();
    showLogin('expired');
    return new Promise(() => {}); // the page reloads after signing in
  }

  fetch('/api/auth', { cache: 'no-store' }).then(r => r.json()).then(j => {
    authInfo = j;
    if (j.authed) { whenReady(() => document.documentElement.classList.remove('fahim-locked')); unlock(); }
    else { if (!j.configured) showLogin('not_configured'); else { wipeLocal(); showLogin(); } }
  }).catch(() => showLogin('offline'));

  // Every call to Fahim's server goes through here: waits for sign-in, sends the session cookie,
  // and brings back the sign-in screen if the session ended (signed out elsewhere, or expired).
  async function api(url, opts) {
    await authP;
    const r = await fetch(url, Object.assign({ credentials: 'same-origin' }, opts || {}));
    if (r.status === 401) await relogin();
    return r;
  }

  async function callApi(body) {
    const r = await api('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (r.status === 429) throw { code: 'rate_limited' };
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw { code: j.code || 'server_error', message: j.error || ('HTTP ' + r.status) };
    return j;
  }

  async function postJson(url, body) {
    const r = await api(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw { code: j.code || 'server_error', message: j.error || ('HTTP ' + r.status) };
    return j;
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
  // onBroken (optional) is told when the browser's speech service fails after it started listening
  // (no network to the speech service, language not supported), so the caller can switch to the recorder.
  function makeDictation(onBroken) {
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
          let started = false, failed = false;
          // Some installed desktop apps never answer when their speech service is off: give up after 5 seconds.
          const wait = setTimeout(() => { if (started) return; failed = true; if (rec === r) rec = null; try { r.abort(); } catch (e) {} reject({ code: 'timeout' }); }, 5000);
          r.onstart = () => { if (failed) return; clearTimeout(wait); started = true; emit(hs, { state: 'listening' }); resolve(); };
          r.onresult = ev => {
            let interim = '';
            for (let i = ev.resultIndex; i < ev.results.length; i++) {
              const res = ev.results[i];
              if (res.isFinal) { const c = cleanFillers(res[0].transcript); if (c) emit(hf, { text: c }); }
              else interim += res[0].transcript;
            }
            if (interim) emit(hp, { text: cleanFillers(interim) });
          };
          let broken = false;
          r.onerror = ev => {
            // 'service-not-allowed' means the browser's speech service is off (common in installed desktop apps
            // and in Edge), not that the mic is blocked.
            const c = ev.error === 'not-allowed' ? 'not_granted' : ev.error;
            if (failed) return;
            if (!started) { clearTimeout(wait); failed = true; rec = null; reject({ code: c }); return; }
            if (onBroken && /network|service-not-allowed|language-not-supported|audio-capture/.test(ev.error)) broken = true;
          };
          r.onend = () => {
            const was = rec === r; if (was) rec = null;
            if (started && was && broken) { onBroken(); return; }
            if (started && was) emit(hs, { state: 'idle', reason: stopReq ? 'stopped' : (document.hidden ? 'hidden' : 'ended') });
          };
          try { r.start(); } catch (e) { clearTimeout(wait); failed = true; rec = null; reject({ code: 'start_failed', message: String(e) }); }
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
        passcode: ['سجّل دخول عشان يشتغل الصوت.', 'Sign in to turn on the voice.'],
        tts_failed: ['ما قدرت أطلع الصوت، أرد كتابة.', 'Couldn’t play the voice, replying in text.']
      };
      const m = M[code] || M.tts_failed;
      try { window.toast && window.toast(m[en ? 1 : 0]); } catch (e) {}
    }
    async function fetchClip(text, rate) {
      const r = await api('/api/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ text, rate }, activeVoice && activeVoice.type === 'eleven' ? { voice_id: activeVoice.id } : {})) });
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
    const r = await api(url);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw { code: j.code || 'server_error', message: j.error || ('HTTP ' + r.status) };
    return j;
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

  // This device's push subscription, if alerts are on (getRegistration doesn't wait like .ready does).
  async function pushSub() {
    try { const reg = await navigator.serviceWorker.getRegistration(); return reg && reg.pushManager ? await reg.pushManager.getSubscription() : null; } catch (e) { return null; }
  }

  // ---- 🔒 Security menu: signed-in devices, sign out, two-step verification ----
  async function openSecurity() {
    const sheet = document.createElement('div');
    sheet.className = 'fh-sheet';
    const box = document.createElement('div');
    sheet.appendChild(box);
    sheet.addEventListener('click', e => { if (e.target === sheet) sheet.remove(); });
    document.body.appendChild(sheet);
    const esc = s => String(s == null ? '' : s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmt = t => { try { return new Date(t).toLocaleString(isEn() ? 'en-GB' : 'ar-AE', { dateStyle: 'medium', timeStyle: 'short' }); } catch (e) { return ''; } };
    async function render(note) {
      box.innerHTML = '<div class="fh-note">' + T('لحظة…', 'One moment…') + '</div>';
      let info;
      try { const r = await api('/api/auth', { cache: 'no-store' }); info = await r.json(); } catch (e) { box.textContent = T('ما قدرت أجيب الإعدادات.', 'Couldn’t load settings.'); return; }
      const ss = info.sessions || [];
      box.innerHTML = '<h3>🔒 ' + T('أمان فهيم', 'Fahim security') + '</h3>'
        + (note ? '<div class="fh-note" style="color:#0E6B66">' + esc(note) + '</div>' : '')
        + (info.weak ? '<div class="fh-msg">' + T('الرمز السري قصير. خله ١٠ حروف أو أكثر (غيّر APP_PASSCODE في Vercel)، أو فعّل التحقق بخطوتين.', 'Your passcode is short. Use 10+ characters (change APP_PASSCODE in Vercel), or turn on two-step verification.') + '</div>' : '')
        + '<b>' + T('الأجهزة المسجلة', 'Signed-in devices') + '</b>'
        + (ss.length ? '<ul>' + ss.map(s => '<li><span>' + esc(s.device || T('جهاز', 'Device')) + (s.current ? ' <b style="color:#0E6B66">(' + T('هذا الجهاز', 'this device') + ')</b>' : '')
          + '<br><span class="fh-note">' + esc([s.place, fmt(s.created)].filter(Boolean).join(' · ')) + '</span></span>'
          + (s.current ? '' : '<button class="fh-btn ghost" data-kick="' + esc(s.id) + '" style="min-height:36px">' + T('اطلعه', 'Remove') + '</button>') + '</li>').join('') + '</ul>'
          : '<div class="fh-note">' + T('القائمة تحتاج التخزين المشترك (Upstash).', 'The list needs shared storage (Upstash).') + '</div>')
        + '<b>' + T('التحقق بخطوتين', 'Two-step verification') + ': ' + (info.twofa ? T('شغّال ✓', 'on ✓') : T('مطفي', 'off')) + '</b>'
        + '<div class="fh-note">' + T('مع الرمز السري، يطلب فهيم رمز من ٦ أرقام من تطبيق المصادقة في جوالك، فحتى لو أحد عرف الرمز ما يقدر يدخل.', 'Besides the passcode, Fahim asks for a 6-digit code from an authenticator app on your phone, so a leaked passcode isn’t enough.') + '</div>'
        + (info.twofaAvailable === false ? '' : info.twofa
          ? '<button class="fh-btn ghost" data-2fa-off>' + T('أطفي التحقق بخطوتين', 'Turn off two-step verification') + '</button>'
          : '<button class="fh-btn" data-2fa-on>' + T('فعّل التحقق بخطوتين', 'Turn on two-step verification') + '</button>')
        + '<button class="fh-btn ghost" data-out>' + T('اطلع من هذا الجهاز', 'Sign out of this device') + '</button>'
        + '<button class="fh-btn red" data-outall>' + T('اطلع من كل الأجهزة', 'Sign out of all devices') + '</button>'
        + '<div class="fh-msg" data-msg></div>'
        + '<button class="fh-btn ghost" data-close style="border:0">' + T('إغلاق', 'Close') + '</button>';
      const msg = box.querySelector('[data-msg]');
      box.querySelector('[data-close]').onclick = () => sheet.remove();
      box.querySelectorAll('[data-kick]').forEach(b => { b.onclick = async () => { await postJson('/api/auth', { action: 'logout-device', id: b.dataset.kick }).catch(() => {}); render(T('طلّعت الجهاز.', 'Device removed.')); }; });
      box.querySelector('[data-out]').onclick = async () => {
        const sub = await pushSub();
        await postJson('/api/auth', { action: 'logout', endpoint: sub ? sub.endpoint : undefined }).catch(() => {});
        if (sub) await sub.unsubscribe().catch(() => {});
        wipeLocal(); location.reload();
      };
      box.querySelector('[data-outall]').onclick = async () => {
        if (box.dataset.confirm !== '1') { box.dataset.confirm = '1'; msg.textContent = T('اضغط مرة ثانية للتأكيد: كل الأجهزة بتطلع وتوقف تنبيهاتها.', 'Tap again to confirm: every device is signed out and its alerts stop.'); return; }
        const sub = await pushSub();
        await postJson('/api/auth', { action: 'logout-all' }).catch(() => {});
        if (sub) await sub.unsubscribe().catch(() => {});
        wipeLocal(); location.reload();
      };
      const on = box.querySelector('[data-2fa-on]');
      if (on) on.onclick = async () => {
        let s;
        try { s = await postJson('/api/auth', { action: '2fa-setup' }); } catch (e) { msg.textContent = (e && e.message) || T('ما قدرت.', 'Couldn’t start.'); return; }
        box.innerHTML = '<h3>' + T('فعّل التحقق بخطوتين', 'Turn on two-step verification') + '</h3>'
          + '<div class="fh-note">' + T('١) اضغط الزر تحت عشان تضيف فهيم لتطبيق المصادقة (في الآيفون: تطبيق كلمات السر). أو انسخ المفتاح وحطه يدوياً في Google Authenticator أو Microsoft Authenticator.', '1) Tap the button below to add Fahim to your authenticator (on iPhone: the Passwords app), or copy the key into Google or Microsoft Authenticator.') + '</div>'
          + '<a class="fh-btn" style="display:grid;place-items:center;text-decoration:none" href="' + esc(s.uri) + '">' + T('أضف لتطبيق المصادقة', 'Add to authenticator') + '</a>'
          + '<code>' + esc(s.secret.replace(/(.{4})/g, '$1 ').trim()) + '</code>'
          + '<div class="fh-note">' + T('٢) اكتب الرمز اللي يطلع لك (٦ أرقام):', '2) Enter the 6-digit code it shows:') + '</div>'
          + '<input inputmode="numeric" autocomplete="one-time-code" maxlength="6">'
          + '<div class="fh-msg" data-msg></div>'
          + '<button class="fh-btn" data-ok>' + T('تأكيد', 'Confirm') + '</button>'
          + '<button class="fh-btn ghost" data-back style="border:0">' + T('رجوع', 'Back') + '</button>';
        const m2 = box.querySelector('[data-msg]'), inp = box.querySelector('input');
        box.querySelector('[data-back]').onclick = () => render();
        box.querySelector('[data-ok]').onclick = async () => {
          try { await postJson('/api/auth', { action: '2fa-enable', code: inp.value.trim() }); render(T('التحقق بخطوتين شغّال. احتفظ بالمفتاح في مكان آمن.', 'Two-step verification is on. Keep the key somewhere safe.')); }
          catch (e) { m2.textContent = e && e.code === 'expired' ? T('انتهى الوقت، ابدأ من جديد.', 'Took too long, start again.') : T('الرمز غلط، جرب الرمز الجديد.', 'Wrong code, try the next one.'); }
        };
      };
      const off = box.querySelector('[data-2fa-off]');
      if (off) off.onclick = () => {
        off.outerHTML = '<input inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="' + T('الرمز من تطبيق المصادقة', 'Code from your authenticator') + '" data-offcode><button class="fh-btn ghost" data-offok>' + T('أطفيه', 'Turn off') + '</button>';
        box.querySelector('[data-offok]').onclick = async () => {
          try { await postJson('/api/auth', { action: '2fa-disable', code: box.querySelector('[data-offcode]').value.trim() }); render(T('طفيت التحقق بخطوتين.', 'Two-step verification is off.')); }
          catch (e) { msg.textContent = T('الرمز غلط.', 'Wrong code.'); }
        };
      };
    }
    render();
  }
  document.addEventListener('DOMContentLoaded', () => {
    const row = document.querySelector('.brief .row'); if (!row) return;
    const b = document.createElement('button');
    b.className = 'pill ghost'; b.type = 'button'; b.id = 'secb';
    b.textContent = '🔒 ' + T('الأمان', 'Security');
    b.onclick = () => authP.then(openSecurity);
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
        not_granted: ['ما عندي إذن للمايك. اسمح لفهيم يستخدم المايك وجرب مرة ثانية.', 'No microphone access. Allow Fahim to use the mic and try again.'],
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
  // Computer: tries the browser's own speech recognition first (free, shows words as you speak). If it fails,
  // which happens in installed desktop apps and in Edge when the browser's speech service is unavailable,
  // switches for good to recording with the mic and transcribing on the server (/api/stt), like on iPhone.
  function makeFallbackDictation() {
    const hp = [], hf = [], hs = [];
    const emit = (arr, v) => arr.forEach(f => { try { f(v); } catch (e) {} });
    const wire = d => { d.onPartial(v => emit(hp, v)); d.onFinal(v => emit(hf, v)); d.onState(v => emit(hs, v)); return d; };
    let rec = null, useRec = false;
    try { useRec = localStorage.getItem('fahim-dict') === 'rec'; } catch (e) {}
    const toRec = () => { useRec = true; try { localStorage.setItem('fahim-dict', 'rec'); } catch (e) {} return rec || (rec = wire(makeRecDictation())); };
    const native = wire(makeDictation(() => toRec().start().catch(e => { emit(hs, { state: 'idle', reason: 'error' }); micError(e); })));
    return {
      onPartial: f => hp.push(f), onFinal: f => hf.push(f), onState: f => hs.push(f),
      start() {
        if (useRec) return toRec().start();
        return native.start().catch(() => toRec().start());
      },
      stop() { return useRec ? toRec().stop() : native.stop(); }
    };
  }
  function micError(e) {
    try { window.fahimMicError && window.fahimMicError(e); } catch (x) {}
  }
  function getDictation() {
    const native = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
    const canRec = !!(navigator.mediaDevices && window.MediaRecorder);
    if (!canRec) return Promise.resolve(makeDictation());
    return fetch('/api/stt').then(r => r.json())
      .then(j => !j.configured ? makeDictation() : (isIOS || !native) ? makeRecDictation() : makeFallbackDictation())
      .catch(() => makeDictation());
  }

  // Gmail and Google Calendar on the server (/api/mail), in place of Claude's connectors.
  // Gmail answers like the Gmail connector, so the app's email code works as is. Google Calendar is
  // read-only: its events are copied into the appointments on the server, so writes here are no-ops.
  let mailCfg = null;
  const mailSetup = () => mailCfg || (mailCfg = fetch('/api/mail').then(r => r.json()).catch(() => ({})));
  const thrCache = new Map();
  const notConnected = () => Promise.reject({ code: 'server_not_connected' });
  const mcpShim = {
    describeTool: notConnected,
    async callTool(server, tool, input) {
      if (server === 'Gmail') {
        if (tool === 'get_thread' && String((input || {}).messageFormat).toUpperCase() === 'MINIMAL') {
          const hit = thrCache.get(String(input.threadId));
          if (hit && Date.now() - hit.at < 90000) return hit.v;
        }
        const out = await postJson('/api/mail', { tool, input: input || {} });
        // A search already carries what a MINIMAL get_thread would return; keep it briefly.
        if (tool === 'search_threads') for (const t of (out && out.threads) || []) thrCache.set(String(t.id), { at: Date.now(), v: t });
        return out;
      }
      if (server === 'Google Calendar') return null;
      return notConnected();
    }
  };
  async function syncCalendar() {
    const cfg = await mailSetup();
    if (cfg && cfg.calendar) postJson('/api/mail', { tool: 'sync_calendar' }).catch(() => {});
  }
  window.addEventListener('load', () => { setTimeout(syncCalendar, 3000); setInterval(syncCalendar, 15 * 60000); });

  window.claude = {
    use(name) {
      if (name === 'sample') return Promise.resolve(sample);
      if (name === 'dictation') return getDictation();
      if (name === 'tts') return getTTS();
      if (name === 'db') return getDb();
      if (name === 'mcp') return mailSetup().then(c => c && c.mail ? mcpShim : Promise.reject({ code: 'not_available' }));
      // desktop is Claude-only.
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
