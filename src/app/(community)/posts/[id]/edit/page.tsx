import Link from 'next/link';
import {UUID_PATTERN} from '@/lib/post-policy';
import {headers} from 'next/headers';
import {notFound} from 'next/navigation';
import {ownStructured} from '@/server/community/structured-posts';
import {currentPublicProfile,AccountAccessError} from '@/server/auth/identity';
import {CommunityError} from '@/server/community/errors';
import {runtimeDatabaseTarget} from '@/server/db/clients';
import {listPublicRooms} from '@/server/db/content';
import {fieldDirectory} from '@/server/db/fields';
import {StructuredComposer} from '../../../structured-composer';
import styles from '../../../discovery.module.css';
export const metadata={title:'Edit your post · Unlink',robots:{index:false,follow:false}};
export default async function EditPost({params}:{params:Promise<{id:string}>}){
 const {id}=await params;if(!UUID_PATTERN.test(id))notFound();let edit;
 try{edit=await ownStructured(await headers(),id);}catch(error){if(error instanceof CommunityError&&error.status===404)notFound();if(error instanceof AccountAccessError&&error.status===401)return <><h1>Sign in before editing</h1><Link href="/sign-in">Sign in</Link></>;throw error;}
 const label=edit.input.kind==='field-note'?'Field Note':'Crossroads';
 const profile=await currentPublicProfile(await headers());if(!profile)notFound();
 const target=runtimeDatabaseTarget(),[rooms,fields]=await Promise.all([listPublicRooms(target),fieldDirectory(new URLSearchParams({limit:'50'}),target)]);
 return <div className={styles.page}><Link href={`/posts/${id}`}>Back to your {label}</Link><h1 className={styles.title}>Edit your {label}</h1><StructuredComposer key={`${profile.id}:${id}`} owner={profile.id} username={profile.username} edit={edit} rooms={rooms} fields={fields.items}/></div>;
}
