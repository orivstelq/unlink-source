import {json} from '@/server/auth/http';
import {communityFailure} from '@/server/community/errors';
import {uploadVideo} from '@/server/media/videos';
export const runtime='nodejs';
export async function POST(request:Request){try{const value=await uploadVideo(request);return json(value,value.replayed?200:202);}catch(error){return communityFailure(error);}}
