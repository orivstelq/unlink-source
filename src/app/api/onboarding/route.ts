import { completeOnboarding, AccountAccessError } from "../../../server/auth/identity";
import { json, mutationFailure, readMutation } from "../../../server/auth/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await readMutation(request);
    if (Object.keys(body).length !== 1 || !("username" in body)) return json({ message: "Submit only your public username." }, 400);
    return json(await completeOnboarding(request.headers, body.username));
  } catch (error) {
    if (error instanceof AccountAccessError) return json({ message: error.message }, error.status);
    return mutationFailure(error);
  }
}
