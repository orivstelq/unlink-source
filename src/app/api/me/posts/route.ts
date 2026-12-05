import { json } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
import { ownPosts } from "@/server/community/safety";
export async function GET(request: Request) {
  try { return json(await ownPosts(request.headers, new URL(request.url).searchParams)); }
  catch (error) { return communityFailure(error); }
}
