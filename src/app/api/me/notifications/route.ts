import { DISCUSSION_CONTEXT } from "@/lib/discussion-policy";
import { json } from "@/server/auth/http";
import { DiscussionContextError, discussionInbox } from "@/server/community/discussions";
import { communityFailure } from "@/server/community/errors";
import { privateFieldsResponse } from "@/server/community/private-fields";

export async function GET(request: Request) {
  try {
    const { items, context } = await discussionInbox(request.headers);
    return privateFieldsResponse(json({ items }, 200, new Headers({ [DISCUSSION_CONTEXT]: context })));
  } catch (error) {
    const response = error instanceof DiscussionContextError
      ? json({ message: "Your sign-in changed. Reload notifications to continue.", contextChanged: true }, 409)
      : communityFailure(error);
    return privateFieldsResponse(response);
  }
}
