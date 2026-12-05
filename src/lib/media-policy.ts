import {PostInputError,UUID_PATTERN} from './post-policy';
export const IMAGE_LIMITS={bytes:5*1024*1024,dimension:8192,pixels:20_000_000,outputDimension:2048,attachments:4,alt:300} as const;
export const IMAGE_MIME=['image/jpeg','image/png','image/webp'] as const;
export type PostImageInput={id:string;alt:string};
export type PublicImage={id:string;width:number;height:number;alt:string};
export function imageInputs(value:unknown):PostImageInput[]{
 if(!Array.isArray(value)||value.length<1||value.length>IMAGE_LIMITS.attachments)throw new PostInputError('Choose between one and four images.');
 const result=value.map((item:unknown)=>{
  if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).sort().join(',')!=='alt,id')throw new PostInputError('Send only an image reference and description.');
  const {id,alt}=item as Record<string,unknown>;
  if(typeof id!=='string'||!UUID_PATTERN.test(id)||typeof alt!=='string'||!alt.isWellFormed()||alt.includes('\0')||![...alt.trim()].length||[...alt.trim()].length>IMAGE_LIMITS.alt)throw new PostInputError('Describe each image in 1–300 characters.');
  return {id:id.toLowerCase(),alt:alt.trim()};
 });
 if(new Set(result.map(i=>i.id)).size!==result.length)throw new PostInputError('Attach each image only once.');
 return result;
}
