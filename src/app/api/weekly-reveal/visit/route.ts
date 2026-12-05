import { json, readMutation } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
import { recordRevealVisit } from "@/server/community/reveals";

export async function POST(request: Request) {
  try {
    await recordRevealVisit(request.headers, await readMutation(request, 1024));
    return json({ ok: true });
  } catch (error) { return communityFailure(error); }
}
