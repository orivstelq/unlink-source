import Link from "next/link";
import {fieldDirectory} from "@/server/db/fields";
import {runtimeDatabaseTarget} from "@/server/db/clients";
import type {Search} from "../feed-view";
import {ActivationConsole} from "./workspace";
import styles from "../sensitive.module.css";
export const metadata={title:"Room proposals · Unlink",robots:{index:false,follow:false},referrer:"no-referrer"};
export default async function CommunityManagement({searchParams}:{searchParams:Search}){
 const raw=await searchParams,query=new URLSearchParams();for(const[key,value]of Object.entries(raw)){if(Array.isArray(value))for(const item of value)query.append(key,item);else if(value!==undefined)query.set(key,value);}
 const fields=await fieldDirectory(new URLSearchParams({limit:"50"}),runtimeDatabaseTarget());
 return <section className={styles.page}><h1 id="room-operations-heading" tabIndex={-1}>Room proposals</h1><p className={styles.help}>Individual operator access is required. Approval, moderation responsibility and activation are separate decisions.</p><p><Link href="/rooms">Public Rooms</Link></p><ActivationConsole query={query.toString()} fields={fields.items}/></section>;
}
