import {ownFields,setFields,fieldsResponse,fieldsFailure} from "@/server/community/private-fields";
import {readMutation} from "@/server/auth/http";
import {PostInputError} from "@/lib/post-policy";
function noQuery(request:Request){if(new URL(request.url).search)throw new PostInputError("Interests do not accept identity selectors.");}
export async function GET(request:Request){try{noQuery(request);return fieldsResponse(await ownFields(request.headers));}catch(error){return fieldsFailure(error);}}
export async function PUT(request:Request){try{noQuery(request);return fieldsResponse(await setFields(request.headers,await readMutation(request,4096)));}catch(error){return fieldsFailure(error);}}
