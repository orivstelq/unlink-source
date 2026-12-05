import "server-only";
import type { Prisma } from "../../generated/prisma/client";
import type { PublicPost, PublicPostCursor, PublicRoom } from "../../types/public";
import type { DatabaseTarget } from "../../../scripts/database-env";
import { encodeFeedCursor, FEED_PAGE_MAX, validateRoomSlug, type FeedQuery } from "../../lib/feed-policy";
import { getContentDatabase } from "./clients";

const roomSelect = { id: true, slug: true, name: true, description: true } as const;
const interviewSelect = { roleTitle:true,unlistedCompany:true,experienceType:true,stages:true,format:true,topics:true,preparation:true,experienceMonth:true,outcome:true,editedAt:true } as const;
function interviewProjection(row:Prisma.InterviewExperienceGetPayload<{select:typeof interviewSelect}>|null):Pick<PublicPost,"interview"|"editedAt"> {
 if(!row)return {};const {editedAt,...fields}=row;
 return {interview:fields as import("../../lib/interview-policy").InterviewExperience,...(editedAt?{editedAt:editedAt.toISOString()}:{})};
}
const postSelect = {
  interview: { select: interviewSelect },
  id: true, title: true, body: true, createdAt: true, updatedAt: true,
  profile: { select: { id: true, username: true } },
  room: { select: roomSelect },
  company: {select:{id:true,slug:true,name:true,status:true}},
} satisfies Prisma.PostSelect;

export async function listPublicRooms(target: DatabaseTarget = "development"): Promise<PublicRoom[]> {
  const db = await getContentDatabase(target);
  return db.room.findMany({ where: { isOpen: true }, select: roomSelect, orderBy: { slug: "asc" } });
}

export async function listPublicPosts(
  options: { limit?: number; cursor?: PublicPostCursor; roomSlug?: string; profileId?: string; companyId?:string; ids?:string[] } = {},
  target: DatabaseTarget = "development",
): Promise<PublicPost[]> {
  const { limit = 20, cursor } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Post limit must be an integer from 1 to 100");
  if (cursor && (
    typeof cursor.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor.id) ||
    typeof cursor.createdAt !== "string" || !Number.isFinite(Date.parse(cursor.createdAt)) ||
    new Date(cursor.createdAt).toISOString() !== cursor.createdAt
  )) throw new Error("Invalid post cursor");
  if (options.profileId !== undefined && !/^[0-9a-f-]{36}$/i.test(options.profileId)) throw new Error("Invalid public profile ID");
  if (options.companyId !== undefined && !/^[0-9a-f-]{36}$/i.test(options.companyId)) throw new Error("Invalid company ID");
  if (options.roomSlug !== undefined) validateRoomSlug(options.roomSlug);
  if (options.ids && (options.ids.length > 51 || options.ids.some(id => !/^[0-9a-f-]{36}$/i.test(id)))) throw new Error("Invalid post batch");
  const db = await getContentDatabase(target);
  const posts = await db.$transaction(tx=>tx.post.findMany({
    select: postSelect,
    take: limit,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    where: { ...(options.ids ? {id:{in:options.ids}} : {}), ...(options.companyId ? {companyId:options.companyId} : {}), ...(options.profileId ? { profileId: options.profileId } : {}), isReply: false, hiddenAt: null, deletedAt: null, purgedAt: null, room: { isOpen: true, ...(options.roomSlug !== undefined ? { slug: options.roomSlug } : {}) }, ...(cursor ? { OR: [
      { createdAt: { lt: new Date(cursor.createdAt) } },
      { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } },
    ] } : {}) },
  }),{isolationLevel:"RepeatableRead",maxWait:2000,timeout:5000});
  const result = posts.map((post) => ({
    ...interviewProjection(post.interview),
    company: post.company??null,
    likeCount: 0, replyCount: 0,
    id: post.id,
    title: post.title,
    body: post.body,
    createdAt: post.createdAt.toISOString(),
    updatedAt: post.updatedAt.toISOString(),
    author: { id: post.profile.id, username: post.profile.username },
    room: { id: post.room.id, slug: post.room.slug, name: post.room.name, description: post.room.description },
  }));
  return addImages(await addTotals(result, target), target);
}

export async function getPublicRoom(slug: string, target: DatabaseTarget): Promise<PublicRoom | null> {
  const db = await getContentDatabase(target);
  const row=await db.room.findFirst({where:{slug,isOpen:true},select:{...roomSelect,rules:true}});
  if(!row)return null;const {rules,...room}=row;return {...room,...(rules?{rules}:{})};
}

export async function getPublicPost(id: string, target: DatabaseTarget): Promise<PublicPost | null> {
  const db = await getContentDatabase(target);
  // Prisma batches related rows; use one snapshot across narrative and metadata reads.
  const post = await db.$transaction(tx=>tx.post.findFirst({ where: { id, isReply: false, hiddenAt: null, deletedAt: null, purgedAt: null, room: { isOpen: true } }, select: postSelect }),{isolationLevel:"RepeatableRead",maxWait:2000,timeout:5000});
  const result: PublicPost[] = post ? [{
    ...interviewProjection(post.interview),
    company: post.company??null,
    likeCount: 0, replyCount: 0,
    id: post.id, title: post.title, body: post.body,
    createdAt: post.createdAt.toISOString(), updatedAt: post.updatedAt.toISOString(),
    author: { id: post.profile.id, username: post.profile.username },
    room: { id: post.room.id, slug: post.room.slug, name: post.room.name, description: post.room.description },
  }] : [];
  return (await addImages(await addTotals(result, target), target))[0] ?? null;
}

