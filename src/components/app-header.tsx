import "server-only";
import {InterviewDraftBoundary} from "./interview-draft-boundary";
import { headers } from "next/headers";
import { currentPublicProfile,AccountAccessError } from "@/server/auth/identity";
import { listPublicRooms } from "@/server/db/content";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { AppNavigation,type NavigationState } from "./app-navigation";
export async function AppHeader({children,contentClassName,contextual=false}:{children?:React.ReactNode;contentClassName?:string;contextual?:boolean}){let state:NavigationState={kind:"unavailable"};try{const profile=await currentPublicProfile(await headers());state=profile?{kind:"member",username:profile.username}:{kind:"onboarding"};}catch(error){if(error instanceof AccountAccessError&&error.status===401)state={kind:"guest"};}
 const rooms=children?await listPublicRooms(runtimeDatabaseTarget()).catch(()=>[]):[];
 return <><AppNavigation initial={state} rooms={rooms} contentClassName={contentClassName} contextual={contextual}>{children}</AppNavigation><InterviewDraftBoundary/></>;
}
