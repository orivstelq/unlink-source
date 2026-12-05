// Independent public-page packaged-asset probes, not authentication/navigation tests.
import assert from 'node:assert/strict';
import {chromium,webkit,expect} from '@playwright/test';
import fs from 'node:fs/promises';
const [base,output]=process.argv.slice(2),url=new URL(base);
assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');assert.match(output,/^\.tmp\/phase-2i5\/browser-[a-f0-9]{12}$/);
await fs.mkdir(output,{recursive:true,mode:0o700});
const results=[];
for(const [engine,type,width] of [['chromium',chromium,1440],['webkit',webkit,390]]){
 const browser=await type.launch();
 try{for(const theme of ['light','dark'])for(const path of ['/','/feed','/rooms','/sign-in','/sign-up','/forgot-password']){
  const context=await browser.newContext({viewport:{width,height:900},colorScheme:theme,reducedMotion:'reduce'});
  const diagnostics={errors:[],failedAssets:[],requestFailures:[]};
  try{
   await context.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
   const page=await context.newPage();
   page.on('pageerror',e=>diagnostics.errors.push(e.message));
   page.on('requestfailed',r=>diagnostics.requestFailures.push({url:r.url(),failure:r.failure()}));
   page.on('response',r=>{if(r.url().includes('/_next/')&&r.status()>=400)diagnostics.failedAssets.push(r.status());});
   const response=await page.goto(base+path);assert.equal(response.status(),200,path);await expect(page.getByRole('heading',{level:1})).toBeVisible();await page.evaluate(()=>document.fonts.ready);
   await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),path+' overflow');
   await page.screenshot({path:`${output}/${engine}-${theme}-${path==='/'?'home':path.slice(1)}.png`,fullPage:true});
   assert.deepEqual(diagnostics.errors,[]);assert.deepEqual(diagnostics.failedAssets,[]);
   results.push({engine,theme,path,status:'PASS'});
  }finally{
   await fs.writeFile(`${output}/${engine}-${theme}-${path==='/'?'home':path.slice(1)}-diagnostics.json`,JSON.stringify(diagnostics,null,2));
   await context.close();
  }
 }}finally{await browser.close();}
}
await fs.writeFile(output+'/results.json',JSON.stringify(results,null,2));console.log(JSON.stringify({checks:results.length,result:'PASS',screenshots:output}));
