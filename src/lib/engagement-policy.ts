import { PostInputError, UUID_PATTERN, validatePostInput } from "./post-policy";

export const STORY_CATEGORIES = {
  confessions: "Career confessions",
  interviews: "Interview experiences",
  culture: "Workplace culture",
  decisions: "Career decisions",
  "day-in-the-life": "Day in the life",
} as const;
export type StoryCategory = keyof typeof STORY_CATEGORIES;

export function storyCategory(value: unknown): StoryCategory {
  if (typeof value !== "string" || !Object.hasOwn(STORY_CATEGORIES, value)) {
    throw new PostInputError("Choose a story category.");
  }
  return value as StoryCategory;
}

export function storyInput(value: Record<string, unknown>) {
  if (Object.keys(value).sort().join(",") !== "body,category,roomSlug,title") {
    throw new PostInputError("Send only the Room, category, title and story.");
  }
  const post = validatePostInput({ roomSlug: value.roomSlug, title: value.title, body: value.body });
  if ([...post.title].length > 100 || [...post.body].length > 1000) {
    throw new PostInputError("Use up to 100 characters for the title and 1,000 for the story.");
  }
  return { ...post, category: storyCategory(value.category) };
}

export function pulseDay(value: unknown): string {
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new PostInputError("Choose a valid date.");
  }
  return value;
}

export function pulseVoteInput(value: Record<string, unknown>) {
  const { pollId, choice } = value;
  if (Object.keys(value).sort().join(",") !== "choice,pollId" || typeof pollId !== "string" ||
      !UUID_PATTERN.test(pollId) || typeof choice !== "number" || !Number.isInteger(choice) || choice < 1 || choice > 4) {
    throw new PostInputError("Choose one of the available answers.");
  }
  return { pollId, choice };
}

function pollText(value: unknown, max: number) {
  if (typeof value !== "string" || !value.isWellFormed() || /[\x00-\x1f\x7f]/.test(value) ||
      !value.trim() || [...value.trim()].length > max) {
    throw new PostInputError("Check the question and answer lengths.");
  }
  return value.trim();
}

export function pulseAdminInput(value: Record<string, unknown>) {
  const { action, version } = value;
  const day = pulseDay(value.day);
  const hasVersion = typeof version === "number" && Number.isInteger(version) && version >= 0 && version < 2147483647;
  const keys = Object.keys(value).sort().join(",");
  if (action === "withdraw" && keys === "action,day,version" && hasVersion) {
    return { day, version, question: null, options: null };
  }
  if (action !== "save" || keys !== "action,day,options,question,version" ||
      (!hasVersion && version !== null) || !Array.isArray(value.options) ||
      value.options.length < 2 || value.options.length > 4) {
    throw new PostInputError("Enter one question and two to four answers.");
  }
  const options = value.options.map(option => pollText(option, 70));
  if (new Set(options.map(option => option.toLowerCase())).size !== options.length) {
    throw new PostInputError("Enter distinct answers.");
  }
  return { day, version, question: pollText(value.question, 160), options };
}

export type PulsePoll = {
  id: string; day: string; question: string; options: string[];
  active: boolean; voted: boolean; results: number[] | null;
};
export type PulseSchedule = {
  day: string; question: string; options: string[]; version: number;
  withdrawn: boolean; editable: boolean;
};
