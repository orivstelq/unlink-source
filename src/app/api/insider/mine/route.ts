import {insiderFailure,insiderReadResponse} from "@/server/community/insider-http";
import {readInsider} from "@/server/community/insider";
export const dynamic="force-dynamic";
export async function GET(request:Request){try{return insiderReadResponse(await readInsider(request.headers,'mine',new URL(request.url).searchParams));}catch(error){return insiderFailure(error);}}
