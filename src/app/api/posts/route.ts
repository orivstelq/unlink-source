import { withViewer } from "@/server/community/social";
import { parsePostFeedQuery } from "@/lib/feed-policy";
import { json, readMutation } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
import { publishPost } from "@/server/community/publish";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { getPublicFeed } from "@/server/db/content";
export async function GET(request: Request) {
  try { const feed = await getPublicFeed(parsePostFeedQuery(new URL(request.url).searchParams, "all"), runtimeDatabaseTarget()); return json({ ...feed, posts: await withViewer(request.headers, feed.posts) }); }
  catch (error) { return communityFailure(error); }
}
export async function POST(request: Request) {
  try {
    const result = await publishPost(request.headers, await readMutation(request, 65536));
    return json(result, result.replayed ? 200 : 201);
  } catch (error) { return communityFailure(error); }
}
