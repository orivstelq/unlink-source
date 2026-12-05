import 'server-only';
import {INSIDER_CONTEXT_HEADER,issueInsiderContext,validInsiderContext} from '../../lib/insider-context';
import {authSettings} from '../../lib/auth-policy';
import {currentIdentity} from '../auth/identity';
import {json} from '../auth/http';
import {communityFailure} from './errors';
class InsiderContextError extends Error {}
export async function insiderIdentity(headers:Headers){
 const identity=await currentIdentity(headers),previous=headers.get(INSIDER_CONTEXT_HEADER),{secret}=authSettings(process.env);
 if(previous!==null&&!validInsiderContext(previous,identity.sessionId,secret))throw new InsiderContextError();
 return {...identity,context:issueInsiderContext(identity.sessionId,secret)};
}
export function privateInsiderResponse(response:Response){
 response.headers.set('Cache-Control','private, no-store');response.headers.append('Vary','Cookie');return response;
}
export function insiderReadResponse(value:{data:object;context:string}){
 return privateInsiderResponse(json(value.data,200,new Headers({[INSIDER_CONTEXT_HEADER]:value.context})));
}
export function insiderFailure(error:unknown){
 return privateInsiderResponse(error instanceof InsiderContextError?json({message:'Your sign-in changed or this view could not be confirmed. Unsent text was cleared. Reload Insider to continue.',contextChanged:true},409):communityFailure(error));
}
