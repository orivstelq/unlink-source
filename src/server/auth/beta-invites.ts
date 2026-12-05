import { createHash } from "node:crypto";

const hex = /^[0-9a-f]{64}$/;
const maxInvites = 50;
const variable = "UNLINKED_BETA_INVITE_DIGESTS";

export function requiresBetaInvite(env: Readonly<Record<string, string | undefined>>) {
  return env.NODE_ENV === "production" || env.UNLINKED_DATABASE_TARGET === "managed" || env[variable] !== undefined;
}

export function betaInviteDigest(email: string, code: string) {
  return createHash("sha256").update(email.trim().toLowerCase()).update("\n").update(code).digest("hex");
}

export function permitsBetaSignup(env: Readonly<Record<string, string | undefined>>, email: string, code: unknown) {
  if (!requiresBetaInvite(env)) return code === undefined;
  if (typeof code !== "string" || !hex.test(code)) return false;
  const configured = env[variable];
  if (!configured || configured.length > maxInvites * 65 - 1) return false;
  const digests = configured.split(",");
  const allowed = new Set(digests);
  return digests.every((digest) => hex.test(digest)) && allowed.size === digests.length &&
    allowed.has(betaInviteDigest(email, code));
}
