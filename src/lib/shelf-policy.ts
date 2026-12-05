import {exactStructuredKeys,structuredText} from './structured-post-policy';
import {PostInputError,UUID_PATTERN} from './post-policy';
export type Shelf={id:string;name:string;description:string;version:number};
export type ShelfCommand={action:'create'|'update'|'delete'|'item';target:string|null;expectedVersion:number;input:Record<string,unknown>};
export function shelfCommand(value:Record<string,unknown>):ShelfCommand{
 exactStructuredKeys(value,['action','target','expectedVersion','input']);
 if(!['create','update','delete','item'].includes(String(value.action))||!Number.isSafeInteger(value.expectedVersion)||Number(value.expectedVersion)<0||Number(value.expectedVersion)>2147483646)throw new PostInputError('Choose a valid shelf operation and version.');
 const action=value.action as ShelfCommand['action'];
 if(action==='create'?value.target!==null:typeof value.target!=='string'||!UUID_PATTERN.test(value.target))throw new PostInputError('Choose an available shelf or saved item.');
 const input=value.input;
 if(action==='delete')exactStructuredKeys(input,[]);
 else if(action==='item'){
  exactStructuredKeys(input,['shelfId','note','token']);
  if(input.shelfId!==null&&(typeof input.shelfId!=='string'||!UUID_PATTERN.test(input.shelfId)))throw new PostInputError('Choose an available shelf.');
  if(typeof input.token!=='string'||!UUID_PATTERN.test(input.token))throw new PostInputError('Reload this saved item before editing.');
  input.note=structuredText(input.note,0,1000,'private note');
 }else{exactStructuredKeys(input,['name','description']);input.name=structuredText(input.name,1,80,'shelf name');input.description=structuredText(input.description,0,240,'description');}
 return {action,target:value.target as string|null,expectedVersion:Number(value.expectedVersion),input:input as Record<string,unknown>};
}
