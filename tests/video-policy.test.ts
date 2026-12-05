import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {attachmentInputs,videoRange,validatedVideoResult,mp4Signature,transcriptVtt} from '../src/lib/video-policy';
import {validatePostInput} from '../src/lib/post-policy';
import {videoSettings,videoStore} from '../scripts/video-store';
test('mixed posts reject forged ownership, duplicate attachments and excessive videos',()=>{
 const video={kind:'video',id:randomUUID(),alt:'Synthetic video',transcript:'Synthetic transcript'};
 assert.equal(validatePostInput({roomSlug:'dev-room',title:'Synthetic video',body:'',attachments:[video]}).attachments?.length,1);
 for(const attachments of [[video,video],[video,{...video,id:randomUUID()}],[{...video,ownerId:randomUUID()}],[{...video,alt:''}],[{...video,transcript:'a'.repeat(5001)}]])assert.throws(()=>attachmentInputs(attachments));
 assert.throws(()=>validatePostInput({roomSlug:'dev-room',title:'x',body:'',images:[{id:randomUUID(),alt:'x'}],attachments:[video]}));
});
test('video ranges support complete, suffix and partial requests with safe integer bounds',()=>{
 assert.deepEqual(videoRange(null,100),{start:0,end:99,partial:false});assert.deepEqual(videoRange('bytes=0-1',100),{start:0,end:1,partial:true});assert.deepEqual(videoRange('bytes=-20',100),{start:80,end:99,partial:true});assert.deepEqual(videoRange('bytes=90-',100),{start:90,end:99,partial:true});
 for(const input of ['bytes=100-','bytes=3-2','bytes=-0','bytes=0-1,2-3','bytes=999999999999999999-','bytes=-','items=0-3'])assert.throws(()=>videoRange(input,100),RangeError);
});
test('video result validation rejects untrusted metadata, resource measurements and private fields',()=>{
 const value={width:320,height:180,durationMs:3000,hasAudio:true,bytes:1000,posterBytes:100,sha256:'a'.repeat(64),posterSha256:'b'.repeat(64),metrics:{cpuMicroseconds:1000,memoryPeakBytes:40000000,wallSeconds:1},controllerWallSeconds:1.2};
 assert.equal(validatedVideoResult(value).bytes,1000);
 for(const bad of [{...value,accountId:randomUUID()},{...value,width:1280},{...value,durationMs:11000},{...value,metrics:{...value.metrics,content:'secret'}},{...value,metrics:{...value.metrics,memoryPeakBytes:268435457}},{...value,sha256:'wrong'}])assert.throws(()=>validatedVideoResult(bad));
});
test('MP4 signatures are content checks and never accept a declared filename alone',()=>{
 assert.equal(mp4Signature(Buffer.from('0000ftypisom')),true);assert.equal(mp4Signature(Buffer.from('<svg>fake.mp4</svg>')),false);assert.equal(mp4Signature(Buffer.from('0000ftypqt  ')),false);
});
test('video opt-in cannot enable production or remote development storage',()=>{
 const env={NODE_ENV:'production',AUTH_BASE_URL:'http://127.0.0.1:3000',MEDIA_STORAGE_PROVIDER:'local',VIDEO_PROCESSING_ENABLED:'local'};
 assert.throws(()=>videoSettings('development',env));assert.throws(()=>videoSettings('development',{...env,NODE_ENV:'development',AUTH_BASE_URL:'https://example.com'}));
});
test('video storage isolates quarantine, immutable outputs, keys and symlinks',async()=>{
 const directory=`.tmp/media-test-${randomUUID()}`;const env={NODE_ENV:'test',AUTH_BASE_URL:'http://127.0.0.1:3000',MEDIA_STORAGE_PROVIDER:'local',MEDIA_TEST_STORAGE_DIR:directory};
 const outside=await mkdtemp(resolve('.tmp/video-store-outside-'));
 try{const store=await videoStore('test',env),key=randomUUID();const lease=await store.lease();await assert.rejects(store.cleanupLease());await lease();const exclusive=await store.cleanupLease();await assert.rejects(store.lease());await exclusive();await store.put(key,'source',Buffer.from('synthetic private original'));assert.equal((await store.get(key,'source')).toString(),'synthetic private original');await assert.rejects(store.get(key,'video'));await assert.rejects(store.put(key,'source',Buffer.from('changed')));await assert.rejects(store.get('../../.env','source'));
 const link=randomUUID();await writeFile(join(outside,'sentinel'),'do not modify',{mode:0o600});await symlink(join(outside,'sentinel'),resolve(directory,`video-${link}.mp4`));await assert.rejects(store.get(link,'video'));await store.remove(link,'video');await store.remove(key,'source');await store.remove(key,'source');
 }finally{await rm(directory,{recursive:true,force:true});await rm(outside,{recursive:true,force:true});}
});

test('contributor transcript tracks cannot inject WebVTT cues, markup or style blocks',()=>{const v=transcriptVtt('Hello\r\rSTYLE\r<script>\n00:00:01.000 --> 00:00:02.000',3000);assert.match(v,/^WEBVTT\n\n00:00:00.000 --> 00:00:03.000/);assert.ok(!v.includes('<script>'));assert.equal(v.match(/ --> /g)?.length,1);assert.ok(!v.includes('\n\nSTYLE'));assert.throws(()=>transcriptVtt('',3000));});
