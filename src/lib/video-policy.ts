import {PostInputError,UUID_PATTERN} from './post-policy';
export const VIDEO_LIMITS={inputBytes:8*1024*1024,outputBytes:16*1024*1024,posterBytes:5*1024*1024,durationMs:10100,dimension:1280,pixels:921600,fps:30,transcript:5000} as const;
export type VideoInput={kind:'video';id:string;alt:string;transcript:string};
export type AttachmentInput=VideoInput|{kind:'image';id:string;alt:string};
export type PublicAttachment=({id:string;width:number;height:number;alt:string}&({kind:'image'}|{kind:'video';durationMs:number;hasAudio:boolean;transcript:string}));
export function attachmentInputs(value:unknown):AttachmentInput[]{
 if(!Array.isArray(value)||value.length<1||value.length>4)throw new PostInputError('Choose one to four attachments, including at most one video.');
 const items=value.map((item:unknown)=>{
  if(!item||typeof item!=='object'||Array.isArray(item))throw new PostInputError('Check the attachments.');
  const v=item as Record<string,unknown>,keys=v.kind==='video'?'alt,id,kind,transcript':'alt,id,kind';
  if(Object.keys(v).sort().join(',')!==keys||!['image','video'].includes(String(v.kind))||typeof v.id!=='string'||!UUID_PATTERN.test(v.id)||typeof v.alt!=='string'||!v.alt.isWellFormed()||v.alt.includes('\0')||![...v.alt.trim()].length||[...v.alt.trim()].length>300)throw new PostInputError('Describe every attachment in 1–300 characters.');
  if(v.kind==='video'){
   if(typeof v.transcript!=='string'||!v.transcript.isWellFormed()||v.transcript.includes('\0')||[...v.transcript].length>5000)throw new PostInputError('Use a plain-text transcript of up to 5,000 characters.');
   return {kind:'video' as const,id:v.id.toLowerCase(),alt:v.alt.trim(),transcript:v.transcript.trim()};
  }
  return {kind:'image' as const,id:v.id.toLowerCase(),alt:v.alt.trim()};
 });
 if(new Set(items.map(i=>i.id)).size!==items.length||items.filter(i=>i.kind==='video').length>1)throw new PostInputError('Choose distinct attachments and at most one video.');
 return items;
}
export function mp4Signature(input:Uint8Array){const b=Buffer.from(input);return b.length>=12&&b.subarray(4,8).toString()==='ftyp'&&['isom','iso2','avc1','mp41','mp42'].includes(b.subarray(8,12).toString());}
export function videoRange(value:string|null,size:number){
 if(!Number.isSafeInteger(size)||size<1)throw new Error('Invalid media size');
 if(value===null)return {start:0,end:size-1,partial:false};
 const match=/^bytes=(\d*)-(\d*)$/.exec(value);
 if(!match||!match[1]&&!match[2])throw new RangeError('Invalid range');
 let start=match[1]?Number(match[1]):0,end=match[2]?Number(match[2]):size-1;
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end))throw new RangeError('Invalid range');
 if(!match[1]){if(end<1)throw new RangeError('Invalid suffix');start=Math.max(0,size-end);end=size-1;}
 if(start>=size||end<start)throw new RangeError('Unsatisfiable range');
 return {start,end:Math.min(end,size-1),partial:true};
}
export function validatedVideoResult(value:unknown){
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid worker result');
 const v=value as Record<string,unknown>;
 if(Object.keys(v).sort().join(',')!=='bytes,controllerWallSeconds,durationMs,hasAudio,height,metrics,posterBytes,posterSha256,sha256,width')throw new Error('Unexpected worker fields');
 for(const [name,max] of Object.entries({width:640,height:640,durationMs:10100,bytes:16777216,posterBytes:5242880}))if(typeof v[name]!=='number'||!Number.isInteger(v[name])||v[name]<1||v[name]>max)throw new Error('Invalid worker bounds');
 if((v.width as number)*(v.height as number)>230400||typeof v.hasAudio!=='boolean'||typeof v.sha256!=='string'||!/^[a-f0-9]{64}$/.test(v.sha256)||typeof v.posterSha256!=='string'||!/^[a-f0-9]{64}$/.test(v.posterSha256)||typeof v.controllerWallSeconds!=='number'||!Number.isFinite(v.controllerWallSeconds)||v.controllerWallSeconds<0||v.controllerWallSeconds>20)throw new Error('Invalid worker metadata');
 const metrics=v.metrics as Record<string,unknown>;
 if(!metrics||typeof metrics!=='object'||Object.keys(metrics).sort().join(',')!=='cpuMicroseconds,memoryPeakBytes,wallSeconds')throw new Error('Invalid metrics');
 for(const [key,max] of Object.entries({cpuMicroseconds:20000000,memoryPeakBytes:268435456,wallSeconds:20}))if(typeof metrics[key]!=='number'||!Number.isFinite(metrics[key])||metrics[key]<0||metrics[key]>max)throw new Error('Invalid metrics');
 return v as unknown as {width:number;height:number;durationMs:number;hasAudio:boolean;bytes:number;posterBytes:number;sha256:string;posterSha256:string;metrics:{cpuMicroseconds:number;memoryPeakBytes:number;wallSeconds:number};controllerWallSeconds:number};
}
export function transcriptVtt(text:string,durationMs:number){
 if(!text.trim()||!text.isWellFormed()||text.includes('\0')||[...text].length>5000||!Number.isInteger(durationMs)||durationMs<1||durationMs>10100)throw new Error('Invalid transcript');
 const end=`00:00:${String(Math.floor(durationMs/1000)).padStart(2,'0')}.${String(durationMs%1000).padStart(3,'0')}`;
 const cue=text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replace(/\r\n?/g,'\n').split('\n').filter(line=>line.trim()).join('\n');
 return `WEBVTT\n\n00:00:00.000 --> ${end}\n${cue}\n`;
}
