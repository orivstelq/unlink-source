"use client";
import { useRef,useState } from "react";
import { useRouter } from "next/navigation";
import { profileInput } from "@/lib/profile-policy";
import type { OwnProfile } from "@/types/discovery";
import styles from "../../account.module.css";
export function ProfileForm({profile}:{profile:OwnProfile}){
 const router=useRouter();const busy=useRef(false);const notice=useRef<HTMLParagraphElement>(null);const[version,setVersion]=useState(profile.version);const[failed,setFailed]=useState(false);const[pending,setPending]=useState(false);const[message,setMessage]=useState("");
 async function submit(event:React.FormEvent<HTMLFormElement>){event.preventDefault();if(busy.current)return;const form=new FormData(event.currentTarget);let input;
  try{input=profileInput({displayName:form.get("displayName"),bio:form.get("bio"),version});}catch(error){setFailed(true);setMessage(error instanceof Error?error.message:"Check your public fields.");requestAnimationFrame(()=>notice.current?.focus());return;}
  busy.current=true;setPending(true);setMessage("");setFailed(false);
  try{const response=await fetch("/api/me/profile",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({...input,displayName:input.displayName??"",bio:input.bio??""}),signal:AbortSignal.timeout(20000)});const result=await response.json();if(!response.ok)throw new Error(result.message??"Your profile could not be saved. Retry the same fields safely.");setVersion(result.profile.version);setMessage("Public profile saved.");}
  catch(error){setFailed(true);setMessage(error instanceof Error?error.message:"Profile services are unavailable. Retry safely.");}
  finally{busy.current=false;setPending(false);requestAnimationFrame(()=>notice.current?.focus());}
 }
 return <><form method="post" onSubmit={submit} aria-busy={pending}><label>Public display name (optional)<input name="displayName" defaultValue={profile.displayName??""} maxLength={80} disabled={pending} autoComplete="off" aria-describedby="profile-public-help"/></label><label>Bio (optional)<textarea name="bio" defaultValue={profile.bio??""} maxLength={500} disabled={pending} aria-describedby="profile-public-help"/></label><p id="profile-public-help">Visible to everyone. Use a pseudonym and avoid private contact or employer information. Display name: 80 characters; bio: 500.</p><button className={styles.button} disabled={pending}>{pending?"Saving…":"Save public profile"}</button></form><p role={failed?"alert":"status"} tabIndex={-1} ref={notice}>{message}</p><button type="button" className={`${styles.button} ${styles.secondary}`} disabled={pending} onClick={()=>{document.getElementById("profile-settings-heading")?.focus();router.refresh();}}>Reload saved profile (discard unsaved changes)</button></>;
}
