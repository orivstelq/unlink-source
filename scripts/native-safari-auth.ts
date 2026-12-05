/** Synthetic-account native acceptance only; no SQL credentials or account mappings enter Safari. */
import assert from 'node:assert/strict';
export type NativeAuthFixture={
 first:{email:string;password:string;username:string;profile:string};
 second:{email:string;password:string;username:string;profile:string};
 post:string;shelf:string;note:string;insider:string;
 expireSecond:()=>Promise<void>;deleteFirst:()=>Promise<void>;
};
type Driver={evaluate:(script:string)=>Promise<unknown>;navigate:(path:string,heading?:string)=>Promise<void>;ready:(path:string,heading?:string)=>Promise<void>;route:(path:string)=>Promise<void>;group:(name:string,run:()=>Promise<void>)=>Promise<void>};
export async function nativeAuthJourneys(driver:Driver,fixture:NativeAuthFixture){
 const {evaluate,navigate,ready,route,group}=driver;
 const status=(path:string)=>evaluate(`return await fetch(${JSON.stringify(path)},{cache:'no-store'}).then(r=>r.status);`);
 const actor=async(profile:string)=>assert.equal(await evaluate(`const r=await fetch('/api/me',{cache:'no-store'});const b=await r.json();return r.status===200&&b.id===${JSON.stringify(profile)};`),true,'Expected synthetic public persona');
 const login=async(account:NativeAuthFixture['first'])=>{
  await navigate('/sign-in');
  assert.equal(await evaluate(`const f=document.querySelector('main form');if(!f)return false;f.querySelector('input[name=email]').value=${JSON.stringify(account.email)};f.querySelector('input[name=password]').value=${JSON.stringify(account.password)};f.requestSubmit();return true;`),true);
  await route('/me');await ready('/me','@'+account.username);await actor(account.profile);
 };
 await group('native login A and secure-session persistence',async()=>{
  await login(fixture.first);await navigate('/saved','Saved, just for you.');await actor(fixture.first.profile);
  assert.equal(await evaluate("return /(?:^|;\\s*)(?:__Secure-)?better-auth\\.session_token=/.test(document.cookie);"),false,'Session cookie must be HttpOnly');
 });
 await group('native private A, public details and Insider boundaries',async()=>{
  assert.equal(await evaluate(`const r=await fetch('/api/me/saved?shelf='+${JSON.stringify(fixture.shelf)},{cache:'no-store'});return r.status===200&&(await r.text()).includes(${JSON.stringify(fixture.note)});`),true);
  assert.equal(await evaluate("const r=await fetch('/api/me/fields',{cache:'no-store'});return r.status===200&&(await r.json()).fields.length>0;"),true);
  assert.equal(await status('/api/insider/mine'),200);
  assert.equal(await evaluate(`const r=await fetch('/api/insider/'+${JSON.stringify(fixture.insider)},{cache:'no-store'});const t=await r.text();return r.status===200&&![${JSON.stringify(fixture.first.email)},${JSON.stringify(fixture.first.username)},${JSON.stringify(fixture.first.profile)}].some(v=>t.includes(v));`),true);
  assert.equal(await status('/api/posts/'+fixture.insider),404);
  await navigate('/posts/'+fixture.post,'Synthetic packaged runtime test');
  assert.equal(await evaluate(`const r=await fetch('/api/posts/'+${JSON.stringify(fixture.post)});const t=await r.text();return r.status===200&&!t.includes(${JSON.stringify(fixture.note)})&&!t.includes(${JSON.stringify(fixture.first.email)});`),true);
  for(const path of ['/api/moderation/queue','/api/community-management'])assert.equal(await status(path),403);
 });
 await group('native UI logout and guest protected-route denial',async()=>{
  await navigate('/me','@'+fixture.first.username);
  assert.equal(await evaluate("const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Sign out');if(!b)return false;b.click();return true;"),true);
  await route('/sign-in');await ready('/sign-in');assert.equal(await status('/api/me'),401);assert.equal(await status('/api/me/saved'),401);
  await navigate('/saved','Sign in');
 });
 await group('native login B, private isolation and reporting permission',async()=>{
  await login(fixture.second);assert.equal(await status('/api/me/saved?shelf='+fixture.shelf),404);
  assert.equal(await evaluate(`const r=await fetch('/api/me/saved',{cache:'no-store'});return r.status===200&&!(await r.text()).includes(${JSON.stringify(fixture.note)});`),true);
  assert.equal(await evaluate("const r=await fetch('/api/me/fields',{cache:'no-store'});return r.status===200&&(await r.json()).fields.length===0;"),true);
  assert.equal(await evaluate(`const r=await fetch('/api/insider/mine',{cache:'no-store'});return r.status===200&&!(await r.text()).includes(${JSON.stringify(fixture.insider)});`),true);
  assert.equal(await evaluate(`return await fetch('/api/posts/'+${JSON.stringify(fixture.post)}+'/reports',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({reason:'other',explanation:'Synthetic isolated Safari reporting fixture.'})}).then(r=>r.status);`),201);
  assert.equal(await status('/api/moderation/queue'),403);
 });
 await group('native expired-session denial',async()=>{
  await fixture.expireSecond();assert.equal(await status('/api/me'),401);assert.equal(await status('/api/me/fields'),401);await navigate('/saved','Sign in');
 });
 await group('native reauthentication and controlled account deletion',async()=>{
  await login(fixture.first);await navigate('/settings/account','Account settings');
  assert.equal(await evaluate("return document.querySelector('main').innerText.includes('Account deletion is not enabled in this environment.');"),true);
  assert.equal(await evaluate("return await fetch('/api/account/delete',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(r=>r.status);"),503);
  // Existing maintenance lifecycle function, confined to the known disposable A fixture.
  await fixture.deleteFirst();assert.equal(await status('/api/me'),401);assert.equal(await status('/api/me/saved'),401);assert.equal(await status('/api/posts/'+fixture.post),404);
 });
 await group('native post-deletion protected navigation',async()=>{
  await navigate('/saved','Sign in');assert.equal(await status('/api/me/fields'),401);
  assert.equal(await evaluate(`return !document.querySelector('main').innerText.includes(${JSON.stringify(fixture.note)});`),true);
 });
}
