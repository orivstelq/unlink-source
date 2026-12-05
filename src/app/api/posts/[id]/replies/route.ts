import { json, readMutation } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
import { publishReply, replyPage } from "@/server/community/social";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, context: Context) {
 try { return json(await replyPage((await context.params).id, new URL(request.url).searchParams, request.headers)); } catch(error) { return communityFailure(error); }
}
export async function POST(request: Request, context: Context) {
 try { const result = await publishReply(request.headers, (await context.params).id, await readMutation(request)); return json(result, result.replayed ? 200 : 201); } catch(error) { return communityFailure(error); }
}
