export const reservedUsernames = new Set([
  "admin", "administrator", "moderator", "support", "security", "system", "unlinked", "unlinked_team",
]);

export function validateUsername(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_]{2,29}$/.test(value) || reservedUsernames.has(value.toLowerCase())) {
    throw new Error("Choose 3–30 letters, numbers, or underscores, starting with a letter or number. This name must not be reserved.");
  }
  return value;
}

export function authSettings(env: Readonly<Record<string, string | undefined>>) {
  const production = env.NODE_ENV === "production";
  const secret = env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32 || secret.includes("REPLACE_WITH")) throw new Error("Authentication secret is not configured");
  let url: URL;
  try { url = new URL(env.AUTH_BASE_URL ?? ""); }
  catch { throw new Error("Authentication origin is not configured"); }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
      !["http:", "https:"].includes(url.protocol) || (production && url.protocol !== "https:") ||
      (!production && url.protocol !== "https:" && !local)) throw new Error("Invalid authentication origin");
  const transport = env.AUTH_MAIL_TRANSPORT;
  const sender = env.AUTH_EMAIL_FROM;
  if (!sender || !/^[^\r\n]+@[^\r\n]+$/.test(sender)) throw new Error("Authentication email sender is not configured");
  if (transport === "capture") {
    if (production || !["development", "test"].includes(env.NODE_ENV ?? "") || !local) throw new Error("Mail capture is restricted to local development and tests");
  } else if (transport === "resend") {
    if (!env.RESEND_API_KEY?.startsWith("re_") || env.RESEND_API_KEY.includes("REPLACE_WITH") ||
        /(?:\.example|localhost)(?:>|$)/i.test(sender)) throw new Error("Production email delivery is not configured");
  } else throw new Error("Authentication email delivery is not configured");
  const ipHeader = env.AUTH_TRUSTED_IP_HEADER;
  if (ipHeader && !["x-real-ip", "cf-connecting-ip"].includes(ipHeader)) throw new Error("Unsupported trusted proxy header");
  const target = env.UNLINKED_DATABASE_TARGET ?? "development";
  if (env.UNLINKED_DATABASE_REHEARSAL !== undefined && (production || target !== "test")) throw new Error("Database rehearsal requires an isolated local test target");
  if (target !== "development" && target !== "test" && target !== "managed") throw new Error("Invalid authentication database target");
  if (target === "managed" && !production && (transport !== "capture" || !local)) throw new Error("Managed local rehearsal requires loopback mail capture");
  if (production && target === "test") throw new Error("Production cannot use test authentication data");
  return { secret, origin: url.origin, production, transport, sender, ipHeader, target } as const;
}
