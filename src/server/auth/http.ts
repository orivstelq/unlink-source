import "server-only";
import { authSettings } from "../../lib/auth-policy";

export function json(body: object, status = 200, extraHeaders?: Headers) {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", "application/json");
  headers.set("Cache-Control", "no-store");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(JSON.stringify(body), { status, headers });
}

export async function readMutation(request: Request, maxBytes = 16384): Promise<Record<string, unknown>> {
  const { origin } = authSettings(process.env);
  if (request.headers.get("origin") !== origin) throw new Response(null, { status: 403 });
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") throw new Response(null, { status: 415 });
  if (Number(request.headers.get("content-length")) > maxBytes) throw new Response(null, { status: 413 });
  const reader = request.body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { await reader.cancel(); throw new Response(null, { status: 413 }); }
    chunks.push(value);
  }
  try {
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    return data as Record<string, unknown>;
  } catch { throw new Response(null, { status: 400 }); }
}

export function mutationFailure(error: unknown) {
  if (error instanceof Response) return json({ message: "Request could not be accepted." }, error.status);
  return json({ message: "Authentication is temporarily unavailable." }, 503);
}
