import { PostInputError, UUID_PATTERN } from './post-policy';
import { reportInput } from './moderation-policy';
export const INSIDER_CATEGORIES = {culture:'Workplace culture',management:'Management',work_life:'Work-life balance',career_growth:'Career growth',employee_treatment:'Employee treatment',other:'Other'} as const;
export type InsiderCategory=keyof typeof INSIDER_CATEGORIES;
export function insiderId(value:unknown):string {if(typeof value!=='string'||!UUID_PATTERN.test(value))throw new PostInputError('Invalid Insider content identifier.');return value;}
function exact(value:Record<string,unknown>,keys:string[]){if(Object.keys(value).some(key=>!keys.includes(key)))throw new PostInputError('Only contribution fields are accepted.');}
function text(value:unknown,max:number,label:string){if(typeof value!=='string'||!value.isWellFormed()||[...value.trim()].length<1||[...value.trim()].length>max||value.includes('\u0000'))throw new PostInputError(`${label} must contain 1–${max} characters.`);return value.trim();}
export function insiderInput(action:'create'|'reply'|'report'|'delete',value:Record<string,unknown>){
 if(action==='report')return reportInput(value);
 if(action==='delete'){exact(value,[]);return {};}
 exact(value,action==='create'?['title','category','body','privacyAcknowledged']:['body','parentId','privacyAcknowledged']);
 if(value.privacyAcknowledged!==true)throw new PostInputError('Read and acknowledge the privacy warning before contributing.');
 const body=text(value.body,action==='create'?5000:2000,'Contribution');
 if(action==='reply')return {body,parentId:insiderId(value.parentId),privacyAcknowledged:true};
 if(typeof value.category!=='string'||!Object.hasOwn(INSIDER_CATEGORIES,value.category))throw new PostInputError('Choose an Insider category.');
 return {title:text(value.title,150,'Title'),category:value.category,body,privacyAcknowledged:true};
}
export function insiderPage(params:URLSearchParams){
 if([...params.keys()].some(k=>!['category','cursor','limit'].includes(k))||[...params.keys()].some(k=>params.getAll(k).length!==1))throw new PostInputError('Invalid Insider page.');
 const category=params.get('category')||null,cursor=params.get('cursor')||null,raw=params.get('limit')??'20';
 if(category&&!Object.hasOwn(INSIDER_CATEGORIES,category)||!/^([1-9]|[12][0-9]|30)$/.test(raw))throw new PostInputError('Invalid Insider page.');
 if(cursor)insiderId(cursor);return {category,cursor,limit:Number(raw)};
}
