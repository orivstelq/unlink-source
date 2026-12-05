import Link from "next/link";
import { headers } from "next/headers";
import { currentPublicProfile, AccountAccessError } from "@/server/auth/identity";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { listPublicRooms } from "@/server/db/content";
import { companyDirectory } from "@/server/db/companies";
import { InterviewComposer } from "../composer";
import type { Viewer } from "../../community-controls";
import styles from "../../discovery.module.css";
export const metadata={title:'Share an interview experience · Unlink'};
export default async function NewInterview(){
 let publicOwner:string|undefined;let viewer:Viewer='unavailable';try{const profile=await currentPublicProfile(await headers());publicOwner=profile?.id;viewer=profile?'member':'onboarding';}catch(error){if(error instanceof AccountAccessError&&error.status===401)viewer='guest';}
 const target=runtimeDatabaseTarget();const [rooms,directory]=viewer==='member'?await Promise.all([listPublicRooms(target),companyDirectory(new URLSearchParams({limit:'50'}),target)]):[[],{companies:[]}];
 return <div className={styles.page}><Link className={styles.breadcrumb} href="/interviews">Interview experiences</Link><h1 className={styles.title}>Share an interview experience</h1><p className={styles.intro}>Help someone prepare with your own experience. No company listing or employment verification is required.</p><InterviewComposer key={publicOwner??viewer} publicOwner={publicOwner} viewer={viewer} rooms={rooms} initialCompanies={directory.companies.filter(c=>c.status==='active')}/></div>;
}
