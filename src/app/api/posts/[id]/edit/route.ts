import { ownStructured } from '@/server/community/structured-posts';
import { json } from '@/server/auth/http';
import { communityFailure } from '@/server/community/errors';
import { PostInputError } from '@/lib/post-policy';
export async function GET(request:Request,context:{params:Promise<{id:string}>}){
 try{if(new URL(request.url).search)throw new PostInputError('Editing does not accept query parameters.');return json(await ownStructured(request.headers,(await context.params).id));}catch(error){return communityFailure(error);}
}
