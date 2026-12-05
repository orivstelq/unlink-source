import { PostInputError } from "@/lib/post-policy";
import { json, readMutation } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
import { deleteOwnPost } from "@/server/community/safety";
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const input = await readMutation(request);
    if (Object.keys(input).length) throw new PostInputError("Deletion does not accept ownership or permission fields.");
    return json(await deleteOwnPost(request.headers, (await context.params).id));
  } catch (error) { return communityFailure(error); }
}
