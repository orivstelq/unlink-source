import "server-only";
import {UUID_PATTERN} from "../../lib/post-policy";
import { authSettings, validateUsername } from "../../lib/auth-policy";
import type { PublicProfile } from "../../types/public";
import { getOnboardingDatabase } from "../db/clients";
import { getAuth } from "./auth";

export class AccountAccessError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

export async function currentIdentity(requestHeaders: Headers) {
  try {
    const auth = await getAuth();
    const result = await auth.api.getSession({ headers: requestHeaders });
    if (!result || !result.user.emailVerified) throw new AccountAccessError(401, "Sign in with a confirmed email to continue.");
    return { accountId: result.user.id, sessionId: result.session.id };
  } catch (error) {
    if (error instanceof AccountAccessError) throw error;
    throw new AccountAccessError(503, "Account services are temporarily unavailable.");
  }
}

export async function currentPublicProfile(requestHeaders: Headers): Promise<PublicProfile | null> {
  const identity = await currentIdentity(requestHeaders);
  try {
    const db = await getOnboardingDatabase(authSettings(process.env).target);
    const profiles = await db.$queryRaw<PublicProfile[]>`SELECT id, username FROM identity.current_public_profile(${identity.sessionId}::uuid)`;
    return profiles[0] ? { id: profiles[0].id, username: profiles[0].username } : null;
  } catch { throw new AccountAccessError(503, "Account services are temporarily unavailable."); }
}

export async function completeOnboarding(requestHeaders: Headers, username: unknown): Promise<PublicProfile> {
  const identity = await currentIdentity(requestHeaders);
  let name: string;
  try { name = validateUsername(username); }
  catch { throw new AccountAccessError(400, "Choose an available, valid public username."); }
  try {
    const db = await getOnboardingDatabase(authSettings(process.env).target);
    const [profile] = await db.$queryRaw<PublicProfile[]>`SELECT id, username FROM identity.complete_onboarding(${identity.sessionId}::uuid, ${name}::text)`;
    if (!profile) throw new Error("No profile was committed");
    return { id: profile.id, username: profile.username };
  } catch (error) {
    const databaseError = error as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
    const code = databaseError.meta?.driverAdapterError?.cause?.originalCode ?? databaseError.meta?.code;
    if (code === "23505" || databaseError.code === "P2002") throw new AccountAccessError(409, "That username is already taken.");
    if (code === "23514") throw new AccountAccessError(400, "Choose an available, valid public username.");
    if (code === "28000") throw new AccountAccessError(401, "Sign in with a confirmed email to continue.");
    throw new AccountAccessError(503, "Your profile could not be saved. Please try again.");
  }
}

// An optional public-profile precondition rejects a switched-cookie form; it never selects authorship.
export async function assertExpectedPublicProfile(requestHeaders:Headers){
 const expected=requestHeaders.get('x-unlinked-profile');if(expected===null)return;
 if(!UUID_PATTERN.test(expected))throw new AccountAccessError(400,'Invalid contributor precondition.');
 const profile=await currentPublicProfile(requestHeaders);
 if(profile?.id!==expected)throw new AccountAccessError(403,'Your account changed. Reload the form before submitting.');
}
