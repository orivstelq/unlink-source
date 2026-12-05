import "server-only";
import { PostInputError } from "../../lib/post-policy";
import { AccountAccessError } from "../auth/identity";
import { json } from "../auth/http";
export class CommunityError extends Error {
  constructor(public readonly status: number, message: string, public readonly retryAfter = 60) { super(message); }
}
export function communityFailure(error: unknown) {
  if (error instanceof PostInputError) return json({ message: error.message }, 400);
  if (error instanceof Response) return json({ message: "Request could not be accepted." }, error.status);
  if (error instanceof AccountAccessError || error instanceof CommunityError) {
    return json({ message: error.message }, error.status, error.status === 429 ? new Headers({ "Retry-After": String(error instanceof CommunityError ? error.retryAfter : 60) }) : undefined);
  }
  return json({ message: "Community services are temporarily unavailable. Please try again." }, 503);
}
