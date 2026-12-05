"use client";
import Link from "next/link";
import Form from "next/form";
import { usePathname } from "next/navigation";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, BarChart3, Bell, Bookmark, Building2, Compass, House, Layers3, List, LockKeyhole, Menu, MessagesSquare, Search as SearchIcon } from "lucide-react";
import type { PublicRoom } from "@/types/public";
import { Brand } from "./brand";
import { ThemeControl } from "./theme";
import styles from "./app-navigation.module.css";
export type NavigationState={kind:"member";username:string}|{kind:"guest"|"onboarding"|"unavailable"};
const destinations = [
 {href:"/feed",label:"Feed",Icon:House},
 {href:"/pulse",label:"Daily Pulse",Icon:BarChart3},
 {href:"/stories",label:"Stories",Icon:Layers3},
 {href:"/explore",label:"Explore",Icon:Compass},
 {href:"/interviews",label:"Interviews",Icon:MessagesSquare},
 {href:"/insider",label:"Insider",Icon:LockKeyhole},
 {href:"/companies",label:"Companies",Icon:Building2},
] as const;
const discovery = {
 "/feed": [["/rooms","Find a Room"],["/interviews","Browse interview experiences"],["/explore","Search public discussions"]],
 "/rooms": [["/explore?type=fields","Explore professional fields"],["/feed","Read the latest posts"]],
 "/explore": [["/rooms","Browse by field"],["/interviews","Search interview experiences"]],
 "/interviews": [["/companies","View reviewed company pages"],["/rooms/waiting-room","Visit the Waiting Room"]],
 "/companies": [["/interviews","Read interview experiences"],["/explore","Search community discussions"]],
} as const;
const authenticationPages = new Set(["/sign-in","/sign-up","/forgot-password","/verify-email","/reset-password","/onboarding"]);
function Search({mobile=false}:{mobile?:boolean}) {
 return <Form action="/explore" prefetch={false} role="search" className={mobile?styles.mobileSearch:styles.search}><SearchIcon size={17} aria-hidden="true"/><input type="search" name="q" maxLength={80} aria-label="Search public posts and profiles" placeholder="Search public posts and profiles"/><button type="submit" aria-label="Search public posts and profiles">Search</button></Form>;
}
export function AppNavigation({initial,rooms=[],children,contentClassName,contextual=false}:{initial:NavigationState;rooms?:PublicRoom[];children?:React.ReactNode;contentClassName?:string;contextual?:boolean}){
 const pathname=usePathname();const[state,setState]=useState(initial),[expanded,setExpanded]=useState(false);
 const drawer=useRef<HTMLDialogElement>(null),opener=useRef<HTMLButtonElement>(null),header=useRef<HTMLElement>(null),main=useRef<HTMLElement>(null),sidebar=useRef<HTMLElement>(null);
 const navigating=useRef(false),restoreOnClose=useRef(true),previousPath=useRef(pathname);const community=children!==undefined&&!authenticationPages.has(pathname);const menuId=useId();
 const context = contextual ? discovery[pathname as keyof typeof discovery] : undefined;
 // Keep the existing session-change and account-response generation checks.
 useEffect(()=>{const controller=new AbortController();let sequence=0;
  function refreshAccount(){const request=++sequence;
   fetch("/api/me",{cache:"no-store",signal:controller.signal}).then(async response=>{
    if(response.status===401)return {kind:"guest"} as NavigationState;if(!response.ok)return {kind:"unavailable"} as NavigationState;
    const data=await response.json();if(typeof data.username==="string"&&/^[A-Za-z0-9][A-Za-z0-9_]{2,29}$/.test(data.username))return {kind:"member",username:data.username} as NavigationState;
    return {kind:data.onboardingRequired===true?"onboarding":"unavailable"} as NavigationState;
   }).then(value=>{if(!controller.signal.aborted&&request===sequence)setState(value);}).catch(()=>{if(!controller.signal.aborted&&request===sequence)setState({kind:"unavailable"});});
  }
  const visible=()=>{if(document.visibilityState==="visible")refreshAccount();};
  refreshAccount();window.addEventListener("unlinked:session-changed",refreshAccount);window.addEventListener("focus",refreshAccount);document.addEventListener("visibilitychange",visible);
  return()=>{controller.abort();window.removeEventListener("unlinked:session-changed",refreshAccount);window.removeEventListener("focus",refreshAccount);document.removeEventListener("visibilitychange",visible);};
 },[pathname]);
 useLayoutEffect(()=>{
  if(previousPath.current===pathname)return;previousPath.current=pathname;drawer.current?.close();
  for(const container of [sidebar.current,drawer.current])container?.querySelectorAll('details').forEach(item=>{item.open=false;});
  if(navigating.current){(main.current??document.getElementById('app-main'))?.focus({preventScroll:true});navigating.current=false;}
 },[pathname]);
 useEffect(()=>{
  if(!community)return;const desktop=matchMedia('(min-width: 1000px)');const resize=()=>{if(desktop.matches)drawer.current?.close();};desktop.addEventListener('change',resize);return()=>desktop.removeEventListener('change',resize);
 },[community]);
 const active=(href:string,section=false)=>pathname===href?'page' as const:pathname.startsWith(`${href}/`)||section?'location' as const:undefined;
 function routeClick(event:React.MouseEvent<HTMLElement>){
  const link=event.target instanceof Element?event.target.closest('a'):null;
  if(!link||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  navigating.current=link.pathname!==pathname;restoreOnClose.current=!navigating.current;drawer.current?.close();
 }
 function navigation(mobile=false){return <nav className={styles.nav} aria-label="Application" onClickCapture={routeClick}>
  {mobile&&<Search mobile/>}
  <div className={styles.destinations}>
   {destinations.map(({href,label,Icon})=><Link key={href} href={href} prefetch={href==="/insider" || href==="/pulse" ? false : undefined} aria-current={active(href,href==="/feed"&&pathname.startsWith('/posts/'))}><Icon size={17} strokeWidth={1.7} aria-hidden="true"/>{label}</Link>)}
   {state.kind==='member'&&<><Link href="/notifications" prefetch={false} aria-current={active('/notifications')}><Bell size={17} aria-hidden="true"/>Notifications</Link><Link href="/saved" prefetch={false} aria-current={active('/saved')}><Bookmark size={17} aria-hidden="true"/>Saved</Link><Link href="/my-posts" prefetch={false} aria-current={active('/my-posts')}><List size={17} aria-hidden="true"/>My activity</Link></>}
  </div>
  <section className={styles.roomLinks} aria-label="Rooms"><Link className={styles.groupTitle} href="/rooms" aria-current={active('/rooms')}>Rooms</Link>{(pathname==="/rooms"||pathname.startsWith("/rooms/"))&&rooms.map(room=><Link key={room.id} href={`/rooms/${room.slug}`} aria-current={active(`/rooms/${room.slug}`)}>{room.name}</Link>)}</section>
  <details className={styles.account}><summary>{state.kind==='member'?`@${state.username}`:'Your account'}</summary><div>
   {state.kind==='member'?<><Link href={`/u/${state.username.toLowerCase()}`} aria-current={active(`/u/${state.username.toLowerCase()}`)}>Public profile</Link><Link href="/me" prefetch={false} aria-current={active('/me')}>Your space</Link><Link href="/settings/profile" prefetch={false} aria-current={active('/settings/profile')}>Profile settings</Link><Link href="/settings/account" prefetch={false} aria-current={active('/settings/account')}>Account settings</Link></>:state.kind==='guest'?<><Link href="/sign-in" prefetch={false} aria-current={active('/sign-in')}>Sign in</Link><Link href="/sign-up" prefetch={false} aria-current={active('/sign-up')}>Create an account</Link></>:state.kind==='onboarding'?<><Link href="/onboarding" prefetch={false} aria-current={active('/onboarding')}>Choose your username</Link><Link href="/settings/account" prefetch={false}>Account settings</Link></>:<Link href="/me" prefetch={false}>Account services unavailable</Link>}
   {process.env.NODE_ENV !== "production" && <Link href="/preview">Local preview</Link>}
  </div></details>
 </nav>;}
 return <>
  <header ref={header} className={`${styles.header} ${community?styles.communityHeader:''}`}><a className={styles.skip} href="#app-main">Skip to content</a><div className={styles.identity}><Brand signedIn={state.kind === "member" || state.kind === "onboarding"}/><span>Beta</span></div>{community&&<Search/>}<div className={styles.headerControls}><ThemeControl/><button ref={opener} type="button" className={styles.menuButton} aria-label="Menu" aria-controls={menuId} aria-expanded={expanded} onClick={()=>{if(!drawer.current?.open){navigating.current=false;restoreOnClose.current=true;drawer.current?.showModal();setExpanded(true);}}}><Menu size={17} aria-hidden="true"/><span>Menu</span></button></div><noscript><details className={styles.fallback}><summary>Menu</summary>{navigation(true)}</details></noscript></header>
  {children!==undefined&&(community?
   <div className={`${styles.layout} ${context?styles.hasContext:''}`}>
    <aside ref={sidebar} className={styles.sidebar}>{navigation()}</aside>
    <main ref={main} id="app-main" tabIndex={-1} className={contentClassName}>{children}</main>
    {context&&<aside className={styles.context} aria-label="Discover"><h2>Discover</h2><ul>{context.map(([href,label])=><li key={href}><Link href={href}>{label}<ArrowUpRight size={15} aria-hidden="true"/></Link></li>)}</ul></aside>}
   </div>:<main ref={main} id="app-main" tabIndex={-1} className={`${contentClassName??""} ${styles.authMain}`}>{children}</main>)}
  <dialog ref={drawer} id={menuId} className={styles.drawer} aria-labelledby={`${menuId}-title`} onClick={event=>{if(event.target===event.currentTarget){const r=event.currentTarget.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)event.currentTarget.close();}}} onClose={()=>{setExpanded(false);if(restoreOnClose.current)(opener.current?.getClientRects().length?opener.current:header.current?.querySelector<HTMLAnchorElement>('a.brand'))?.focus({preventScroll:true});}}>
   <div className={styles.drawerHeading}><h2 id={`${menuId}-title`}>Navigation</h2><button type="button" onClick={()=>drawer.current?.close()}>Close menu</button></div>{navigation(true)}
  </dialog>
 </>;
}
