import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,symlink,stat} from 'node:fs/promises';
import {resolve} from 'node:path';
import sharp from 'sharp';
import {processImage} from '../src/lib/image-processing';
import {imageInputs,IMAGE_LIMITS} from '../src/lib/media-policy';
import {validatePostInput} from '../src/lib/post-policy';
import {localMediaStore,localMediaSettings} from '../scripts/media-store';
const pixel={create:{width:12,height:8,channels:3 as const,background:'#39281D'}};
test('video signatures cannot pass through the image pipeline, including a forged image MIME',async()=>{
 const mp4Header=Buffer.from('000000186674797069736f6d0000020069736f6d6d703432','hex');
 const webmHeader=Buffer.from('1a45dfa39f4286810142f7810142f2810442f381084282847765626d','hex');
 for(const input of [mp4Header,webmHeader])for(const mime of ['video/mp4','video/webm','image/jpeg','image/png','image/webp'])await assert.rejects(processImage(input,mime));
 const png=await sharp(pixel).png().toBuffer();
 await assert.rejects(processImage(png,'video/mp4'));
});
test('images use bounded explicit descriptions and opaque references; image-only bodies preserve title and reject ownership',()=>{
 const images=[{id:randomUUID(),alt:' A synthetic rectangle '}];
 assert.equal(validatePostInput({roomSlug:'dev-room',title:'An image',body:'',images}).body,'');
 assert.equal(imageInputs(images)[0].alt,'A synthetic rectangle');
 for(const input of [[],Array(5).fill(images[0]),[images[0],images[0]],[{...images[0],accountId:randomUUID()}],[{...images[0],alt:''}],[{...images[0],alt:'a'.repeat(301)}],[{...images[0],alt:'bad\0'}],[{...images[0],id:'../secret'}]])assert.throws(()=>imageInputs(input));
 assert.throws(()=>validatePostInput({roomSlug:'dev-room',title:'Title',body:''}));
 assert.throws(()=>validatePostInput({roomSlug:'dev-room',title:'Title',body:'',images,authorId:randomUUID()}));
});
test('real JPEG PNG and WebP are decoded into metadata-free bounded WebP, with EXIF and GPS removed',async()=>{
 for(const format of ['jpeg','png','webp'] as const){const source=await sharp(pixel).toFormat(format).toBuffer();const output=await processImage(source,`image/${format}`);const info=await sharp(output.data).metadata();assert.equal(info.format,'webp');assert.equal(info.width,12);assert.equal(info.height,8);assert.equal(info.exif,undefined);}
 const source=await sharp(pixel).withExif({IFD0:{Artist:'Synthetic EXIF marker'},IFD3:{GPSLatitudeRef:'N',GPSLatitude:'1/1 2/1 3/1',GPSLongitudeRef:'E',GPSLongitude:'4/1 5/1 6/1'}}).jpeg().toBuffer();assert.ok((await sharp(source).metadata()).exif);
 const output=await processImage(source,'image/jpeg'),info=await sharp(output.data).metadata();
 for(const field of ['exif','xmp','iptc','icc','orientation'] as const)assert.equal(info[field],undefined);
 assert.ok(!output.data.includes(Buffer.from('Synthetic EXIF marker')));
});
test('image signatures, strict decoding, input size, dimensions, pixels and animation reject dangerous inputs',async()=>{
 const png=await sharp(pixel).png().toBuffer();
 for(const [bytes,type] of [[png,'image/jpeg'],[Buffer.from('<svg onload="alert(1)"/>'),'image/png'],[Buffer.from('MZ executable'),'image/png'],[png.subarray(0,20),'image/png'],[Buffer.alloc(IMAGE_LIMITS.bytes+1),'image/png']] as const)await assert.rejects(processImage(bytes,type));
 const wide=await sharp({create:{width:8193,height:1,channels:3,background:'#FFFFFF'}}).png().toBuffer();await assert.rejects(processImage(wide,'image/png'));
 const bomb=await sharp({create:{width:5000,height:5000,channels:3,background:'#FFFFFF'}}).png().toBuffer();await assert.rejects(processImage(bomb,'image/png'));
 const frame=await sharp({create:{width:12,height:8,channels:3,background:'#FFFFFF'}}).png().toBuffer();const animated=await sharp([png,frame],{join:{animated:true}}).webp({loop:0,delay:[100,100]}).toBuffer();assert.equal((await sharp(animated).metadata()).pages,2);await assert.rejects(processImage(animated,'image/webp'));
 const source=await sharp({create:{width:3000,height:2,channels:3,background:'#FFFFFF'}}).png().toBuffer();assert.equal((await processImage(source,'image/png')).width,2048);
});
test('local storage fails closed in production, keeps test roots separate, refuses paths/symlinks/overwrites and is private',async()=>{
 const directory=`.tmp/media-test-${randomUUID()}`,env={NODE_ENV:'test',AUTH_BASE_URL:'http://127.0.0.1:1234',MEDIA_STORAGE_PROVIDER:'local',MEDIA_TEST_STORAGE_DIR:directory};
 assert.throws(()=>localMediaSettings('test',{...env,NODE_ENV:'production'}));assert.throws(()=>localMediaSettings('test',{...env,MEDIA_STORAGE_PROVIDER:''}));assert.throws(()=>localMediaSettings('test',{...env,MEDIA_TEST_STORAGE_DIR:'.secrets/community-media-development'}));assert.throws(()=>localMediaSettings('test',{...env,AUTH_BASE_URL:'https://remote.example'}));
 const store=await localMediaStore('test',env),key=randomUUID();
 try{await store.put(key,Buffer.from('synthetic'));assert.equal((await store.get(key)).toString(),'synthetic');assert.equal((await stat(resolve(directory))).mode&0o077,0);assert.equal((await stat(resolve(directory,`${key}.webp`))).mode&0o077,0);await assert.rejects(store.put(key,Buffer.from('overwrite')));await assert.rejects(store.get('../secret'));const linked=randomUUID();await symlink(resolve(directory,`${key}.webp`),resolve(directory,`${linked}.webp`));await assert.rejects(store.get(linked));await store.remove(key);await store.remove(key);await assert.rejects(store.get(key));}finally{await rm(directory,{recursive:true,force:true});}
 const parent=await mkdtemp(resolve('.tmp/media-link-'));const linked=`.tmp/media-test-${randomUUID()}`;try{await symlink(parent,resolve(linked));await assert.rejects(localMediaStore('test',{...env,MEDIA_TEST_STORAGE_DIR:linked}));}finally{await rm(linked,{force:true});await rm(parent,{recursive:true,force:true});}

});
