import Link from 'next/link';
import {headers} from 'next/headers';
import {currentPublicProfile,AccountAccessError} from '@/server/auth/identity';
import {listPublicRooms} from '@/server/db/content';
import {fieldDirectory} from '@/server/db/fields';
import {runtimeDatabaseTarget} from '@/server/db/clients';
import {StructuredComposer} from '../../structured-composer';
import styles from '../../discovery.module.css';
export const metadata={title:'Write a post · Unlink',robots:{index:false,follow:false}};
export default async function NewPost({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
 const query=await searchParams;
 if(Object.keys(query).some(key=>!['kind','room'].includes(key))||typeof query.kind!=='string'||!['field-note','crossroads'].includes(query.kind)||Array.isArray(query.room))return <><h1>Choose a post format</h1><Link href="/posts/new?kind=field-note">Write a Field Note</Link><Link href="/posts/new?kind=crossroads">Start a Crossroads discussion</Link></>;
 const kind=query.kind as 'field-note'|'crossroads',label=kind==='field-note'?'Write a Field Note':'Start a Crossroads discussion';
 let profile;try{profile=await currentPublicProfile(await headers());}catch(error){if(!(error instanceof AccountAccessError&&error.status===401))throw error;}
 if(!profile)return <><h1>{label}</h1><p>{profile===null?'Choose your public username first.':'Sign in to publish under your public username.'}</p><Link href={profile===null?'/onboarding':'/sign-in'}>Continue</Link></>;
 const target=runtimeDatabaseTarget(),[rooms,fields]=await Promise.all([listPublicRooms(target),fieldDirectory(new URLSearchParams({limit:'50'}),target)]);
 return <div className={styles.page}><Link href="/feed">Back to feed</Link><h1 className={styles.title}>{label}</h1><p className={styles.intro}>{kind==='field-note'?'Share a firsthand experience. No employer or professional verification is required.':'Discuss a personal decision with clear choices and trade-offs. No employer or professional verification is required.'}</p><StructuredComposer key={`${profile.id}:${kind}`} kind={kind} owner={profile.id} username={profile.username} rooms={rooms} fields={fields.items} selected={query.room&&rooms.some(room=>room.slug===query.room)?query.room:undefined}/></div>;
}
