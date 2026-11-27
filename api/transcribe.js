// POST { videoUrl } -> { text } or { text: "", note, retry? }
// Downloads one reel and sends it to Whisper. Uses Groq if GROQ_API_KEY is set, and falls back
// to OpenAI (if OPENAI_API_KEY is set) when Groq is rate-limited or fails.
// The browser calls this once per video, a few at a time, so each call stays short.
import { sendJson, readJson, fail } from "../lib/util.js";

const MAX_BYTES = 24 * 1024 * 1024; // Whisper APIs accept up to 25 MB
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function providers() {
  const list = [];
  if (process.env.GROQ_API_KEY) list.push({ name: "Groq", url: "https://api.groq.com/openai/v1/audio/transcriptions", key: process.env.GROQ_API_KEY, model: "whisper-large-v3-turbo" });
  if (process.env.OPENAI_API_KEY) list.push({ name: "OpenAI", url: "https://api.openai.com/v1/audio/transcriptions", key: process.env.OPENAI_API_KEY, model: "whisper-1" });
  if (!list.length) throw Object.assign(new Error("Add GROQ_API_KEY or OPENAI_API_KEY on the server for transcripts."), { status: 500 });
  return list;
}

async function whisper(p, buf) {
  const form = new FormData();
  form.append("file", new Blob([buf], { type: "video/mp4" }), "reel.mp4");
  form.append("model", p.model);
  form.append("response_format", "json");
  const r = await fetch(p.url, { method: "POST", headers: { Authorization: `Bearer ${p.key}` }, body: form });
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, retryAfter: Number(r.headers.get("retry-after")) || 0, text: (data.text || "").trim(), error: data?.error?.message };
}

export default async function handler(req, res) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
  try {
    const { videoUrl } = await readJson(req);
    let host;
    try { host = new URL(videoUrl).hostname; } catch { host = ""; }
    // Only fetch Instagram/Facebook CDN files, so this endpoint can't be used to fetch anything else.
    if (!/(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(host)) return sendJson(res, 400, { error: "Not an Instagram video URL." });

    const list = providers();
    const vid = await fetch(videoUrl);
    if (!vid.ok) return sendJson(res, 200, { text: "", note: `Video download failed (${vid.status}). The link may have expired.` });
    const buf = Buffer.from(await vid.arrayBuffer());
    if (buf.length > MAX_BYTES) return sendJson(res, 200, { text: "", note: "Video too large to transcribe." });

    let last;
    for (const p of list) {
      last = await whisper(p, buf);
      // Rate-limited with a short wait: wait once and retry the same provider.
      if (last.status === 429 && last.retryAfter && last.retryAfter <= 15) {
        await sleep(last.retryAfter * 1000);
        last = await whisper(p, buf);
      }
      if (last.ok) {
        // Whisper invents filler like "Music", "Thank you." or "Bye." on videos with no speech.
        // Fewer than 3 words means no real speech, so the caption gets used instead.
        if (last.text.split(/\s+/).filter(Boolean).length < 3) return sendJson(res, 200, { text: "", note: "No speech (music only)." });
        return sendJson(res, 200, { text: last.text });
      }
      last.provider = p.name; // otherwise try the next provider, if any
    }
    // Every provider failed. A 429 is temporary, so the browser retries it later.
    sendJson(res, 200, {
      text: "",
      retry: last.status === 429,
      note: last.status === 429 ? `${last.provider} rate limit reached.` : last.error || `Transcription failed (${last.status}).`,
    });
  } catch (err) {
    fail(res, err);
  }
}
