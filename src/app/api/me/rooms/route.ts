import {followingRooms,fieldsResponse,fieldsFailure} from "@/server/community/private-fields";
export async function GET(request:Request){try{return fieldsResponse(await followingRooms(request.headers,new URL(request.url).searchParams));}catch(error){return fieldsFailure(error);}}
