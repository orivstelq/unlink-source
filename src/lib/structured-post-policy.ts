import { PostInputError, UUID_PATTERN, validatePostInput } from './post-policy';
export const CAREER_STAGES = {learning:'Learning',starting_out:'Starting out',experienced:'Experienced',changing_direction:'Changing direction',other:'Other',prefer_not_to_say:'Prefer not to say'} as const;
export type FieldNote = {fieldId:string|null;context:string|null;careerStage:keyof typeof CAREER_STAGES|null;surprise:string|null;misconceptions:string|null;wishKnown:string|null;advice:string|null};
export const STRUCTURED_KINDS=['field-note','crossroads'] as const;
export type StructuredKind=typeof STRUCTURED_KINDS[number];
export const FOLLOW_UP_OUTCOMES={made_decision:"I made a decision",still_deciding:"I’m still deciding",plans_changed:"My plans changed",learned:"I learned something useful",unspecified:"Prefer not to specify an outcome"} as const;
export type FollowUp={outcome:keyof typeof FOLLOW_UP_OUTCOMES|null;narrative:string};
export type Crossroads={followUp?:FollowUp|null;fieldId:string|null;choices:{name:string;tradeoffs:string}[];question:string|null};
export type StructuredMetadata={kind:'field-note';fieldNote:FieldNote}|{kind:'crossroads';crossroads:Crossroads};
export type StructuredInput=StructuredMetadata & {roomSlug:string;title:string;body:string};
export type StructuredContent=StructuredMetadata & {field:{id:string;slug:string;name:string}|null;editedAt:string|null;followUpCreatedAt?:string|null;followUpEditedAt?:string|null};
export type StructuredEditContext = {id:string;version:number;input:StructuredInput};
export function structuredText(value:unknown,min:number,max:number,label:string){
 if(typeof value!=='string'||!value.isWellFormed()||value.includes('\0'))throw new PostInputError(`Enter valid ${label}.`);
 const result=value.trim();if([...result].length<min||[...result].length>max)throw new PostInputError(`${label} must contain ${min}–${max} characters.`);return result;
}
export function exactStructuredKeys(value:unknown,keys:string[]):asserts value is Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==[...keys].sort().join(','))throw new PostInputError('Send only the documented content fields; ownership and verification claims are not accepted.');
}
export function validateStructuredInput(value:Record<string,unknown>):StructuredInput {
 if(!STRUCTURED_KINDS.includes(value.kind as StructuredKind))throw new PostInputError('Choose a supported post format.');
 exactStructuredKeys(value,['kind','roomSlug','title','body',value.kind==='field-note'?'fieldNote':'crossroads']);
 const base=validatePostInput({roomSlug:value.roomSlug,title:structuredText(value.title,1,150,'title'),body:structuredText(value.body,1,3000,'narrative')});
 if(value.kind==='crossroads'){
  const meta=value.crossroads;exactStructuredKeys(meta,['fieldId','choices','question',...(Object.hasOwn(meta??{},'followUp')?['followUp']:[])]);
  let followUp:FollowUp|null|undefined;
  if(Object.hasOwn(meta,'followUp')){if(meta.followUp===null)followUp=null;else{exactStructuredKeys(meta.followUp,['outcome','narrative']);const update=meta.followUp;if(update.outcome!==null&&(typeof update.outcome!=='string'||!Object.hasOwn(FOLLOW_UP_OUTCOMES,update.outcome)))throw new PostInputError('Choose a self-reported update outcome.');const narrative=structuredText(update.narrative,0,1000,'update narrative');if(update.outcome===null&&!narrative)throw new PostInputError('Choose an outcome or add some update context.');followUp={outcome:update.outcome as FollowUp['outcome'],narrative};}}
  if(meta.fieldId!==null&&(typeof meta.fieldId!=='string'||!UUID_PATTERN.test(meta.fieldId)))throw new PostInputError('Choose an available public field tag.');
  if(!Array.isArray(meta.choices)||meta.choices.length<2||meta.choices.length>4)throw new PostInputError('Include two to four choices.');
  const choices=meta.choices.map(choice=>{exactStructuredKeys(choice,['name','tradeoffs']);return {name:structuredText(choice.name,1,80,'choice name'),tradeoffs:structuredText(choice.tradeoffs,1,600,'trade-offs')};});
  if(new Set(choices.map(choice=>choice.name.toLowerCase())).size!==choices.length)throw new PostInputError('Give each choice a distinct name.');
  const question=meta.question===null||meta.question===''?null:structuredText(meta.question,1,800,'constraints or question');
  return {kind:'crossroads',roomSlug:base.roomSlug,title:base.title,body:base.body,crossroads:{fieldId:meta.fieldId as string|null,choices,question,...(followUp!==undefined?{followUp}:{})}};
 }
 const meta=value.fieldNote;exactStructuredKeys(meta,['fieldId','context','careerStage','surprise','misconceptions','wishKnown','advice']);
 if(meta.fieldId!==null&&(typeof meta.fieldId!=='string'||!UUID_PATTERN.test(meta.fieldId)))throw new PostInputError('Choose an available public field tag.');
 if(meta.careerStage!==null&&(typeof meta.careerStage!=='string'||!Object.hasOwn(CAREER_STAGES,meta.careerStage)))throw new PostInputError('Choose an available career stage.');
 const optional=(key:string,max:number)=>meta[key]===null||meta[key]===''?null:structuredText(meta[key],1,max,key==='wishKnown'?'what you wish you knew':key);
 return {kind:'field-note',roomSlug:base.roomSlug,title:base.title,body:base.body,fieldNote:{fieldId:meta.fieldId as string|null,careerStage:meta.careerStage as FieldNote['careerStage'],context:optional('context',80),surprise:optional('surprise',600),misconceptions:optional('misconceptions',600),wishKnown:optional('wishKnown',600),advice:optional('advice',600)}};
}
export function validateStructuredEdit(value:Record<string,unknown>){
 const {expectedVersion,...fields}=value;
 if(!Number.isInteger(expectedVersion)||Number(expectedVersion)<0||Number(expectedVersion)>2147483646||Object.hasOwn(fields,'roomSlug'))throw new PostInputError('Use the current saved version; the Room cannot be changed.');
 return {input:validateStructuredInput({...fields,roomSlug:'waiting-room'}),expectedVersion:expectedVersion as number};
}
