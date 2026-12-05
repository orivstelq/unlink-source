import {imageInputs,type PostImageInput} from './media-policy';
import {attachmentInputs,type AttachmentInput} from './video-policy';
export class PostInputError extends Error {}
export const POST_TITLE_LIMIT = 150;
export const POST_BODY_LIMIT = 5000;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ROOM_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type PostInput = { roomSlug: string; title: string; body: string; companySlug?: string; images?:PostImageInput[];attachments?:AttachmentInput[] };
export function validatePostInput(value: Record<string, unknown>): PostInput {
  if (!["body,roomSlug,title","body,companySlug,roomSlug,title","body,images,roomSlug,title","body,companySlug,images,roomSlug,title","attachments,body,roomSlug,title","attachments,body,companySlug,roomSlug,title"].includes(Object.keys(value).sort().join(","))) throw new PostInputError("Send only a Room, title, post text and attachments.");
  const { roomSlug, title, body } = value;
  const images="images" in value?imageInputs(value.images):undefined;
  const attachments='attachments'in value?attachmentInputs(value.attachments):undefined;
  if (typeof roomSlug !== "string" || roomSlug.length > 40 || !ROOM_SLUG_PATTERN.test(roomSlug)) throw new PostInputError("Choose an available Room.");
  const text = (input: unknown, limit: number, label: string, empty=false) => {
    if (typeof input !== "string" || !input.isWellFormed() || input.includes("\0")) throw new PostInputError(`Enter valid ${label}.`);
    const trimmed = input.trim();
    if ((!trimmed&&!empty) || [...trimmed].length > limit) throw new PostInputError(`${label} must contain 1–${limit} characters.`);
    return trimmed;
  };
  if ("companySlug" in value) companySlug(value.companySlug);
  return { ...(attachments?{attachments}:{}),...(images?{images}:{}), ...(value.companySlug ? { companySlug: value.companySlug as string } : {}), roomSlug, title: text(title, POST_TITLE_LIMIT, "Title"), body: text(body, POST_BODY_LIMIT, "Post text",!!images||!!attachments) };
}
export function validateRequestId(value: string | null): string {
  if (!value || !UUID_PATTERN.test(value)) throw new PostInputError("A valid submission key is required.");
  return value.toLowerCase();
}

export function companySlug(value:unknown){if(typeof value!=="string"||value.length>80||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value))throw new PostInputError("Choose an available company.");return value;}
