import {communityFailure} from '@/server/community/errors';
import {readVideo} from '@/server/media/videos';
export const runtime='nodejs';
export async function GET(request:Request,{params}:{params:Promise<{id:string}>}){try{return await readVideo(request,(await params).id,'video','public');}catch(error){return communityFailure(error);}}
export const HEAD=GET;
import {readMutation,json} from '@/server/auth/http';
import {discardImage} from '@/server/media/uploads';
export async function DELETE(request:Request,{params}:{params:Promise<{id:string}>}){try{const body=await readMutation(request);if(Object.keys(body).length)throw new Response(null,{status:400});return json(await discardImage(request.headers,(await params).id));}catch(error){return communityFailure(error);}}
