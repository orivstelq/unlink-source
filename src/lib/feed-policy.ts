import { PostInputError, ROOM_SLUG_PATTERN, UUID_PATTERN } from "./post-policy";
import type { PublicPostCursor } from "../types/public";
export const FEED_PAGE_MAX = 50;
export type FeedQuery = { limit: number; cursor?: PublicPostCursor };
export function validateRoomSlug(slug: string) {
  if (slug.length > 40 || !ROOM_SLUG_PATTERN.test(slug)) throw new PostInputError("Invalid Room.");
  return slug;
}
export function encodeFeedCursor(cursor: PublicPostCursor, scope: string): string {
  return Buffer.from(JSON.stringify([1, scope, cursor.createdAt, cursor.id])).toString("base64url");
}
export function parseFeedQuery(query: URLSearchParams, scope: string): FeedQuery {
  if ([...query.keys()].some((key) => !["limit", "cursor"].includes(key)) || query.getAll("limit").length > 1 || query.getAll("cursor").length > 1) throw new PostInputError("Invalid feed query.");
  const size = query.get("limit");
  const limit = size === null ? 20 : /^\d{1,2}$/.test(size) ? Number(size) : 0;
  if (limit < 1 || limit > FEED_PAGE_MAX) throw new PostInputError(`Choose a page size from 1 to ${FEED_PAGE_MAX}.`);
  const value = query.get("cursor");
  if (value === null) return { limit };
  try {
    if (value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error();
    const decoded: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(decoded) || decoded.length !== 4) throw new Error();
    const [version, room, createdAt, id] = decoded;
    if (version !== 1 || room !== scope || typeof id !== "string" || !UUID_PATTERN.test(id) || typeof createdAt !== "string" || new Date(createdAt).toISOString() !== createdAt) throw new Error();
    const cursor = { id, createdAt };
    if (encodeFeedCursor(cursor, scope) !== value) throw new Error();
    return { limit, cursor };
  } catch { throw new PostInputError("Invalid feed cursor. Refresh to start again."); }
}

// Format filtering is root-post-only. Replies/saves retain their original parser.
export function parsePostFeedQuery(query:URLSearchParams,scope:string){
 const format=query.get('format');if(query.getAll('format').length>1||(format!==null&&!(['field-note','crossroads'].includes(format))))throw new PostInputError('Choose a supported post format.');
 const page=new URLSearchParams(query);page.delete('format');const cursorScope=format?`${scope}:${format}`:scope;
 return {...parseFeedQuery(page,cursorScope),format,scope:cursorScope};
}
