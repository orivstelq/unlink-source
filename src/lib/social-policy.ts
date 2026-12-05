import { PostInputError, UUID_PATTERN } from "./post-policy";
export const REPLY_LIMIT = 2000;
export function replyInput(value: Record<string, unknown>) {
  if (Object.keys(value).some((key) => !["body", "parentId"].includes(key))) throw new PostInputError("Send only reply text and an optional public parent ID.");
  const { body, parentId } = value;
  if (typeof body !== "string" || !body.isWellFormed() || body.includes("\0") || !body.trim() || [...body.trim()].length > REPLY_LIMIT) throw new PostInputError("Reply text must contain 1–2,000 characters.");
  if (parentId !== undefined && (typeof parentId !== "string" || !UUID_PATTERN.test(parentId))) throw new PostInputError("Invalid parent reply.");
  return { body: body.trim(), parentId: typeof parentId === "string" ? parentId.toLowerCase() : null };
}
export function emptyInteraction(value: Record<string, unknown>) {
  if (Object.keys(value).length) throw new PostInputError("This operation does not accept identity, permissions or state fields.");
}
