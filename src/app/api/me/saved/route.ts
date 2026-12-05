import { json } from "@/server/auth/http";
import { communityFailure } from "@/server/community/errors";
import { savedPage } from "@/server/community/social";
export async function GET(request: Request) { try { return json(await savedPage(request.headers, new URL(request.url).searchParams)); } catch(error) { return communityFailure(error); } }
