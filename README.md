# فهيم (Fahim) — phone app

Fahim as a standalone web app you can add to your iPhone home screen.

## Deploy on Vercel
1. vercel.com → **Add New → Project** → import `abalkhajeh-lab/fahim` (Framework preset: **Other**, no build command).
2. Before deploying, open **Environment Variables** and add:
   - `ANTHROPIC_API_KEY` — your key from console.anthropic.com (API usage is billed to you).
   - `APP_PASSCODE` — **required**. The passcode you sign in with. Use a long one (10+ characters, e.g. three random words). Without it Fahim stays locked.
   - `FAHIM_DATA_KEY` — recommended: any long random text. Encrypts your saved data in the database (see Security below).
3. Deploy. If you add or change a variable later, redeploy so it takes effect.

## Install on iPhone
Open the Vercel link in **Safari** → Share → **Add to Home Screen**.

## What works here vs. inside Claude
Works: chat by typing or voice, tasks, appointments, "where did I put…", lecture/meeting notes with summaries, mind maps and charts, YouTube, web search (news, weather), spoken replies, Arabic/English.
Gmail and Google Calendar: see **Email and calendar** below.

## Files
- `index.html` — the app (ported from the Claude artifact)
- `shim.js` — replaces Claude's runtime with `/api/chat` and the browser's speech features
- `api/chat.js` — Vercel function that calls the Claude API with your key

