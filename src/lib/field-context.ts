import {createHmac,randomBytes,timingSafeEqual} from "node:crypto";
import {PostInputError,UUID_PATTERN} from "./post-policy";
import {publicSearchText} from "./search-policy";
function mac(secret:string,values:unknown[]){return createHmac("sha256",secret).update(JSON.stringify(values)).digest();}
export function issueFieldContext(session:string,secret:string,purpose="unlinked-fields-view-v1"){const nonce=randomBytes(16).toString("hex");return `${nonce}.${mac(secret,[purpose,session,nonce]).toString("hex")}`;}
export function validFieldContext(value:string,session:string,secret:string,purpose="unlinked-fields-view-v1"){const parts=/^([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(value);return !!parts&&timingSafeEqual(Buffer.from(parts[2],"hex"),mac(secret,[purpose,session,parts[1]]));}
type Position={version:number;key:string;id:string};
export function followingCursor(position:Position,q:string,session:string,secret:string){
 const values=[1,position.version,position.key,position.id];return Buffer.from(JSON.stringify([...values,mac(secret,["unlinked-following-page-v1",session,q.toLowerCase(),...values]).toString("hex")])).toString("base64url");
}
export function followingQuery(query:URLSearchParams,session:string,secret:string){
 const keys=["q","limit","cursor"];if([...query.keys()].some(key=>!keys.includes(key))||keys.some(key=>query.getAll(key).length>1))throw new PostInputError("Invalid Following query.");
 const search=publicSearchText(query.get("q")??""),size=query.get("limit"),limit=size===null?20:/^\d{1,2}$/.test(size)?Number(size):0;
 if(limit<1||limit>50)throw new PostInputError("Choose a page size from 1 to 50.");
 let cursor:Position|undefined;const raw=query.get("cursor");
 if(raw!==null)try{
  if(raw.length>512||!/^[A-Za-z0-9_-]+$/.test(raw))throw new Error();
  const [v,version,key,id,signature,...rest]=JSON.parse(Buffer.from(raw,"base64url").toString("utf8"));
  if(v!==1||!Number.isInteger(version)||version<0||version>2147483646||typeof key!=="string"||key.length>40||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key)||typeof id!=="string"||!UUID_PATTERN.test(id)||typeof signature!=="string"||!/^[a-f0-9]{64}$/.test(signature)||rest.length)throw new Error();
  if(!timingSafeEqual(Buffer.from(signature,"hex"),mac(secret,["unlinked-following-page-v1",session,search.q.toLowerCase(),v,version,key,id])))throw new Error();
  cursor={version,key,id};
 }catch{throw new PostInputError("This Following page changed. Start from the first page.");}
 return {...search,limit,cursor};
}
