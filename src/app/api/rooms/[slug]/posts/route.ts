import { withViewer } from "@/server/community/social";
import { parsePostFeedQuery, validateRoomSlug } from "@/lib/feed-policy";
import { json } from "@/server/auth/http";
import { communityFailure, CommunityError } from "@/server/community/errors";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { getPublicFeed, getPublicRoom } from "@/server/db/content";
export async function GET(request: Request, context: { params: Promise<{ slug: string }> }) {
  try {
    const slug = validateRoomSlug((await context.params).slug);
    const target = runtimeDatabaseTarget();
    const query = parsePostFeedQuery(new URL(request.url).searchParams, slug);
    if (!await getPublicRoom(slug, target)) throw new CommunityError(404, "That Room is unavailable.");
    const feed = await getPublicFeed(query, target, slug);
    return json({ ...feed, posts: await withViewer(request.headers, feed.posts) });
  } catch (error) { return communityFailure(error); }
}
