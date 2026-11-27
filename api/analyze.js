// POST { client: "handle", accounts: [{ handle, posts: [{ views, likes, caption, transcript, url }] }] }
// Sends every transcript to an LLM and returns what the competitors' top posts share,
// how the client differs, and 3 new scripts for the client.
import { sendJson, readJson, requireEnv, cleanHandle, fail } from "../lib/util.js";

const MAX_CHARS_PER_POST = 2500;
const MAX_PROMPT_CHARS = 320_000; // 11 accounts x 10 posts x 2,500 chars, plus headroom

function buildPrompt(client, accounts) {
  const blocks = accounts.map((a) => {
    const role = a.handle === client ? "CLIENT" : "COMPETITOR";
    const posts = (a.posts || []).map((p, i) => {
      const said = (p.transcript || "").trim();
      const text = said ? `Transcript: ${said.slice(0, MAX_CHARS_PER_POST)}` : `No speech found. Caption: ${(p.caption || "").slice(0, 800)}`;
      return `  Post ${i + 1} (views: ${p.views ?? "n/a"}, likes: ${p.likes ?? "n/a"})\n  ${text}`;
    });
    return `### @${a.handle} [${role}]\n${posts.join("\n\n") || "  (no posts found in the last 90 days)"}`;
  });

  return `You are a short-form content strategist for a content agency.
Below are the top posts (most views, last 90 days) for one CLIENT Instagram account and its COMPETITORS, with what is said in each video.
Some transcripts are song lyrics from background music, not the creator speaking. Ignore those and use the caption instead.

${blocks.join("\n\n")}

Do three things:
1. Find what the COMPETITORS' top posts have in common: hooks (first lines), topics, structure, length, tone, calls to action. Only claim a pattern if you can point to at least two competitor posts.
2. Say how the CLIENT's posts are different from those patterns. Be specific and honest.
3. Write 3 new scripts for the CLIENT that use the winning patterns but keep the client's own voice and niche. Each script is 30 to 60 seconds when spoken.

Reply with JSON only, no markdown, in exactly this shape:
{
  "competitor_patterns": [ { "pattern": "short name", "detail": "what it is and why it works", "examples": ["@handle post N", "..."] } ],
  "client_differences": [ { "gap": "short name", "detail": "how the client differs" } ],
  "scripts": [ { "title": "...", "hook": "first line, word for word", "script": "full script with line breaks", "based_on": "which patterns this uses" } ]
}
Give 4 to 6 patterns, 3 to 5 differences, and exactly 3 scripts.
Keep each "detail" under 40 words and each script under 160 words. Don't think out loud; reply with the JSON straight away.`;
}

function parseJson(text) {
  try { return JSON.parse(text); } catch {}
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return null;
}

// LLM attempts, tried one at a time using whichever keys are set:
//   1. Google Gemini (free tier)  2. OpenRouter free models, one model per attempt  3. Claude (paid, optional)
// Each ask returns { text, cutOff }. A busy model, an error, a cut-off reply or an incomplete answer
// moves on to the next attempt, until the time budget runs out.
const TIME_BUDGET_MS = 240_000; // Vercel allows 300 s for this function; keep a margin to reply.

async function askGemini(prompt, signal) {
  const model = process.env.GEMINI_MODEL || "gemini-flash-latest";
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", maxOutputTokens: 16384 },
    }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error?.message || `returned ${r.status}`);
  const cand = data.candidates?.[0];
  return { text: (cand?.content?.parts || []).map((p) => p.text || "").join(""), cutOff: cand?.finishReason === "MAX_TOKENS" };
}

// Free model names on OpenRouter change often. Unless OPENROUTER_MODEL is set, this picks strong free
// models that are listed right now, then "openrouter/free", OpenRouter's own router that picks some
// working free model (listed twice, because it picks a different model each time).
// Gemma comes first: it answers directly, while reasoning models (Nemotron) spend part of the
// token budget on hidden thinking.
const PREFERRED_FREE = [/gemma-4-31b/, /nemotron-3-ultra/, /nemotron-3\.5-super/];
async function freeOpenRouterModels() {
  if (process.env.OPENROUTER_MODEL) return [process.env.OPENROUTER_MODEL, "openrouter/free"];
  let ids = [];
  try {
    const { data = [] } = await fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
    ids = data.filter((m) => m.id.endsWith(":free") && (m.context_length || 0) >= 100000).map((m) => m.id);
  } catch {} // the list is only a nicety; the router below still works
  const picks = PREFERRED_FREE.map((re) => ids.find((id) => re.test(id))).filter(Boolean);
  return [...picks, "openrouter/free", "openrouter/free"];
}

