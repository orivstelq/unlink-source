import type { PublicPost, PublicProfile } from "./public";
export type InteractionState = { liked: boolean | null; saved: boolean | null };
export type Reply = { id: string; body: string; createdAt: string; author: PublicProfile | null; parentId: string | null; depth: number; unavailable: boolean; likeCount: number; replyCount: number } & InteractionState;
export type SavedEntry = { token?:string; shelfId?:string|null; note?:string; version?:number; id: string; createdAt: string; post: (PublicPost & InteractionState) | null };
