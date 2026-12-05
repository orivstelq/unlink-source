import {json} from '@/server/auth/http';
import {communityFailure} from '@/server/community/errors';
import {videoStatus} from '@/server/media/videos';
export const runtime='nodejs';
export async function GET(request:Request,{params}:{params:Promise<{id:string}>}){try{if(new URL(request.url).search)throw new Response(null,{status:400});return json(await videoStatus(request.headers,(await params).id));}catch(error){return communityFailure(error);}}
