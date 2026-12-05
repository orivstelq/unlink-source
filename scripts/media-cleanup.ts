import type {Client} from 'pg';
import type {DatabaseTarget} from './database-env';
import {localMediaStore} from './media-store';
export async function cleanupImages(db:Client,target:DatabaseTarget,limit:number,dryRun:boolean){
 const result=(await db.query('SELECT identity.image_cleanup($1,$2,NULL) AS value',[limit,dryRun])).rows[0].value as {items:{id:string;key:string}[];expiredReceipts:number};
 if(dryRun)return {expiredImageReceipts:result.expiredReceipts,eligibleImageObjects:result.items.length,erasedImageObjects:0};
 if(!result.items.length)return {expiredImageReceipts:result.expiredReceipts,eligibleImageObjects:0,erasedImageObjects:0};
 const store=await localMediaStore(target);let erased=0;
 for(const item of result.items){await store.remove(item.key);await db.query('SELECT identity.image_cleanup($1,false,$2)',[limit,item.id]);erased++;}
 return {expiredImageReceipts:result.expiredReceipts,eligibleImageObjects:0,erasedImageObjects:erased};
}
