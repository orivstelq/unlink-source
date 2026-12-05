'use client';
import {useCallback,useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react';
import type {VideoInput} from '@/lib/video-policy';
import {VIDEO_LIMITS,transcriptVtt} from '@/lib/video-policy';
import styles from './community.module.css';
type Item={file:File;key:string;id?:string;state:string;progress:number;width?:number;height?:number;durationMs?:number;hasAudio?:boolean;alt:string;transcript:string};
function DraftTranscript({text,duration}:{text:string;duration:number}){
 const ref=useCallback((node:HTMLTrackElement|null)=>{if(!node)return;let track:string;try{track=transcriptVtt(text,duration);}catch{return;}const url=URL.createObjectURL(new Blob([track],{type:'text/vtt'}));node.src=url;return()=>URL.revokeObjectURL(url);},[text,duration]);
 return <track ref={ref} kind="captions" srcLang="und" label="Draft transcript (full clip)"/>;
}
export function VideoAttachment({profileId,imageCount,onState,onAccountChanged,disabled=false}:{profileId:string;imageCount:number;disabled?:boolean;onState:(value:VideoInput|undefined,busy:boolean,active:boolean)=>void;onAccountChanged:()=>void}){
 const interactive=useSyncExternalStore(()=>()=>{},()=>true,()=>false);
 const [checkEpoch,setCheckEpoch]=useState(0);
 const [item,setItem]=useState<Item>(),[error,setError]=useState(''),[waiting,setWaiting]=useState(false);
 const active=useRef(false),generation=useRef({value:0}),xhr=useRef<XMLHttpRequest|null>(null),abort=useRef<AbortController|null>(null),heading=useRef<HTMLHeadingElement>(null),focus=useRef(false);
 useEffect(()=>{active.current=true;const scope=generation.current;return()=>{active.current=false;scope.value++;xhr.current?.abort();abort.current?.abort();};},[]);
 useLayoutEffect(()=>{if(focus.current){focus.current=false;heading.current?.focus();}},[item]);
 useEffect(()=>{onState(item?.id&&item.state==='ready'?{kind:'video',id:item.id,alt:item.alt,transcript:item.transcript}:undefined,!!item&&item.state!=='ready',!!item);},[item,onState]);
 const needsProcessing=!!item?.id&&['queued','processing','uploaded'].includes(item.state);
 useEffect(()=>{
  if(!needsProcessing||!item?.id)return;
  let alive=true;const id=item.id,started=Date.now();let timer:ReturnType<typeof setTimeout>|undefined;
  const request=new AbortController();abort.current=request;
  const check=async()=>{try{const response=await fetch(`/api/videos/${id}/status`,{cache:'no-store',headers:{'X-Unlinked-Profile':profileId},signal:request.signal});const value=await response.json();if(!alive)return;if(response.status===401||response.status===409){onAccountChanged();return;}if(!response.ok)throw new Error(value.message??'Video status is unavailable.');if(['ready','attached','rejected','deleted','expired','failed'].includes(value.state)){setItem(current=>current?.id===id?{...current,id:value.id,state:value.state,width:value.width,height:value.height,durationMs:value.durationMs,hasAudio:value.hasAudio}:current);if(value.state!=='ready')setError('This video is unavailable. Remove it and choose another file.');return;}setItem(current=>current?.id===id?{...current,state:value.state}:current);if(Date.now()-started<120000)timer=setTimeout(check,1500);else setWaiting(true);}catch(e){if(alive&&!request.signal.aborted){setError(e instanceof Error?e.message:'Video status is unavailable.');setWaiting(true);}}};
  void check();return()=>{alive=false;request.abort();if(timer)clearTimeout(timer);};
 },[item?.id,needsProcessing,profileId,onAccountChanged,checkEpoch]);
 async function upload(value:Item){
  const epoch=++generation.current.value;setError('');setWaiting(false);setItem({...value,state:'uploading'});
  try{
   const result=await new Promise<{id:string;state:string}>((resolve,reject)=>{
    const request=new XMLHttpRequest();xhr.current=request;request.open('POST','/api/videos');request.timeout=20000;request.setRequestHeader('Content-Type','video/mp4');request.setRequestHeader('Idempotency-Key',value.key);request.setRequestHeader('X-Unlinked-Profile',profileId);
    request.upload.onprogress=e=>{if(active.current&&epoch===generation.current.value&&e.lengthComputable)setItem(current=>current?{...current,progress:Math.round(e.loaded/e.total*100)}:current);};
    request.onerror=()=>reject(new Error('Upload could not be confirmed. Retry the same file.'));request.ontimeout=request.onerror;request.onabort=()=>reject(new Error('Upload cancelled.'));
    request.onload=()=>{let data;try{data=JSON.parse(request.responseText);}catch{reject(new Error('Upload could not be confirmed. Retry safely.'));return;}if(request.status<200||request.status>=300){if(request.status===401||request.status===409&&String(data.message).startsWith('Your sign-in changed'))onAccountChanged();reject(new Error(data.message??'This video could not be uploaded.'));}else resolve(data);};request.send(value.file);
   });
   if(active.current&&epoch===generation.current.value)setItem(current=>current?{...current,...result,state:result.state==='ready'?'queued':result.state,progress:100}:current);
  }catch(e){if(active.current&&epoch===generation.current.value){setItem(current=>current?{...current,state:'upload-error'}:current);setError(e instanceof Error?e.message:'Upload failed.');}}
 }
 async function remove(){generation.current.value++;xhr.current?.abort();abort.current?.abort();const id=item?.id;focus.current=true;setItem(undefined);setError('');setWaiting(false);if(id)await fetch(`/api/videos/${id}`,{method:'DELETE',headers:{'Content-Type':'application/json','X-Unlinked-Profile':profileId},body:'{}'}).catch(()=>undefined);}
 return <section aria-labelledby="video-label"><h3 ref={heading} tabIndex={-1} id="video-label">Video (optional)</h3><p>One MP4, up to 10 seconds and 8 MiB, with H.264 and optional AAC audio. Maximum 1280×720 or portrait equivalent at 30 fps. With a video, choose at most three images; images appear first.</p><p>Your original stays private while processing. Published copies have metadata removed, but visible details and voices can reveal identity. Avoid private or confidential material.</p>
 {!item&&<label>Add video<input type="file" accept="video/mp4" disabled={!interactive||disabled||imageCount>3} onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(!file)return;if(!file.size||file.size>VIDEO_LIMITS.inputBytes){setError('Videos must contain at most 8 MiB.');return;}void upload({file,key:crypto.randomUUID(),state:'uploading',progress:0,alt:'',transcript:''});}}/></label>}
 {imageCount>3&&!item&&<p>Remove an image before adding a video.</p>}
 {item&&<><p role="status">{item.state==='ready'?'Video ready to publish.':item.state==='uploading'?'Uploading video…':waiting?'Processing is still pending. You can keep this form open or check again later.':item.state==='queued'?'Video queued for processing.':item.state==='processing'?'Processing video…':'Video needs attention.'}</p>{item.state==='uploading'&&<progress value={item.progress} max={100} aria-label="Video upload progress"/>}
 {item.state==='ready'&&item.id&&<video controls playsInline preload="none" width={item.width} height={item.height} style={{width:'100%',maxHeight:'50vh',aspectRatio:`${item.width}/${item.height}`}} poster={`/api/videos/${item.id}/preview/poster`} aria-label="Processed video preview" src={`/api/videos/${item.id}/preview`}>{item.transcript.trim()&&item.durationMs&&<DraftTranscript text={item.transcript} duration={item.durationMs}/>}</video>}
 <label>Video description<input value={item.alt} maxLength={300} onChange={event=>setItem(current=>current?{...current,alt:event.target.value}:current)} aria-describedby="video-description-help"/></label><small id="video-description-help">Required, up to 300 characters. Describe the important visual content.</small>
 <label>Transcript{item.hasAudio?' (required for audio)':' (optional)'}<textarea required={item.hasAudio} value={item.transcript} maxLength={5000} onChange={event=>setItem(current=>current?{...current,transcript:event.target.value}:current)} aria-describedby="video-transcript-help"/></label><small id="video-transcript-help">Add spoken words and important sounds, up to 5,000 characters. This text is public. For audio, a transcript is required. It is shown as one full-clip text track, not synchronized captions. No speech recognition is used.</small>
 {item.state==='upload-error'&&<button type="button" className={styles.button} onClick={()=>void upload(item)}>Retry video upload</button>}
 {waiting&&item.id&&<button type="button" className={styles.button} onClick={()=>{setWaiting(false);setCheckEpoch(n=>n+1);}}>Check video processing</button>}
 <button type="button" className={`${styles.button} ${styles.secondary}`} onClick={()=>void remove()}>Remove video</button></>}
 <p role="alert">{error}</p></section>;
}
