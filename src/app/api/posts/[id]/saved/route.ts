import { emptyInteraction } from "@/lib/social-policy";
import { json, readMutation } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
import { setInteraction } from "@/server/community/social";
type Context = { params: Promise<{ id: string }> };
async function desired(request: Request, context: Context, value: boolean) {
 try { emptyInteraction(await readMutation(request)); return json(await setInteraction(request.headers, (await context.params).id, "saved", value)); } catch(error) { return communityFailure(error); }
}
export async function PUT(request: Request, context: Context) { return desired(request, context, true); }
export async function DELETE(request: Request, context: Context) { return desired(request, context, false); }
