'use client';
import Image from 'next/image';
import {useState} from 'react';
import type {PublicImage} from '@/lib/media-policy';
import styles from './community.module.css';
export function PostImages({images,moderation=false,indexOffset=0}:{images:PublicImage[];moderation?:boolean;indexOffset?:number}){
 return <div className={styles.images} role="group" aria-label={moderation?'Images for private moderation review':'Post images'}>{images.map((image,index)=><PostImage key={image.id} image={image} index={index+indexOffset} moderation={moderation}/>)}</div>;
}
function PostImage({image,index,moderation}:{image:PublicImage;index:number;moderation:boolean}){
 const [failed,setFailed]=useState(false),[attempt,setAttempt]=useState(0);
 return <figure style={{aspectRatio:`${image.width} / ${image.height}`}}>{failed?<div role="status"><p>Image {index+1} is unavailable.</p><button type="button" className={`${styles.button} ${styles.secondary}`} onClick={()=>{setFailed(false);setAttempt(n=>n+1);}}>Retry image {index+1}</button></div>:<Image key={attempt} src={`/api/${moderation?'moderation/':''}media/${image.id}`} width={image.width} height={image.height} alt={image.alt} unoptimized loading="lazy" onError={()=>setFailed(true)}/>}</figure>;
}
