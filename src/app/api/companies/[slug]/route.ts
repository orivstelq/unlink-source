import { publicCompany } from '@/server/db/companies';
import { runtimeDatabaseTarget } from '@/server/db/clients';
import { json } from '@/server/auth/http';
import { communityFailure } from '@/server/community/errors';
import { PostInputError } from '@/lib/post-policy';
export async function GET(request:Request,{params}:{params:Promise<{slug:string}>}){try{if(new URL(request.url).search)throw new PostInputError('Invalid company query.');const company=await publicCompany((await params).slug,runtimeDatabaseTarget());return company?json({company}):json({message:'Company unavailable.'},404);}catch(error){return communityFailure(error);}}
