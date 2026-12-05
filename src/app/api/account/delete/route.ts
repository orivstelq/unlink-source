import {recordDeletionDiagnostic} from "@/lib/http-test-diagnostics";
import { PostInputError } from "@/lib/post-policy";
import { deleteCurrentAccount } from "@/server/auth/account-deletion";
import { AccountAccessError } from "@/server/auth/identity";
import { json, readMutation } from "@/server/auth/http";
export async function POST(request: Request) {
  recordDeletionDiagnostic(request.headers,"route-enter");
  try {
    const result = await deleteCurrentAccount(request.headers, await readMutation(request));
    recordDeletionDiagnostic(request.headers,"route-success",undefined,200);
    return json(result.body, 200, result.headers);
  } catch (error) {
    recordDeletionDiagnostic(request.headers,"route-error",error);
    if (error instanceof Response) return json({ message: "Request could not be accepted." }, error.status);
    if (error instanceof PostInputError) return json({ message: error.message }, 400);
    if (error instanceof AccountAccessError) return json({ message: error.message }, error.status, error.status === 429 ? new Headers({ "Retry-After": "60" }) : undefined);
    return json({ message: "Account deletion could not be confirmed. Retry the same request safely." }, 503);
  }
}
