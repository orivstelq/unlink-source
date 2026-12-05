import {json} from '@/server/auth/http';
import {communityFailure} from '@/server/community/errors';
import {uploadImage} from '@/server/media/uploads';
export const runtime='nodejs';
export async function POST(request:Request){try{const image=await uploadImage(request);return json(image,image.replayed?200:201);}catch(error){return communityFailure(error);}}
