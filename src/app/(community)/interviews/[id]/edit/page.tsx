import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { ownInterview } from "@/server/community/interview-editing";
import { CommunityError } from "@/server/community/errors";
import { currentPublicProfile,AccountAccessError } from "@/server/auth/identity";
import { companyDirectory,publicCompany } from "@/server/db/companies";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { UUID_PATTERN } from "@/lib/post-policy";
import { InterviewComposer } from "../../composer";
import styles from "../../../discovery.module.css";
export const metadata={title:'Edit your interview experience · Unlink',robots:{index:false,follow:false}};
export default async function EditPage({params}:{params:Promise<{id:string}>}){
 const {id}=await params;if(!UUID_PATTERN.test(id))notFound();
 let edit;try{edit=await ownInterview(await headers(),id);}catch(error){
  if(error instanceof CommunityError&&error.status===404)notFound();
  if(error instanceof AccountAccessError&&error.status===401)return <><h1>Sign in before editing.</h1><Link href="/sign-in">Sign in</Link></>;
  if((error instanceof CommunityError||error instanceof AccountAccessError)&&error.status===403)return <><h1>This experience cannot be edited.</h1><p>Hidden, removed or restricted content must follow the existing moderation rules.</p><Link href={`/posts/${id}`}>Back to the experience</Link></>;throw error;
 }
 const publicOwner=(await currentPublicProfile(await headers()))?.id;
 const target=runtimeDatabaseTarget(),[directory,selected]=await Promise.all([companyDirectory(new URLSearchParams({limit:'50'}),target),edit.input.companySlug?publicCompany(edit.input.companySlug,target):null]);
 const companies=directory.companies.filter(c=>c.status==='active');
 if(edit.input.companySlug&&(!selected||selected.status!=='active'))edit={...edit,companyUnavailable:true,input:{...edit.input,companySlug:null}};
 if(selected?.status==='active'&&!companies.some(c=>c.slug===selected.slug))companies.unshift(selected);
 return <div className={styles.page}><Link className={styles.breadcrumb} href={`/posts/${id}`}>Back to your experience</Link><h1 className={styles.title}>Edit your interview experience</h1><p className={styles.intro}>Your public pseudonym, Room, original publication time and discussion stay the same.</p><InterviewComposer key={`${publicOwner}:${edit.id}`} publicOwner={publicOwner} viewer="member" rooms={[edit.room]} initialCompanies={companies} edit={edit}/></div>;
}
