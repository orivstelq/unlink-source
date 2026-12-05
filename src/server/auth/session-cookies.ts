import "server-only";
import { getCookies } from "better-auth/cookies";

export function authCookieOptions(production: boolean) {
  return {
    useSecureCookies: production,
    defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure: production, path: "/" },
  } as const;
}

export function expiredSessionCookies(production: boolean) {
  const { sessionToken, sessionData, dontRememberToken } = getCookies({ advanced: authCookieOptions(production) });
  const headers = new Headers();
  for (const { name, attributes } of [sessionToken, sessionData, dontRememberToken]) {
    // These host-only cookies use the same path and security settings as Better Auth.
    const secure = attributes.secure ? "; Secure" : "";
    headers.append("Set-Cookie", `${name}=; Max-Age=0; Path=${attributes.path}; HttpOnly; SameSite=Lax${secure}`);
  }
  return headers;
}
