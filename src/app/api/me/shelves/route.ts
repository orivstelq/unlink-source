import {json,readMutation} from '@/server/auth/http';
import {communityFailure} from '@/server/community/errors';
import {ownShelves,mutateShelf} from '@/server/community/shelves';
import {PostInputError} from '@/lib/post-policy';
export async function GET(request:Request){try{if(new URL(request.url).search)throw new PostInputError('Shelves do not accept search parameters.');return json({shelves:await ownShelves(request.headers)});}catch(error){return communityFailure(error);}}
export async function POST(request:Request){try{return json(await mutateShelf(request.headers,await readMutation(request)));}catch(error){return communityFailure(error);}}
