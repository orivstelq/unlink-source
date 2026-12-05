import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { getContentDatabase } from "./clients";
import { listPublicPosts } from "./content";
import { discoveryQuery, type SearchType } from "@/lib/discovery-policy";
import { publicUsername } from "@/lib/profile-policy";
import { encodeFeedCursor, parseFeedQuery } from "@/lib/feed-policy";
import type { PublicProfileDetails, DiscoveryResult } from "@/types/discovery";
import type { DatabaseTarget } from "../../../scripts/database-env";
import { activeField } from "./fields";
import { CommunityError } from "../community/errors";
export async function publicProfile(username:string,target:DatabaseTarget) {
 const normalized=publicUsername(username);const db=await getContentDatabase(target);
 const [row]=await db.$queryRaw<{id:string;username:string;display_name:string|null;bio:string|null;created_at:Date;post_count:bigint}[]>`
 SELECT pr.id,pr.username,pr.display_name,pr.bio,pr.created_at,(SELECT count(*) FROM community.posts p WHERE p.profile_id=pr.id AND NOT p.is_reply AND p.hidden_at IS NULL AND p.deleted_at IS NULL AND p.purged_at IS NULL AND EXISTS(SELECT 1 FROM community.rooms r WHERE r.id=p.room_id AND r.is_open)) AS post_count
 FROM community.profiles pr WHERE pr.username_normalized=${normalized} LIMIT 1`;
 const profile:PublicProfileDetails|null=row?{id:row.id,username:row.username,displayName:row.display_name,bio:row.bio,joinedAt:row.created_at.toISOString(),postCount:Number(row.post_count)}:null;
 return profile;
}
export async function profilePage(username:string,query:URLSearchParams,target:DatabaseTarget) {
 const normalized=publicUsername(username);const scope=`profile:${normalized}`;const options=parseFeedQuery(query,scope);
 const profile=await publicProfile(normalized,target);if(!profile)return null;
 const posts=await listPublicPosts({...options,profileId:profile.id,limit:options.limit+1},target);const more=posts.length>options.limit;if(more)posts.pop();const last=posts.at(-1);
 return {profile,posts,nextCursor:more&&last?encodeFeedCursor(last,scope):null};
}
const sources:Record<SearchType,{from:string;document:string;select:string;filter:string}>={
 fields:{from:"community.fields p",document:"to_tsvector('simple'::regconfig,p.name||' '||p.description)",select:"p.name AS title,p.description AS summary,p.slug",filter:"p.status='active'"},
 companies:{from:"community.companies p",document:"community.company_document(p.name,p.industry,p.description,p.aliases)",select:"p.name AS title,COALESCE(p.description,p.industry,'') AS summary,p.slug",filter:"p.status<>'withdrawn'"},
 posts:{from:"community.posts p JOIN community.rooms r ON r.id=p.room_id",document:"to_tsvector('simple'::regconfig,p.title||' '||p.body)",select:"p.title,left(p.body,240) AS summary,p.id::text AS slug",filter:"NOT p.is_reply AND p.hidden_at IS NULL AND p.deleted_at IS NULL AND p.purged_at IS NULL AND r.is_open"},
 profiles:{from:"community.profiles p",document:"to_tsvector('simple'::regconfig,p.username||' '||COALESCE(p.display_name,'')||' '||COALESCE(p.bio,''))",select:"p.username AS title,left(COALESCE(p.display_name,'')||' '||COALESCE(p.bio,''),240) AS summary,p.username_normalized AS slug",filter:"true"},
 rooms:{from:"community.rooms p",document:"to_tsvector('simple'::regconfig,p.name||' '||p.description)",select:"p.name AS title,p.description AS summary,p.slug",filter:"p.is_open"},
};
export function discoveryInnerStatement(options:ReturnType<typeof discoveryQuery>) {
 const source=sources[options.type];
 // Only fixed SQL fragments enter raw(); every external value remains a bound parameter.
 return Prisma.sql`SELECT p.id,p.created_at,${Prisma.raw(source.select)} FROM ${Prisma.raw(source.from)} WHERE ${Prisma.raw(source.filter)} AND ${Prisma.raw(options.type==="posts"?"community.public_item_visible(p.id)":"true")} AND ${Prisma.raw(source.document)} @@ to_tsquery('simple'::regconfig,${options.tsquery}::text)
 AND ${options.type==="rooms"&&options.field?Prisma.sql`EXISTS(SELECT 1 FROM community.fields f WHERE f.slug=${options.field} AND f.status='active' AND (p.is_shared OR EXISTS(SELECT 1 FROM community.room_fields rf WHERE rf.room_id=p.id AND rf.field_id=f.id)))`:Prisma.sql`true`}
 AND (${options.cursor?.createdAt??null}::timestamptz IS NULL OR (p.created_at,p.id)<(${options.cursor?.createdAt??null}::timestamptz,${options.cursor?.id??null}::uuid)) ORDER BY p.created_at DESC,p.id DESC LIMIT ${options.limit+1}`;
}
export function discoveryStatement(options:ReturnType<typeof discoveryQuery>){
 if(options.type==='posts'&&options.format)return Prisma.sql`SELECT * FROM community.structured_page(${options.tsquery}::text,${options.format}::text,${options.field}::text,NULL,${options.cursor?.createdAt??null}::timestamptz,${options.cursor?.id??null}::uuid,${options.limit+1}::integer)`;
 if(options.type==="posts"&&options.field)return Prisma.sql`SELECT * FROM community.search_posts_in_field(${options.tsquery}::text,${options.field}::text,${options.cursor?.createdAt??null}::timestamptz,${options.cursor?.id??null}::uuid,${options.limit+1}::integer)`;
 return options.type==="companies"?Prisma.sql`SELECT id,created_at,name AS title,COALESCE(description,industry,'') AS summary,slug FROM community.company_page(${options.tsquery}::text,${options.cursor?.createdAt??null}::timestamptz,${options.cursor?.id??null}::uuid,${options.limit+1}::integer)`:options.type==="posts"?Prisma.sql`SELECT * FROM community.search_posts(${options.tsquery}::text,${options.cursor?.createdAt??null}::timestamptz,${options.cursor?.id??null}::uuid,${options.limit+1}::integer)`:discoveryInnerStatement(options);
}
export async function discover(query:URLSearchParams,target:DatabaseTarget) {
 const options=discoveryQuery(query);
 if(options.field&&!await activeField(options.field,target))throw new CommunityError(404,"Field unavailable.");
 if(!options.q)return {results:[] as DiscoveryResult[],nextCursor:null};
 const db=await getContentDatabase(target);
 const rows=await db.$transaction(async tx=>{await tx.$executeRaw`SET LOCAL statement_timeout='1500ms'`;return tx.$queryRaw<{id:string;created_at:Date;title:string;summary:string;slug:string}[]>(discoveryStatement(options));},{maxWait:2000,timeout:3000});const more=rows.length>options.limit;if(more)rows.pop();
 const results:DiscoveryResult[]=rows.map(row=>({id:row.id,type:options.type,title:row.title,summary:row.summary,url:options.type==="fields"?`/rooms?field=${encodeURIComponent(row.slug)}`:`/${options.type==="posts"?"posts":options.type==="profiles"?"u":options.type==="companies"?"companies":"rooms"}/${encodeURIComponent(row.slug)}`,createdAt:row.created_at.toISOString()}));const last=results.at(-1);
 return {results,nextCursor:more&&last?encodeFeedCursor(last,options.scope):null};
}
