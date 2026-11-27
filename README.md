# Script Lab

Give it a client's Instagram account and 3 to 10 competitors in the same niche. It:

1. Gets each account's **top 10 posts from the last 90 days** (most views; likes when a post has no views) using the Apify Instagram scraper.
2. **Transcribes** every video with Whisper on Groq (OpenAI optional as backup).
3. Sends all transcripts to an **LLM** (Google Gemini free tier, or Claude), which finds what the competitors' top posts have in common and how the client's posts differ.
4. Writes **3 new scripts** for the client.

Live: `https://<your-project>.vercel.app`

## How it works

```
browser ──POST /api/scrape-start──▶ starts one Apify run for all accounts
        ──GET  /api/scrape-status─▶ polls every 5 s, then ranks the top 10 per account
        ──POST /api/transcribe────▶ one call per video, 3 at a time (Whisper)
        ──POST /api/analyze───────▶ Gemini or Claude: patterns, client gaps, 3 scripts (JSON)
```

The work is split into small requests so no single serverless call has to wait several minutes. The browser drives the steps and shows progress.

- `api/` serverless functions (Node 18+, no dependencies)
- `lib/util.js` shared helpers
- `public/index.html` the page
- `dev-server.js` local test server

## Keys

All keys live in the host's environment variables. None are in the code or the page. The default setup uses only free tiers.

| Variable | Used for | Cost |
|---|---|---|
| `APIFY_TOKEN` | Instagram scraping | Free $5 monthly credit |
| `GROQ_API_KEY` | Transcripts (Whisper large v3 turbo) | Free tier |
| `GEMINI_API_KEY` | Analysis and scripts | Free tier (Google AI Studio) |
| `GEMINI_MODEL` (optional) | Defaults to `gemini-flash-latest` | |
| `OPENROUTER_API_KEY` | Backup for analysis when Gemini fails or hits its quota. Uses current free models, then the `openrouter/free` router | Free models |
| `OPENROUTER_MODEL` (optional) | Pin one OpenRouter model instead | |
| `POSTS_PER_ACCOUNT` (optional) | Recent posts pulled per account, default 30 | |
| `ANTHROPIC_API_KEY` (optional) | Claude for analysis, tried last | Paid |
| `OPENAI_API_KEY` (optional) | Backup transcription when Groq is rate-limited | Paid |

## Run locally

```
cp .env.example .env   # fill in your keys
node dev-server.js     # http://localhost:3000
```

## Deploy (Vercel)

Push to GitHub → vercel.com → Add New → Project → import the repo → add the variables above under Environment Variables → Deploy.

## Notes and trade-offs

- **Budget: $0.** Everything runs on free tiers. Apify's free $5 monthly credit (about $2.70 per 1,000 posts) covers roughly 5 full 11-account runs a month, or more with fewer accounts. When it runs out, the page says so clearly. With a paid plan the same code has no limit.

- Pulls up to the last 30 posts per account (set POSTS_PER_ACCOUNT to change) from the last 90 days, then ranks them: videos by views first, then photos by likes. Accounts posting more than 30 times in 90 days may miss some older posts; this keeps each run inside Apify's free monthly credit.
- Photos and carousels have no speech, so their captions are sent to the LLM instead.
- Transcription runs 3 videos at a time. When Groq's free tier is rate-limited, the server waits and retries, then falls back to OpenAI if that key is set, and the page retries a few more times before using the caption.
- The AI step tries Gemini, then OpenRouter's free models, then Claude (whichever keys are set). An error, quota limit, cut-off reply or invalid JSON moves on to the next one, and the page shows which one wrote the scripts.
- Private, misspelled or inactive accounts are listed as warnings instead of failing the whole run.
- Instagram video links expire after a while, so transcripts are made right after scraping.
- The transcribe endpoint only downloads from Instagram's CDN, so it can't be used to fetch other URLs.
