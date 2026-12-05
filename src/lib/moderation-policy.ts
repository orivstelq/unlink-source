import { PostInputError, UUID_PATTERN } from "./post-policy";
import { parseFeedQuery } from "./feed-policy";
export const REPORT_REASONS = {
  harassment: "Harassment", hate_abuse: "Hate or abusive content", spam: "Spam", privacy: "Privacy violations",
  impersonation: "Impersonation", misinformation: "Misinformation or misleading claims", other: "Other",
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;
export function postIdentifier(value: string) {
  if (!UUID_PATTERN.test(value)) throw new PostInputError("Invalid post identifier.");
  return value;
}
export function reportInput(input: Record<string, unknown>) {
  if (Object.keys(input).some((key) => !["reason", "explanation"].includes(key)) || typeof input.reason !== "string" || !Object.hasOwn(REPORT_REASONS, input.reason)) throw new PostInputError("Choose a valid report reason.");
  const explanation = input.explanation;
  if (explanation !== undefined && (typeof explanation !== "string" || !explanation.isWellFormed() || explanation.includes("\0") || [...explanation.trim()].length > 1000)) throw new PostInputError("Explanation must contain at most 1,000 valid characters.");
  return { reason: input.reason as ReportReason, explanation: typeof explanation === "string" ? explanation.trim() || null : null };
}
export type ModerationAction = "hide" | "restore" | "dismiss";
export function moderationInput(input: Record<string, unknown>) {
  if (Object.keys(input).some((key) => !["action", "version", "reportId"].includes(key)) || typeof input.action !== "string" || !["hide", "restore", "dismiss"].includes(input.action) || !Number.isSafeInteger(input.version) || Number(input.version) < 0 || Number(input.version) > 2147483646) throw new PostInputError("Choose a valid action using the current review version.");
  if (input.action === "dismiss" ? typeof input.reportId !== "string" || !UUID_PATTERN.test(input.reportId) : input.reportId !== undefined) throw new PostInputError("A dismissal requires its pending report identifier.");
  return { action: input.action as ModerationAction, version: input.version as number, reportId: input.reportId as string | undefined };
}
export type ModerationView = "pending" | "hidden" | "history";
export function moderationQuery(query: URLSearchParams) {
  const params = new URLSearchParams(query);
  const view = params.get("view") ?? "pending";
  if (params.getAll("view").length > 1 || !["pending", "hidden", "history"].includes(view)) throw new PostInputError("Invalid moderation view.");
  params.delete("view");
  return { view: view as ModerationView, ...parseFeedQuery(params, `moderation:${view}`) };
}
