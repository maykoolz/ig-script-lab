// GET ?runId=...&handles=a,b,c  (datasetId is accepted but ignored; the run's own dataset is used)
// While the run is going: { status: "RUNNING" }.
// When done: { status: "SUCCEEDED", accounts: [{ handle, posts: [top 10] }] }.
import { sendJson, requireEnv, cleanHandle, fail } from "../lib/util.js";

const DAYS = 90;
const TOP_N = 10;

// Only https links on the expected hosts reach the page (no javascript: or other schemes).
const CDN = /^https:\/\/[^/]*(cdninstagram\.com|fbcdn\.net)\//;
function safeUrl(u, allowed) {
  return typeof u === "string" && allowed.test(u) ? u : null;
}

export function pickTop(items, handles) {
  const cutoff = Date.now() - DAYS * 864e5;
  const byHandle = Object.fromEntries(handles.map((h) => [h, []]));
  for (const it of items) {
    const owner = String(it.ownerUsername || "").toLowerCase();
    if (!byHandle[owner]) continue;
    const ts = it.timestamp ? Date.parse(it.timestamp) : NaN;
    if (!Number.isNaN(ts) && ts < cutoff) continue;
    const views = it.videoPlayCount ?? it.videoViewCount ?? null;
    byHandle[owner].push({
      id: it.id || it.shortCode,
      url: safeUrl(it.url, /^https:\/\/(www\.)?instagram\.com\//) || (/^[\w-]+$/.test(it.shortCode || "") ? `https://www.instagram.com/p/${it.shortCode}/` : null),
      type: it.type || (it.videoUrl ? "Video" : "Image"),
      timestamp: it.timestamp || null,
      views,
      likes: it.likesCount ?? null,
      comments: it.commentsCount ?? null,
      caption: (it.caption || "").slice(0, 1500),
      videoUrl: safeUrl(it.videoUrl, CDN),
      thumbnail: safeUrl(it.displayUrl, CDN),
    });
  }
  return handles.map((handle) => {
    const posts = byHandle[handle];
    // "Top" = most views. Posts with views (videos) rank first by views; posts without views
    // (photos, carousels) come after, ranked by likes. Views and likes are never compared directly.
    posts.sort((a, b) => {
      const av = a.views != null, bv = b.views != null;
      if (av !== bv) return av ? -1 : 1;
      return av ? b.views - a.views : (b.likes ?? 0) - (a.likes ?? 0);
    });
    const anyViews = posts.some((p) => p.views != null);
    const allViews = posts.every((p) => p.views != null);
    const rankedBy = !anyViews ? "likes (no view counts)" : allViews ? "views" : "views, then likes for photos";
    return { handle, rankedBy, posts: posts.slice(0, TOP_N) };
  });
}

// Explains why an account came back empty: Apify's error item for it, if any, or the likely causes.
export function warningsFor(accounts, errorItems) {
  return accounts.filter((a) => !a.posts.length).map((a) => {
    const e = errorItems.find((i) => JSON.stringify([i.url, i.inputUrl, i.username]).toLowerCase().includes(a.handle));
    const raw = e ? String(e.errorDescription || e.error || "") : "";
    // Scraper wording ("Empty or private data for provided input") translated into plain language.
    if (!raw || /empty|private|not found|no.?items|doesn.?t exist/i.test(raw)) {
      return `@${a.handle} came back empty: the account may be private, misspelled, or have no posts in the last 90 days.`;
    }
    return `@${a.handle} came back empty: Instagram didn't let the scraper read it this time. Try again later.`;
  });
}

let actIdCache;
async function scraperActId(auth) {
  if (!actIdCache) {
    const a = await fetch("https://api.apify.com/v2/acts/apify~instagram-scraper", { headers: auth }).then((r) => r.json());
    actIdCache = a?.data?.id;
  }
  return actIdCache;
}

export default async function handler(req, res) {
  try {
    const token = requireEnv("APIFY_TOKEN");
    const url = new URL(req.url, "http://x");
    const runId = url.searchParams.get("runId");
    const handles = (url.searchParams.get("handles") || "").split(",").map(cleanHandle).filter(Boolean);
    if (!/^[A-Za-z0-9]+$/.test(runId || "")) {
      return sendJson(res, 400, { error: "Missing run id." });
    }
    const auth = { Authorization: `Bearer ${token}` };
    const run = await fetch(`https://api.apify.com/v2/actor-runs/${runId}`, { headers: auth }).then((r) => r.json());
    const status = run?.data?.status;
    if (!status) throw new Error("Could not read the scrape status from Apify.");
    // Only runs of the Instagram scraper can be read here, and only their own dataset
    // (the datasetId sent by the browser is ignored).
    if (run.data.actId !== (await scraperActId(auth))) return sendJson(res, 400, { error: "That run is not an Instagram scrape." });
    const datasetId = run.data.defaultDatasetId;
    // TIMING-OUT and ABORTING are still finishing, so keep polling.
    if (["READY", "RUNNING", "TIMING-OUT", "ABORTING"].includes(status)) return sendJson(res, 200, { status: "RUNNING" });
    // A timed-out run may still have useful partial data, so it is used like a finished one.
    if (!["SUCCEEDED", "TIMED-OUT"].includes(status)) return sendJson(res, 200, { status, error: `The Instagram scrape ended with status ${status}.` });
    const items = await fetch(`https://api.apify.com/v2/datasets/${datasetId}/items?clean=true&format=json`, { headers: auth }).then((r) => r.json());
    const all = Array.isArray(items) ? items : [];
    const accounts = pickTop(all.filter((i) => !i.error), handles);
    const warnings = warningsFor(accounts, all.filter((i) => i.error));
    if (status === "TIMED-OUT") warnings.unshift("The scrape hit its time limit, so some accounts may have fewer posts.");
    sendJson(res, 200, { status: "SUCCEEDED", accounts, warnings });
  } catch (err) {
    fail(res, err);
  }
}