function askOpenRouter(model) {
  return async (prompt, signal) => {
    const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "X-Title": "Script Lab" },
      body: JSON.stringify({
        model,
        max_tokens: 16000,
        // For reasoning models: think briefly and don't send the thinking back. Other models ignore this.
        reasoning: { effort: "low", exclude: true },
        messages: [{ role: "user", content: prompt }],
      }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.error) throw new Error(data?.error?.metadata?.raw || data?.error?.message || `returned ${r.status}`);
    const choice = data.choices?.[0];
    return { text: choice?.message?.content || "", cutOff: choice?.finish_reason === "length", model: data.model };
  };
}

async function askClaude(prompt, signal) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", "x-api-key": requireEnv("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5",
      max_tokens: 8000,
      messages: [{ role: "user", content: prompt }],
    }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error?.message || `returned ${r.status}`);
  return { text: (data.content || []).filter((c) => c.type === "text").map((c) => c.text).join(""), cutOff: data.stop_reason === "max_tokens" };
}

// A usable answer has patterns, differences and 3 scripts with text.
function isComplete(r) {
  return r && Array.isArray(r.competitor_patterns) && r.competitor_patterns.length > 0
    && Array.isArray(r.client_differences)
    && Array.isArray(r.scripts) && r.scripts.length >= 3 && r.scripts.every((s) => s && s.script);
}

export default async function handler(req, res) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
  try {
    const t0 = Date.now();
    const attempts = [];
    if (process.env.GEMINI_API_KEY) attempts.push(["Gemini", askGemini]);
    if (process.env.OPENROUTER_API_KEY) for (const m of await freeOpenRouterModels()) attempts.push(["OpenRouter", askOpenRouter(m), m]);
    if (process.env.ANTHROPIC_API_KEY) attempts.push(["Claude", askClaude]);
    if (!attempts.length) {
      throw Object.assign(new Error("Add GEMINI_API_KEY or OPENROUTER_API_KEY (both free) on the server."), { status: 500 });
    }
    const body = await readJson(req);
    const client = cleanHandle(body.client);
    // Same limits as the scrape (11 accounts, top 10 posts each), so the prompt size stays bounded.
    const accounts = (Array.isArray(body.accounts) ? body.accounts : []).slice(0, 11).map((a) => ({
      handle: cleanHandle(a?.handle),
      posts: (Array.isArray(a?.posts) ? a.posts : []).slice(0, 10).map((p) => ({
        views: Number.isFinite(p?.views) ? p.views : null,
        likes: Number.isFinite(p?.likes) ? p.likes : null,
        caption: String(p?.caption || "").slice(0, 800),
        transcript: String(p?.transcript || "").slice(0, MAX_CHARS_PER_POST),
      })),
    })).filter((a) => a.handle);
    if (!client || accounts.length < 2) return sendJson(res, 400, { error: "Missing accounts." });

    const prompt = buildPrompt(client, accounts);
    if (prompt.length > MAX_PROMPT_CHARS) return sendJson(res, 413, { error: "Too much text to analyze." });
    const problems = [];
    for (const [name, ask, label = name] of attempts) {
      const left = TIME_BUDGET_MS - (Date.now() - t0);
      if (left < 20_000) { problems.push("out of time"); break; }
      try {
        const { text, cutOff, model } = await ask(prompt, AbortSignal.timeout(left));
        const result = parseJson(text);
        if (isComplete(result)) return sendJson(res, 200, { ...result, provider: model ? `${name} (${model})` : name });
        problems.push(`${label}: ${cutOff ? "reply got cut off" : "incomplete reply"}`);
      } catch (err) {
        problems.push(`${label}: ${err.name === "TimeoutError" ? "too slow" : String(err.message).slice(0, 120)}`);
      }
      console.error("analyze attempt failed:", problems.at(-1));
    }
    sendJson(res, 502, { error: `The free AI models were busy or gave unusable answers (${problems.join(" · ")}).` });
  } catch (err) {
    fail(res, err);
  }
}

export { buildPrompt, parseJson };
