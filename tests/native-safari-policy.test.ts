import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';import test from 'node:test';import {nativeTab,nativeTarget,diagnosticText,nativeReadinessScript,nativeRoute,diagnosticPath} from '../scripts/native-safari-policy';
test('native cleanup preserves exact returned tab prefix and rejects ambiguous handles',()=>{const handle='page-12345678-1234-1234-1234-123456789abc';assert.equal(nativeTab({handle}),handle);for(const value of [null,{},'12345678-1234-1234-1234-123456789abc',{handle:'12345678-1234-1234-1234-123456789abc'},{handle:'personal-tab'}])assert.throws(()=>nativeTab(value));});
test('native target is only the owned loopback port and diagnostics discard URL query data',()=>{assert.equal(nativeTarget('http://127.0.0.1:12345'),'http://127.0.0.1:12345');assert.equal(nativeTarget('https://127.0.0.1:12345'),'https://127.0.0.1:12345');for(const u of ['synthetic-private-token','https://example.com','http://localhost:1234','http://127.0.0.1','http://user:secret@127.0.0.1:1234','http://127.0.0.1:1234/?token=secret'])assert.throws(()=>nativeTarget(u));assert.equal(diagnosticText('Fetch https://127.0.0.1:1234/api/me?token=private failed'),'Fetch [ORIGIN]/api/me failed');});


test('native readiness waits for the requested visible route and cleans observers on success or deadline',async()=>{
 for(const completes of [true,false]){
  let changed=()=>{},visible=false,disconnected=false;
  const location={pathname:'/feed'},listeners=new Set<string>();
  const events={addEventListener:(name:string)=>listeners.add(name),removeEventListener:(name:string)=>listeners.delete(name)};
  const document={...events,documentElement:{scrollWidth:320},visibilityState:'visible',querySelectorAll:()=>[{textContent:'Rooms',getClientRects:()=>visible?[{}]:[]}]};
  const promise=runInNewContext('(async()=>{'+nativeReadinessScript('/rooms',100)+'})()',{
   document,location,innerWidth:320,window:events,setTimeout,clearTimeout,
   MutationObserver:class{constructor(callback:()=>void){changed=callback;}observe(){}disconnect(){disconnected=true;}},
  }) as Promise<{path:string;ready:boolean;overflow:boolean}>;
  let settled=false;void promise.then(()=>{settled=true;});await Promise.resolve();assert.equal(settled,false);
  location.pathname='/rooms';changed();await Promise.resolve();assert.equal(settled,false,'hidden heading must not pass');
  if(completes){visible=true;changed();}
  const result=await promise;assert.equal(result.ready,completes);assert.equal(result.overflow,false);assert.equal(disconnected,true);assert.equal(listeners.size,0);
 }
 assert.throws(()=>nativeReadinessScript('/unknown'));assert.throws(()=>nativeReadinessScript('/feed',8001));
});


test('native redirect wait observes only the owned browser URL and never retries failed commands',async()=>{
 const base='http://127.0.0.1:12345';let reads=0;
 const result=await nativeRoute(async()=>({url:base+(++reads>250?'/sign-in':'/saved')}),base,'/sign-in');
 assert.equal(result.observations,251,'fast observations must not exhaust a fake time budget');
 for(const value of [{url:'http://127.0.0.1:12346/sign-in'},{url:'http://private:secret@127.0.0.1:12345/sign-in'},{url:'invalid'},null])await assert.rejects(nativeRoute(async()=>value,base,'/sign-in'));
 let failures=0;await assert.rejects(nativeRoute(async()=>{failures++;throw Error('Native driver ended');},base,'/sign-in'),/Native driver ended/);assert.equal(failures,1);
 await assert.rejects(nativeRoute(async()=>{await new Promise(resolve=>setTimeout(resolve,5));return {url:base+'/saved'};},base,'/sign-in',1),/condition deadline/);
});


test('diagnostic paths redact full canonical UUIDs before truncation and omit queries',()=>{
 const id='12345678-1234-1234-1234-123456789abc';
 assert.equal(diagnosticPath('/api/insider/'+id+'?token=private'),'/api/insider/[id]');
 assert.equal(diagnosticText('Fetch https://127.0.0.1:1234/api/insider/'+id+'?token=private failed'),'Fetch [ORIGIN]/api/insider/[id] failed');
 assert.equal(diagnosticPath('/_next/static/file.js?token=private'),'/_next/*');assert.equal(diagnosticPath('https://bad host/secret'),'[invalid-path]');assert.ok(diagnosticPath('/'+('a'.repeat(300))).length<=250);
});

test('native dynamic readiness safely encodes exact headings and nested owned paths',async()=>{
 const path='/posts/12345678-1234-1234-1234-123456789abc',heading='Synthetic "author" </script>';
 const state=await runInNewContext('(async()=>{'+nativeReadinessScript(path,100,heading)+'})()',{
  location:{pathname:path},innerWidth:320,setTimeout,clearTimeout,
  window:{addEventListener(){},removeEventListener(){}},
  document:{documentElement:{scrollWidth:320},visibilityState:'visible',querySelectorAll:()=>[{textContent:heading,getClientRects:()=>[{}]}],addEventListener(){},removeEventListener(){}},
  MutationObserver:class{observe(){}disconnect(){}},
 });
 assert.equal(state.ready,true);assert.equal(state.path,path);
 await nativeRoute(async()=>({url:'https://127.0.0.1:12345'+path}),'https://127.0.0.1:12345',path);
 for(const invalid of ['//example.com','/posts?id=secret','/posts#secret','/posts/../saved']){
  assert.throws(()=>nativeReadinessScript(invalid,100,heading));
  await assert.rejects(nativeRoute(async()=>({url:'https://127.0.0.1:12345/feed'}),'https://127.0.0.1:12345',invalid,1));
 }
 assert.throws(()=>nativeReadinessScript(path,100,'x'.repeat(201)));
});
