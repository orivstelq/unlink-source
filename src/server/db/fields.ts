import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { directoryCursor,directoryQuery,fieldSlug } from "@/lib/field-policy";
import { CommunityError } from "@/server/community/errors";
import type { DirectoryRoom,PublicField } from "@/types/fields";
import type { DatabaseTarget } from "../../../scripts/database-env";
import { getContentDatabase } from "./clients";
export async function activeField(slug:string,target:DatabaseTarget):Promise<PublicField|null>{
 const db=await getContentDatabase(target);
 return db.field.findFirst({where:{slug:fieldSlug(slug),status:"active"},select:{id:true,slug:true,name:true,description:true,displayOrder:true}});
}
function page<T extends {id:string}>(rows:T[],options:ReturnType<typeof directoryQuery>,key:(row:T)=>string|number){
 const more=rows.length>options.limit;if(more)rows.pop();const last=rows.at(-1);
 return {items:rows,nextCursor:more&&last?directoryCursor({id:last.id,key:key(last)},options.scope):null};
}
export async function fieldDirectory(query:URLSearchParams,target:DatabaseTarget){
 const options=directoryQuery(query,"fields"),db=await getContentDatabase(target);
 const rows=await db.$transaction(async tx=>{await tx.$executeRaw`SET LOCAL statement_timeout='1500ms'`;return tx.$queryRaw<PublicField[]>(Prisma.sql`
 SELECT f.id,f.slug,f.name,f.description,f.display_order AS "displayOrder" FROM community.fields f WHERE f.status='active'
 AND (${options.tsquery}::text='' OR to_tsvector('simple'::regconfig,f.name||' '||f.description) @@ to_tsquery('simple'::regconfig,${options.tsquery}::text))
 AND (${options.cursor?.id??null}::uuid IS NULL OR (f.display_order,f.id)>(${options.cursor?.key??null}::integer,${options.cursor?.id??null}::uuid))
 ORDER BY f.display_order,f.id LIMIT ${options.limit+1}`);},{maxWait:2000,timeout:3000});
 return page(rows,options,row=>row.displayOrder);
}
export async function roomDirectory(query:URLSearchParams,target:DatabaseTarget){
 const options=directoryQuery(query,"rooms"),selected=options.field?await activeField(options.field,target):null;
 if(options.field&&!selected)throw new CommunityError(404,"Field unavailable.");
 const db=await getContentDatabase(target);
 const rows=await db.$transaction(async tx=>{await tx.$executeRaw`SET LOCAL statement_timeout='1500ms'`;return tx.$queryRaw<DirectoryRoom[]>(Prisma.sql`
 SELECT r.id,r.slug,r.name,r.description,r.is_shared AS shared FROM community.rooms r WHERE r.is_open
 AND (${options.field}::text IS NULL OR EXISTS(SELECT 1 FROM community.fields f WHERE f.slug=${options.field} AND f.status='active' AND (r.is_shared OR EXISTS(SELECT 1 FROM community.room_fields rf WHERE rf.room_id=r.id AND rf.field_id=f.id))))
 AND (${options.tsquery}::text='' OR to_tsvector('simple'::regconfig,r.name||' '||r.description) @@ to_tsquery('simple'::regconfig,${options.tsquery}::text))
 AND (${options.cursor?.id??null}::uuid IS NULL OR (r.slug,r.id)>(${options.cursor?.key??null}::text,${options.cursor?.id??null}::uuid))
 ORDER BY r.slug,r.id LIMIT ${options.limit+1}`);},{maxWait:2000,timeout:3000});
 return {...page(rows,options,row=>row.slug),field:selected};
}
