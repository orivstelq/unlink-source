import { pulseDay } from "./engagement-policy";
import { PostInputError, UUID_PATTERN } from "./post-policy";

export const REVEAL_SECTIONS = {
  insight: "Community insights",
  poll: "Daily Pulse results",
  story: "Professional stories",
  outcome: "Resolved Open Loops",
} as const;

export type RevealKind = keyof typeof REVEAL_SECTIONS;
export type RevealSelection = { kind: RevealKind; source: string };
export type RevealItem = RevealSelection & { title: string; excerpt: string | null; options: string[] | null; shares: number[] | null };
export type Reveal = { week: string; releaseDay: string; items: RevealItem[] };
export type RevealDraft = Reveal & { status: "draft" | "approved" | "published" | "withdrawn"; version: number; sourceCount: number; selections: RevealSelection[] };

export function revealWeek(input: unknown) {
  const week = pulseDay(input);
  if (new Date(week).getUTCDay() !== 1) throw new PostInputError("Choose the Monday that starts the coverage week.");
  return week;
}

export function addUtcDays(day: string, days: number) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function closedRevealWeek(now: Date) {
  return addUtcDays(now.toISOString().slice(0, 10), -7 - (now.getUTCDay() + 6) % 7);
}

export function revealVisitOpen(releaseDay: string, today: string) {
  return today >= releaseDay && today < addUtcDays(releaseDay, 7);
}

function revealSelection(input: unknown): RevealSelection {
  if (typeof input !== "object" || input === null || Object.keys(input).sort().join(",") !== "kind,source") {
    throw new PostInputError("Choose eligible community sources.");
  }
  const { kind, source } = input as Record<string, unknown>;
  if (typeof kind !== "string" || !Object.hasOwn(REVEAL_SECTIONS, kind) || typeof source !== "string" || !UUID_PATTERN.test(source)) {
    throw new PostInputError("Choose eligible community sources.");
  }
  return { kind: kind as RevealKind, source: source.toLowerCase() };
}

export function revealInput(input: Record<string, unknown>) {
  const week = revealWeek(input.week);
  const version = input.version;
  const action = input.action;
  const keys = Object.keys(input).sort().join(",");
  if (typeof version !== "number" || !Number.isInteger(version) || version < -1 || version >= 2147483647) {
    throw new PostInputError("Reload the reveal before making changes.");
  }
  if ((action === "approve" || action === "publish" || action === "withdraw") && keys === "action,version,week" && version >= 0) {
    return { action, week, version, releaseDay: null, selections: [] as RevealSelection[] };
  }
  if (action !== "save" || keys !== "action,releaseDay,selections,version,week" ||
      !Array.isArray(input.selections) || input.selections.length < 1 || input.selections.length > 12) {
    throw new PostInputError("Select up to three sources per section before saving.");
  }
  const releaseDay = pulseDay(input.releaseDay);
  if (releaseDay < addUtcDays(week, 7) || releaseDay > addUtcDays(week, 13)) {
    throw new PostInputError("Schedule publication during the UTC week after coverage.");
  }
  const selections = input.selections.map(revealSelection);
  if (new Set(selections.map(item => item.source)).size !== selections.length ||
      Object.keys(REVEAL_SECTIONS).some(kind => selections.filter(item => item.kind === kind).length > 3)) {
    throw new PostInputError("Select up to three distinct sources per section. Use each source once.");
  }
  return { action, week, version, releaseDay, selections };
}

export function revealVisitInput(input: Record<string, unknown>) {
  if (Object.keys(input).sort().join(",") !== "remove,week" || typeof input.remove !== "boolean") {
    throw new PostInputError("Choose whether to count or remove visits.");
  }
  return { week: revealWeek(input.week), remove: input.remove };
}
