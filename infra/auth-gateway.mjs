// Password gate in front of the web UI, for sharing it through a public tunnel. No dependencies.
//   GATE_USER / GATE_PASS (required), GATE_PORT (default 3200), UPSTREAM_PORT (default 3100)
// Every request, including WebSocket upgrades, needs HTTP Basic credentials or the session cookie issued after them.
import http from "node:http";
import net from "node:net";
import crypto from "node:crypto";

const { GATE_USER, GATE_PASS } = process.env;
if (!GATE_USER || !GATE_PASS) { console.error("GATE_USER and GATE_PASS are required"); process.exit(1); }
const PORT = +(process.env.GATE_PORT ?? 3200), UP = +(process.env.UPSTREAM_PORT ?? 3100);
const secret = crypto.randomBytes(32).toString("hex");           // new on every start, so old cookies stop working
const cookieVal = crypto.createHmac("sha256", secret).update(GATE_USER).digest("hex");
const eq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function allowed(req) {
  const c = /(?:^|;\s*)orbit_gate=([0-9a-f]+)/.exec(req.headers.cookie ?? "");
  if (c && eq(c[1], cookieVal)) return { ok: true, fresh: false };
  const m = /^Basic (.+)$/i.exec(req.headers.authorization ?? "");
  if (m) {
    const [u, ...p] = Buffer.from(m[1], "base64").toString().split(":");
    if (eq(u, GATE_USER) && eq(p.join(":"), GATE_PASS)) return { ok: true, fresh: true };
  }
  return { ok: false };
}
const strip = (h) => { const o = { ...h }; delete o.authorization; delete o.cookie; return { ...o, ...(h.cookie ? { cookie: h.cookie.replace(/(?:^|;\s*)orbit_gate=[0-9a-f]+/, "").replace(/^;\s*/, "") } : {}) }; };

const server = http.createServer((req, res) => {
  const a = allowed(req);
  if (!a.ok) { res.writeHead(401, { "WWW-Authenticate": 'Basic realm="ORBIT", charset="UTF-8"', "Content-Type": "text/plain" }); return res.end("Sign in required"); }
  const up = http.request({ host: "127.0.0.1", port: UP, method: req.method, path: req.url, headers: { ...strip(req.headers), host: `127.0.0.1:${UP}` } }, (r) => {
    const h = { ...r.headers };
    if (a.fresh) h["set-cookie"] = [...[].concat(h["set-cookie"] ?? []), `orbit_gate=${cookieVal}; Path=/; HttpOnly; Secure; SameSite=Lax`];
    res.writeHead(r.statusCode ?? 502, h); r.pipe(res);
  });
  up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end("ORBIT is not reachable"); });
  req.pipe(up);
});
server.on("upgrade", (req, sock, head) => {
  if (!allowed(req).ok) { sock.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"); return; }
  const up = net.connect(UP, "127.0.0.1", () => {
    const h = strip(req.headers); h.host = `127.0.0.1:${UP}`;
    up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries(h).map(([k, v]) => `${k}: ${v}`).join("\r\n") + "\r\n\r\n");
    if (head?.length) up.write(head); sock.pipe(up).pipe(sock);
  });
  up.on("error", () => sock.destroy()); sock.on("error", () => up.destroy());
});
server.listen(PORT, "127.0.0.1", () => console.log(`gate on 127.0.0.1:${PORT} -> ${UP}`));
