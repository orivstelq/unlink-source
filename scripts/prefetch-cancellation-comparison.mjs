/** Bounded synthetic Next production comparison; no DB, TLS exceptions, cookies or application patches. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createServer,request as httpRequest} from 'node:http';
import {once} from 'node:events';
import {chromium,webkit,expect} from '@playwright/test';

const args=process.argv.slice(2);assert.ok(args.length===1||args.length===2);assert.equal(args[0],'--confirm-synthetic-comparison');assert.ok(args[1]===undefined||args[1]==='--completion-control-only');const arms=args[1]?['C']:['A','B','C'];
process.umask(0o077);
const repo=process.cwd(),id=randomBytes(6).toString('hex'),output=resolve('.tmp/phase-2w/comparison-'+id),app=join(output,'app');
await mkdir(join(app,'app/case/[arm]'),{recursive:true});await mkdir(join(app,'app/target'),{recursive:true});
const env={PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,NODE_ENV:'production',NEXT_TELEMETRY_DISABLED:'1'};
const versions=Object.fromEntries(await Promise.all(['next','react','react-dom'].map(async n=>[n,JSON.parse(await readFile(join(repo,'node_modules',n,'package.json'),'utf8')).version])));
await writeFile(join(app,'package.json'),JSON.stringify({name:'unlink-prefetch-synthetic',private:true,type:'module',dependencies:versions}));
await writeFile(join(app,'next.config.mjs'),`export default {turbopack:{root:${JSON.stringify(repo)}},outputFileTracingRoot:${JSON.stringify(repo)}};`);
await writeFile(join(app,'app/layout.js'),`export default function Layout({children}){return <html lang="en"><body>{children}</body></html>}`);
await writeFile(join(app,'app/links.js'),`'use client';import Link from 'next/link';import {useEffect} from 'react';export default function Links({disabled}){useEffect(()=>{window.__fixtureReady=true;fetch('/api/me',{cache:'no-store'}).then(r=>{window.__guestStatus=r.status});},[]);return <Link href="/target" prefetch={disabled?false:undefined}>Synthetic destination</Link>}`);
await writeFile(join(app,'app/case/[arm]/page.js'),`import Links from '../../links';export function generateStaticParams(){return ['A','B','C'].map(arm=>({arm}))}export default async function Page({params}){const {arm}=await params;return <main><h1>Synthetic source</h1><Links disabled={arm==='B'}/></main>}`);
await writeFile(join(app,'app/target/page.js'),`export default function Page(){return <main><h1>Synthetic destination</h1><p>No private data exists in this fixture.</p></main>}`);
const rows=[],result={id,versions,scope:'Synthetic guest HTTP only; not native Safari or real authentication acceptance',routing:'none; no Playwright interception',repetitions:2,arms,rows,staging:'NO_GO',production:'NO_GO'};
let child,proxy,current,backendPort,failed=false,serverLog='';const sockets=new Set();
const next=join(repo,'node_modules/next/dist/bin/next');
async function command(args,log){const p=spawn(process.execPath,[next,...args],{cwd:app,env,stdio:['ignore','pipe','pipe']});let text='';p.stdout.on('data',b=>text+=b);p.stderr.on('data',b=>text+=b);const timer=setTimeout(()=>p.kill('SIGTERM'),120000);try{const [code]=await once(p,'exit');await writeFile(join(output,log),text);assert.equal(code,0,log);}finally{clearTimeout(timer);}}
const deadline=(promise,label,ms=8000)=>new Promise((accept,reject)=>{const timer=setTimeout(()=>reject(Error(label+' deadline')),ms);promise.then(v=>{clearTimeout(timer);accept(v)},e=>{clearTimeout(timer);reject(e)});});
const pathOf=url=>{const p=new URL(url,'http://127.0.0.1').pathname;return p.startsWith('/_next/')?'/_next/*':p;};
try{
 await command(['build'],'build.log');
 child=spawn(process.execPath,[next,'start','--hostname','127.0.0.1','--port','0'],{cwd:app,env,stdio:['ignore','pipe','pipe']});
 await deadline(new Promise((accept,reject)=>{const data=b=>{serverLog+=b;const m=serverLog.match(/http:\/\/127\.0\.0\.1:(\d+)/);if(m)backendPort=Number(m[1]);if(backendPort&&serverLog.includes('Ready in'))accept();};child.stdout.on('data',data);child.stderr.on('data',data);child.once('exit',()=>reject(Error('Next fixture exited before ready')));}), 'fixture startup',20000);
 proxy=createServer((req,res)=>{
  const row=current;if(!row){res.writeHead(503);res.end();return;}
  const event={type:'server-receipt',id:++row.serverSequence,time:Date.now(),method:req.method,path:pathOf(req.url),rsc:req.headers.rsc==='1',prefetch:req.headers['next-router-prefetch']==='1'};row.events.push(event);
  if(req.headers.cookie){row.securityFailure='Unexpected cookie';res.writeHead(403);res.end();return;}
  res.on('close',()=>row.events.push({type:'server-close',id:event.id,time:Date.now(),completed:res.writableFinished}));
  if(event.path==='/api/me'){res.writeHead(401,{'content-type':'application/json','cache-control':'no-store','x-unlink-probe-id':String(event.id)});res.end('{"fixture":"guest"}');return;}
  const forward=()=>{
   if(res.destroyed){row.events.push({type:'not-forwarded-after-client-close',id:event.id,time:Date.now()});return;}
   row.events.push({type:'upstream-start',id:event.id,time:Date.now()});
   const upstream=httpRequest({hostname:'127.0.0.1',port:backendPort,path:req.url,method:req.method,headers:{...req.headers,host:'127.0.0.1:'+backendPort}},reply=>{row.events.push({type:'server-response',id:event.id,time:Date.now(),status:reply.statusCode});res.writeHead(reply.statusCode,{...reply.headers,'x-unlink-probe-id':String(event.id)});reply.pipe(res);});
   upstream.on('error',()=>{row.events.push({type:'upstream-error',id:event.id,time:Date.now()});if(!res.headersSent)res.writeHead(503);res.end();});res.on('close',()=>upstream.destroy());req.pipe(upstream);
  };
  if(event.path==='/target'&&event.rsc&&event.prefetch&&!row.prefetchReleased){row.held.push({id:event.id,release:forward});row.pendingReceived();}else forward();
 });proxy.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});await new Promise(ok=>proxy.listen(0,'127.0.0.1',ok));const base='http://127.0.0.1:'+proxy.address().port;
 for(const [engine,type] of [['webkit',webkit],['chromium',chromium]]){
  const browser=await type.launch();try{for(let repetition=1;repetition<=2;repetition++)for(const arm of arms){
   const row={engine,repetition,arm,events:[],console:[],pageErrors:[],serverSequence:0,collection:'STARTED',functional:'NOT TESTED',held:[]};current=row;let receive;const received=new Promise(ok=>receive=ok);row.pendingReceived=receive;
   const context=await browser.newContext({viewport:{width:1200,height:900},colorScheme:'light',reducedMotion:'reduce',serviceWorkers:'block'});
   try{
    await context.addInitScript(()=>{let sequence=0;for(const event of ['pagehide','pageshow'])addEventListener(event,()=>console.debug('unlink-fixture:'+JSON.stringify({event,time:Date.now(),sequence:++sequence,document:performance.timeOrigin,visibility:document.visibilityState})));});
    const page=await context.newPage();page.setDefaultTimeout(8000);page.setDefaultNavigationTimeout(8000);const requests=new Map();let requestSequence=0;const settled=new Set();
    page.on('console',m=>{const text=m.text().replaceAll(base,'[ORIGIN]');if(text.startsWith('unlink-fixture:'))row.events.push({type:'lifecycle',...JSON.parse(text.slice(15))});else row.console.push({time:Date.now(),type:m.type(),text:text.slice(0,500)});});
    page.on('pageerror',e=>row.pageErrors.push({time:Date.now(),message:e.message.replaceAll(base,'[ORIGIN]').slice(0,500)}));
    page.on('request',r=>{const rid=++requestSequence;requests.set(r,rid);row.events.push({type:'browser-start',id:rid,time:Date.now(),method:r.method(),path:pathOf(r.url()),rsc:r.headers().rsc==='1',prefetch:r.headers()['next-router-prefetch']==='1'});});
    page.on('response',r=>row.events.push({type:'browser-response',id:requests.get(r.request()),time:Date.now(),path:pathOf(r.url()),status:r.status(),serverId:r.headers()['x-unlink-probe-id']??null}));
    for(const name of ['requestfinished','requestfailed'])page.on(name,r=>{settled.add(requests.get(r));row.events.push({type:name,id:requests.get(r),time:Date.now(),path:pathOf(r.url()),reason:r.failure()?.errorText??null});});
    assert.equal((await page.goto(base+'/case/'+arm)).status(),200);await expect(page.getByRole('heading',{name:'Synthetic source'})).toBeVisible();await page.waitForFunction(()=>window.__fixtureReady&&window.__guestStatus===401);
    await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
    if(arm!=='B')await deadline(received,'automatic prefetch start');else assert.equal(row.held.length,0,'Disabled link must not prefetch');
    if(arm==='C'){
     const finished=page.waitForEvent('requestfinished',{predicate:r=>pathOf(r.url())==='/target'&&r.headers()['next-router-prefetch']==='1'});row.prefetchReleased=true;for(const held of row.held)held.release();await finished;await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));const prefetches=row.events.filter(e=>e.type==='browser-start'&&e.prefetch&&e.path==='/target');assert.ok(prefetches.length>0);assert.ok(prefetches.every(e=>settled.has(e.id)),'Every observed prefetch must finish before C navigation');assert.equal(row.events.filter(e=>e.type==='requestfailed'&&prefetches.some(p=>p.id===e.id)).length,0);row.prefetchCompletionBarrier='All observed route-prefetch requests finished; no global network-idle assumption';
    }
    row.events.push({type:'navigation-start',time:Date.now(),pendingPrefetch:arm==='A'});const started=performance.now();assert.equal((await page.goto(base+'/target',{waitUntil:'domcontentloaded'})).status(),200);await expect(page.getByRole('heading',{name:'Synthetic destination',exact:true})).toBeVisible();row.navigationMs=performance.now()-started;
    if(arm==='A'){row.prefetchReleased=true;for(const held of row.held)held.release();}
    await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
    // A bounded settle barrier collects observable terminal events; it never retries an assertion.
    await page.waitForLoadState('networkidle');
    assert.equal(new URL(page.url()).pathname,'/target');assert.equal((await context.cookies()).length,0);assert.equal((await page.locator('body').innerText()).replace(/\s+/g,' ').trim(),'Synthetic destination No private data exists in this fixture.');assert.equal(row.securityFailure,undefined);
    row.functional='PASS';row.collection='COMPLETE';await page.screenshot({path:join(output,`${engine}-${arm}-${repetition}.png`)});
    row.strictPageErrors=row.pageErrors.length===0?'PASS':'FAIL';row.accessControlConsole=row.console.filter(c=>/access control/i.test(c.text)).length;row.strictErrorGate=row.strictPageErrors==='PASS'&&row.accessControlConsole===0?'PASS':'FAIL';if(row.strictErrorGate==='FAIL')failed=true;
   }catch(error){row.collection='FAILED';row.failure=String(error.message).replaceAll(base,'[ORIGIN]').slice(0,500);failed=true;}
   finally{await context.close();delete row.pendingReceived;delete row.held;rows.push(row);await writeFile(join(output,'results.json'),JSON.stringify(result,null,2));}
  }}finally{await browser.close();}
 }
 result.collection=rows.every(r=>r.collection==='COMPLETE')?'COMPLETE':'INCOMPLETE';
} catch(error){failed=true;result.failure=String(error.message).slice(0,500);}
finally{
 if(proxy){for(const s of sockets)s.destroy();await new Promise(ok=>proxy.close(ok));result.proxyCleanup='VERIFIED';}
 if(child){const exited=child.exitCode!==null?Promise.resolve():once(child,'exit');child.kill('SIGTERM');try{await deadline(exited,'owned Next shutdown');result.serverCleanup='VERIFIED';}catch{child.kill('SIGKILL');result.serverCleanup='FORCED; review required';failed=true;}}
 await writeFile(join(output,'server.log'),serverLog);result.strictResult=failed?'FAIL':'PASS';await writeFile(join(output,'results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({output,strictResult:result.strictResult,rows:rows.length,collection:result.collection,cleanup:[result.proxyCleanup,result.serverCleanup]}));
}
if(failed)process.exitCode=1;
