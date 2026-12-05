import {json,readMutation} from "@/server/auth/http";
import {insiderFailure,insiderReadResponse,privateInsiderResponse} from "@/server/community/insider-http";
import {reviewInsider,moderateInsider} from "@/server/community/insider";
export const dynamic="force-dynamic";
export async function GET(request:Request,context:{params:Promise<{id:string}>}){try{return insiderReadResponse(await reviewInsider(request.headers,new URL(request.url).searchParams,(await context.params).id));}catch(error){return insiderFailure(error);}}
export async function POST(request:Request,context:{params:Promise<{id:string}>}){try{return privateInsiderResponse(json(await moderateInsider(request.headers,(await context.params).id,await readMutation(request))));}catch(error){return insiderFailure(error);}}
