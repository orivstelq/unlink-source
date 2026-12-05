import "server-only";
import { authSettings } from "../../lib/auth-policy";
import { reviewEnvelope } from "../../lib/company-review-policy";
import { encodeFeedCursor } from "../../lib/feed-policy";
import { PostInputError } from "../../lib/post-policy";
import { getCuratorDatabase } from "../db/clients";
import { getAuth } from "./auth";
import { AccountAccessError, currentIdentity } from "./identity";

export async function runCuratorCommand(headers: Headers, input: Record<string, unknown>) {
  if (Object.keys(input).sort().join(",") !== "command,password") throw new PostInputError("Use only command and password.");
  if (typeof input.password !== "string" || input.password.length > 1024) throw new PostInputError("Use a bounded password confirmation field.");
  const command = reviewEnvelope(input.command);
  const identity = await currentIdentity(headers);
  const db = await getCuratorDatabase(authSettings(process.env).target);
  try {
    if (command.action === "read") {
      const page = command.page!;
      const [row] = await db.$queryRaw<{ result: unknown }[]>`SELECT community.company_review_read(${identity.sessionId}::uuid,${String(command.payload.kind)}::text,${command.payload.id as string | null}::uuid,${page.limit}::integer,${page.cursor?.createdAt ?? null}::timestamptz,${page.cursor?.id ?? null}::uuid) AS result`;
      const result = row.result;
      let nextCursor = null;
      if (Array.isArray(result) && result.length === page.limit) {
        const last = result.at(-1) as { id: string; created_at: string };
        nextCursor = encodeFeedCursor({ id: last.id, createdAt: new Date(last.created_at).toISOString() }, command.scope);
      }
      return { result, nextCursor };
    }
    if (typeof input.password !== "string" || !input.password || input.password.length > 1024) throw new PostInputError("Confirm your password for each curator action.");
    const [credential] = await db.$queryRaw<{ credential_id: string; credential_version: number }[]>`SELECT * FROM community.company_curator_attempt(${identity.sessionId}::uuid)`;
    if (!credential) throw new AccountAccessError(403, "Individual curator access is required.");
    const verified = await (await getAuth()).api.verifyPassword({ headers, body: { password: input.password }, asResponse: true });
    if (!verified.ok) throw new AccountAccessError(verified.status >= 500 ? 503 : 401, "Password confirmation failed. Sign in again if necessary.");
    const [row] = command.action === "redact"
      ? await db.$queryRaw<{ result: unknown }[]>`SELECT community.company_review_redact(${identity.sessionId}::uuid,${credential.credential_id}::uuid,${credential.credential_version}::integer,${String(command.payload.kind)}::text,${String(command.payload.id)}::uuid,${Number(command.payload.version)}::integer,${command.requestId}::uuid) AS result`
      : await db.$queryRaw<{ result: unknown }[]>`SELECT community.company_review_command(${identity.sessionId}::uuid,${credential.credential_id}::uuid,${credential.credential_version}::integer,${command.action}::text,${JSON.stringify(command.payload)}::jsonb,${command.requestId}::uuid) AS result`;
    return { result: row.result, nextCursor: null };
  } catch (error) {
    if (error instanceof AccountAccessError || error instanceof PostInputError) throw error;
    const pg = error as { meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
    const code = pg.meta?.driverAdapterError?.cause?.originalCode ?? pg.meta?.code;
    if (code === "42501" || code === "28000") throw new AccountAccessError(403, "Individual curator access and attributable source approval are required.");
    if (code === "UL412") throw new AccountAccessError(412, "Sign in again. Curator changes require a session less than 15 minutes old.");
    if (code === "UL429") throw new AccountAccessError(429, "Too many curator attempts. Wait one minute before retrying.");
    if (code === "UL409" || code === "23505" || code === "40P01") throw new AccountAccessError(409, "The record or credentials changed. Inspect before retrying the same operation key.");
    if (code === "22023" || code === "22P02") throw new AccountAccessError(400, "The command, source evidence or review transition is invalid.");
    throw new AccountAccessError(503, "The curator action was not confirmed. Inspect state before retrying the same operation key.");
  }
}
