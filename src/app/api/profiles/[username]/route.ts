import { profilePage } from "@/server/db/discovery";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { withViewer } from "@/server/community/social";
import { json } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
export async function GET(request:Request,context:{params:Promise<{username:string}>}){
 try{const page=await profilePage((await context.params).username,new URL(request.url).searchParams,runtimeDatabaseTarget());return page?json({...page,posts:await withViewer(request.headers,page.posts)}):json({message:"Public profile unavailable."},404);}catch(error){return communityFailure(error);}
}
