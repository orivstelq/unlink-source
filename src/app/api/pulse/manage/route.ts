import { json, readMutation } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
import { managePulse } from "@/server/community/engagement";

export async function POST(request: Request) {
  try {
    await managePulse(request.headers, await readMutation(request));
    return json({ ok: true });
  } catch (error) { return communityFailure(error); }
}
