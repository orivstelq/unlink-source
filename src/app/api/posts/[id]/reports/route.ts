import { json, readMutation } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
import { submitReport } from "@/server/community/safety";
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const result = await submitReport(request.headers, (await context.params).id, await readMutation(request));
    return json(result, result.duplicate ? 200 : 201);
  } catch (error) { return communityFailure(error); }
}
