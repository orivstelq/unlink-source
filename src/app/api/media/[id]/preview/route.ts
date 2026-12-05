import {communityFailure} from '@/server/community/errors';
import {readImage} from '@/server/media/uploads';
export const runtime='nodejs';
export async function GET(request:Request,{params}:{params:Promise<{id:string}>}){try{if(new URL(request.url).search)throw new Response(null,{status:400});return await readImage((await params).id,request.headers,true);}catch(error){return communityFailure(error);}}
