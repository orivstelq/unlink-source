import {json,readMutation} from "@/server/auth/http";
import {insiderFailure,insiderReadResponse,privateInsiderResponse} from "@/server/community/insider-http";
import {readInsider,mutateInsider} from "@/server/community/insider";
export const dynamic="force-dynamic";
export async function GET(request:Request){try{return insiderReadResponse(await readInsider(request.headers,'feed',new URL(request.url).searchParams));}catch(error){return insiderFailure(error);}}
export async function POST(request:Request){try{return privateInsiderResponse(json(await mutateInsider(request.headers,'create',await readMutation(request)),201));}catch(error){return insiderFailure(error);}}
