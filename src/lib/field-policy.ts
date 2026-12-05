import { createHash } from "node:crypto";
import { PostInputError, UUID_PATTERN } from "./post-policy";
import { publicSearchText } from "./search-policy";
export function fieldSlug(value:string) {
 if(value.length<3||value.length>64||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value))throw new PostInputError("Invalid field.");
 return value;
}
export type DirectoryCursor={key:string|number;id:string};
export function directoryCursor(cursor:DirectoryCursor,scope:string) {
 return Buffer.from(JSON.stringify([1,scope,cursor.key,cursor.id])).toString("base64url");
}
export function directoryQuery(query:URLSearchParams,kind:"fields"|"rooms"){
 const keys=kind==="rooms"?["q","field","limit","cursor"]:["q","limit","cursor"];
 if([...query.keys()].some(key=>!keys.includes(key))||keys.some(key=>query.getAll(key).length>1))throw new PostInputError("Invalid directory query.");
 const search=publicSearchText(query.get("q")??""),field=query.get("field")||null;
 if(field)fieldSlug(field);
 const size=query.get("limit"),limit=size===null?20:/^\d{1,2}$/.test(size)?Number(size):0;
 if(limit<1||limit>50)throw new PostInputError("Choose a page size from 1 to 50.");
 const scope=kind+":"+createHash("sha256").update(JSON.stringify([search.q.toLowerCase(),field])).digest("hex").slice(0,16);
 let cursor:DirectoryCursor|undefined;const raw=query.get("cursor");
 if(raw!==null)try{
  if(raw.length>256||!/^[A-Za-z0-9_-]+$/.test(raw))throw new Error();
  const [version,context,key,id,...extra]=JSON.parse(Buffer.from(raw,"base64url").toString("utf8"));
  if(version!==1||context!==scope||extra.length||typeof id!=="string"||!UUID_PATTERN.test(id))throw new Error();
  if(kind==="fields"?(typeof key!=="number"||!Number.isInteger(key)||key<0||key>10000):(typeof key!=="string"||key.length>40||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key)))throw new Error();
  cursor={key,id};
 }catch{throw new PostInputError("This directory page has changed. Start from the first page.");}
 return {...search,field,limit,scope,cursor};
}
