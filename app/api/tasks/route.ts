import { BACKEND_URL } from "@/lib/backend";
import { proxyJson } from "@/lib/backend-proxy";

export async function GET(request: Request) {
  return proxyJson(BACKEND_URL, "/tasks", request);
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const headers = new Headers({ "Content-Type": "application/json" });
  const key = request.headers.get("Idempotency-Key");
  if (key !== null) headers.set("Idempotency-Key", key);
  return proxyJson(BACKEND_URL, "/tasks", request, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}
