import {assertExpectedPublicProfile} from "@/server/auth/identity";
import { ownInterview,editInterview } from "@/server/community/interview-editing";
import { communityFailure } from "@/server/community/errors";
import { json,readMutation } from "@/server/auth/http";
import { PostInputError } from "@/lib/post-policy";
export async function GET(request:Request,context:{params:Promise<{id:string}>}){
 try{if(new URL(request.url).search)throw new PostInputError('Editing context does not accept query fields.');return json(await ownInterview(request.headers,(await context.params).id));}catch(error){return communityFailure(error);}
}
export async function PATCH(request:Request,context:{params:Promise<{id:string}>}){
 try{if(new URL(request.url).search)throw new PostInputError('Editing does not accept query fields.');const body=await readMutation(request,65536);await assertExpectedPublicProfile(request.headers);return json(await editInterview(request.headers,(await context.params).id,body));}catch(error){return communityFailure(error);}
}
