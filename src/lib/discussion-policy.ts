import { PostInputError } from "./post-policy";

export const LOOP_LABELS = { pending: "Pending", updated: "Updated", resolved: "Resolved" } as const;
export type LoopState = keyof typeof LOOP_LABELS;
export type DiscoveryView = "ranked" | "pending" | "updates";
export type OpenLoop = { state: LoopState; note: string | null; version: number; updatedAt: string };
export type DiscussionNotice = {
  postId: string; title: string; state: LoopState; version: number; updatedAt: string; unread: boolean;
};
export const DISCUSSION_CONTEXT = "X-Unlinked-Discussion-Context";

export function discussionInput(value: Record<string, unknown>) {
  const keys = Object.keys(value).sort().join(",");
  if (keys === "action,following" && value.action === "follow" && typeof value.following === "boolean") {
    return { action: "follow", following: value.following } as const;
  }
  const version = value.version;
  if (typeof version === "number" && Number.isInteger(version) && version >= 0 && version <= 2147483646) {
    if (keys === "action,version" && value.action === "read" && version > 0) return { action: "read", version } as const;
    if (keys === "action,note,state,version" && value.action === "update" && typeof value.state === "string" &&
        Object.hasOwn(LOOP_LABELS, value.state) && typeof value.note === "string" &&
        value.note.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value.note)) {
      const note = value.note.trim();
      if ([...note].length <= 1000 && (value.state !== "pending" || !note)) {
        return { action: "update", version, state: value.state as LoopState, note: note || null } as const;
      }
    }
  }
  throw new PostInputError("Check the discussion status and follow-up text.");
}

export function loopDiscoveryView(value: string | null): "pending" | "updates" | null {
  if (value === null || value === "pending" || value === "updates") return value;
  throw new PostInputError("Choose an available discovery view.");
}
