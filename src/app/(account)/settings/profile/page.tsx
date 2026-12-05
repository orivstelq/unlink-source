import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ownProfile } from "@/server/community/profiles";
import { AccountAccessError } from "@/server/auth/identity";
import { CommunityError } from "@/server/community/errors";
import { ProfileForm } from "./profile-form";
export default async function ProfileSettings(){let profile;try{profile=await ownProfile(await headers());}catch(error){if((error instanceof AccountAccessError||error instanceof CommunityError)&&error.status===401)redirect("/sign-in");if(error instanceof CommunityError&&error.status===403)redirect("/onboarding");throw error;}
 return <><h1 id="profile-settings-heading" tabIndex={-1}>Profile settings</h1><p>@{profile.username} · Usernames cannot be changed here.</p><p><Link href={`/u/${profile.username.toLowerCase()}`}>View public profile</Link></p><ProfileForm key={`${profile.id}:${profile.version}`} profile={profile}/></>;
}
