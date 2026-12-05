import { json } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
import { moderationPage } from "@/server/community/safety";
export async function GET(request: Request) {
  try { return json(await moderationPage(request.headers, new URL(request.url).searchParams)); }
  catch (error) { return communityFailure(error); }
}
