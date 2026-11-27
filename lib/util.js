// Shared helpers for the API functions.

export function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

export async function readJson(req) {
  if (req.body && typeof req.body === "object") return req.body; // Vercel parses JSON for us
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

export function requireEnv(name) {
  const v = process.env[name];
  if (!v) throw Object.assign(new Error(`Missing ${name} on the server. Add it in your host's environment variables.`), { status: 500 });
  return v;
}

// Accepts "nasa", "@nasa" or "https://www.instagram.com/nasa/" and returns "nasa".
export function cleanHandle(input) {
  let s = String(input || "").trim();
  const m = s.match(/instagram\.com\/([^/?#]+)/i);
  if (m) s = m[1];
  s = s.replace(/^@/, "").toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(s) ? s : null;
}

export function fail(res, err) {
  console.error(err);
  sendJson(res, err.status || 500, { error: err.message || "Something went wrong." });
}
