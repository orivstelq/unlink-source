import {json,readMutation} from '@/server/auth/http';
import {communityFailure} from '@/server/community/errors';
import {readImage,discardImage} from '@/server/media/uploads';
export const runtime='nodejs';
export async function GET(request:Request,{params}:{params:Promise<{id:string}>}){try{if(new URL(request.url).search)throw new Response(null,{status:400});return await readImage((await params).id);}catch(error){return communityFailure(error);}}
export async function DELETE(request:Request,{params}:{params:Promise<{id:string}>}){try{const input=await readMutation(request);if(Object.keys(input).length)throw new Response(null,{status:400});return json(await discardImage(request.headers,(await params).id));}catch(error){return communityFailure(error);}}
