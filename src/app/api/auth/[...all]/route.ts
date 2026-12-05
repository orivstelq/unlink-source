import { getAuth } from "../../../../server/auth/auth";
import { json, mutationFailure, readMutation } from "../../../../server/auth/http";
import { authSettings } from "../../../../lib/auth-policy";
import { permitsBetaSignup } from "../../../../server/auth/beta-invites";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fields: Record<string, string[]> = {
  "sign-up/email": ["email", "password"],
  "sign-in/email": ["email", "password"],
  "sign-out": [],
  "revoke-sessions": [],
  "send-verification-email": ["email"],
  "verify-email": ["token"],
  "request-password-reset": ["email"],
  "reset-password": ["token", "newPassword"],
};

export async function POST(request: Request, context: { params: Promise<{ all: string[] }> }) {
  const path = (await context.params).all.join("/");
  const allowed = Object.hasOwn(fields, path) ? fields[path] : undefined;
  if (!allowed) return json({ message: "Not found." }, 404);
  try {
    const data = await readMutation(request);
    const inviteCode = path === "sign-up/email" ? data.inviteCode : undefined;
    if (path === "sign-up/email") delete data.inviteCode;
    if (Object.keys(data).some((key) => !allowed.includes(key)) ||
        allowed.some((key) => typeof data[key] !== "string" || !(data[key] as string).length) ||
        (typeof data.email === "string" && data.email.length > 254) ||
        (typeof data.token === "string" && data.token.length > 4096) ||
        (path === "sign-up/email" && ((data.password as string).length < 12 || (data.password as string).length > 128)) ||
        (path === "reset-password" && ((data.newPassword as string).length < 12 || (data.newPassword as string).length > 128))) return json({ message: "Check the submitted fields." }, 400);
    if (path === "sign-up/email" && !permitsBetaSignup(process.env, data.email as string, inviteCode)) {
      return json({ message: "Use the email and invitation code from your beta invitation." }, 403);
    }
    const auth = await getAuth();
    const { origin } = authSettings(process.env);
    const url = new URL(`/api/auth/${path}`, origin);
    let method = "POST";
    if (path === "verify-email") { url.searchParams.set("token", data.token as string); method = "GET"; }
    if (path === "sign-up/email") data.name = "Unlinked member";
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    const result = await auth.handler(new Request(url, {
      method, headers, body: method === "POST" ? JSON.stringify(data) : undefined,
    }));
    const responseHeaders = new Headers();
    for (const cookie of result.headers.getSetCookie()) responseHeaders.append("set-cookie", cookie);
    if (result.status === 429) {
      responseHeaders.set("Retry-After", result.headers.get("x-retry-after") ?? "60");
      return json({ message: "Too many attempts. Please wait before trying again." }, 429, responseHeaders);
    }
    if (["sign-up/email", "request-password-reset", "send-verification-email"].includes(path) && result.status < 500) {
      return json({ message: "If this address can receive this email, check your inbox for the next step." }, 200, responseHeaders);
    }
    if (!result.ok) {
      if (path === "sign-in/email" && result.status < 500) return json({ message: "Check your email and password. Confirm your email before signing in." }, 401, responseHeaders);
      return json({ message: result.status >= 500 ? "Authentication is temporarily unavailable." : "This request could not be completed. Check your details or request a new link." }, result.status >= 500 ? 503 : 400, responseHeaders);
    }
    return json({ ok: true }, 200, responseHeaders);
  } catch (error) { return mutationFailure(error); }
}

// The public surface excludes user/session dumps, account mutation, OAuth, and token-in-URL callbacks.
export function GET() { return json({ message: "Not found." }, 404); }
