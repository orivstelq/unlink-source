import {communityFailure} from '@/server/community/errors';
import {readVideo} from '@/server/media/videos';
export const runtime='nodejs';
export async function GET(request:Request,{params}:{params:Promise<{id:string}>}){try{return await readVideo(request,(await params).id,'captions','moderation');}catch(error){return communityFailure(error);}}
export const HEAD=GET;
