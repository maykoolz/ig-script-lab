// POST { accounts: ["client", "comp1", ...] }
// Starts one Apify Instagram scraper run for all accounts and returns the run id.
// The browser then polls /api/scrape-status, so no single request has to wait minutes.
import { sendJson, readJson, requireEnv, cleanHandle, fail } from "../lib/util.js";

const ACTOR = "apify~instagram-scraper";
// Recent posts pulled per account; the top 10 by views are picked from these. Apify bills per post
// against the free monthly credit, and the 90-day filter stops early for accounts that post less.
// Override with POSTS_PER_ACCOUNT if you have more credit.
const POSTS_PER_ACCOUNT = Math.min(100, Math.max(10, Number(process.env.POSTS_PER_ACCOUNT) || 30));

export default async function handler(req, res) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
  try {
    const token = requireEnv("APIFY_TOKEN");
    const { accounts = [] } = await readJson(req);
    const handles = [...new Set(accounts.map(cleanHandle).filter(Boolean))];
    if (handles.length < 4 || handles.length > 11) {
      return sendJson(res, 400, { error: "Enter 4 to 11 valid Instagram usernames (the first one is the client)." });
    }
    const input = {
      directUrls: handles.map((h) => `https://www.instagram.com/${h}/`),
      resultsType: "posts",
      resultsLimit: POSTS_PER_ACCOUNT,
      onlyPostsNewerThan: "90 days",
      addParentData: false,
    };
    const r = await fetch(`https://api.apify.com/v2/acts/${ACTOR}/runs?memory=1024`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(input),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = data?.error?.message || `Apify returned ${r.status}`;
      // Too many runs at once (free plan memory cap): temporary, so just ask to retry.
      if (/memory limit/i.test(msg)) {
        throw Object.assign(new Error(`Too many scrapes are running at once. Try again in a minute. (Apify: ${msg})`), { status: 429 });
      }
      // This demo runs on Apify's free monthly credit. Say so plainly when it's used up.
      if (r.status === 402 || /usage|credit|payment|monthly/i.test(msg)) {
        throw Object.assign(new Error(`This demo runs on Apify's free monthly credit, and it's used up for now. Try again after it resets, or with fewer accounts. (Apify: ${msg})`), { status: 402 });
      }
      throw Object.assign(new Error(msg), { status: 502 });
    }
    sendJson(res, 200, { runId: data.data.id, datasetId: data.data.defaultDatasetId, handles });
  } catch (err) {
    fail(res, err);
  }
}
