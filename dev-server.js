// Local test server: `node dev-server.js`, then open http://localhost:3000
// Loads keys from .env (never commit it) and serves /public plus /api/*.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
if (fs.existsSync(path.join(root, ".env"))) {
  for (const line of fs.readFileSync(path.join(root, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2] && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  if (pathname.startsWith("/api/")) {
    const file = path.join(root, "api", pathname.slice(5).replace(/[^a-z-]/g, "") + ".js");
    if (!fs.existsSync(file)) { res.statusCode = 404; return res.end("Not found"); }
    try {
      // Windows paths must be file:// URLs for import(); ?t= reloads edits without a restart.
      const mod = await import(pathToFileURL(file).href + "?t=" + Date.now());
      return await mod.default(req, res);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) { res.statusCode = 500; res.setHeader("Content-Type", "application/json"); }
      return res.end(JSON.stringify({ error: err.message }));
    }
  }
  const file = path.join(root, "public", pathname === "/" ? "index.html" : pathname.replace(/\.\./g, ""));
  if (!fs.existsSync(file)) { res.statusCode = 404; return res.end("Not found"); }
  res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(res);
}).listen(process.env.PORT || 3000, () => console.log("http://localhost:" + (process.env.PORT || 3000)));
