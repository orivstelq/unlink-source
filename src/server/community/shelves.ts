import 'server-only';
import {authSettings} from '@/lib/auth-policy';
import {validateRequestId} from '@/lib/post-policy';
import {shelfCommand,type Shelf} from '@/lib/shelf-policy';
import {currentIdentity,assertExpectedPublicProfile} from '../auth/identity';
import {getSafetyDatabase,getWriterDatabase} from '../db/clients';
import {socialFailure} from './social';
import {CommunityError} from './errors';
export async function ownShelves(headers:Headers):Promise<Shelf[]>{
 const actor=await currentIdentity(headers);try{const db=await getSafetyDatabase(authSettings(process.env).target);return await db.$queryRaw<Shelf[]>`SELECT * FROM community.own_shelves(${actor.sessionId}::uuid)`;}catch(error){return socialFailure(error);}
}
export async function mutateShelf(headers:Headers,value:Record<string,unknown>){
 await assertExpectedPublicProfile(headers);const actor=await currentIdentity(headers),command=shelfCommand(value),key=validateRequestId(headers.get('idempotency-key'));
 try{const db=await getWriterDatabase(authSettings(process.env).target);const [row]=await db.$transaction(async tx=>{await tx.$executeRaw`SET LOCAL statement_timeout='3000ms'`;await tx.$executeRaw`SET LOCAL lock_timeout='1500ms'`;return tx.$queryRaw<{result:{id?:string;version?:number;deleted?:boolean}}[]>`SELECT community.shelf_command(${actor.sessionId}::uuid,${command.action}::text,${command.target}::uuid,${JSON.stringify(command.input)}::jsonb,${command.expectedVersion}::integer,${key}::uuid) result`;},{maxWait:2000,timeout:4000});return row.result;
 }catch(error){const code=(error as {meta?:{driverAdapterError?:{cause?:{originalCode?:string}}}}).meta?.driverAdapterError?.cause?.originalCode;if(code==='23505')throw new CommunityError(409,'You already have a shelf with that name.');if(code==='UL409')throw new CommunityError(409,'This saved item or shelf changed. Refresh before editing again.');return socialFailure(error);}
}
