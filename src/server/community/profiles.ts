import "server-only";
import { authSettings } from "@/lib/auth-policy";
import { profileInput } from "@/lib/profile-policy";
import { currentIdentity } from "@/server/auth/identity";
import { getSafetyDatabase, getWriterDatabase } from "@/server/db/clients";
import type { OwnProfile } from "@/types/discovery";
import { socialFailure } from "./social";
import { CommunityError } from "./errors";
export async function ownProfile(headers:Headers) {
 const identity=await currentIdentity(headers);
 try {const db=await getSafetyDatabase(authSettings(process.env).target);const[row]=await db.$queryRaw<{profile:OwnProfile}[]>`SELECT community.own_profile(${identity.sessionId}::uuid) AS profile`;return row.profile;}catch(error){return socialFailure(error);}
}
export async function updateProfile(headers:Headers,body:Record<string,unknown>) {
 const input=profileInput(body);const identity=await currentIdentity(headers);
 try {const db=await getWriterDatabase(authSettings(process.env).target);const[row]=await db.$queryRaw<{profile:OwnProfile}[]>`SELECT community.update_public_profile(${identity.sessionId}::uuid,${input.displayName}::text,${input.bio}::text,${input.version}::integer) AS profile`;return row.profile;}
 catch(error){const pg=error as {meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};if((pg.meta?.driverAdapterError?.cause?.originalCode??pg.meta?.code)==="UL409")throw new CommunityError(409,"Your profile changed. Reload the saved profile before editing again.");return socialFailure(error);}
}
