# فهيم (Fahim) — phone app

Fahim as a standalone web app you can add to your iPhone home screen.

## Deploy on Vercel
1. vercel.com → **Add New → Project** → import `abalkhajeh-lab/fahim` (Framework preset: **Other**, no build command).
2. Before deploying, open **Environment Variables** and add:
   - `ANTHROPIC_API_KEY` — your key from console.anthropic.com (API usage is billed to you).
   - `APP_PASSCODE` — any secret code. The app asks for it once on each phone, so nobody else can use your key.
3. Deploy. If you add or change a variable later, redeploy so it takes effect.

## Install on iPhone
Open the Vercel link in **Safari** → Share → **Add to Home Screen**.

## What works here vs. inside Claude
Works: chat by typing or voice, tasks, appointments, "where did I put…", lecture/meeting notes with summaries, mind maps and charts, YouTube, web search (news, weather), spoken replies, Arabic/English.
Only in the Claude version: Gmail and Google Calendar sync.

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

### ElevenLabs key permissions (working setup, keep these)
If the key is restricted ("Restrict Key" on), it needs all three, or voice breaks:

| Permission | Setting | Used by |
|---|---|---|
| Text to Speech | Access | Fahim's voice (`/api/tts`) |
| Voices | Read | Finding the default voice "Khalifa" and the 🎙️ voice picker |
| Speech to Text | Access | Voice input on iPhone (`/api/stt`) |

If one is missing, the app shows a short message naming it, and the full error is in Vercel → Logs.
Changing permissions doesn't need a redeploy; changing the key itself does (update `ELEVENLABS_API_KEY` in Vercel).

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
1. Make notification keys once on any computer: `npx web-push generate-vapid-keys`. In Vercel add `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (and optionally `VAPID_SUBJECT`, e.g. `mailto:you@example.com`).
2. In Vercel add `CRON_SECRET`: any long random text. Shared storage (above) must already be on.
3. Redeploy. Open the app from the home screen and tap **🔔 فعّل تنبيهات فهيم** (iPhone shows notifications only for apps added to the home screen).
4. Hourly runs: Vercel's free plan runs the built-in schedule once a day (about 7 AM). For hourly checks, in GitHub → this repo → **Settings → Secrets and variables → Actions** add `FAHIM_URL` (your Vercel link) and `CRON_SECRET` (same value). The **Fahim agent** workflow then calls Fahim every hour. On Vercel Pro you can instead change the schedule in `vercel.json` to `0 * * * *`.

Test it any time: `curl -X POST -H "x-fahim-pass: <your passcode>" "<your link>/api/agent?force=1"` runs Fahim right now.
Optional: `FAHIM_TZ` (default `Asia/Dubai`), `FAHIM_CITY` (default `Al Ain`, for the morning weather).

## Keeping usage low
- **Claude API:** Normal chat runs on Claude Sonnet 5.5, complex tasks (fact-check, charts) on Opus 5.5, quick jobs on Haiku 5.5. Fahim's rules, tools and system note are sent with prompt caching, so every message after the first (within 5 minutes) and every tool step reads them at a tenth of the price. The clock and your data come after the cached part. Normal chats allow up to 3 web searches per message (8 for complex tasks).
- **Sync:** the app checks for changes every 15 seconds while open (and when you come back to it), and only re-downloads the collections that changed, so a weather update doesn't re-download your lecture transcripts.
- **Voice:** ElevenLabs replies are 64 kbps MP3, and voice input on iPhone records at 32 kbps.
