import { PostInputError,UUID_PATTERN } from "./post-policy";
export const MAX_FIELD_SELECTIONS=30;
export function fieldSelection(value:Record<string,unknown>){
 if(Object.keys(value).sort().join(",")!=="fieldIds,version"||!Number.isInteger(value.version)||Number(value.version)<0||Number(value.version)>2147483645||!Array.isArray(value.fieldIds)||value.fieldIds.length>MAX_FIELD_SELECTIONS||value.fieldIds.some(id=>typeof id!=="string"||!UUID_PATTERN.test(id)))throw new PostInputError("Choose up to 30 fields and reload if your saved interests changed.");
 const fieldIds=(value.fieldIds as string[]).map(id=>id.toLowerCase()).sort();
 if(new Set(fieldIds).size!==fieldIds.length)throw new PostInputError("Choose each field once.");
 return {fieldIds,version:value.version as number};
}
