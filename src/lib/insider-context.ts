import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
export const INSIDER_CONTEXT_HEADER='X-Unlinked-Insider-Context';
function signature(sessionId:string,secret:string,nonce:string){
 return createHmac('sha256',secret).update(JSON.stringify(['unlinked-insider-view-v1',sessionId,nonce])).digest();
}
// Optional view precondition, never a login credential. Better Auth controls session lifetime.
export function issueInsiderContext(sessionId:string,secret:string){
 const nonce=randomBytes(16).toString('hex');return `${nonce}.${signature(sessionId,secret,nonce).toString('hex')}`;
}
export function validInsiderContext(value:string,sessionId:string,secret:string){
 const match=/^([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(value);if(!match)return false;
 return timingSafeEqual(Buffer.from(match[2],'hex'),signature(sessionId,secret,match[1]));
}