export async function getPublicFeed(query: FeedQuery & {format?:string|null;scope?:string}, target: DatabaseTarget, roomSlug?: string) {
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > FEED_PAGE_MAX) throw new Error("Invalid feed limit");
  let posts:PublicPost[];
  if(query.format){
   const db=await getContentDatabase(target);
   const rows=await db.$transaction(async tx=>{await tx.$executeRaw`SET LOCAL statement_timeout='1500ms'`;return tx.$queryRaw<{id:string;created_at:Date}[]>`SELECT id,created_at FROM community.structured_page(NULL,${query.format}::text,NULL,${roomSlug??null}::text,${query.cursor?.createdAt??null}::timestamptz,${query.cursor?.id??null}::uuid,${query.limit+1}::integer)`;},{maxWait:2000,timeout:3000});
   const more=rows.length>query.limit;if(more)rows.pop();const last=rows.at(-1);
   posts=rows.length?await listPublicPosts({ids:rows.map(row=>row.id),limit:51},target):[];
   return {posts,nextCursor:more&&last?encodeFeedCursor({id:last.id,createdAt:last.created_at.toISOString()},query.scope??`${roomSlug??'all'}:${query.format}`):null};
  }
  posts = await listPublicPosts({ ...query, limit: query.limit + 1, roomSlug }, target);
  const hasMore = posts.length > query.limit;
  if (hasMore) posts.pop();
  const last = posts.at(-1);
  return { posts, nextCursor: hasMore && last ? encodeFeedCursor(last, roomSlug ?? "all") : null };
}

export async function addTotals<T extends { id: string; likeCount: number; replyCount: number }>(items: T[], target: DatabaseTarget): Promise<T[]> {
  if (!items.length) return items;
  const db = await getContentDatabase(target);
  const rows = await db.$queryRaw<{ id: string; like_count: bigint; reply_count: bigint }[]>`SELECT * FROM community.item_totals(${items.map((item) => item.id)}::uuid[])`;
  const totals = new Map(rows.map((row) => [row.id, { likeCount: Number(row.like_count), replyCount: Number(row.reply_count) }]));
  return items.map((item) => ({ ...item, ...totals.get(item.id) }));
}


export async function addImages<T extends {id:string}>(posts:T[],target:DatabaseTarget){
 if(!posts.length)return posts;
 const db=await getContentDatabase(target);
 type Row={post_id:string;position:number;attachment:import('../../lib/video-policy').PublicAttachment};
 const rows:Row[]=[];
 for(let offset=0;offset<posts.length;offset+=51)rows.push(...await db.$queryRaw<Row[]>`SELECT * FROM community.post_attachments(${posts.slice(offset,offset+51).map(p=>p.id)}::uuid[])`);
 const media=new Map<string,import('../../lib/video-policy').PublicAttachment[]>();
 for(const row of rows){const list=media.get(row.post_id)??[];list.push(row.attachment);media.set(row.post_id,list);}
 const structured=await db.$queryRaw<{id:string;title:string;body:string;created_at:Date;updated_at:Date;structured:import('../../lib/structured-post-policy').StructuredContent|null}[]>`
 SELECT p.id,p.title,p.body,p.created_at,p.updated_at,
 CASE WHEN s.post_id IS NULL THEN NULL ELSE jsonb_build_object('kind',s.kind,(CASE WHEN s.kind='field-note' THEN 'fieldNote' ELSE 'crossroads' END),s.metadata,'editedAt',s.edited_at,'followUpCreatedAt',s.follow_up_created_at,'followUpEditedAt',s.follow_up_edited_at,'field',CASE WHEN f.status='active' THEN jsonb_build_object('id',f.id,'slug',f.slug,'name',f.name) ELSE NULL END) END AS structured
 FROM community.posts p LEFT JOIN community.structured_posts s ON s.post_id=p.id LEFT JOIN community.fields f ON f.id=s.field_id
 WHERE p.id=ANY(${posts.map(p=>p.id)}::uuid[]) AND community.public_item_visible(p.id)`;
 const metadata=new Map(structured.map(row=>[row.id,row]));
 return posts.filter(original=>metadata.has(original.id)).map(original=>{const row=metadata.get(original.id)!;const item=row.structured;const post={...original,...(item?{title:row.title,body:row.body,createdAt:row.created_at.toISOString(),updatedAt:row.updated_at.toISOString(),structured:item,...(item.editedAt?{editedAt:item.editedAt}:{})}:{})};const attachments=media.get(post.id);if(!attachments)return post;const images=attachments.filter(m=>m.kind==='image').map(({id,width,height,alt})=>({id,width,height,alt}));return {...post,...(images.length?{images}:{}),...(attachments.some(m=>m.kind==='video')?{attachments}:{})};});
}
