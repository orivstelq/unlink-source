import "server-only";
import {recordDeletionDiagnostic} from "../../lib/http-test-diagnostics";
import { getSessionCookie } from "better-auth/cookies";
import { authSettings } from "../../lib/auth-policy";
import { accountDeletionEnabled, deletionInput } from "../../lib/account-lifecycle-policy";
import { getLifecycleDatabase } from "../db/clients";
import { AccountAccessError, currentIdentity } from "./identity";
import { getAuth } from "./auth";
import { expiredSessionCookies } from "./session-cookies";

export async function deleteCurrentAccount(headers: Headers, body: Record<string, unknown>) {
  if (!accountDeletionEnabled(process.env)) throw new AccountAccessError(503, "Account deletion is not enabled in this environment.");
  const input = deletionInput(body, headers.get("idempotency-key"));
  const cookie = getSessionCookie(headers);
  if (!cookie || cookie.length > 1024) throw new AccountAccessError(401, "Sign in again before deleting your account.");
  const settings = authSettings(process.env);
  const db = await getLifecycleDatabase(settings.target);
  const completed = async () => {
    const [row] = await db.$queryRaw<{ completed: boolean }[]>`SELECT identity.deletion_completed(${input.requestId}::uuid,${cookie}::text) AS completed`;
    return row.completed;
  };
  let replayed = await completed();
  recordDeletionDiagnostic(headers,replayed?"proof-present":"proof-absent");
  if (!replayed) {
    try {
      const identity = await currentIdentity(headers);
      recordDeletionDiagnostic(headers,"session-validated");
      const [credential] = await db.$queryRaw<{ credential_id: string; credential_version: number }[]>`SELECT * FROM identity.deletion_attempt(${identity.sessionId}::uuid)`;
      if (!credential) throw new AccountAccessError(401, "Reauthentication is required to delete this account.");
      recordDeletionDiagnostic(headers,"credential-attempt-validated");
      const auth = await getAuth();
      const verified = await auth.api.verifyPassword({ headers, body: { password: input.password }, asResponse: true });
      recordDeletionDiagnostic(headers,"password-verification",undefined,verified.status);
      if (!verified.ok) throw new AccountAccessError(verified.status >= 500 ? 503 : 401, "Reauthentication failed. Check your password or sign in again.");
      recordDeletionDiagnostic(headers,"deletion-call-start");
      await db.$executeRaw`SELECT identity.complete_account_deletion(${identity.sessionId}::uuid,${credential.credential_id}::uuid,${credential.credential_version}::integer,${input.requestId}::uuid,${cookie}::text)`;
      recordDeletionDiagnostic(headers,"deletion-call-committed");
    } catch (error) {
      recordDeletionDiagnostic(headers,"deletion-error",error);
      // A simultaneous request may have committed and revoked this session already.
      if (await completed()) replayed = true;
      else {
        if (error instanceof AccountAccessError) throw error;
        const pg = error as { meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
        const code = pg.meta?.driverAdapterError?.cause?.originalCode ?? pg.meta?.code;
        if (code === "28000") throw new AccountAccessError(401, "Sign in again before deleting your account.");
        if (code === "UL412") throw new AccountAccessError(412, "Sign in again. Account deletion requires a session less than 15 minutes old.");
        if (code === "UL409" || code === "40P01") throw new AccountAccessError(409, "Account credentials changed or another action conflicted. Sign in again and retry.");
        if (code === "UL429") throw new AccountAccessError(429, "Too many deletion attempts. Wait one minute before retrying.");
        throw new AccountAccessError(503, "Deletion could not be confirmed. Retry the same request; do not assume the account was deleted.");
      }
    }
  }
  // Completion and replay both prove server-side revocation. Cookie expiry needs no auth database call.
  return { body: { deleted: true, replayed }, headers: expiredSessionCookies(settings.production) };
}
