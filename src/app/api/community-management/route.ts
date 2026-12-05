import {readRoomProposals,commandRoomProposal,activationResponse,activationFailure} from "@/server/community/activation";
import {readMutation} from "@/server/auth/http";
import {PostInputError} from "@/lib/post-policy";
export async function GET(request:Request){try{return activationResponse(await readRoomProposals(request.headers,new URL(request.url).searchParams));}catch(error){return activationFailure(error);}}
export async function POST(request:Request){try{if(new URL(request.url).search)throw new PostInputError("Mutations do not accept query selectors.");return activationResponse(await commandRoomProposal(request.headers,await readMutation(request,16384)));}catch(error){return activationFailure(error);}}
