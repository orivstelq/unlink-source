import { json, readMutation } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
import { publishStory } from "@/server/community/engagement";

export async function POST(request: Request) {
  try {
    const story = await publishStory(request.headers, await readMutation(request));
    return json(story, story.replayed ? 200 : 201);
  } catch (error) { return communityFailure(error); }
}
