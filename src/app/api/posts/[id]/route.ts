import { getPublicPost } from "@/server/db/content";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { withViewer } from "@/server/community/social";
import { postIdentifier } from "@/lib/moderation-policy";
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

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const id = postIdentifier((await context.params).id);
    if (new URL(request.url).search) throw new PostInputError("Post details do not accept query parameters.");
    const post = await getPublicPost(id, runtimeDatabaseTarget());
    return post ? json({ post: (await withViewer(request.headers, [post]))[0] }) : json({ message: "Post unavailable." }, 404);
  } catch (error) { return communityFailure(error); }
}

export async function PUT(request:Request,context:{params:Promise<{id:string}>}){
 try{return json(await (await import('@/server/community/structured-posts')).editStructured(request.headers,(await context.params).id,await readMutation(request,65536)));}catch(error){return communityFailure(error);}
}
