import { PostInputError, UUID_PATTERN } from "./post-policy";
export function deletionInput(body: Record<string, unknown>, key: string | null) {
  if (Object.keys(body).sort().join(",") !== "confirmation,password" || body.confirmation !== "DELETE" || typeof body.password !== "string" || body.password.length < 1 || body.password.length > 128 || !body.password.isWellFormed() || body.password.includes("\0")) throw new PostInputError("Enter your current password and type DELETE to confirm.");
  if (!key || !UUID_PATTERN.test(key)) throw new PostInputError("A valid deletion retry key is required.");
  return { password: body.password, requestId: key.toLowerCase() };
}
export function accountDeletionEnabled(env: Readonly<Record<string, string | undefined>>) {
  return env.NODE_ENV === "production" ? env.ACCOUNT_DELETION_ENABLED === "true" : env.ACCOUNT_DELETION_ENABLED !== "false";
}
