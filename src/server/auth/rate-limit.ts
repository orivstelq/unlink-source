import "server-only";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import type { PrismaClient } from "../../generated/prisma/client";

const windowSeconds = 60;
const limits: Readonly<Record<string, number>> = {
  "sign-in/email": 5,
  "sign-up/email": 5,
  "request-password-reset": 5,
  "reset-password": 5,
  "send-verification-email": 5,
  "verify-email": 10,
};

export function proxyRateLimitRules(header: string | undefined) {
  return Object.fromEntries([...Object.entries(limits), ["*", 60] as const].map(([path, max]) => [
    path === "*" ? "*" : `/${path}`,
    (request: Request) => {
      const address = header && request.headers.get(header);
      return address && !address.includes("%") && isIP(address) !== 0
        ? { window: windowSeconds, max }
        : false as const;
    },
  ]));
}

export async function consumeAuthLimit(
  db: PrismaClient, secret: string, path: string, data: Record<string, unknown>,
) {
  if (!Object.hasOwn(limits, path)) return true;
  const subject = typeof data.email === "string" ? data.email.trim().toLowerCase() : data.token;
  if (typeof subject !== "string") return false;
  const key = "subject-v1:" + createHmac("sha256", secret)
    .update("unlink:auth-rate-limit:v1\0").update(path).update("\0").update(subject).digest("hex");
  const windowMs = BigInt(windowSeconds * 1000);
  // The existing unique key serializes updates. Denied attempts never extend a window.
  const rows = await db.$queryRaw<{ allowed: boolean }[]>`
    INSERT INTO identity.auth_rate_limits AS bucket (key, count, last_request)
    VALUES (${key}, 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN EXCLUDED.last_request - bucket.last_request >= ${windowMs}
        THEN 1 ELSE bucket.count + 1 END,
      last_request = CASE WHEN EXCLUDED.last_request - bucket.last_request >= ${windowMs}
        THEN EXCLUDED.last_request ELSE bucket.last_request END
    WHERE EXCLUDED.last_request - bucket.last_request >= ${windowMs} OR bucket.count < ${limits[path]}
    RETURNING true AS allowed
  `;
  return rows.length === 1;
}
