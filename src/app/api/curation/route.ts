import { runCuratorCommand } from "@/server/auth/curation";
import { AccountAccessError } from "@/server/auth/identity";
import { json, readMutation } from "@/server/auth/http";
import { PostInputError } from "@/lib/post-policy";
export async function POST(request: Request) {
  try { return json(await runCuratorCommand(request.headers, await readMutation(request))); }
  catch (error) {
    if (error instanceof Response) return json({ message: "Request could not be accepted." }, error.status);
    if (error instanceof PostInputError) return json({ message: error.message }, 400);
    if (error instanceof AccountAccessError) return json({ message: error.message }, error.status);
    return json({ message: "Curator services are unavailable." }, 503);
  }
}
