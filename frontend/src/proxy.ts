import { NextResponse, type NextRequest } from "next/server";

// When TRACE_API_TOKEN is set on the web server, every /api/v1 request is forwarded to the backend with the bearer token added
// HERE, on the server. The token never reaches the browser. Without a token this does nothing and next.config rewrites apply.
const BACKEND_URL = process.env.BACKEND_URL ?? "http://127.0.0.1:8000";

export function proxy(req: NextRequest) {
  const token = process.env.TRACE_API_TOKEN;
  if (!token) return NextResponse.next();
  const headers = new Headers(req.headers);
  headers.set("authorization", `Bearer ${token}`);
  return NextResponse.rewrite(new URL(req.nextUrl.pathname + req.nextUrl.search, BACKEND_URL), { request: { headers } });
}

export const config = { matcher: "/api/v1/:path*" };
