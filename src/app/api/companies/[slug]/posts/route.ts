import { companyFeed } from '@/server/db/companies';
import { runtimeDatabaseTarget } from '@/server/db/clients';
import { withViewer } from '@/server/community/social';
import { json } from '@/server/auth/http';
import { communityFailure } from '@/server/community/errors';
export async function GET(request:Request,{params}:{params:Promise<{slug:string}>}){try{const page=await companyFeed((await params).slug,new URL(request.url).searchParams,runtimeDatabaseTarget());return page?json({...page,posts:await withViewer(request.headers,page.posts)}):json({message:'Company unavailable.'},404);}catch(error){return communityFailure(error);}}
