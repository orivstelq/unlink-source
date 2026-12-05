import { ownProfile,updateProfile } from "@/server/community/profiles";
import { json,readMutation } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
import { PostInputError } from "@/lib/post-policy";
export async function GET(request:Request){try{if(new URL(request.url).search)throw new PostInputError("Profile settings do not accept identity selectors.");return json({profile:await ownProfile(request.headers)});}catch(error){return communityFailure(error);}}
export async function PUT(request:Request){try{if(new URL(request.url).search)throw new PostInputError("Profile settings do not accept identity selectors.");return json({profile:await updateProfile(request.headers,await readMutation(request))});}catch(error){return communityFailure(error);}}
