import {insiderFailure,insiderReadResponse} from "@/server/community/insider-http";
import {reviewInsider} from "@/server/community/insider";
export const dynamic="force-dynamic";
export async function GET(request:Request){try{return insiderReadResponse(await reviewInsider(request.headers,new URL(request.url).searchParams));}catch(error){return insiderFailure(error);}}
