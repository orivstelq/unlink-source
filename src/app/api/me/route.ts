import { currentPublicProfile, AccountAccessError } from "../../../server/auth/identity";
import { json } from "../../../server/auth/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const profile = await currentPublicProfile(request.headers);
    return json(profile ?? { onboardingRequired: true });
  } catch (error) {
    return error instanceof AccountAccessError
      ? json({ message: error.message }, error.status)
      : json({ message: "Account services are temporarily unavailable." }, 503);
  }
}
