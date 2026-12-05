import {assertExpectedPublicProfile} from "@/server/auth/identity";
import { interviewPage } from "@/server/db/interviews";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { withViewer } from "@/server/community/social";
import { publishInterview } from "@/server/community/interviews";
import { communityFailure } from "@/server/community/errors";
import { json, readMutation } from "@/server/auth/http";
export async function GET(request: Request) {
 try { const page=await interviewPage(new URL(request.url).searchParams,runtimeDatabaseTarget());return json({...page,posts:await withViewer(request.headers,page.posts)}); }
 catch(error){return communityFailure(error);}
}
export async function POST(request: Request) {
 try {const body=await readMutation(request,65536);await assertExpectedPublicProfile(request.headers);const result=await publishInterview(request.headers,body);return json(result,result.replayed?200:201);}
 catch(error){return communityFailure(error);}
}
