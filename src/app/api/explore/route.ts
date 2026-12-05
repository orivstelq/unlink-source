import { discover } from "@/server/db/discovery";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { json } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
export async function GET(request:Request){try{return json(await discover(new URL(request.url).searchParams,runtimeDatabaseTarget()));}catch(error){return communityFailure(error);}}
