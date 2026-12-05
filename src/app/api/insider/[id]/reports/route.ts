import {json,readMutation} from "@/server/auth/http";
import {insiderFailure,privateInsiderResponse} from "@/server/community/insider-http";
import {mutateInsider} from "@/server/community/insider";
export const dynamic="force-dynamic";
export async function POST(request:Request,context:{params:Promise<{id:string}>}){try{return privateInsiderResponse(json(await mutateInsider(request.headers,'report',await readMutation(request),(await context.params).id)));}catch(error){return insiderFailure(error);}}
