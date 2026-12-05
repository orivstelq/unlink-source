import {json,readMutation} from "@/server/auth/http";
import {insiderFailure,insiderReadResponse,privateInsiderResponse} from "@/server/community/insider-http";
import {readInsider,mutateInsider} from "@/server/community/insider";
export const dynamic="force-dynamic";
export async function GET(request:Request,context:{params:Promise<{id:string}>}){try{return insiderReadResponse(await readInsider(request.headers,'thread',new URL(request.url).searchParams,(await context.params).id));}catch(error){return insiderFailure(error);}}
export async function DELETE(request:Request,context:{params:Promise<{id:string}>}){try{return privateInsiderResponse(json(await mutateInsider(request.headers,'delete',await readMutation(request),(await context.params).id)));}catch(error){return insiderFailure(error);}}
