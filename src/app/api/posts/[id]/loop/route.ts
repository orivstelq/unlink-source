import { json, readMutation } from "@/server/auth/http";
import { discussionMutation } from "@/server/community/discussions";
import { communityFailure } from "@/server/community/errors";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    return json(await discussionMutation(request.headers, id, await readMutation(request)));
  } catch (error) { return communityFailure(error); }
}
