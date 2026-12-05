/** Diagnostics only; never enables automation or changes certificate trust. */
export function nativeTab(result:unknown){
 if(!result||typeof result!=='object'||!('handle'in result)||typeof result.handle!=='string'||!/^page-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(result.handle))throw Error('Unrecognized owned Safari tab');
 return result.handle;
}
export function nativeTarget(value:string){let u:URL;try{u=new URL(value);}catch{throw Error('Invalid owned loopback target');}if(!['http:','https:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||!u.port||u.username||u.password||u.search||u.hash||u.pathname!=='/')throw Error('Only the owned loopback application is accepted');return u.origin;}
export function diagnosticPath(value:string){try{const p=new URL(value,'https://127.0.0.1').pathname;return p.startsWith('/_next/')?'/_next/*':p.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,'[id]').slice(0,250);}catch{return '[invalid-path]';}}
export function diagnosticText(value:string){return value.replace(/https?:\/\/[^\s"'<>]+/g,url=>'[ORIGIN]'+diagnosticPath(url)).slice(0,1000);}

/** Read browser-level URLs across a redirect; an old-document Promise cannot survive unload. */
export async function nativeRoute(readPage:()=>Promise<unknown>,target:string,path:string,timeoutMs=8000){
 const origin=nativeTarget(target);
 if(!/^\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]*$/i.test(path)||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>8000)throw Error('Invalid native route condition');
 const deadline=Date.now()+timeoutMs;let observations=0;
 do{
  const page=await readPage();observations++;
  if(!page||typeof page!=='object'||!('url'in page)||typeof page.url!=='string')throw Error('Native page information unavailable');
  let url:URL;try{url=new URL(page.url);}catch{throw Error('Invalid native page URL');}
  if(url.origin!==origin||url.username||url.password)throw Error('Native navigation left the owned origin');
  if(url.pathname===path)return {observations};
 }while(Date.now()<deadline);
 throw Error('Native route condition deadline');
}

/** Wait on actual route/render changes; a fast RPC count is not a time budget. */
export function nativeReadinessScript(path:string,timeoutMs=8000,expectedHeading?:string){
 const headings:Record<string,string>={'/feed':'Feed','/rooms':'Rooms','/explore':'Explore','/sign-in':'Sign in','/settings/interests':'Private interests'};
 const heading=expectedHeading??headings[path];if(!heading||heading.length>200||!/^\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]*$/i.test(path)||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>8000)throw Error('Invalid native readiness condition');
 return `return await new Promise(resolve=>{
  const state=()=>({path:location.pathname,ready:location.pathname===${JSON.stringify(path)}&&[...document.querySelectorAll('h1')].some(h=>h.getClientRects().length>0&&h.textContent?.trim()===${JSON.stringify(heading)}),width:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth,visibility:document.visibilityState});
  let timer;const finish=value=>{observer.disconnect();clearTimeout(timer);document.removeEventListener('visibilitychange',check);window.removeEventListener('popstate',check);resolve(value);};
  const check=()=>{const value=state();if(value.ready)finish(value);};
  const observer=new MutationObserver(check);observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,characterData:true});
  document.addEventListener('visibilitychange',check);window.addEventListener('popstate',check);timer=setTimeout(()=>finish(state()),${timeoutMs});check();
 });`;
}
