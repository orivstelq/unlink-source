import { companyRecordInput } from './company-policy';
import { PostInputError,UUID_PATTERN } from './post-policy';
import { parseFeedQuery } from './feed-policy';
export const CORRECTION_CATEGORIES=['incorrect','duplicate','rebrand','website','outdated','removal'] as const;
export const REVIEW_ACTIONS=['save','submit','approve','reject','rereview','publish','correction','accept-correction','reject-correction','status','redact'] as const;
function exact(value:Record<string,unknown>,keys:string[]){if(Object.keys(value).sort().join(',')!==keys.sort().join(','))throw new PostInputError('Use exactly the documented workflow fields.');}
function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw new PostInputError('Use a JSON object.');return value as Record<string,unknown>;}
function id(value:unknown,nullable=false){if(nullable&&value===null)return;if(typeof value!=='string'||!UUID_PATTERN.test(value))throw new PostInputError('Use a valid record ID.');}
function version(value:unknown){if(!Number.isInteger(value)||Number(value)<0||Number(value)>2147483646)throw new PostInputError('Use the saved record version.');}
function text(value:unknown,max:number){if(typeof value!=='string'||!value.isWellFormed()||value.includes('\0')||[...value.trim()].length<3||[...value.trim()].length>max)throw new PostInputError('Use bounded, nonidentifying review text.');}
function sourceUrl(value:unknown){if(typeof value!=='string')throw new PostInputError('A source URL is required.');let u;try{u=new URL(value);}catch{throw new PostInputError('Use a public HTTPS source URL.');}if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.port||u.href.length>500||!/^([a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}$/.test(u.hostname))throw new PostInputError('Use a public HTTPS source URL without credentials or query data.');}
export function reviewEnvelope(value:unknown){
 const envelope=object(value);exact(envelope,['action','requestId','payload']);const payload=object(envelope.payload);
 if(envelope.action==='read'){
  if(envelope.requestId!==null)throw new PostInputError('Reads do not accept an operation key.');exact(payload,['kind','id','limit','cursor']);
  if(!['review','correction','reviews','corrections','drafts','due','approved','history'].includes(String(payload.kind)))throw new PostInputError('Choose a private review queue.');if(['review','correction','history'].includes(String(payload.kind)))id(payload.id);else if(payload.id!==null)throw new PostInputError('Queues do not accept an entity selector.');
  const scope=`company-review:${payload.kind}${payload.kind==='history'?`:${payload.id}`:''}`;
  const q=new URLSearchParams({limit:String(payload.limit)});if(payload.cursor!==null){if(typeof payload.cursor!=='string')throw new PostInputError('Invalid cursor.');q.set('cursor',payload.cursor);}const page=parseFeedQuery(q,scope);
  return {action:'read' as const,payload,requestId:null,page,scope};
 }
 if(!REVIEW_ACTIONS.includes(envelope.action as typeof REVIEW_ACTIONS[number]))throw new PostInputError('Unknown review action.');id(envelope.requestId);
 if(envelope.action==='redact'){exact(payload,['id','version','kind']);id(payload.id);version(payload.version);if(!['review','correction','event'].includes(String(payload.kind)))throw new PostInputError('Choose a private redaction target.');return {action:'redact' as const,payload,requestId:envelope.requestId as string,page:null};}
 text(payload.reason,1500);if(typeof payload.operatorRef!=='string'||!/^[A-Z0-9][A-Z0-9-]{2,63}$/.test(payload.operatorRef))throw new PostInputError('Use a nonidentifying operator reference.');
 switch(envelope.action){
  case 'save':{
   exact(payload,['id','version','companyId','companyVersion','correctionId','proposed','provenance','rights','operatorRef','reason']);id(payload.id,true);id(payload.companyId,true);id(payload.correctionId,true);version(payload.version);version(payload.companyVersion);
   const proposed=object(payload.proposed);exact(proposed,['slug','name','website','industry','description','aliases','sourceType','sourceUrl','reviewedAt','status','mergedIntoId']);companyRecordInput({id:null,version:0,...proposed});const provenance=object(payload.provenance);const required=['name',...(proposed.website!==null?['website']:[]),...(proposed.industry!==null?['industry']:[]),...(proposed.description!==null?['description']:[]),...((proposed.aliases as unknown[]).length?['aliases']:[])];exact(provenance,required);
   for(const field of required){const evidence=object(provenance[field]);exact(evidence,['url','sourceType','checkedAt','locator']);sourceUrl(evidence.url);text(evidence.locator,300);if(!['official_site','public_registry'].includes(String(evidence.sourceType))||typeof evidence.checkedAt!=='string'||!Number.isFinite(Date.parse(evidence.checkedAt))||new Date(evidence.checkedAt).toISOString()!==evidence.checkedAt)throw new PostInputError('Use attributable, dated field evidence.');}
   const rights=object(payload.rights);exact(rights,['status','basis','referenceUrl']);text(rights.basis,1500);if(!['pending','minimal_facts_only','permission_recorded','rejected'].includes(String(rights.status)))throw new PostInputError('Use an explicit source-usage assessment.');if(rights.referenceUrl!==null)sourceUrl(rights.referenceUrl);break;
  }
  case 'correction':exact(payload,['companyId','category','sourceUrl','operatorRef','reason']);id(payload.companyId);sourceUrl(payload.sourceUrl);if(!CORRECTION_CATEGORIES.includes(payload.category as typeof CORRECTION_CATEGORIES[number]))throw new PostInputError('Choose a correction category.');break;
  case 'status':exact(payload,['companyId','version','status','operatorRef','reason']);id(payload.companyId);version(payload.version);if(!['inactive','withdrawn'].includes(String(payload.status)))throw new PostInputError('Activation requires an approved source review.');break;
  default:exact(payload,['id','version','operatorRef','reason',...(['approve','publish'].includes(String(envelope.action))?['confirmation']:[]),...(String(envelope.action).includes('-correction')?['reviewId']:[])]);id(payload.id);version(payload.version);if('reviewId'in payload)id(payload.reviewId,true);if(envelope.action==='approve'&&payload.confirmation!=='APPROVE')throw new PostInputError('Explicit human APPROVE confirmation required.');if(envelope.action==='publish'&&payload.confirmation!=='PUBLISH')throw new PostInputError('Explicit PUBLISH confirmation required.');
 }
 return {action:envelope.action as typeof REVIEW_ACTIONS[number],payload,requestId:envelope.requestId as string,page:null};
}
