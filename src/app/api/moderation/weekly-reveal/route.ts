import { json, readMutation } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
import { manageReveal } from "@/server/community/reveals";

export async function POST(request: Request) {
  try {
    await manageReveal(request.headers, await readMutation(request, 4096));
    return json({ ok: true });
  } catch (error) { return communityFailure(error); }
}
