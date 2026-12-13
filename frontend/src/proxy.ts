import { NextResponse, type NextRequest } from "next/server";

// 1) Login gate (hosted use). When ORBIT_GATE_USER and ORBIT_GATE_PASS are both set on the web server, every page and every /api/v1 call
//    needs HTTP Basic credentials. Without them nothing changes. The gate matters because the next step injects the API token for
//    whoever reaches this server: without a gate, any visitor could approve, reject, resolve or start Gemini investigations.
// 2) When TRACE_API_TOKEN is set on the web server, every /api/v1 request is forwarded to the backend with the bearer token added
//    HERE, on the server. The token never reaches the browser. Without a token this does nothing and next.config rewrites apply.
const BACKEND_URL = process.env.BACKEND_URL ?? "http://127.0.0.1:8000";

/** Compares without stopping at the first differing character, so response time does not reveal how much of a guess was right. */
function same(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function allowed(req: NextRequest, user: string, pass: string): boolean {
  const h = req.headers.get("authorization") ?? "";
  if (!h.startsWith("Basic ")) return false;
  let given = "";
  try { given = atob(h.slice(6)); } catch { return false; }
  const i = given.indexOf(":");
  if (i < 0) return false;
  const okUser = same(given.slice(0, i), user), okPass = same(given.slice(i + 1), pass);
  return okUser && okPass;
}

export function proxy(req: NextRequest) {
  const user = process.env.ORBIT_GATE_USER, pass = process.env.ORBIT_GATE_PASS;
  if (user && pass && !allowed(req, user, pass)) {
    return new NextResponse("Authentication required.", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="ORBIT", charset="UTF-8"', "Cache-Control": "no-store" } });
  }
  const token = process.env.TRACE_API_TOKEN;
  if (!token || !req.nextUrl.pathname.startsWith("/api/v1/")) return NextResponse.next();
  const headers = new Headers(req.headers);
  headers.set("authorization", `Bearer ${token}`);
  return NextResponse.rewrite(new URL(req.nextUrl.pathname + req.nextUrl.search, BACKEND_URL), { request: { headers } });
}

// Pages and API, but not Next's static files (they carry no data and the browser fetches them before it can show a login box).
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