## Song recognition (🎵 What's this song?)
Uses [AudD](https://audd.io). Create a token at dashboard.audd.io and add it in Vercel as `AUDD_API_TOKEN`, then redeploy.

## Emirati voice (Hamdan)
Uses Microsoft Azure Speech (`ar-AE-HamdanNeural`). Create a Speech resource in the Azure portal, then add in Vercel:
`AZURE_SPEECH_KEY` (Keys and Endpoint → Key 1) and `AZURE_SPEECH_REGION` (e.g. `uaenorth`). Redeploy.
Without these, Fahim uses the phone's built-in voice. Optional `AZURE_VOICE` switches voice (e.g. `ar-AE-FatimaNeural`).

## ElevenLabs voices
Add `ELEVENLABS_API_KEY` in Vercel (elevenlabs.io → Developers → API Keys, with Text to Speech and Voices read access) and redeploy.
Then tap **🎙️ صوت فهيم** in the app to preview and pick any voice in your ElevenLabs account. Optional `ELEVENLABS_MODEL` (default `eleven_v3`; default voice: first one named Khalifa, or set `ELEVENLABS_DEFAULT_VOICE`).

## Voice input on iPhone
iPhone home-screen apps can't use the browser's speech recognition, so on iPhone Fahim records with the mic and transcribes on the server with ElevenLabs Scribe (`/api/stt`, same `ELEVENLABS_API_KEY`). Optional `ELEVENLABS_STT_MODEL` (default `scribe_v2`).

### Voice input on the computer
In Chrome or Edge, Fahim first uses the browser's own speech recognition. In some installed desktop apps and in Edge that service doesn't answer, so Fahim switches by itself to the same mic recording + ElevenLabs transcription the iPhone uses, and remembers it on that computer.
If the mic is blocked, Fahim says how to allow it: click the lock or settings icon at the top of the Fahim window and set Microphone to Allow. On a Mac also turn on Chrome or Edge in System Settings → Privacy & Security → Microphone; on Windows turn on "Let desktop apps access your microphone" in Settings → Privacy & security → Microphone.

### ElevenLabs key permissions (working setup, keep these)
If the key is restricted ("Restrict Key" on), it needs all three, or voice breaks:

| Permission | Setting | Used by |
|---|---|---|
| Text to Speech | Access | Fahim's voice (`/api/tts`) |
| Voices | Read | Finding the default voice "Khalifa" and the 🎙️ voice picker |
| Speech to Text | Access | Voice input on iPhone (`/api/stt`) |

If one is missing, the app shows a short message naming it, and the full error is in Vercel → Logs.
Changing permissions doesn't need a redeploy; changing the key itself does (update `ELEVENLABS_API_KEY` in Vercel).

## Email and calendar
**Gmail** (read, search, and save reply drafts; Fahim never sends):
1. Your Google account needs 2-Step Verification on (myaccount.google.com → Security).
2. Make an app password: myaccount.google.com/apppasswords → name it "Fahim" → copy the 16 letters.
3. In Vercel add `GMAIL_USER` (your Gmail address) and `GMAIL_APP_PASSWORD` (the 16 letters), then redeploy.
Fahim reads mail over IMAP with that password. To cut it off at any time, delete the app password in your Google account.

**Google Calendar** (read only):
1. Google Calendar on a computer → ⚙️ Settings → under "Settings for my calendars" pick your calendar → **Integrate calendar** → copy **Secret address in iCal format**.
2. In Vercel add `GOOGLE_CALENDAR_ICS` with that address (several calendars: separate with spaces), then redeploy.
Events from yesterday to 60 days ahead show up in Fahim's appointments, the chat knows them, and the background agent reminds you before them. Changes in Google Calendar come through within 15 minutes (or on the next hourly run). Appointments you add in Fahim stay in Fahim; they aren't written to Google Calendar. Needs shared storage (below).

## Same data on phone and computer
Tasks, appointments, notes and memories are saved on the server, so every device that opens this app sees the same data (it checks for changes every 5 seconds while open).
1. Vercel → your project → **Storage** → **Create Database** → **Upstash for Redis** (free plan) → connect it to this project. Vercel adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` itself.
2. Make sure `APP_PASSCODE` is set (storage stays off without it), then redeploy.
3. On the computer, open the same Vercel link in Edge or Chrome and install it as an app (address bar → Install).
The first device to connect uploads what it already had saved. To bring in data from the Claude version, open `<your link>/#import` and pick the exported JSON file.

## Fahim works on his own (background agent)
Fahim now runs on the server on a schedule, even when the app is closed. Each run checks your day and, only when something needs attention, wakes Claude to decide what to tell you and sends a notification to your phone:
- **Morning (7–11 AM):** your plan for the day, with the weather.
- **Before an appointment (within 2 hours):** a reminder, and a prep task if the appointment clearly needs one (papers, payment, fasting).
- **Afternoon:** overdue tasks.
- **Evening (8–11 PM):** what's coming tomorrow.

Each reminder is sent once. Runs with nothing due don't call Claude, so they cost nothing. Fahim only adds tasks in the background; it never deletes or changes anything.

Setup:
1. Notification keys are made automatically the first time they're needed and kept (encrypted) in Redis. To use your own instead, add `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` in Vercel (`npx web-push generate-vapid-keys`). Optional `VAPID_SUBJECT`, e.g. `mailto:you@example.com`.
2. In Vercel add `CRON_SECRET`: any long random text. Shared storage (above) must already be on.
3. Redeploy. Open the app from the home screen and tap **🔔 فعّل تنبيهات فهيم** (iPhone shows notifications only for apps added to the home screen).
4. Hourly runs: Vercel's free plan runs the built-in schedule once a day (about 7 AM). For hourly checks, in GitHub → this repo → **Settings → Secrets and variables → Actions** add `FAHIM_URL` (your Vercel link) and `CRON_SECRET` (same value). The **Fahim agent** workflow then calls Fahim every hour. On Vercel Pro you can instead change the schedule in `vercel.json` to `0 * * * *`.

Test it any time: `curl -X POST -H "Authorization: Bearer <CRON_SECRET>" "<your link>/api/agent?force=1"` runs Fahim right now.
Optional: `FAHIM_TZ` (default `Asia/Dubai`), `FAHIM_CITY` (default `Al Ain`, for the morning weather).

## Keeping usage low
- **Claude API:** Normal chat runs on Claude Sonnet 5.5, complex tasks (fact-check, charts) on Opus 5.5, quick jobs on Haiku 5.5. Fahim's rules, tools and system note are sent with prompt caching, so every message after the first (within 5 minutes) and every tool step reads them at a tenth of the price. The clock and your data come after the cached part. Normal chats allow up to 3 web searches per message (8 for complex tasks).
- **Sync:** the app checks for changes every 15 seconds while open (and when you come back to it), and only re-downloads the collections that changed, so a weather update doesn't re-download your lecture transcripts.
- **Voice:** ElevenLabs replies are 64 kbps MP3, and voice input on iPhone records at 32 kbps.

## Security
- **Sign-in screen:** nothing of the app shows until you sign in with `APP_PASSCODE`. Signing in gives the device a session cookie that page scripts can't read (HttpOnly, Secure, SameSite=Strict) and that lasts 30 days. The passcode itself is never stored on the device.
- **Locked by default:** every endpoint that costs money (Claude, voice, speech-to-text) or shows your data refuses requests without a signed-in session. If `APP_PASSCODE` isn't set, the app stays locked instead of open.
- **Guessing is blocked:** 5 wrong passcodes from one network lock it for 15 minutes, and 20 wrong tries in total lock sign-in for an hour. You get a notification on your phone for every new sign-in and after 5 wrong tries.
- **Two-step verification (recommended):** in the app, tap **🔒 الأمان → فعّل التحقق بخطوتين** and add Fahim to an authenticator (on iPhone the Passwords app, or Google/Microsoft Authenticator). Sign-in then also asks for the 6-digit code, and each code works once. If you lose the authenticator phone, add `FAHIM_2FA_OFF=1` in Vercel, redeploy, sign in, then remove it and redeploy again.
- **Devices:** **🔒 الأمان** lists every signed-in device. You can remove one, or sign out of all devices (this also stops their notifications). Changing `APP_PASSCODE` in Vercel and redeploying also signs out every device.
- **Encryption:** the connection is HTTPS only (HSTS). With `FAHIM_DATA_KEY` set, tasks, appointments, notes, memories, sign-in records and notification data are encrypted (AES-256-GCM) before they reach Upstash; older data is encrypted the next time it's read. Keep `FAHIM_DATA_KEY` safe and don't change it: without the same key, saved data can't be read.
- **Browser protections:** a strict Content Security Policy (the page can only talk to Fahim's own server), no embedding in other sites, no referrer leaks, microphone allowed only for Fahim itself, and search engines told not to index the app.
- **Microphone:** Fahim only records while you press the mic or record a lecture; the phone shows its mic indicator while it does. Audio is sent over HTTPS to be transcribed and isn't kept by Fahim.
- Your messages still go to the services that do the work (Anthropic for Claude, ElevenLabs/Azure for voice). Keep their API keys only in Vercel's environment variables.
- Optional `SESSION_SECRET`: any long random text; changing it signs out every device.
