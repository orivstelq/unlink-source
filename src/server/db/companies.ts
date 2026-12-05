import 'server-only';
import { getContentDatabase } from './clients';
import { listPublicPosts } from './content';
import { companySlug } from '@/lib/company-policy';
import { discoveryQuery } from '@/lib/discovery-policy';
import { encodeFeedCursor,parseFeedQuery,validateRoomSlug } from '@/lib/feed-policy';
import { PostInputError } from '@/lib/post-policy';
import type { DatabaseTarget } from '../../../scripts/database-env';
import type { PublicCompany } from '@/types/company';
export const companySelect={id:true,slug:true,name:true,website:true,industry:true,description:true,aliases:true,sourceType:true,sourceUrl:true,reviewedAt:true,status:true,mergedIntoId:true,mergedInto:{select:{slug:true,name:true}},createdAt:true,reviewExpiresAt:true,reviewState:true} as const;
export async function publicCompany(slug:string,target:DatabaseTarget):Promise<PublicCompany|null>{
 const db=await getContentDatabase(target);const row=await db.company.findFirst({where:{slug:companySlug(slug),status:{not:'withdrawn'},reviewState:'approved',reviewExpiresAt:{gt:new Date()}},select:companySelect});const sources=row?(await db.$queryRaw<{sources:PublicCompany['sources']}[]>`SELECT community.company_public_sources(${row.id}::uuid) AS sources`)[0].sources:[];return row?{...row,sources,reviewExpiresAt:row.reviewExpiresAt!.toISOString(),reviewDue:Date.now()-row.reviewedAt.getTime()>180*86400000,reviewedAt:row.reviewedAt.toISOString(),createdAt:row.createdAt.toISOString()}:null;
}
export async function companyDirectory(query:URLSearchParams,target:DatabaseTarget){
 if(query.has('type'))throw new PostInputError('The directory searches companies only.');const q=new URLSearchParams(query);q.delete('cursor');q.set('type','companies');const search=discoveryQuery(q);const scope=search.q?search.scope:'company-directory';const paging=new URLSearchParams(query);paging.delete('q');const options={...search,scope,...parseFeedQuery(paging,scope)};const db=await getContentDatabase(target);
 const rows=await db.$transaction(async tx=>{await tx.$executeRaw`SET LOCAL statement_timeout='1500ms'`;return tx.$queryRaw<{id:string;slug:string;name:string;industry:string|null;description:string|null;website:string|null;status:string;reviewed_at:Date;created_at:Date}[]>`SELECT id,slug,name,industry,description,website,status,reviewed_at,created_at FROM community.company_page(${options.q?options.tsquery:null}::text,${options.cursor?.createdAt??null}::timestamptz,${options.cursor?.id??null}::uuid,${options.limit+1}::integer)`;},{maxWait:2000,timeout:3000});
 const more=rows.length>options.limit;if(more)rows.pop();const companies=rows.map(r=>({id:r.id,slug:r.slug,name:r.name,industry:r.industry,description:r.description,website:r.website,status:r.status,reviewedAt:r.reviewed_at.toISOString(),createdAt:r.created_at.toISOString()}));const last=companies.at(-1);return {companies,nextCursor:more&&last?encodeFeedCursor(last,options.scope):null};
}
export async function companyFeed(slug:string,query:URLSearchParams,target:DatabaseTarget){
 const company=await publicCompany(slug,target);if(!company)return null;
 if(query.getAll('room').length>1)throw new PostInputError('Choose one Room.');const room=query.has('room')?validateRoomSlug(query.get('room')!):undefined;const pageQuery=new URLSearchParams(query);pageQuery.delete('room');const scope=`company:${company.id}:${room??'all'}`;const options=parseFeedQuery(pageQuery,scope);
 const posts=await listPublicPosts({...options,companyId:company.id,roomSlug:room,limit:options.limit+1},target);const more=posts.length>options.limit;if(more)posts.pop();const last=posts.at(-1);return {company,posts,nextCursor:more&&last?encodeFeedCursor(last,scope):null};
}
