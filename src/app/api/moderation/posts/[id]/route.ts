import { json } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
import { moderationReview } from "@/server/community/safety";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try { return json(await moderationReview(request.headers, (await context.params).id)); }
  catch (error) { return communityFailure(error); }
}
