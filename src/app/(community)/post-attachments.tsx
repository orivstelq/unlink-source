'use client';
import {useState} from 'react';
import type {PublicAttachment} from '@/lib/video-policy';
import {PostImages} from './post-images';
import styles from './community.module.css';
import reading from './reading.module.css';
export function PostAttachments({attachments,moderation=false}:{attachments:PublicAttachment[];moderation?:boolean}){
 return <div className={reading.mediaGroup} role="group" aria-label={moderation?'Attachments for private moderation review':'Post attachments'}>{attachments.map((item,index)=>item.kind==='image'?<PostImages key={item.id} images={[item]} indexOffset={index} moderation={moderation}/>:<Video key={item.id} item={item} moderation={moderation}/>)}</div>;
}
function Video({item,moderation}:{item:Extract<PublicAttachment,{kind:'video'}>;moderation:boolean}){
 const [failed,setFailed]=useState(false),[attempt,setAttempt]=useState(0);
 const url=`/api/${moderation?'moderation/':''}videos/${item.id}`;
 return <figure className={reading.videoFigure}><video key={attempt} controls playsInline preload="none" poster={`${url}/poster`} width={item.width} height={item.height} style={{display:'block',width:'100%',height:'auto',maxHeight:'70vh',aspectRatio:`${item.width}/${item.height}`}} aria-label={item.alt} onError={()=>setFailed(true)}><source src={url} type="video/mp4"/>{item.transcript&&<track kind="captions" src={`${url}/captions`} srcLang="und" label="Contributor transcript (full clip)"/>}Video playback is unavailable in this browser.</video><figcaption className={reading.mediaCaption}>{item.alt}</figcaption>{failed&&<p role="status">Video is unavailable. <button className={`${styles.button} ${styles.secondary}`} type="button" onClick={()=>{setFailed(false);setAttempt(n=>n+1);}}>Retry video</button></p>}{item.transcript&&<details><summary>Contributor-provided transcript</summary><p className={styles.body}>{item.transcript}</p><p>This transcript is also available as one full-clip text track. It is not synchronized captions.</p></details>}</figure>;
}
