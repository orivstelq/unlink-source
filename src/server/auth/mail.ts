import "server-only";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve, sep } from "node:path";
import { authSettings } from "../../lib/auth-policy";

export async function sendAuthenticationEmail(kind: "verification" | "reset", to: string, token: string) {
  const settings = authSettings(process.env);
  const page = kind === "verification" ? "verify-email" : "reset-password";
  // Fragments never reach HTTP access logs or Referer headers. The form POSTs the token.
  const link = `${settings.origin}/${page}#token=${encodeURIComponent(token)}`;
  const subject = kind === "verification" ? "Confirm your email for Unlink" : "Reset your Unlink password";
  const text = `${subject}.\n\n${link}\n\nThis link expires in one hour. If you did not request it, you can ignore this email. Email confirmation does not verify employment.`;
  if (process.env.NODE_ENV !== "production" && settings.transport === "capture") {
    const root = resolve(process.cwd(), ".tmp");
    const directory = resolve(process.cwd(), process.env.AUTH_MAIL_CAPTURE_DIR ?? ".tmp/auth-mail");
    if (!directory.startsWith(`${root}${sep}`)) throw new Error("Mail capture must remain inside .tmp");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (await realpath(root) !== root || !(await realpath(directory)).startsWith(`${root}${sep}`)) throw new Error("Unsafe mail capture directory");
    await writeFile(resolve(directory, `${randomUUID()}.json`), JSON.stringify({ kind, to, subject, text }), { flag: "wx", mode: 0o600 });
    return;
  }
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: settings.sender, to: [to], subject, text }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error("Email provider rejected delivery");
  } catch { throw new Error("Authentication email delivery failed"); }
}
