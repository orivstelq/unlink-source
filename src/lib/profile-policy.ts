import { PostInputError } from "./post-policy";
export function publicUsername(value: string) {
 if(!/^[A-Za-z0-9][A-Za-z0-9_]{2,29}$/.test(value))throw new PostInputError("Invalid public username.");
 return value.toLowerCase();
}
export function profileInput(value: Record<string,unknown>) {
 if(Object.keys(value).sort().join(",")!=="bio,displayName,version" || !Number.isInteger(value.version) || Number(value.version)<0 || Number(value.version)>2147483646)throw new PostInputError("Send only public display name, bio and the saved profile version.");
 function text(value:unknown,max:number,multiline:boolean) {
  if(typeof value!=="string"||!value.isWellFormed()||value.includes("\0")||[...value.trim()].length>max||(!multiline&&/[\r\n\t]/.test(value)))throw new PostInputError(`Use valid plain text of at most ${max} characters.`);
  return value.trim()||null;
 }
 return {displayName:text(value.displayName,80,false),bio:text(value.bio,500,true),version:Number(value.version)};
}
