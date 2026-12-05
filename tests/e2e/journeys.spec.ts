import {syntheticVideos,processSyntheticVideoJobs} from '../video-fixtures';
import {approveSyntheticCompany} from '../company-fixtures';
import "dotenv/config";
import sharp from "sharp";
import { test, expect, chromium, webkit, devices, type Locator, type Page } from "@playwright/test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Client } from "pg";
import { databaseUrl } from "../../scripts/database-env";

// Focus diagnostics deliberately record no field values, identifiers or arbitrary DOM text.
test.beforeEach(async({page})=>{
 const statuses:number[]=[];page.on("response",response=>{if(["/api/media","/api/account/delete"].includes(new URL(response.url()).pathname))statuses.push(response.status());});Object.assign(test.info(),{mediaStatuses:statuses});
 await page.addInitScript(()=>{
  const trace:{event:string;tag:string;success:boolean;dialog:boolean}[]=[];
  Object.assign(window,{unlinkedFocusTrace:trace});
  function record(event:string){if(location.pathname!=='/settings/account')return;trace.push({event,tag:document.activeElement?.tagName??'none',success:document.activeElement?.textContent==='Your account has been deleted.',dialog:!!document.querySelector('dialog[open]')});if(trace.length>12)trace.shift();}
  document.addEventListener('focusin',()=>record('focusin'));document.addEventListener('focusout',()=>record('focusout'));
  new MutationObserver(()=>{if([...document.querySelectorAll('h2')].some(h=>h.textContent==='Your account has been deleted.'))record('success-render');}).observe(document,{subtree:true,childList:true});
 });
});

test.afterEach(async ({page}) => {
 const note=(test.info() as unknown as {fieldNoteDiagnostic?:unknown}).fieldNoteDiagnostic;
 if(note&&test.info().errors.length){const state=await page.evaluate(()=>{const text=document.querySelector('main [role=status],main [role=alert]')?.textContent??'';return {hasForm:!!document.querySelector('main form'),hasHeading:!!document.querySelector('main h1'),feedback:/published/.test(text)?'published':/account changed|signed out/.test(text)?'account-changed':/privacy/.test(text)?'privacy':/unavailable|paused/.test(text)?'unavailable':/limit|minute/.test(text)?'limited':/conflict|latest/.test(text)?'conflict':/confirmed/.test(text)?'unconfirmed':text?'other':'empty'};}).catch(()=>({unavailable:true}));await mkdir('.tmp/phase-2n',{recursive:true});await writeFile(`.tmp/phase-2n/field-note-failure-${test.info().project.name}-${randomUUID()}.json`,JSON.stringify({note,state},null,2));}

  const focus=test.info().errors.length?await page.evaluate(()=>({tag:document.activeElement?.tagName??'none',documentFocused:document.hasFocus(),deletionVisible:[...document.querySelectorAll('h2')].some(h=>h.textContent==='Your account has been deleted.'),trace:(window as typeof window&{unlinkedFocusTrace?:unknown}).unlinkedFocusTrace})).catch(()=>({tag:'unavailable',documentFocused:false,deletionVisible:false})):null;
  const media=test.info().errors.length&&test.info().title.startsWith('community image')?await page.evaluate(()=>({openDialogs:document.querySelectorAll("dialog[open]").length,deletionReauthFailed:[...document.querySelectorAll("[role=alert]")].some(n=>/Reauthentication|Check your password|Sign in again/.test(n.textContent??"")),deletionServiceFailed:[...document.querySelectorAll("[role=alert]")].some(n=>/could not be confirmed|unavailable/.test(n.textContent??"")),fileInputs:document.querySelectorAll('input[type=file]').length,chosenFiles:[...document.querySelectorAll<HTMLInputElement>('input[type=file]')].reduce((n,input)=>n+(input.files?.length??0),0),progress:document.querySelectorAll('progress').length,uploadItems:[...document.querySelectorAll('li')].filter(n=>/^Image [1-4]/.test(n.textContent??'')).length,changed:[...document.querySelectorAll('[role=alert]')].some(n=>(n.textContent??'').includes('sign-in changed')),uploadErrors:[...document.querySelectorAll('[role=alert]')].some(n=>/upload|image|Image/.test(n.textContent??''))})).catch(()=>null):null;
  if(test.info().errors.length&&test.info().title.startsWith('design foundation: system preference')){
    const theme=await page.evaluate(()=>({dark:matchMedia('(prefers-color-scheme: dark)').matches,preference:document.documentElement.dataset.themePreference,resolved:document.documentElement.dataset.theme,visible:document.visibilityState==='visible',initialFrames:(window as typeof window&{themeSamples?:unknown[]}).themeSamples??[]})).catch(()=>({unavailable:true}));
    await writeFile(`.tmp/phase-2f5a/theme-failure-${test.info().project.name}-${randomUUID()}.json`,JSON.stringify(theme,null,2));
  }
  // Keep the failure and source location; suppress secret-bearing call logs before artifact creation.
  for (const error of test.info().errors) {
    const location=error.stack?.match(/([^\s()]*tests\/e2e\/journeys\.spec\.ts):(\d+):(\d+)/);
    const category=/net::ERR_ABORTED|navigation.*interrupted|navigation.*cancel/i.test(error.message??"")?"navigation-interrupted":/toBeFocused/.test(error.message??"")?"focus-assertion":/Timeout/i.test(error.message??"")?"timeout":"interaction-or-assertion";
    error.message = `Browser check failed: ${category}; private call diagnostics suppressed. Focus=${focus?.tag}; documentFocused=${focus?.documentFocused}; deletionVisible=${focus?.deletionVisible}; trace=${JSON.stringify(focus&&'trace'in focus?focus.trace:[])}. Media=${JSON.stringify(media)}; statuses=${JSON.stringify((test.info() as unknown as {mediaStatuses?:number[]}).mediaStatuses)}.` + (location ? ` Location: ${location[1]}:${location[2]}` : "");
    error.stack = location ? `Error: Browser assertion failed\n    at ${location[1]}:${location[2]}:${location[3]}` : undefined; error.errorContext = undefined;
  }
});
async function deferClickFrames(page:Page,label:string){
 await page.evaluate(label=>{
  const original=window.requestAnimationFrame.bind(window);let defer=false,armed=true;const frames:FrameRequestCallback[]=[];
  document.addEventListener('click',event=>{const button=event.target instanceof Element?event.target.closest('button'):null;if(armed&&button?.textContent===label){defer=true;armed=false;}},true);
  window.requestAnimationFrame=callback=>{if(defer){frames.push(callback);return -frames.length;}return original(callback);};
  Object.assign(window,{releaseClickFrames:()=>{defer=false;const count=frames.length;for(const callback of frames.splice(0))callback(performance.now());return count;}});
 },label);
}
async function releaseClickFrames(page:Page){return page.evaluate(()=>(window as typeof window&{releaseClickFrames:()=>number}).releaseClickFrames());}

async function ownerQuery(sql: string, values: unknown[] = []) {
  const owner = new Client({ connectionString: databaseUrl("test", "owner") });
  try { await owner.connect(); return await owner.query(sql, values); } finally { await owner.end(); }
}
async function signIn(page: Page, email: string, password: string) {
  await page.goto("/sign-in");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}
async function applicationNavigation(page:Page){
 const menu=page.getByRole('button',{name:'Menu',exact:true});
 if(await menu.isVisible()&&!await page.getByRole('dialog',{name:'Navigation',exact:true}).isVisible())await menu.click();
 return page.getByRole('navigation',{name:'Application',exact:true});
}
async function closeApplicationMenu(page:Page){
 const menu=page.getByRole('dialog',{name:'Navigation',exact:true});
 if(await menu.isVisible()){await menu.getByRole('button',{name:'Close menu',exact:true}).click();await expect(menu).not.toBeVisible();}
}
async function openPostComposer(page:Page){
 const summary=page.locator('main summary').filter({hasText:/^New post$/});
 await expect(summary).toBeVisible();
 if(!await summary.evaluate(el=>(el.parentElement as HTMLDetailsElement).open))await summary.click();
}
async function member(page: Page, beforeOnboarding?:()=>Promise<void>) {
  await ownerQuery("DELETE FROM identity.auth_rate_limits");
  const suffix = randomBytes(5).toString("hex");
  const email = `e2e_${process.env.UNLINKED_E2E_RUN_ID!.replaceAll("-", "")}_${suffix}@unlinked.example`;
  const password = randomBytes(24).toString("hex");
  const username = `e2e_${suffix}`;
  const navigation=await applicationNavigation(page);
  const create=navigation.getByRole('link',{name:'Create an account',exact:true,includeHidden:true});
  if(await create.count()){
    if(!await navigation.locator('details').evaluate(node=>(node as HTMLDetailsElement).open))await navigation.locator('summary').click();
    await navigation.getByRole('link',{name:'Create an account',exact:true}).click();
    await expect(page).toHaveURL(/\/sign-up$/);
  }else await page.goto("/sign-up");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create your account" }).click();
  await expect(page).toHaveURL(/\/verify-email$/);
  // Consume a real development-only captured message, never mark verification in SQL.
  let link = "";
  await expect.poll(async () => {
    for (const filename of await readdir(process.env.AUTH_MAIL_CAPTURE_DIR!)) {
      let mail;
      try { mail = JSON.parse(await readFile(resolve(process.env.AUTH_MAIL_CAPTURE_DIR!, filename), "utf8")); } catch { continue; }
      if (mail.kind === "verification" && mail.to === email) link = String(mail.text).match(/http:\/\/[^\s]+/)?.[0] ?? "";
    }
    return Boolean(link);
  }, { message: "Synthetic verification message captured" }).toBe(true);
  await page.goto(link);
  await page.getByRole("button", { name: "Confirm this email" }).click();
  await expect(page.getByRole("status")).toContainText("Your email is confirmed.");
  await signIn(page, email, password);
  await expect(page).toHaveURL(/\/onboarding$/);
  if(beforeOnboarding)await beforeOnboarding();
  await page.getByLabel("Public username").fill(username);
  await page.getByRole("button", { name: "Make this my username" }).click();
  await expect(page).toHaveURL(/\/me$/);
  await expect(page.getByRole("heading", { name: `@${username}` })).toBeVisible();
  await expect(page.getByText(email, { exact: true })).toHaveCount(0);
  const me = await page.request.get("/api/me");
  const profile = await me.json() as { id: string; username: string };
  expect(Object.keys(profile).sort()).toEqual(["id", "username"].sort());
  return { email, password, username, profileId: profile.id };
}
async function publish(page: Page, title: string) {
  await page.goto("/rooms/dev-room");await openPostComposer(page);
  await expect(page.getByRole("combobox", { name: /^Room/ })).toHaveValue("dev-room");
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Post text", { exact: true }).fill("Synthetic browser fixture. Not genuine community activity.");
  await page.getByRole("button", { name: "Publish post" }).click();
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await expect(card).toBeVisible(); return card;
}

test("neutral visual states preserve selection, focus and status announcements", async ({ page }) => {
  const theme = page.getByRole("combobox", { name: "Theme", exact: true });
  async function expectNeutralSelection(link: Locator) {
    await expect(link).toHaveAttribute("aria-current", "page");
    const selection = await link.evaluate(element => {
      const style = getComputedStyle(element);
      const channels = style.backgroundColor.match(/\d+/g)?.slice(0, 3).map(Number);
      return {
        neutral: channels?.length === 3 && channels.every(channel => channel === channels[0]),
        transparent: style.backgroundColor === "rgba(0, 0, 0, 0)",
        border: style.borderInlineStartWidth,
        shadow: style.boxShadow,
      };
    });
    expect(selection).toEqual({ neutral: true, transparent: false, border: "0px", shadow: "none" });
  }

  await page.goto("/feed");
  for (const value of ["light", "dark"]) {
    await theme.selectOption(value);
    await expect(page.locator("html")).toHaveAttribute("data-theme", value);
    const navigation = await applicationNavigation(page);
    const active = navigation.getByRole("link", { name: "Feed", exact: true });
    await expectNeutralSelection(active);
    await active.focus();
    await expect(active).toBeFocused();
    await expect(active).toHaveCSS("outline-style", "solid");
    await closeApplicationMenu(page);

    const chronological = page.getByRole("navigation", { name: "Feed view" })
      .getByRole("link", { name: "Chronological", exact: true });
    await expectNeutralSelection(chronological);
    await expect(chronological).toHaveCSS("text-decoration-line", "none");
    await page.screenshot({ path: `.tmp/neutral-feed-${value}-${test.info().project.name}.png`, animations: "disabled" });
  }

  await page.goto("/sign-in");
  await page.getByLabel("Email", { exact: true }).fill("unknown-neutral-check@unlinked.example");
  await page.getByLabel("Password", { exact: true }).fill("irrelevant-local-browser-fixture");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const alert = page.getByRole("alert").filter({ hasText: /invalid|sign.in|email|password/i });
  await expect(alert).toBeVisible();
  await expect(alert).toBeFocused();
  await expect(alert).toHaveCSS("border-inline-start-width", "0px");
  await expect(alert).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});

test("feed history: Back from Rooms can open Discover and restore the selected view", async ({page}) => {
  const errors: Error[] = [];
  page.on("pageerror", error => errors.push(error));
  const main = page.getByRole("main");
  const heading = (name: string) => main.getByRole("heading", { name, level: 1, exact: true });
  const feedViews = main.getByRole("navigation", { name: "Feed view", exact: true });
  const chronological = feedViews.getByRole("link", { name: "Chronological", exact: true });
  const discover = feedViews.getByRole("link", { name: "Discover", exact: true });

  await page.goto("/");
  const document = await page.evaluate(() => performance.timeOrigin);
  await page.getByRole("link", { name: "Browse public discussions", exact: true }).click();
  await expect(heading("Feed")).toBeVisible();
  await (await applicationNavigation(page)).getByRole("link", { name: "Rooms", exact: true }).click();
  await expect(heading("Rooms")).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/feed$/);
  await expect(heading("Feed")).toBeVisible();
  await expect(chronological).toHaveAttribute("aria-current", "page");
  await discover.click();
  await expect(page).toHaveURL(/\/feed\?view=discover$/);
  await expect(heading("Discover")).toBeVisible();
  await expect(discover).toHaveAttribute("aria-current", "page");

  await page.goBack();
  await expect(heading("Feed")).toBeVisible();
  await expect(chronological).toHaveAttribute("aria-current", "page");
  await page.goForward();
  await expect(page).toHaveURL(/\/feed\?view=discover$/);
  await expect(heading("Discover")).toBeVisible();
  await expect(discover).toHaveAttribute("aria-current", "page");
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(document);
  expect(errors).toHaveLength(0);
});

test("brand routes guests home and signed-in members to Feed without losing the session", async ({page}) => {
  await page.goto("/rooms");
  await page.getByRole("link", {name:"Unlink homepage",exact:true}).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("link", {name:"Sign in",exact:true})).toBeVisible();

  await page.goto("/sign-up");
  const user = await member(page);
  await page.goto("/rooms");
  const before = await page.request.get("/api/me");
  expect(before.status()).toBe(200);
  await page.getByRole("link", {name:"Unlink Feed",exact:true}).click();
  await expect(page).toHaveURL(/\/feed$/);
  await expect(page.getByRole("heading", {name:"Feed", level:1, exact:true})).toBeVisible();
  await expect(page.getByText("New post", {exact:true})).toBeVisible();
  const after = await page.request.get("/api/me");
  expect(after.status()).toBe(200);
  expect(await after.json()).toEqual({id:user.profileId,username:user.username});

  await page.goto("/");
  await expect(page.getByRole("link", {name:"Open Feed",exact:true})).toBeVisible();
  await page.getByRole("link", {name:"Unlink Feed",exact:true}).click();
  await expect(page).toHaveURL(/\/feed$/);
});

test("design foundation: system preference, early theme, hydration, native controls and preview storage", async ({page,context,browser,baseURL}) => {
  const errors:string[]=[];
  const hydrationDetails:{route:string;attributes:string[];style:boolean;caret:boolean}[]=[];
  let expectedGuestResponses=0;
  page.on('response',response=>{if(response.status()===401){if(new URL(response.url()).pathname==='/api/me')expectedGuestResponses++;else errors.push('unexpected-401');}});
  page.on('pageerror',()=>errors.push('page-error'));
  page.on('console',message=>{
    if(message.type()!=='error')return;
    const value=message.text();
    if(/hydrat|server rendered|did not match/i.test(value)){
      errors.push('hydration-error');
      hydrationDetails.push({route:new URL(page.url()).pathname,attributes:[...value.matchAll(/^[+-]\s+([A-Za-z][\w-]*)=/gm)].map(match=>match[1]),style:value.includes('style='),caret:value.includes('caret-color')});
    }else errors.push(/^Failed to load resource: the server responded with a status of 401\b/.test(value)?'http-401':'console-error');
  });
  await page.addInitScript(()=>{
    const samples:{theme:string|undefined;background:string}[]=[];
    Object.assign(window,{themeSamples:samples});
    function frame(){if(document.body&&document.querySelector('main'))samples.push({theme:document.documentElement.dataset.theme,background:getComputedStyle(document.body).backgroundColor});if(samples.length<8)requestAnimationFrame(frame);}
    requestAnimationFrame(frame);
  });
  await page.emulateMedia({colorScheme:'dark'});
  await page.goto('/rooms');
  const theme=page.getByRole('combobox',{name:'Theme',exact:true});
  await expect(theme).toBeEnabled();await expect(theme).toHaveValue('system');
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await page.waitForFunction(()=>(window as typeof window&{themeSamples:unknown[]}).themeSamples.length>=6);
  expect(await page.evaluate(()=>(window as typeof window&{themeSamples:{theme:string;background:string}[]}).themeSamples.every(s=>s.theme==='dark'&&s.background==='rgb(19, 19, 19)'))).toBe(true);
  await theme.selectOption('light');await page.reload();await expect(theme).toHaveValue('light');
  await page.waitForFunction(()=>(window as typeof window&{themeSamples:unknown[]}).themeSamples.length>=6);
  expect(await page.evaluate(()=>(window as typeof window&{themeSamples:{theme:string;background:string}[]}).themeSamples.every(s=>s.theme==='light'&&s.background==='rgb(255, 255, 255)'))).toBe(true);
  await page.emulateMedia({colorScheme:'light'});await page.emulateMedia({colorScheme:'dark'});await expect(theme).toHaveValue('light');await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await theme.selectOption('system');await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await page.emulateMedia({colorScheme:'light'});await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await theme.focus();await expect(theme).toBeFocused();expect(await theme.evaluate(el=>getComputedStyle(el).outlineStyle)).toBe('solid');
  await theme.selectOption('dark');
  await (await applicationNavigation(page)).getByRole('link',{name:'Feed',exact:true}).click();await expect(page).toHaveURL(/\/feed$/);
  await page.goBack();await expect(page).toHaveURL(/\/rooms$/);await page.goForward();await expect(page).toHaveURL(/\/feed$/);await expect(theme).toHaveValue('dark');
  const other=await context.newPage();
  try{await other.goto('/rooms');await other.getByRole('combobox',{name:'Theme',exact:true}).selectOption('light');await expect(page.locator('html')).toHaveAttribute('data-theme','light');}finally{await other.close();}
  const preview={posts:[{id:'local-123',author:'Synthetic fixture',room:'The Dev Room',type:'Discussion',title:'Preserved synthetic preview',body:'Isolated browser test content.',likes:0,date:'Design fixture'}],likes:['local-123'],saves:['local-123'],wishlist:['Synthetic fixture company'],theme:'light'};
  await page.evaluate(value=>localStorage.setItem('unlinked-preview-v07',JSON.stringify(value)),preview);
  await theme.selectOption('dark');await page.goto('/preview');await expect(page.getByRole('heading',{name:'Preserved synthetic preview',exact:true})).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('unlinked-preview-v07')!))).toEqual(preview);
  expect(await page.evaluate(()=>localStorage.getItem('unlink-theme-v1'))).toBe('dark');
  for(const value of ['light','dark']){
    await theme.selectOption(value);await page.goto('/');await expect(page).toHaveTitle('Unlink');await expect(page.getByLabel('Unlink homepage',{exact:true})).toBeVisible();
    await page.evaluate(()=>document.fonts.ready);
    await expect(theme).toBeEnabled();
    await expect(page.locator('header .brand')).toBeVisible();
    await expect(page.getByRole('region',{name:'Inside Unlink'}).getByRole('link')).toHaveCount(4);
    await expect(page.getByRole('link',{name:'Redeem an invite',exact:true})).toBeVisible();
    await page.screenshot({path:`.tmp/phase-2f2-home-${value}-${test.info().project.name}.png`,fullPage:true,animations:'disabled',caret:'initial'});
    await page.goto('/rooms');await scanInsider(page,`foundation-rooms-${value}`);
    await expect(theme).toBeEnabled();
    await page.screenshot({path:`.tmp/phase-2f2-rooms-${value}-${test.info().project.name}.png`,fullPage:true,animations:'disabled',caret:'initial'});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect(await theme.evaluate(el=>getComputedStyle(el).colorScheme)).toBe(value);
  }
  if(test.info().project.name==='desktop-chromium'){
    // Inspect real font selection, including OS fallback for scripts outside the reviewed subset.
    await page.evaluate(()=>{const p=document.createElement('p');p.id='font-coverage';p.textContent='Résumé “work” € — 中文 हिन्दी';document.querySelector('main')!.append(p);});
    await page.evaluate(()=>document.fonts.ready);
    const session=await context.newCDPSession(page);await session.send('DOM.enable');await session.send('CSS.enable');
    const {root}=await session.send('DOM.getDocument');const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector:'#font-coverage'});
    const fonts=await session.send('CSS.getPlatformFontsForNode',{nodeId});
    expect(fonts.fonts.some(font=>font.isCustomFont&&font.glyphCount>0)).toBe(true);
    expect(fonts.fonts.some(font=>!font.isCustomFont&&font.glyphCount>0)).toBe(true);
    await writeFile('.tmp/phase-2f2-glyph-coverage.json',JSON.stringify(fonts,null,2));await session.detach();
  }
  await page.goto('/');await page.emulateMedia({reducedMotion:'reduce'});
  await expect(page.locator('header .brand .mark')).toHaveCSS('animation-name','none');
  const fallback=await browser.newContext({baseURL,colorScheme:'dark'});
  try{
    await fallback.addInitScript(()=>{Storage.prototype.getItem=()=>{throw new DOMException('Blocked','SecurityError');};Storage.prototype.setItem=()=>{throw new DOMException('Blocked','SecurityError');};});
    const p=await fallback.newPage();await p.goto('/preview');await expect(p.locator('html')).toHaveAttribute('data-theme','dark');await p.getByRole('combobox',{name:'Theme',exact:true}).selectOption('light');await expect(p.locator('html')).toHaveAttribute('data-theme','light');
  }finally{await fallback.close();}
  const noScript=await browser.newContext({baseURL,javaScriptEnabled:false,colorScheme:'dark'});
  try{const p=await noScript.newPage();await p.goto('/rooms');await expect(p.locator('body')).toHaveCSS('background-color','rgb(19, 19, 19)');await expect(p.getByRole('combobox',{name:'Theme',exact:true})).toBeDisabled();}finally{await noScript.close();}
  await writeFile(`.tmp/phase-2f2-console-${test.info().project.name}.json`,JSON.stringify({errors:errors.filter(e=>e!=='http-401'),hydrationDetails,expectedGuestResponses,guestConsoleResponses:errors.filter(e=>e==='http-401').length}));
  expect(errors.filter(e=>e!=='http-401')).toEqual([]);
  expect(errors.filter(e=>e==='http-401').length).toBeLessThanOrEqual(expectedGuestResponses);
});

test("design foundation: real authenticated posts and profile controls render in both themes",async({page})=>{
  const account=await member(page);
  const title=`Synthetic theme fixture ${randomBytes(4).toString('hex')}`;
  const card=await publish(page,title);await card.getByRole('heading',{name:title,exact:true}).getByRole('link').click();await expect(page).toHaveURL(/\/posts\//);
  const path=new URL(page.url()).pathname;
  for(const theme of ['light','dark']){
    await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);
    for(const [screen,url]of [['feed','/feed'],['discussion',path],['profile','/settings/profile']]){
      await page.goto(url);await expect(page.locator('html')).toHaveAttribute('data-theme',theme);await page.evaluate(()=>document.fonts.ready);
      await expect(page.getByRole('heading',{level:1})).toHaveText(screen==='feed'?'Feed':screen==='discussion'?title:'Profile settings');
      await expect(page.getByRole('link',{name:'Unlink Feed',exact:true})).toBeVisible();
      if(screen==='profile'){
        const field=page.getByLabel('Display name',{exact:false});await field.focus();await expect(field).toBeFocused();expect(await field.evaluate(el=>getComputedStyle(el).outlineStyle)).toBe('solid');
      }
      await scanInsider(page,`foundation-${screen}-${theme}`);
      await page.screenshot({path:`.tmp/phase-2f2-${screen}-${theme}-${test.info().project.name}.png`,fullPage:true,animations:'disabled'});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    }
  }
  await (await applicationNavigation(page)).locator('summary').click();await page.getByRole('link',{name:'Your space',exact:true}).click();
  await expect(page.getByRole('heading',{name:`@${account.username}`,exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Sign out',exact:true}).click();await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole('combobox',{name:'Theme',exact:true})).toHaveValue('dark');
  expect(await page.evaluate(()=>Object.keys(localStorage))).toEqual(['unlink-theme-v1']);
});

test("homepage renders, preview navigation works, and public Rooms are keyboard reachable", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press(test.info().project.name === "mobile-webkit" ? "Alt+Tab" : "Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Professional\s*conversations/);
  await expect(page.getByText("Beta", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Redeem an invite", exact: true })).toHaveAttribute("href", "/sign-up");
  await expect(page.getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute("href", "/sign-in");
  await page.getByRole("link", { name: "Request an invite", exact: true }).click();
  await expect(page.getByRole("region", { name: "Request an invite", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Browse public discussions" }).click();
  await expect(page).toHaveURL(/\/feed$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Feed");
  await page.goto("/");await page.getByRole("link",{name:"See the preview"}).click();
  await expect(page).toHaveURL(/\/preview$/);await expect(page.getByRole("heading", { level: 1 })).toContainText("Good conversations");
  await page.goto("/rooms");
  const room = page.getByRole("main").getByRole("link", { name: /The Dev Room/ });
  await room.focus(); await expect(room).toBeFocused(); await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/rooms\/dev-room$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("The Dev Room");
  await expect(page.getByRole("main")).toBeVisible();
  const dimensions = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width + 1);
});

async function captureAccountUI(page:Page,screen:string,stage:string){
 const measurements:unknown[]=[];
 for(const theme of ['light','dark']){
  await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);
  for(const width of [1440,1024,768,390,320]){
   await page.setViewportSize({width,height:900});await page.evaluate(()=>document.fonts.ready);
   const geometry=await page.evaluate(()=>{const main=document.querySelector('main')!,form=main.querySelector('form');return {viewport:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,mainWidth:main.getBoundingClientRect().width,formWidth:form?.getBoundingClientRect().width??null};});
   expect(geometry.scroll).toBeLessThanOrEqual(geometry.viewport);if(stage==='after'&&geometry.formWidth!==null)expect(geometry.formWidth).toBeLessThanOrEqual(560);measurements.push({theme,width,...geometry});
   if(width===1440||width===390){await scanInsider(page,`account-${stage}-${screen}-${theme}-${width}`);await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:`.tmp/phase-2f4/${stage}-${screen}-${theme}-${width}-${test.info().project.name}.png`,fullPage:true,caret:'initial',animations:'disabled'});}
  }
  if(stage==='after'){
   await page.setViewportSize({width:1440,height:900});const zoom=await page.addStyleTag({content:'body {zoom:2}'});
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await zoom.evaluate(el=>{el.parentNode?.removeChild(el);});
   await page.setViewportSize({width:720,height:450});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
  }
 }
 await writeFile(`.tmp/phase-2f4/${stage}-${screen}-measurements-${test.info().project.name}.json`,JSON.stringify(measurements,null,2));
}
test('account interfaces: authentication, recovery, onboarding, focus and responsive themes',async({page,browser,baseURL})=>{
 const stage=process.env.UNLINKED_ACCOUNT_CAPTURE==='before'?'before':'after';
 const errors:string[]=[];page.on('pageerror',()=>errors.push('page-error'));page.on('console',message=>{if(message.type()==='error'&&/hydrat|did not match/i.test(message.text()))errors.push('hydration');});
 for(const screen of ['sign-in','sign-up','verify-email','forgot-password','reset-password']){
  const response=await page.goto('/'+screen);
  expect(await response?.headerValue('x-frame-options')).toBe('DENY');
  expect(await response?.headerValue('content-security-policy')).toBe("frame-ancestors 'none'");
  await expect(page.getByRole('heading',{level:1})).toBeVisible();await captureAccountUI(page,screen,stage);
 }
 if(stage==='after'){await expect(page.getByRole('button',{name:'Save your new password',exact:true})).toBeDisabled();await page.goto('/verify-email');await expect(page.getByRole('button',{name:'Confirm this email',exact:true})).toBeDisabled();}
 const user=await member(page,async()=>{await captureAccountUI(page,'onboarding',stage);});
 await page.request.post('/api/auth/sign-out',{headers:{origin:new URL(page.url()).origin},data:{}});await page.goto('/sign-in');
 if(stage==='after'){
  await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByLabel('Email',{exact:true})).toBeFocused();
  const password=page.getByLabel('Password',{exact:true});await expect(password).toHaveAttribute('type','password');await password.focus();await page.keyboard.press('Tab');await expect(page.getByRole('button',{name:'Show password',exact:true})).toBeFocused();await page.keyboard.press('Enter');await expect(password).toHaveAttribute('type','text');await page.getByRole('button',{name:'Hide password',exact:true}).click();await expect(password).toHaveAttribute('type','password');
  await page.getByLabel('Email',{exact:true}).fill(user.email);await password.fill('Synthetic incorrect password');await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByRole('main').getByRole('alert')).toBeFocused();
 }
 if(stage==='after'){
  const noScript=await browser.newContext({baseURL,javaScriptEnabled:false});
  try{
   const native=await noScript.newPage();await native.goto('/sign-in');await expect(native.getByText('JavaScript is required to submit account forms.',{exact:true})).toBeVisible();
   await expect(native.getByRole('main').locator('form')).toHaveAttribute('method','post');
   await native.getByLabel('Email',{exact:true}).fill('synthetic-no-script@example.invalid');await native.getByLabel('Password',{exact:true}).fill('Synthetic no-script fixture');
   const navigation=native.waitForRequest(request=>request.isNavigationRequest()&&new URL(request.url()).pathname==='/sign-in');
   await native.getByRole('button',{name:'Sign in',exact:true}).click();const request=await navigation;expect(request.method()).toBe('POST');expect(new URL(request.url()).search).toBe('');
   expect((await native.request.get('/api/me')).status()).toBe(401);
  }finally{await noScript.close();}
 }
 expect(errors).toEqual([]);
});
test('account interfaces: settings hierarchy, public privacy, account confirmations and history',async({page,browser,baseURL})=>{
 const stage=process.env.UNLINKED_ACCOUNT_CAPTURE==='before'?'before':'after';const user=await member(page);
 const current=await(await page.request.get('/api/me/profile')).json();expect((await page.request.put('/api/me/profile',{headers:{origin:baseURL!},data:{displayName:'Synthetic public display',bio:'Synthetic contributor interested in arts, healthcare and shared learning.',version:current.profile.version}})).status()).toBe(200);
 expect((await page.request.post('/api/posts',{headers:{origin:baseURL!,'Idempotency-Key':randomUUID()},data:{roomSlug:'breakroom',title:'Synthetic shared-space discussion',body:'Synthetic fixture about coordinating rehearsal, workshop and classroom spaces. Not genuine community activity.'}})).status()).toBe(201);
 for(const [screen,path]of [['profile-settings','/settings/profile'],['account-settings','/settings/account'],['me','/me'],['public-profile',`/u/${user.username}`]]){await page.goto(path);await expect(page.getByRole('heading',{level:1})).toBeVisible();await expect(page.getByText(user.email,{exact:true})).toHaveCount(0);await captureAccountUI(page,screen,stage);}
 if(stage==='after'){
  await page.goto('/settings/profile');const settings=page.getByRole('navigation',{name:'Settings',exact:true});await expect(settings.getByRole('link',{name:'Profile',exact:true})).toHaveAttribute('aria-current','page');await settings.getByRole('link',{name:'Account',exact:true}).focus();await page.keyboard.press('Enter');await expect(page).toHaveURL(/\/settings\/account$/);await expect(settings.getByRole('link',{name:'Account',exact:true})).toHaveAttribute('aria-current','page');await page.goBack();await expect(page).toHaveURL(/\/settings\/profile$/);await page.goForward();await expect(page).toHaveURL(/\/settings\/account$/);
 }
 await page.goto('/settings/account');await page.getByRole('button',{name:'Delete my account',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Delete your account?',exact:true});await expect(dialog.getByLabel('Current password',{exact:true})).toBeFocused();await expect(dialog.getByLabel('Type DELETE to confirm',{exact:true})).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'Delete my account',exact:true})).toBeFocused();
 const guest=await browser.newContext({baseURL,...devices[test.info().project.name==='mobile-webkit'?'iPhone 13':'Desktop Chrome']});try{const other=await guest.newPage();await other.goto(`/u/${user.username}`);await expect(other.getByText(user.email,{exact:true})).toHaveCount(0);await expect(other.getByRole('link',{name:'Edit public profile',exact:true})).toHaveCount(0);await expect(other.getByText('Synthetic shared-space discussion',{exact:true})).toBeVisible();expect((await other.request.get('/api/me/profile')).status()).toBe(401);
 if(stage==='after'){const second=await member(other);await other.goto('/settings/profile');await expect(other.getByLabel('Public display name (optional)')).toHaveValue('');await expect(other.getByLabel('Bio (optional)')).toHaveValue('');const own=await(await other.request.get('/api/me/profile')).json();expect(own.profile.username).toBe(second.username);expect(own.profile.username).not.toBe(user.username);await other.goto(`/u/${user.username}`);await expect(other.getByRole('link',{name:'Edit public profile',exact:true})).toHaveCount(0);}
 }finally{await guest.close();}
 const zoom=await page.addStyleTag({content:'body { zoom:2; }'});await page.setViewportSize({width:1440,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await zoom.evaluate(el=>{el.parentNode?.removeChild(el);});await page.setViewportSize({width:720,height:450});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
});

async function captureDiscoveryUI(page: Page, screen: string, stage: string) {
 const themeControl = page.getByRole('combobox', { name: 'Theme', exact: true });
 await expect(page.getByRole('main').locator('[aria-busy=true]')).toHaveCount(0);
 await expect(themeControl).toBeEnabled();
 const measurements: { theme: string; width: number; viewport: number; scroll: number; mainWidth: number }[] = [];
 for (const theme of ['light', 'dark']) {
  await themeControl.selectOption(theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  for (const width of [1440, 1024, 768, 390, 320]) {
   await page.setViewportSize({ width, height: 900 });
   const geometry = await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    return {
     viewport: document.documentElement.clientWidth,
     scroll: document.documentElement.scrollWidth,
     mainWidth: document.querySelector('main')!.getBoundingClientRect().width,
    };
   });
   measurements.push({ theme, width, ...geometry });
   if (stage === 'after') expect(geometry.scroll).toBeLessThanOrEqual(geometry.viewport);
   if (width === 1440 || width === 390) {
    await test.step(`Check ${screen} in ${theme} at ${width}px`, async () => {
     await scanInsider(page, `discovery-${stage}-${screen}-${theme}-${width}`);
     await page.evaluate(() => scrollTo({ top: 0, left: 0, behavior: 'instant' }));
     await page.screenshot({
      path: `.tmp/phase-2f5a/${stage}-${screen}-${theme}-${width}-${test.info().project.name}.png`,
      fullPage: true, scale: 'css', caret: 'initial', animations: 'disabled',
     });
    });
   }
  }
  if (stage === 'after') {
   await page.setViewportSize({ width: 1440, height: 900 });
   const zoom = await page.addStyleTag({ content: 'body {zoom:2}' });
   expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
   await zoom.evaluate(el => { el.parentNode?.removeChild(el); });
   await page.setViewportSize({ width: 720, height: 450 });
   expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
 }
 await writeFile(`.tmp/phase-2f5a/${stage}-${screen}-measurements-${test.info().project.name}.json`, JSON.stringify(measurements, null, 2));
}
test('discovery interfaces: real Explore, sourced companies and interview forms across themes and viewports',async({page,baseURL})=>{
 const stage=process.env.UNLINKED_DISCOVERY_CAPTURE==='before'?'before':'after',errors:string[]=[];
 page.on('pageerror',()=>errors.push('page-error'));page.on('console',message=>{if(message.type()==='error'&&/hydrat|did not match/i.test(message.text()))errors.push('hydration');});
 for(const [screen,path]of [['explore-empty','/explore'],['companies-empty','/companies'],['interviews-empty','/interviews']]){await page.goto(path);await expect(page.getByRole('heading',{level:1})).toBeVisible();await captureDiscoveryUI(page,screen,stage);}
 const user=await member(page),slug=`synthetic-design-${randomBytes(4).toString('hex')}`,name=`Synthetic theatre and healthcare workshop ${slug.slice(-8)}`;
 await ownerQuery('SELECT * FROM community.curate_company(NULL,$1,0)',[JSON.stringify({slug,name,website:`https://${slug}.example/`,industry:'Synthetic arts and education',description:'Synthetic design fixture. Not genuine company information.',aliases:['Synthetic workshop'],sourceType:'official_site',sourceUrl:`https://${slug}.example/about`,reviewedAt:new Date().toISOString(),status:'active',mergedIntoId:null})]);
 const curator=new Client({connectionString:databaseUrl('test','owner')});await curator.connect();try{await approveSyntheticCompany(curator,slug);}finally{await curator.end();}
 const published=await page.request.post('/api/interviews',{headers:{origin:baseURL!,'Idempotency-Key':randomUUID()},data:{roomSlug:'waiting-room',roleTitle:'Synthetic theatre workshop lead',companySlug:slug,unlistedCompany:null,experienceType:'other',stages:['portfolio','panel'],format:'onsite',topics:['SyntheticWorkshop'],preparation:'Synthetic preparation advice, not a real experience.',narrative:'Synthetic design fixture about a fictional portfolio conversation and workshop demonstration. Not genuine community activity.',experienceMonth:'2026-10',outcome:'pending'}});expect(published.status()).toBe(201);const id=(await published.json()).post.id;
 expect((await page.request.post('/api/posts',{headers:{origin:baseURL!,'Idempotency-Key':randomUUID()},data:{roomSlug:'breakroom',companySlug:slug,title:'Synthetic shared workshop discussion',body:'Synthetic fixture about shared rehearsal and classroom space. No real workplace or employment claim.'}})).status()).toBe(201);
 const routes=[['explore-posts','/explore?q=Synthetic&type=posts'],['explore-profiles',`/explore?q=${user.username}&type=profiles`],['explore-rooms','/explore?q=Breakroom&type=rooms'],['explore-companies','/explore?q=Synthetic&type=companies'],['companies-results','/companies?q=Synthetic'],['company',`/companies/${slug}`],['interviews-results','/interviews?q=Synthetic&stage=portfolio&outcome=pending'],['interview-new','/interviews/new'],['interview-edit',`/interviews/${id}/edit`],['interview-detail',`/posts/${id}`]];
 for(const [screen,path]of routes){await page.goto(path);await expect(page.getByRole('heading',{level:1})).toBeVisible();if(screen==='interview-new'||screen==='interview-edit')await expect(page.getByLabel('Target role/title',{exact:true})).toBeVisible();await expect(page.getByText(user.email,{exact:true})).toHaveCount(0);await captureDiscoveryUI(page,screen,stage);}
 await page.goto('/explore');
 const themeControl = page.getByRole('combobox', { name: 'Theme', exact: true });
 await expect(themeControl).toBeEnabled();
 await page.getByLabel('Search public conversations',{exact:true}).fill('Synthetic');
 await page.getByRole('combobox',{name:'Result type',exact:true}).selectOption('companies');
 await page.getByRole('main').getByRole('button',{name:'Search',exact:true}).focus();
 await expect(page.getByRole('main').getByRole('button',{name:'Search',exact:true})).toBeFocused();
 await page.keyboard.press('Enter');
 await expect(page).toHaveURL(/type=companies/);
 await page.getByRole('list',{name:'Search results',exact:true}).getByRole('link',{name,exact:true}).click();
 await expect(page).toHaveURL(new RegExp(`/companies/${slug}$`));
 await expect(page.getByRole('heading',{level:1})).toHaveText(name);
 await page.goBack();
 await expect(page).toHaveURL(/type=companies/);
 await expect(themeControl).toBeEnabled();
 await expect(page.getByRole('list',{name:'Search results',exact:true})).toBeVisible();
 await expect(page.getByRole('list',{name:'Search results',exact:true}).getByRole('link',{name,exact:true})).toBeVisible();
 await page.reload();
 await expect(themeControl).toBeEnabled();
 await expect(page.getByRole('list',{name:'Search results',exact:true}).getByRole('link',{name,exact:true})).toBeVisible();
 await page.goto(`/interviews/${id}/edit`);await expect(page.getByLabel('Target role/title',{exact:true})).toHaveValue('Synthetic theatre workshop lead');await expect(page.getByRole('button',{name:'Save changes',exact:true})).toBeDisabled();
 if(stage==='after'){
  await page.goto(`/companies/${slug}`);await expect(page.getByRole('heading',{level:1})).toHaveText(name);await expect(page.getByRole('combobox',{name:'Theme',exact:true})).toBeEnabled();const sources=page.locator('details').filter({has:page.getByText('Sources for available facts',{exact:true})});await expect(sources.locator('summary')).toBeVisible();await sources.locator('summary').focus();await expect(sources.locator('summary')).toBeFocused();await page.keyboard.press('Enter');await expect(sources).toHaveAttribute('open','');expect(await sources.getByRole('link',{name:'Source',exact:true}).count()).toBeGreaterThan(0);await expect(sources.getByRole('link',{name:'Official source',exact:true})).toHaveCount(0);
  await page.getByRole('navigation',{name:'Company Rooms',exact:true}).getByRole('link',{name:'The Breakroom',exact:true}).click();await expect(page).toHaveURL(/room=breakroom/);await expect(page.getByRole('heading',{name:'Synthetic shared workshop discussion',exact:true})).toBeVisible();await expect(page.getByRole('link',{name:'Synthetic theatre workshop lead · Interview experience',exact:true})).toHaveCount(0);
  await page.goto('/interviews/new');await expect(page.getByLabel('Target role/title',{exact:true})).toBeVisible();await page.getByRole('button',{name:'Publish interview experience',exact:true}).focus();await page.keyboard.press('Enter');await expect(page.locator('#interview-error')).toBeFocused();await page.getByRole('link',{name:'Review this field',exact:true}).focus();await page.keyboard.press('Enter');await expect(page.getByLabel('Target role/title',{exact:true})).toBeFocused();await scanInsider(page,'discovery-invalid-form');
  await page.goto('/explore?q=x');await expect(page.getByRole('main').getByRole('alert')).toBeVisible();await page.getByRole('link',{name:'Start a new search',exact:true}).click();await expect(page.getByLabel('Search public conversations',{exact:true})).toHaveValue('');
 }
 const removed=await page.request.post('/api/account/delete',{headers:{origin:baseURL!,'Idempotency-Key':randomUUID()},data:{password:user.password,confirmation:'DELETE'}});expect(removed.status()).toBe(200);expect((await page.request.get(`/api/posts/${id}`)).status()).toBe(404);
 expect(errors).toEqual([]);
});

test('full-window shell: reading measure, media, viewport widths and theme navigation',async({page})=>{
 const stage=process.env.UNLINKED_LAYOUT_CAPTURE==='before'?'before':'after';
 const title=`Synthetic cross-field scheduling ${randomBytes(4).toString('hex')}`;
 let diagnosticPhase='setup';const networkDiagnostics:unknown[]=[];
 const errors:string[]=[];page.on('pageerror',error=>{errors.push('page-error:'+error.name);networkDiagnostics.push({phase:diagnosticPhase,event:'page-error',fetch:/fetch/i.test(error.name),frames:(error.stack??'').split('\n').map(line=>line.match(/^([A-Za-z_$][A-Za-z0-9_$.<>-]{0,80})@/)?.[1]).filter(Boolean).slice(0,8)});});page.on('console',m=>{if(m.type()==='error'&&/hydrat|did not match/i.test(m.text()))errors.push('hydration');});
 page.on('requestfailed',request=>{const url=new URL(request.url());networkDiagnostics.push({phase:diagnosticPhase,event:'request-failed',route:['feed','rooms','posts','interviews','companies','explore','api','_next'].find(p=>url.pathname.startsWith('/'+p))??'other',rsc:url.searchParams.has('_rsc'),resource:request.resourceType(),cancelled:/abort|cancel/i.test(request.failure()?.errorText??'')});});
 await member(page);await page.goto('/rooms/breakroom');await openPostComposer(page);
 await page.getByLabel('Title',{exact:true}).fill(title);await page.getByLabel('Post text',{exact:true}).fill('Synthetic layout fixture. How do teams coordinate shared equipment, rehearsal space, classrooms or clinical handovers?\n\nThis fictional discussion checks reading width across fields and contains no real workplace information.');
 const image=await sharp({create:{width:1440,height:600,channels:3,background:'#777777'}}).png().toBuffer();await page.getByLabel('Add images',{exact:true}).setInputFiles({name:'synthetic-wide.png',mimeType:'image/png',buffer:image});await expect(page.getByText('Image 1 ready.',{exact:true})).toBeVisible();await page.getByLabel('Description for image 1',{exact:true}).fill('Synthetic grayscale shared-space diagram');await page.getByRole('button',{name:'Publish post',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Post published.'})).toBeFocused();await page.getByRole('link',{name:title,exact:true}).click();await expect(page).toHaveURL(/\/posts\//);await expect(page.getByRole('heading',{level:1,name:title,exact:true})).toBeVisible();await expect(page.getByRole('textbox',{name:'Reply to this post',exact:true})).toBeVisible();const detail=new URL(page.url()).pathname;const measures:unknown[]=[];
 for(const theme of ['light','dark']){
  await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);
  for(const width of [1440,1024,768,390,320]){
   await page.setViewportSize({width,height:900});
   for(const [screen,path] of [['feed','/feed'],['rooms','/rooms'],['room','/rooms/breakroom'],['post',detail]]){
    diagnosticPhase=`${screen}-${theme}-${width}`;await page.goto(path);await expect(page.getByRole('heading',{level:1})).toBeVisible();await expect(page.getByRole('combobox',{name:'Theme',exact:true})).toBeEnabled();await page.evaluate(()=>document.fonts.ready);
    const geometry=await page.evaluate(()=>{const main=document.querySelector('main')!,box=main.getBoundingClientRect(),body=main.querySelector('article p'),image=main.querySelector('article img'),nav=document.querySelector('aside'),header=document.querySelector('header')!,context=document.querySelector('aside[aria-label="Discover"]')?.getBoundingClientRect();return {viewport:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,mainTop:box.top,headerBottom:header.getBoundingClientRect().bottom,mainLeft:box.left,mainRight:box.right,mainWidth:box.width,paragraphWidth:body?.getBoundingClientRect().width??null,imageWidth:image?.getBoundingClientRect().width??null,railVisible:!!nav&&nav.getBoundingClientRect().width>0,contextLeft:context?.width?context.left:null};});
    expect(geometry.scroll).toBeLessThanOrEqual(geometry.viewport);expect(geometry.railVisible).toBe(width>=1000);
    if(stage==='after'){expect(Math.abs(geometry.mainTop-geometry.headerBottom)).toBeLessThanOrEqual(1);const contextVisible=width>=1240&&(screen==='feed'||screen==='rooms');expect(geometry.contextLeft!==null).toBe(contextVisible);if(contextVisible)expect(geometry.mainRight).toBeLessThanOrEqual(geometry.contextLeft!);else expect(geometry.viewport-geometry.mainRight).toBeLessThanOrEqual(33);if(width>=1000)expect(geometry.mainLeft).toBeLessThanOrEqual(290);if(geometry.paragraphWidth)expect(geometry.paragraphWidth).toBeLessThanOrEqual(800);}
    measures.push({theme,width,screen,...geometry});
    if(width===1440||width===390)await scanInsider(page,`shell-${stage}-${screen}-${theme}-${width}`);await page.screenshot({path:`.tmp/phase-2f3a/${stage}-${screen}-${theme}-${width}-${test.info().project.name}.png`,fullPage:true,animations:'disabled',caret:'initial'});
   }
  }
 }
 await page.setViewportSize({width:1440,height:900});await page.goto(detail);await expect(page.getByRole('combobox',{name:'Theme',exact:true})).toBeEnabled();const zoomStyle=await page.addStyleTag({content:'body { zoom: 2; }'});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await page.screenshot({path:`.tmp/phase-2f3a/${stage}-zoom-${test.info().project.name}.png`,fullPage:true,caret:'initial'});await zoomStyle.evaluate(el=>{el.parentNode?.removeChild(el);});await page.setViewportSize({width:720,height:450});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
 await page.setViewportSize({width:390,height:844});const menu=page.getByRole('button',{name:'Menu',exact:true});await menu.focus();await page.keyboard.press('Enter');const dialog=page.getByRole('dialog',{name:'Navigation',exact:true});await expect(dialog.getByRole('button',{name:'Close menu',exact:true})).toBeFocused();await page.keyboard.press('Escape');await expect(menu).toBeFocused();
 await writeFile(`.tmp/phase-2f5a/window-network-${test.info().project.name}.json`,JSON.stringify(networkDiagnostics,null,2));await writeFile(`.tmp/phase-2f3a/${stage}-measurements-${test.info().project.name}.json`,JSON.stringify({measures,errors},null,2));expect(errors).toEqual([]);
});

test('navigation and reading: Rooms, compact posts, reply focus, media and responsive menus',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});
 const browserErrors:string[]=[];
 const hydrationDetails:unknown[]=[];
 let phase='publishing';
 page.on('pageerror',error=>{browserErrors.push(/hydrat|server rendered/i.test(error.message)?'hydration-error':'page-error');hydrationDetails.push({phase,name:['TypeError','ReferenceError','AbortError','NotFoundError','SecurityError','ChunkLoadError','InvalidStateError','QuotaExceededError','UnknownError','NotSupportedError','DataCloneError','SyntaxError','NetworkError','NotAllowedError','HierarchyRequestError','EvalError','URIError','RangeError','Error'].includes(error.name)?error.name:'other',flags:['hydrat','Load failed','Failed to fetch','abort','cancel','NEXT_REDIRECT','removeChild','insertBefore','null','undefined','ResizeObserver','Loading chunk'].filter(value=>error.message.includes(value)),scriptLocations:(error.stack??'').split('\n').map(line=>line.match(/\/(?:_next\/static\/chunks|node_modules)\/([^?\s)]+\.js):([0-9]+):([0-9]+)/)).filter(Boolean).slice(0,3).map(match=>({file:match![1].split('/').at(-1),line:match![2],column:match![3]}))});});
 page.on('console',message=>{if(message.type()==='error'&&/hydrat|server rendered|did not match/i.test(message.text())){
  const text=message.text();browserErrors.push('hydration-console-error');
  // Attribute names and booleans only; never persist console text or DOM values.
  hydrationDetails.push({phase,body:text.includes('<body'),zoom:text.includes('zoom'),attributeMismatch:text.includes('attributes'),attributes:[...text.matchAll(/^[+-]\s+([A-Za-z][\w-]*)=/gm)].map(match=>match[1]),styles:text.split('\n').filter(line=>/^[+-]\s+style=/.test(line)).map(line=>({side:line[0],properties:[...line.matchAll(/([A-Za-z][\w-]*)\s*:/g)].map(match=>match[1])})),tags:[...new Set([...text.matchAll(/<([A-Za-z][\w-]*)[\s>]/g)].map(match=>match[1]))]});
 }});
 const user=await member(page),suffix=randomBytes(4).toString('hex');
 await page.goto('/rooms');await expect(page.getByRole('heading',{name:'Rooms',exact:true})).toBeVisible();
 await page.getByRole('main').getByRole('link',{name:'The Dev Room',exact:true}).click();await expect(page).toHaveURL(/\/rooms\/dev-room$/);
 await expect(page.getByRole('heading',{name:'The Dev Room',exact:true})).toBeVisible();
 const composer=page.locator('main details').filter({has:page.locator('summary').filter({hasText:/^New post$/})});
 await expect(composer).not.toHaveAttribute('open','');await openPostComposer(page);
 await expect(page.getByRole('combobox',{name:/^Room/})).toHaveValue('dev-room');
 const image=await sharp({create:{width:960,height:540,channels:3,background:'#777777'}}).png().toBuffer();
 await page.getByLabel('Add images',{exact:true}).setInputFiles({name:'synthetic-layout.png',mimeType:'image/png',buffer:image});
 await expect(page.getByText('Image 1 ready.',{exact:true})).toBeVisible();await page.getByLabel('Description for image 1',{exact:true}).fill('Grayscale synthetic layout fixture');
 const title=`Synthetic reading discussion ${suffix}`;
 await page.getByLabel('Title',{exact:true}).fill(title);await page.getByLabel('Post text',{exact:true}).fill('Synthetic test discussion. How do you keep a code review readable when a change spans several files?\n\nThis isolated fixture tests long-form text, keyboard interactions and media layout. No genuine community activity is represented.');
 await page.getByRole('button',{name:'Publish post',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Post published.'})).toBeFocused();
 const card=page.getByRole('article').filter({has:page.getByRole('heading',{name:title,exact:true})});await expect(card).toBeVisible();
 await expect(composer).not.toHaveAttribute('open','');
 try {
  await expect.poll(()=>card.getByRole('heading').evaluate(el=>el.getBoundingClientRect().top)).toBeLessThan(500);
 } catch(error) {
  const geometry=await card.getByRole('heading').evaluate(el=>({
   headingTop:el.getBoundingClientRect().top,scrollY,viewport:innerHeight,documentHeight:document.documentElement.scrollHeight,
   confirmationTop:document.activeElement?.getBoundingClientRect().top,
  }));
  await writeFile(`.tmp/phase-2f3/publish-geometry-${test.info().project.name}.json`,JSON.stringify(geometry));
  throw error;
 }
 await card.getByRole('link',{name:title,exact:true}).click();await expect(page).toHaveURL(/\/posts\//);const postPath=new URL(page.url()).pathname;
 await page.getByLabel('Reply to this post',{exact:true}).fill('Synthetic parent reply for the reading test.');await page.getByRole('button',{name:'Publish reply',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Reply published.'})).toBeFocused();
 const parent=page.getByRole('article').filter({has:page.getByText('Synthetic parent reply for the reading test.',{exact:true})});await expect(parent).toBeVisible();
 await parent.getByRole('button',{name:`Reply to @${user.username}`,exact:true}).click();
 const reply=page.getByRole('textbox',{name:`Reply to @${user.username}`,exact:true});await expect(reply).toBeFocused();await reply.fill('Synthetic nested reply. Context is retained without a depth label.');await page.getByRole('button',{name:'Publish reply',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Reply published.'})).toBeFocused();
 await expect(page.getByText('Synthetic nested reply. Context is retained without a depth label.',{exact:true})).toBeVisible();
 const parentLink=page.getByRole('link',{name:'Parent reply',exact:true});await parentLink.focus();await page.keyboard.press('Enter');await expect(parent).toBeFocused();
 const root=page.getByRole('article').filter({has:page.getByRole('heading',{name:title,exact:true})});
 await root.getByRole('button',{name:'Like post',exact:true}).click();await expect(root.getByText('1 like',{exact:true})).toBeVisible();await root.getByRole('button',{name:'Save post',exact:true}).click();await expect(root.getByRole('button',{name:'Unsave post',exact:true})).toHaveAttribute('aria-pressed','true');
 await root.getByRole('button',{name:'Report',exact:true}).click();const report=page.getByRole('dialog',{name:'Report this post',exact:true});await expect(report).toBeVisible();await page.keyboard.press('Escape');await expect(root.getByRole('button',{name:'Report',exact:true})).toBeFocused();
 const project=test.info().project.name;
 for(const theme of ['light','dark']){
  await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);
  for(const [screen,path,heading]of [['feed','/feed','Feed'],['rooms','/rooms','Rooms'],['room','/rooms/dev-room','The Dev Room'],['post',postPath,title]]){
   phase=`${screen}-${theme}`;
   await page.goto(path);await expect(page.getByRole('heading',{level:1})).toHaveText(heading);await expect(page.getByRole('combobox',{name:'Theme',exact:true})).toBeEnabled();await page.evaluate(()=>document.fonts.ready);
   if(screen==='feed'||screen==='room'||screen==='post')await expect(page.getByRole('article').filter({has:page.getByRole('heading',{name:title,exact:true})}).getByRole('img',{name:'Grayscale synthetic layout fixture',exact:true})).toBeVisible();
   await scanInsider(page,`reading-${screen}-${theme}`);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
   // Playwright's default caret hiding mutates inline styles during streamed hydration.
   await page.screenshot({path:`.tmp/phase-2f3/${screen}-${theme}-${project}.png`,fullPage:true,caret:'initial'});
  }
 }
 for(const theme of ['light','dark']){
  phase=`menu-${theme}`;
  await page.goto(postPath);
  await expect(page.getByRole('heading',{level:1,name:title,exact:true})).toBeVisible();
  const themeControl=page.getByRole('combobox',{name:'Theme',exact:true});
  await expect(themeControl).toBeEnabled();
  await themeControl.selectOption(theme);
  const menu=page.getByRole('button',{name:'Menu',exact:true});
  if(await menu.isVisible()){
   await menu.focus();await page.keyboard.press('Enter');const navigation=page.getByRole('dialog',{name:'Navigation',exact:true});await expect(navigation.getByRole('button',{name:'Close menu',exact:true})).toBeFocused();
   await scanInsider(page,`reading-menu-${theme}`);await page.screenshot({path:`.tmp/phase-2f3/navigation-expanded-${theme}-${project}.png`,caret:'initial'});
   await page.keyboard.press(project==='mobile-webkit'?'Alt+Shift+Tab':'Shift+Tab');
   expect(await page.evaluate(()=>!!document.activeElement?.closest('dialog[open]'))).toBe(true);
   await page.keyboard.press('Escape');await expect(menu).toBeFocused();await expect(menu).toHaveAttribute('aria-expanded','false');
   await menu.click();
   const roomsLoaded=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/me'&&response.ok());
   await navigation.getByRole('link',{name:'Rooms',exact:true}).click();
   await expect(page).toHaveURL(/\/rooms$/);await expect(page.getByRole('main')).toBeFocused();await expect(navigation).not.toBeVisible();
   await expect(page.getByRole('heading',{name:'Rooms',exact:true,level:1})).toBeVisible();
   await roomsLoaded;
  }else{
   const navigation=page.getByRole('navigation',{name:'Application',exact:true});await navigation.locator('summary').click();await expect(navigation.getByRole('link',{name:'Profile settings',exact:true})).toBeVisible();
   await page.screenshot({path:`.tmp/phase-2f3/navigation-expanded-${theme}-${project}.png`,fullPage:true,caret:'initial'});
  }
 }
 const original=page.viewportSize()!;
 phase='narrow';
 await page.setViewportSize({width:320,height:664});
 for(const [screen,path,heading]of [['feed','/feed','Feed'],['rooms','/rooms','Rooms'],['room','/rooms/dev-room','The Dev Room'],['post',postPath,title]]){
  await page.goto(path);await expect(page.getByRole('heading',{level:1})).toHaveText(heading);await expect(page.getByRole('combobox',{name:'Theme',exact:true})).toBeEnabled();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await page.screenshot({path:`.tmp/phase-2f3/${screen}-320-${project}.png`,fullPage:true,caret:'initial'});
 }
 phase='zoom';await page.setViewportSize({width:1280,height:720});await page.goto(postPath);await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();
 // SSR headings can appear before hydration; do not mutate body styles until it commits.
 await expect(page.getByRole('combobox',{name:'Theme',exact:true})).toBeEnabled();
 // CSS zoom is actual layout magnification; 640px separately checks desktop browser-zoom reflow.
 await page.evaluate(()=>{document.body.style.zoom='2';});
 expect(await page.locator('body').evaluate(el=>getComputedStyle(el).zoom)).toBe('2');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
 await page.screenshot({path:`.tmp/phase-2f3/post-200-percent-${project}.png`,fullPage:true,caret:'initial'});
 await page.evaluate(()=>{document.body.style.zoom='';document.documentElement.style.fontSize='200%';});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
 await page.evaluate(()=>{document.documentElement.style.fontSize='';});await page.setViewportSize({width:640,height:360});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await page.setViewportSize(original);
 phase='deletion';await page.goto(postPath);await expect(parent).toBeVisible();await parent.getByRole('button',{name:'Delete your reply',exact:true}).click();
 const deletion=page.getByRole('dialog',{name:'Delete your reply?',exact:true});await deletion.getByRole('button',{name:'Delete reply text',exact:true}).click();await expect(deletion.getByRole('status')).toContainText('Removed');await deletion.getByRole('button',{name:'Done',exact:true}).click();
 await expect(page.getByRole('article',{name:'Unavailable reply',exact:true})).toBeVisible();await expect(page.getByText('Synthetic nested reply. Context is retained without a depth label.',{exact:true})).toBeVisible();
 await page.screenshot({path:`.tmp/phase-2f3/post-unavailable-parent-${project}.png`,fullPage:true,caret:'initial'});
 await writeFile(`.tmp/phase-2f3/reading-errors-${project}.json`,JSON.stringify(browserErrors));await writeFile(`.tmp/phase-2f3/hydration-details-${project}.json`,JSON.stringify(hydrationDetails));expect(browserErrors).toEqual([]);
});

test("Daily Pulse and Stories support scheduling, single-tap voting, keyboard reading and canonical discussions", async ({ page, browser, baseURL }) => {
  const admin = await member(page);
  const now = new Date().toISOString().slice(0, 10);
  await ownerQuery("SELECT identity.set_moderator($1,true,'SYNTHETIC-ENGAGEMENT-E2E')", [admin.profileId]);
  const mobile = test.info().project.name === "mobile-webkit";
  const category = mobile ? { value: "culture", name: "Workplace culture" } : { value: "decisions", name: "Career decisions" };
  const context = await browser.newContext({ baseURL, ...devices[mobile ? "iPhone 13" : "Desktop Chrome"] });
  try {
    await page.goto("/moderation/pulse");
    await page.getByLabel("Question", { exact: true }).fill("Synthetic poll about switching professional focus?");
    await page.getByLabel("Answer 1", { exact: true }).fill("Learn through practice");
    await page.getByLabel("Answer 2", { exact: true }).fill("Learn through reading");
    await page.getByRole("button", { name: "Schedule poll", exact: true }).click();
    await expect(page.getByText("Poll scheduled.", { exact: true })).toBeVisible();
    const voter = await context.newPage();
    await voter.goto("/pulse");
    await expect(voter.getByRole("link", { name: "Sign in", exact: true }).last()).toBeVisible();
    await member(voter);
    await voter.goto("/pulse");
    await voter.getByRole("button", { name: "Learn through practice", exact: true }).click();
    await expect(voter.getByRole("status").filter({ hasText: "Vote recorded." })).toBeVisible();
    await expect(voter.getByRole("button", { name: "Learn through practice", exact: true })).toHaveCount(0);
    await voter.getByRole("link", { name: "Archive", exact: true }).click();
    await expect(voter.getByText("There are no earlier polls in this view.", { exact: true })).toBeVisible();

    for (const title of ["Synthetic reader story Alpha", "Synthetic reader story Beta"]) {
      await page.goto("/stories/new");
      await expect(page.getByRole("heading", { name: "Write a story", exact: true })).toBeVisible();
      await page.getByRole("combobox", { name: "Category", exact: true }).selectOption(category.value);
      await page.getByLabel("Title", { exact: true }).fill(title);
      await page.getByLabel("Story", { exact: true }).fill("Synthetic short experience for testing the finite story reader.");
      await page.getByRole("button", { name: "Publish story", exact: true }).click();
      await expect(page.getByRole("link", { name: "Open discussion", exact: true })).toBeVisible();
    }
    const storyResponse = await voter.goto("/stories");
    await expect(voter.getByRole("heading", { name: "Stories", exact: true, level: 1 })).toBeVisible();
    await expect(voter.getByRole("combobox", { name: "Theme", exact: true })).toBeEnabled();
    await voter.getByRole("link", { name: category.name, exact: true }).click();
    await expect(voter).toHaveURL(new RegExp(`/stories\\?category=${category.value}$`));
    const reader = voter.getByRole("region", { name: "Stories", exact: true });
    try {
      await expect(reader.getByRole("article")).toHaveCount(2);
      await expect(reader.getByRole("heading", { name: "Synthetic reader story Beta" })).toBeVisible();
    } catch (error) {
      const state = await voter.evaluate(() => {
        const main = document.querySelector("main");
        const headings = Array.from(main?.querySelectorAll("h1,h2") ?? [], element => element.textContent);
        return {
          onStories: location.pathname === "/stories",
          reader: !!main?.querySelector('[role="region"][aria-label="Stories"]'),
          articles: main?.querySelectorAll("article").length ?? 0,
          storiesHeading: headings.includes("Stories"),
          firstStory: headings.includes("Synthetic reader story Alpha"),
          secondStory: headings.includes("Synthetic reader story Beta"),
          genericError: headings.includes("Community unavailable"),
        };
      }).catch(() => ({ unavailable: true }));
      await writeFile(`.tmp/engagement-v1/browser-story-${test.info().project.name}.json`, JSON.stringify({ status: storyResponse?.status(), state }));
      throw error;
    }
    if (mobile) {
      const snap = await reader.evaluate(element => getComputedStyle(element).scrollSnapType);
      expect(snap).toMatch(/^y(?: proximity)?$/);
      await reader.evaluate(element => { element.scrollTop = element.scrollHeight; });
      await expect(voter.getByRole("button", { name: "Next", exact: true })).toBeDisabled();
      await voter.getByRole("button", { name: "Previous", exact: true }).click();
      await expect(voter.getByRole("button", { name: "Previous", exact: true })).toBeDisabled();
    }
    await reader.focus();
    await voter.keyboard.press("ArrowDown");
    await expect(voter.getByRole("button", { name: "Next", exact: true })).toBeDisabled();
    const selected = reader.getByRole("heading", { name: "Synthetic reader story Alpha" });
    await expect(selected).toBeInViewport();
    await expect(selected).toBeFocused();
    const first = reader.getByRole("article").filter({ hasText: "Synthetic reader story Alpha" });
    await first.getByRole("link", { name: "Discuss", exact: true }).click();
    await expect(voter.getByRole("heading", { level: 1 })).toHaveText("Synthetic reader story Alpha");
    await voter.getByLabel("Reply to this post", { exact: true }).fill("Synthetic canonical story reply.");
    await voter.getByRole("button", { name: "Publish reply", exact: true }).click();
    await expect(voter.getByText("Synthetic canonical story reply.", { exact: true })).toBeVisible();
  } finally {
    await context.close();
    await ownerQuery("DELETE FROM community.pulse_polls WHERE day=$1 AND question=$2", [now, "Synthetic poll about switching professional focus?"]);
  }
});

test("Weekly Reveal supports moderator preview, approval, member discovery and voluntary visits", async ({ page, browser, baseURL }) => {
  const admin = await member(page);
  await ownerQuery("SELECT identity.set_moderator($1,true,'SYNTHETIC-REVEAL-E2E')", [admin.profileId]);
  const { week, today } = (await ownerQuery(`
    SELECT (date_trunc('week',now() AT TIME ZONE 'UTC')::date-7)::text AS week,
      ((now() AT TIME ZONE 'UTC')::date)::text AS today
  `)).rows[0];
  const title = "Synthetic Weekly Reveal browser story";
  const excerpt = "Synthetic story excerpt for moderator preview.";
  const { id } = (await ownerQuery(`
    INSERT INTO community.posts(profile_id,room_id,title,body,created_at)
    SELECT $1,id,$2,$3,$4::date FROM community.rooms WHERE slug='dev-room' RETURNING id
  `, [admin.profileId, title, excerpt, week])).rows[0];
  const mobile = test.info().project.name === "mobile-webkit";
  const context = await browser.newContext({ baseURL, ...devices[mobile ? "iPhone 13" : "Desktop Chrome"] });
  try {
    await ownerQuery("INSERT INTO community.stories(post_id,category,created_at) VALUES($1,'culture',$2::date)", [id, week]);
    await page.goto("/moderation");
    await page.getByRole("link", { name: "Manage Weekly Reveal", exact: true }).click();
    await page.getByRole("button", { name: "Open week", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`week=${week}$`));
    const releaseDate = page.getByLabel("Release date (UTC)");
    await releaseDate.fill(today);
    await releaseDate.blur();
    await page.locator("label").filter({ hasText: title }).click();
    await expect(page.getByRole("checkbox", { name: title, exact: true })).toBeChecked();
    await page.getByRole("button", { name: "Save draft and preview", exact: true }).click();
    const preview = page.getByRole("region", { name: "Member preview" });
    await expect(preview.getByText(excerpt, { exact: true })).toBeVisible();
    await scanInsider(page, "weekly-reveal-moderation");
    const approve = page.getByRole("button", { name: "Approve preview", exact: true });
    await page.bringToFront();
    await approve.focus();
    await expect(approve).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: /^Approved/ })).toBeVisible();
    await page.getByRole("button", { name: "Confirm publication", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: /^Published/ })).toBeVisible();

    const reader = await context.newPage();
    await reader.goto("/feed?view=discover");
    const teaser = () => reader.getByRole("link", { name: "Weekly Reveal", exact: true });
    await expect(teaser()).toHaveCount(0);
    await member(reader);
    await reader.goto("/feed");
    await expect(teaser()).toBeVisible();
    await reader.getByRole("navigation", { name: "Feed view" }).getByRole("link", { name: "Discover", exact: true }).click();
    await teaser().click();
    await expect(reader.getByRole("heading", { name: "Weekly Reveal", exact: true, level: 1 })).toBeVisible();
    await expect(reader.getByRole("region", { name: "Professional stories" }).getByRole("link", { name: title, exact: true })).toBeVisible();
    await expect(reader.getByRole("heading", { name: "Daily Pulse results", exact: true })).toHaveCount(0);
    await reader.getByText("Optional visit counts", { exact: true }).click();
    await reader.getByRole("button", { name: "Count this visit", exact: true }).click();
    await expect(reader.getByRole("status").filter({ hasText: "This visit was counted for today." })).toBeVisible();
    await reader.getByRole("button", { name: "Remove my counts for this issue", exact: true }).click();
    await expect(reader.getByRole("status").filter({ hasText: "Your counts for this issue were removed." })).toBeVisible();
    await scanInsider(reader, "weekly-reveal-member");
    await reader.setViewportSize({ width: 320, height: 680 });
    expect(await reader.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await reader.getByRole("link", { name: "Previous reveals", exact: true }).click();
    await expect(reader.getByRole("region", { name: "Previous reveals" }).getByRole("link", { name: /^Week of/ })).toHaveCount(1);

    await page.bringToFront();
    await page.getByRole("button", { name: "Withdraw reveal", exact: true }).click();
    await page.getByRole("button", { name: "Confirm withdrawal", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: /^Withdrawn/ })).toBeVisible();
    await reader.goto("/feed");
    await expect(teaser()).toHaveCount(0);
  } finally {
    await context.close();
    await ownerQuery("DELETE FROM community.weekly_reveals WHERE week=$1", [week]);
    await ownerQuery("DELETE FROM community.posts WHERE id=$1", [id]);
  }
});

test("Open Loops connect discussions, private notifications, Explore and both Feed views", async ({ page, browser, baseURL }) => {
  await member(page);
  const title = `Synthetic open discussion ${randomUUID().slice(0,8)}`;
  const created = await page.request.post("/api/posts", {
    headers: { origin: baseURL!, "Idempotency-Key": randomUUID() },
    data: { roomSlug: "dev-room", title, body: "Synthetic workplace discussion for the Open Loops browser journey." },
  });
  expect(created.status()).toBe(201);
  const { post } = await created.json();
  const url = `/posts/${post.id}`;
  await page.goto(url);
  await page.getByText("Add a follow-up", { exact: true }).click();
  await page.getByRole("button", { name: "Save follow-up", exact: true }).click();
  const followUp = page.getByRole("region", { name: "Discussion follow-up" });
  await expect(followUp.getByText(/^Pending ·/)).toBeVisible();
  const context = await browser.newContext({ baseURL, ...devices[test.info().project.name==="mobile-webkit" ? "iPhone 13" : "Desktop Chrome"] });
  try {
    const follower = await context.newPage();
    const followerAccount = await member(follower);
    await follower.goto(url);
    const follow = follower.getByRole("button", { name: "Follow discussion", exact: true });
    await follow.click();
    await expect(follow).toHaveAttribute("aria-pressed","true");
    await follower.goto("/notifications");
    await expect(follower.getByRole("link",{name:title,exact:true})).toHaveCount(0);
    await page.goto(url);
    await page.bringToFront();
    await expect(page.getByRole("combobox",{name:"Theme",exact:true})).toBeEnabled();
    const editor=page.getByRole("button",{name:"Edit follow-up",exact:true});
    await editor.press("Enter");
    await expect(editor).toHaveAttribute("aria-expanded","true");
    await page.getByRole("combobox",{name:"Discussion status"}).selectOption("resolved");
    await page.getByLabel("Follow-up (optional)",{exact:true}).fill("Synthetic resolved outcome.");
    await page.getByRole("button",{name:"Save follow-up",exact:true}).click();
    await expect(followUp.getByText("Synthetic resolved outcome.",{exact:true})).toBeVisible();
    await follower.goto("/notifications");
    const notice=follower.getByRole("list",{name:"Discussion updates"}).getByRole("listitem").filter({hasText:title});
    await expect(notice.getByText(/Unread.*Resolved/)).toBeVisible();
    await notice.getByRole("button",{name:"Mark as read",exact:true}).click();
    await expect(notice.getByRole("status")).toHaveText("Marked as read.");
    await expect(notice.getByText(/Unread.*Resolved/)).toHaveCount(0);
    await scanInsider(follower,"open-loop-notifications");
    await notice.getByRole("link",{name:title,exact:true}).click();
    await expect(follower.getByText("Synthetic resolved outcome.",{exact:true})).toBeVisible();
    await follower.goto("/explore?view=updates");
    await expect(follower.getByRole("region",{name:"Open Loops"}).getByRole("link",{name:title,exact:true})).toBeVisible();
    await follower.goto("/feed?view=discover");
    await expect(follower.getByRole("heading",{name:"Discover",exact:true,level:1})).toBeVisible();
    await expect(follower.getByRole("list",{name:"Discovered discussions"}).getByRole("link",{name:title,exact:true})).toBeVisible();
    await follower.getByRole("navigation",{name:"Feed view"}).getByRole("link",{name:"Chronological",exact:true}).click();
    await expect(follower.getByRole("heading",{name:"Feed",exact:true,level:1})).toBeVisible();
    await expect(follower.getByRole("list",{name:"Community posts"}).getByRole("link",{name:title,exact:true})).toBeVisible();
    await follower.goto("/notifications");
    await expect(follower.getByRole("link",{name:title,exact:true})).toBeVisible();
    expect((await follower.request.post("/api/auth/sign-out",{headers:{origin:baseURL!},data:{}})).status()).toBe(200);
    await follower.evaluate(() => window.dispatchEvent(new Event("unlinked:session-changed")));
    await expect(follower.getByRole("link",{name:title,exact:true})).toHaveCount(0);
    expect((await follower.request.get("/api/me/notifications")).status()).toBe(401);
    await signIn(follower,followerAccount.email,followerAccount.password);
    await expect(follower).toHaveURL(/\/me$/);
    await follower.goto(url);
    await expect(follow).toHaveAttribute("aria-pressed","true");
    await follow.click();
    await expect(follow).toHaveAttribute("aria-pressed","false");
    await expect(follower.getByRole("status").filter({hasText:"Discussion unfollowed."})).toBeVisible();
    await follower.goto("/notifications");
    await expect(follower.getByRole("link",{name:title,exact:true})).toHaveCount(0);
  } finally { await context.close(); }
});

test("verified onboarding, posting persistence, cross-engine visibility, logout, and account deletion", async ({ page, context, baseURL }) => {
  const user = await member(page);
  const title = `Browser persistence ${randomBytes(5).toString("hex")}`;
  let card = await publish(page, title);
  await expect(card).toContainText(`@${user.username}`);
  await page.reload(); await expect(card).toBeVisible();
  const otherBrowser = await (test.info().project.name === "desktop-chromium" ? webkit : chromium).launch();
  try {
    const guest = await otherBrowser.newPage();
    await guest.goto(`${baseURL}/rooms/dev-room`);
    await expect(guest.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await guest.goto(`${baseURL}/rooms/breakroom`);
    await expect(guest.getByRole("heading", { name: title, exact: true })).toHaveCount(0);
  } finally { await otherBrowser.close(); }
  await page.goto("/me");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  expect((await page.request.get("/api/me")).status()).toBe(401);
  await signIn(page, user.email, user.password); await expect(page).toHaveURL(/\/me$/);
  const secondSession = await context.browser()!.newContext({ baseURL });
  const signedElsewhere = await secondSession.newPage();
  await signIn(signedElsewhere, user.email, user.password); await expect(signedElsewhere).toHaveURL(/\/me$/);
  try {
  await page.goto("/settings/account");
  const open = page.getByRole("button", { name: "Delete my account" });
  await open.click();
  let dialog = page.getByRole("dialog", { name: "Delete your account?" });
  await expect(dialog.getByLabel("Current password")).toBeFocused();
  await page.keyboard.press("Escape"); await expect(open).toBeFocused();
  await open.click();
  dialog = page.getByRole("dialog", { name: "Delete your account?" });
  await dialog.getByLabel("Current password").fill(user.password);
  await dialog.getByLabel("Type DELETE to confirm").fill("DELETE");
  const deletion = page.waitForResponse((response) => response.url().endsWith("/api/account/delete"));
  await dialog.getByRole("button", { name: "Confirm account deletion" }).click();
  expect((await deletion).status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Your account has been deleted." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your account has been deleted." })).toBeFocused();
  expect((await page.request.get("/api/me")).status()).toBe(401);
  await page.goto("/me"); await expect(page).toHaveURL(/\/sign-in$/);
  await page.goto("/rooms/dev-room"); card = page.getByRole("article").filter({ hasText: title });
  await expect(card).toHaveCount(0);
  await signedElsewhere.goto("/me"); await expect(signedElsewhere).toHaveURL(/\/sign-in$/);
  } finally { await secondSession.close(); }
});

test("reporter privacy, moderation authorization, hide/restore, and author-only deletion dialogs", async ({ page, context }) => {
  const author = await member(page);
  const title = `Browser review ${randomBytes(5).toString("hex")}`;
  await publish(page, title);
  // A new context is required: pages in the author's context intentionally share its session.
  const independent = await context.browser()!.newContext({ baseURL: test.info().project.use.baseURL ?? `http://127.0.0.1:${process.env.UNLINKED_E2E_PORT}` });
  const reviewer = await independent.newPage();
  try {
    const moderator = await member(reviewer);
    await reviewer.goto("/moderation");
    await expect(reviewer.getByRole("heading", { name: "Moderation" })).toHaveCount(0);
    const queueDenied = await reviewer.request.get("/api/moderation/queue"); expect(queueDenied.status()).toBe(403);
    await reviewer.goto("/rooms/dev-room");
    const otherCard = reviewer.getByRole("article").filter({ hasText: title });
    await expect(otherCard.getByRole("button", { name: "Delete your post" })).toHaveCount(0);
    const report = otherCard.getByRole("button", { name: "Report", exact: true });
    await reviewer.bringToFront();await deferClickFrames(reviewer,'Report');
    await report.click(); const reportDialog = reviewer.getByRole("dialog", { name: "Report this post" });
    await expect(reportDialog.getByLabel("Reason")).toBeFocused();
    await reviewer.keyboard.press("Tab");
    expect(await releaseClickFrames(reviewer)).toBeGreaterThan(0);
    await expect(reportDialog.getByLabel("Explanation (optional)")).toBeFocused();
    await reviewer.keyboard.press("Escape"); await expect(report).toBeFocused();
    await report.click();
    await reportDialog.getByLabel("Reason").selectOption("spam");
    await reportDialog.getByLabel("Explanation (optional)").fill("Synthetic review context; no private identity.");
    await reportDialog.getByRole("button", { name: "Submit report" }).click();
    await expect(reportDialog.getByRole("status")).toBeFocused();
    await expect(reportDialog.getByRole("status")).toContainText("Your report was received");
    await reportDialog.getByRole("button", { name: "Done" }).click(); await expect(report).toBeFocused();
    await ownerQuery("SELECT identity.set_moderator($1,true,'E2E-AUTHORIZED-REVIEW')", [moderator.profileId]);
    await reviewer.goto("/moderation");
    await expect(reviewer.getByRole("heading", { name: "Moderation" })).toBeVisible();
    await reviewer.getByRole("link", { name: title, exact: true }).click();
    await expect(reviewer.getByText(moderator.email, { exact: true })).toHaveCount(0);
    await expect(reviewer.getByText(author.email, { exact: true })).toHaveCount(0);
    await reviewer.getByRole("button", { name: "Hide post", exact: true }).click();
    let decision = reviewer.getByRole("dialog", { name: "Confirm hide" });
    await expect(decision.getByRole("button", { name: "Cancel" })).toBeFocused();
    await decision.getByRole("button", { name: "Confirm decision" }).click();
    await expect(reviewer.getByRole("button", { name: "Restore post" })).toBeVisible();
    await page.reload(); await expect(page.getByRole("heading", { name: title, exact: true })).toHaveCount(0);
    await reviewer.getByRole("button", { name: "Restore post" }).click(); decision = reviewer.getByRole("dialog", { name: "Confirm restore" });
    await decision.getByRole("button", { name: "Confirm decision" }).click();
    await expect(reviewer.getByRole("button", { name: "Hide post", exact: true })).toBeVisible();
    await page.reload(); const ownCard = page.getByRole("article").filter({ hasText: title });
    await ownCard.getByRole("button", { name: "Delete your post" }).click();
    const remove = page.getByRole("dialog", { name: "Delete your post?" });
    await expect(remove.getByRole("button", { name: "Cancel" })).toBeFocused();
    await remove.getByRole("button", { name: "Delete post text" }).click();
    await expect(remove.getByRole("status")).toContainText("Removed from public feeds");
    await remove.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("heading", { name: "The Dev Room", exact: true })).toBeFocused();
    await expect(page.getByRole("heading", { name: title, exact: true })).toHaveCount(0);
  } finally { await independent.close(); }
});

test("persistent replies, likes, private saves, reply moderation and deletion preserve other members", async ({page, context, baseURL}) => {
 const author=await member(page);const title=`Social browser ${randomBytes(4).toString("hex")}`;let card=await publish(page,title);
 await card.getByRole("button",{name:"Like post",exact:true}).click();await expect(card.getByRole("button",{name:"Unlike post",exact:true})).toHaveAttribute("aria-pressed","true");
 await card.getByRole("button",{name:"Save post",exact:true}).click();await expect(card.getByRole("button",{name:"Unsave post",exact:true})).toBeEnabled();
 await page.goto("/saved");await page.getByRole("link",{name:title,exact:true}).click();await expect(page).toHaveURL(/\/posts\/[0-9a-f-]+$/);const detailURL=page.url();const rootId=new URL(detailURL).pathname.split("/").at(-1)!;
 await page.getByLabel("Reply to this post",{exact:true}).fill("Synthetic parent browser reply");await page.getByRole("button",{name:"Publish reply",exact:true}).click();
 const own=page.getByRole("article",{name:`Reply by @${author.username}`,exact:true});await expect(own).toContainText("Synthetic parent browser reply");
 const otherContext=await context.browser()!.newContext({baseURL});const other=await otherContext.newPage();
 try {
  const memberB=await member(other);await other.goto(detailURL);
  const parent=other.getByRole("article",{name:`Reply by @${author.username}`,exact:true});
  await expect(parent.getByRole("button",{name:"Delete your reply"})).toHaveCount(0);
  await parent.getByRole("button",{name:"Like reply",exact:true}).click();await expect(parent.getByRole("button",{name:"Unlike reply",exact:true})).toHaveAttribute("aria-pressed","true");
  await parent.getByRole("button",{name:`Reply to @${author.username}`,exact:true}).click();
  const composer=other.getByRole("textbox",{name:`Reply to @${author.username}`,exact:true});await expect(composer).toBeFocused();await composer.fill("Synthetic unrelated child browser reply");
  await other.getByRole("button",{name:"Publish reply",exact:true}).click();await expect(other.getByText("Synthetic unrelated child browser reply",{exact:true})).toBeVisible();
  await parent.getByRole("button",{name:"Report",exact:true}).click();const report=other.getByRole("dialog",{name:"Report this reply"});
  await expect(report.getByLabel("Reason")).toBeFocused();await report.getByLabel("Reason").selectOption("spam");await report.getByRole("button",{name:"Submit report"}).click();await expect(report.getByRole("status")).toContainText("Your report was received");await report.getByRole("button",{name:"Done"}).click();
  await ownerQuery("SELECT identity.set_moderator($1,true,'E2E-SOCIAL-REVIEW')",[memberB.profileId]);await other.goto("/moderation");await other.getByRole("link",{name:"Reply",exact:true}).click();
  await expect(other.getByText("Reviewing a reply.",{exact:false})).toBeVisible();
  await other.getByRole("button",{name:"Hide post",exact:true}).click();await other.getByRole("dialog",{name:"Confirm hide"}).getByRole("button",{name:"Confirm decision"}).click();await expect(other.getByRole("button",{name:"Restore post"})).toBeVisible();
  await page.reload();await expect(page.getByRole("article",{name:"Unavailable reply",exact:true})).toBeVisible();await expect(page.getByText("Synthetic unrelated child browser reply",{exact:true})).toBeVisible();
  await other.getByRole("button",{name:"Restore post"}).click();await other.getByRole("dialog",{name:"Confirm restore"}).getByRole("button",{name:"Confirm decision"}).click();await expect(other.getByRole("button",{name:"Hide post",exact:true})).toBeVisible();
  await page.reload();await own.getByRole("button",{name:"Delete your reply"}).click();const remove=page.getByRole("dialog",{name:"Delete your reply?"});await expect(remove.getByRole("button",{name:"Cancel"})).toBeFocused();await remove.getByRole("button",{name:"Delete reply text"}).click();await expect(remove.getByRole("status")).toContainText("Removed from public feeds");await remove.getByRole("button",{name:"Done"}).click();await expect(page.getByText("Synthetic unrelated child browser reply",{exact:true})).toBeVisible();
  await other.goto("/saved");await expect(other.getByRole("link",{name:title,exact:true})).toHaveCount(0);
  await page.goto("/saved");card=page.getByRole("article").filter({hasText:title});await expect(card).toBeVisible();
  await page.route("**/api/posts/*/saved", async (route) => { if(route.request().method()==="DELETE") await route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({message:"Synthetic unavailable service. Retry safely."})});else await route.continue(); });
  await card.getByRole("button",{name:"Unsave post",exact:true}).click();await expect(card.getByRole("status").filter({hasText:"Synthetic unavailable service"})).toBeFocused();await expect(card).toBeVisible();await expect(card.getByRole("button",{name:"Unsave post",exact:true})).toHaveAttribute("aria-pressed","true");
  await page.unroute("**/api/posts/*/saved");
  await card.getByRole("button",{name:"Unsave post",exact:true}).click();await expect(page.getByRole("heading",{name:"Saved, just for you."})).toBeFocused();await expect(card).toHaveCount(0);
  await page.goto(detailURL);await page.getByRole("button",{name:"Save post",exact:true}).click();await expect(page.getByRole("button",{name:"Unsave post",exact:true})).toBeEnabled();
  await page.goto("/settings/account");await page.getByRole("button",{name:"Delete my account"}).click();const dialog=page.getByRole("dialog",{name:"Delete your account?"});await dialog.getByLabel("Current password").fill(author.password);await dialog.getByLabel("Type DELETE to confirm").fill("DELETE");await dialog.getByRole("button",{name:"Confirm account deletion"}).click();await expect(page.getByRole("heading",{name:"Your account has been deleted."})).toBeFocused();
  expect((await page.request.get("/api/me/saved")).status()).toBe(401);expect((await other.request.get(`/api/posts/${rootId}/replies`)).status()).toBe(404);
  await other.goto("/my-posts");await expect(other.getByText("Synthetic unrelated child browser reply",{exact:true})).toBeVisible();await expect(other.getByRole("button",{name:"Delete your reply"})).toBeVisible();
 }finally{await otherContext.close();}
});

test("public profile editing, discovery URLs, shared navigation and history protect private identity",async({page,context,baseURL})=>{
 const user=await member(page);const marker=`discovery${randomBytes(4).toString('hex')}`;const nav=await applicationNavigation(page);
 await nav.locator('summary').focus();await page.keyboard.press('Enter');await expect(nav.getByRole('link',{name:'Profile settings',exact:true})).toBeVisible();await nav.getByRole('link',{name:'Profile settings',exact:true}).focus();await page.keyboard.press('Enter');await expect(page).toHaveURL(/\/settings\/profile$/);
 const secondTab=await context.newPage();await secondTab.goto('/settings/profile');
 await page.getByLabel('Public display name (optional)').fill(marker);await page.getByLabel('Bio (optional)').fill('Synthetic public browser biography');await page.getByRole('button',{name:'Save public profile',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'Public profile saved.'})).toBeFocused();
 await secondTab.getByLabel('Bio (optional)').fill('A stale edit must not replace the saved version');await secondTab.getByRole('button',{name:'Save public profile',exact:true}).click();await expect(secondTab.getByRole('main').getByRole('alert').filter({hasText:'Your profile changed'})).toBeFocused();
 await secondTab.getByRole('button',{name:'Reload saved profile (discard unsaved changes)',exact:true}).click();await expect(secondTab.getByLabel('Public display name (optional)')).toHaveValue(marker);await expect(secondTab.getByLabel('Bio (optional)')).toHaveValue('Synthetic public browser biography');await secondTab.close();
 await (await applicationNavigation(page)).locator('summary').click();await nav.getByRole('link',{name:'Public profile',exact:true}).click();await expect(page).toHaveURL(new RegExp(`/u/${user.username.toLowerCase()}$`));await expect(page.getByRole('heading',{name:marker,exact:true})).toBeVisible();await expect(page.getByText(user.email,{exact:true})).toHaveCount(0);
 await page.goBack();await expect(page).toHaveURL(/\/settings\/profile$/);await page.goForward();await expect(page).toHaveURL(new RegExp(`/u/${user.username.toLowerCase()}$`));await page.reload();await expect(page.getByRole('heading',{name:marker,exact:true})).toBeVisible();
 const title=`${marker} public post`;await publish(page,title);
 await page.getByRole('article').filter({has:page.getByRole('heading',{name:title,exact:true})}).getByRole('link',{name:`@${user.username}`,exact:true}).click();await expect(page).toHaveURL(new RegExp(`/u/${user.username.toLowerCase()}$`));await expect(page.getByRole('link',{name:title,exact:true})).toBeVisible();
 const guestContext=await context.browser()!.newContext({baseURL});const guest=await guestContext.newPage();
 try{
  await guest.goto(`/u/${user.username.toLowerCase()}`);await expect(guest.getByRole('link',{name:'Edit public profile',exact:true})).toHaveCount(0);await expect(guest.getByText(user.email,{exact:true})).toHaveCount(0);
  await (await applicationNavigation(guest)).getByRole('link',{name:'Explore',exact:true}).click();await expect(guest).toHaveURL(/\/explore$/);
  await guest.evaluate(()=>{const events:unknown[]=[];Reflect.set(window,'fieldHistoryDiagnostic',events);for(const type of ['pageshow','popstate','hashchange'])window.addEventListener(type,event=>{const sample=(phase:string)=>events.push({type,phase,persisted:'persisted'in event?event.persisted:null,hash:location.hash==='#app-main',queryLength:new URLSearchParams(location.search).get('q')?.length??0,inputLength:document.querySelector<HTMLInputElement>('main input[name=q]')?.value.length??0});sample('event');requestAnimationFrame(()=>sample('frame'));});});
  await guest.getByRole('link',{name:'Skip to content',exact:true}).focus();await guest.keyboard.press('Enter');await expect(guest.getByRole('main')).toBeFocused();
  try{
   await guest.getByLabel('Search public conversations', {exact:true}).fill(marker);await guest.getByRole('button',{name:'Search',exact:true}).click();await expect(guest).toHaveURL(new RegExp(`q=${marker}`));await expect(guest.getByRole('link',{name:title,exact:true})).toBeVisible();
  }catch(error){await writeFile(`.tmp/phase-2g1/search-history-${test.info().project.name}.json`,JSON.stringify({queryMatches:new URL(guest.url()).searchParams.get('q')===marker,inputMatches:await guest.getByLabel('Search public conversations',{exact:true}).inputValue()===marker,resultCount:await guest.getByRole('link',{name:title,exact:true}).count(),events:await guest.evaluate(()=>Reflect.get(window,'fieldHistoryDiagnostic')??[])},null,2));throw error;}
  await guest.reload();await expect(guest.getByRole('link',{name:title,exact:true})).toBeVisible();
  await guest.getByRole('combobox',{name:/^Result type/}).selectOption('profiles');await guest.getByRole('button',{name:'Search',exact:true}).click();await expect(guest.getByRole('link',{name:`@${user.username}`,exact:true})).toBeVisible();
  await guest.getByLabel('Search public conversations',{exact:true}).fill('Dev');await guest.getByRole('combobox',{name:/^Result type/}).selectOption('rooms');await guest.getByRole('button',{name:'Search',exact:true}).click();await guest.getByRole('main').getByRole('link',{name:'The Dev Room',exact:true}).click();await expect(guest).toHaveURL(/\/rooms\/dev-room$/);await expect((await applicationNavigation(guest)).getByRole('link',{name:'Rooms',exact:true})).toHaveAttribute('aria-current','location');
  const dimension=await page.evaluate(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));expect(dimension.scroll).toBeLessThanOrEqual(dimension.client+1);
  await page.bringToFront();
  await page.goto('/settings/account');
  await page.getByRole('button',{name:'Delete my account'}).click();
  const dialog=page.getByRole('dialog',{name:'Delete your account?'});
  await dialog.getByLabel('Current password').fill(user.password);
  await dialog.getByLabel('Type DELETE to confirm').fill('DELETE');
  expect((await dialog.getByLabel('Current password').inputValue())===user.password).toBe(true);
  const deletionResponse=page.waitForResponse(r=>r.url().endsWith('/api/account/delete'));
  await dialog.getByRole('button',{name:'Confirm account deletion'}).click();
  expect((await deletionResponse).status()).toBe(200);
  await expect(page.getByRole('heading',{name:'Your account has been deleted.'})).toBeFocused();
  await expect((await applicationNavigation(page)).locator('summary')).toHaveText('Your account');
  await expect(nav.getByRole('link',{name:'Saved',exact:true})).toHaveCount(0);
  expect((await guest.request.get(`/api/profiles/${user.username}`)).status()).toBe(404);await guest.goto(`/explore?q=${marker}&type=profiles`);await expect(guest.getByRole('status')).toContainText('No public profiles matched');
 }finally{await guestContext.close();}
});

test('reviewed company discovery, attribution, Room-linked discussions and history stay pseudonymous',async({page})=>{
 const suffix=randomBytes(4).toString('hex');const slug=`synthetic-e2e-${suffix}`;const name=`Synthetic company ${suffix}`;
 const curator=new Client({connectionString:databaseUrl('test','owner')});await curator.connect();try{await curator.query('SELECT * FROM community.curate_company(NULL,$1,0)',[JSON.stringify({slug,name,website:`https://${slug}.example/`,industry:'Synthetic category',description:'Synthetic browser fixture, not genuine company facts.',aliases:['Synthetic old brand'],sourceType:'official_site',sourceUrl:`https://${slug}.example/about`,reviewedAt:new Date().toISOString(),status:'active',mergedIntoId:null})]);await approveSyntheticCompany(curator,slug);}finally{await curator.end();}
 await page.goto('/companies');const nav=await applicationNavigation(page);await expect(nav.getByRole('link',{name:'Companies',exact:true})).toHaveAttribute('aria-current','page');
 await closeApplicationMenu(page);
 await page.getByLabel('Search companies',{exact:true}).fill(suffix);await page.getByRole('button',{name:'Search companies',exact:true}).click();
 // Names, aliases and facts are searchable; the stable slug is a route, not invented search text.
 await page.getByLabel('Search companies',{exact:true}).fill('Synthetic');await page.getByRole('button',{name:'Search companies',exact:true}).click();await page.getByRole('link',{name,exact:true}).click();await expect(page).toHaveURL(new RegExp(`/companies/${slug}$`));await expect(page.getByRole('link',{name:'Official company source'})).toHaveAttribute('href',`https://${slug}.example/about`);await expect(page.getByText(/The company does not endorse/)).toBeVisible();await expect(page.getByRole('link',{name:'Sign in',exact:true})).toBeVisible();
 await page.reload();await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();await page.goBack();await expect(page).toHaveURL(/\/companies\?q=Synthetic$/);await page.goForward();await expect(page).toHaveURL(new RegExp(`/companies/${slug}$`));await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();
 const user=await member(page);await page.goto(`/companies/${slug}?room=dev-room`);await openPostComposer(page);await expect(page.getByRole('combobox',{name:/^Room/})).toHaveValue('dev-room');const title=`Synthetic company discussion ${suffix}`;await page.getByLabel('Title',{exact:true}).fill(title);await page.getByLabel('Post text',{exact:true}).fill('Synthetic personal experience, no employment verification claimed.');await page.getByRole('button',{name:'Publish post'}).click();const card=page.getByRole('article').filter({has:page.getByRole('heading',{name:title,exact:true})});await expect(card).toBeVisible();await expect(card.getByRole('link',{name:'The Dev Room',exact:true})).toBeVisible();await expect(card.getByRole('link',{name:`@${user.username}`,exact:true})).toBeVisible();await expect(card.getByText(/not verified company facts/)).toBeVisible();await page.reload();await expect(card).toBeVisible();
 await page.goto('/explore');await page.getByLabel('Search public conversations',{exact:true}).fill(suffix);await page.getByRole('combobox',{name:/^Result type/}).selectOption('companies');await page.getByRole('button',{name:'Search',exact:true}).focus();await page.keyboard.press('Enter');await expect(page.getByRole('link',{name,exact:true})).toBeVisible();await page.getByRole('link',{name,exact:true}).click();await expect(card).toBeVisible();
 const size=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));expect(size.scroll).toBeLessThanOrEqual(size.width+1);await expect(page.getByText(user.email,{exact:true})).toHaveCount(0);
});

test('source publication and freshness gates work without opening unmonitored correction intake',async({page})=>{
 const slug=`synthetic-review-e2e-${randomBytes(4).toString('hex')}`;const curator=new Client({connectionString:databaseUrl('test','owner')});await curator.connect();
 try{
  await curator.query('SELECT * FROM community.curate_company(NULL,$1,0)',[JSON.stringify({slug,name:'Synthetic source-review browser entry',website:`https://${slug}.example/`,industry:null,description:null,aliases:[],sourceType:'official_site',sourceUrl:`https://${slug}.example/about`,reviewedAt:new Date().toISOString(),status:'active',mergedIntoId:null})]);
  expect((await page.request.get(`/api/companies/${slug}`)).status()).toBe(404);await page.goto(`/companies/${slug}`);await expect(page.getByRole('heading',{name:'This company entry is unavailable.'})).toBeVisible();
  await approveSyntheticCompany(curator,slug);await page.reload();await expect(page.getByRole('heading',{name:'Synthetic source-review browser entry'})).toBeVisible();await expect(page.getByText(/Directory review valid until/)).toBeVisible();await expect(page.getByText(/Public correction intake is not open/)).toBeVisible();
  const sources=page.locator('summary',{hasText:'Sources for available facts'});await sources.focus();await page.keyboard.press('Enter');await expect(page.getByRole('link',{name:'Source',exact:true})).toHaveCount(2);
  const correction=await page.request.post(`/api/companies/${slug}/corrections`,{data:{reason:'Synthetic private correction context',email:'synthetic-private@unlinked.example'}});expect(correction.status()).toBe(503);
  await ownerQuery('UPDATE community.companies SET review_expires_at=clock_timestamp() WHERE slug=$1',[slug]);await page.reload();await expect(page.getByRole('heading',{name:'This company entry is unavailable.'})).toBeVisible();expect((await page.request.get(`/api/companies/${slug}`)).status()).toBe(404);
 }finally{await curator.end();}
});


test('individual curator review, explicit publication and privacy redaction are keyboard operable',async({page})=>{
 const user=await member(page);
 await page.goto('/curation');await expect(page.getByRole('heading',{name:'Curator access unavailable'})).toBeVisible();
 const profile=(await ownerQuery('SELECT id FROM community.profiles WHERE username=$1',[user.username])).rows[0].id;
 await ownerQuery("SELECT identity.set_company_curator($1,true,'SYNTHETIC-BROWSER-GRANT')",[profile]);
 await page.reload();await expect(page.getByRole('heading',{name:'Company source review'})).toBeVisible();
 const slug=`synthetic-curator-browser-${randomBytes(4).toString('hex')}`,now=new Date().toISOString();
 const proposed={slug,name:'Synthetic attributable browser company',website:`https://${slug}.example/`,industry:null,description:null,aliases:[],sourceType:'official_site',sourceUrl:`https://${slug}.example/about`,reviewedAt:now,status:'active',mergedIntoId:null};
 const provenance=Object.fromEntries(['name','website'].map(field=>[field,{url:proposed.sourceUrl,sourceType:'official_site',checkedAt:now,locator:'Synthetic private browser locator'}]));
 async function command(action:string,payload:object){
  await page.getByLabel('Review command').fill(JSON.stringify({action,requestId:randomUUID(),payload:action==='redact'?payload:{operatorRef:'SYNTHETIC-BROWSER',reason:'Synthetic private browser decision',...payload}}));
  await page.getByLabel('Confirm password').fill(user.password);
  const result=page.getByLabel('Private command result');
  const response=page.waitForResponse(r=>r.url().endsWith('/api/curation')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Run explicit command'}).focus();await page.keyboard.press('Enter');
  expect((await response).status()).toBe(200);
  await expect(result).toBeFocused();
  await expect(page.getByLabel('Confirm password')).toHaveValue('');
  return JSON.parse((await result.textContent())!).result;
 }
 let review=await command('save',{id:null,version:0,companyId:null,companyVersion:0,correctionId:null,proposed,provenance,rights:{status:'minimal_facts_only',basis:'Synthetic browser source assessment only',referenceUrl:null}});
 review=await command('submit',{id:review.id,version:review.version});review=await command('approve',{id:review.id,version:review.version,confirmation:'APPROVE'});
 const guest=await page.context().browser()!.newContext();const publicPage=await guest.newPage();
 try{
  await publicPage.goto(`/companies/${slug}`);await expect(publicPage.getByRole('heading',{name:'This company entry is unavailable.'})).toBeVisible();
  await page.bringToFront();review=await command('publish',{id:review.id,version:review.version,confirmation:'PUBLISH'});
  await publicPage.reload();await expect(publicPage.getByRole('heading',{name:proposed.name})).toBeVisible();await expect(publicPage.getByText('Synthetic private browser decision')).toHaveCount(0);
  await publicPage.goto('/explore?q=attributable&type=companies');await publicPage.getByRole('link',{name:proposed.name,exact:true}).click();await expect(publicPage).toHaveURL(new RegExp(`/companies/${slug}$`));
  await page.bringToFront();await command('redact',{kind:'review',id:review.id,version:review.version});
  await publicPage.reload();await expect(publicPage.getByRole('heading',{name:'This company entry is unavailable.'})).toBeVisible();
  await page.bringToFront();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 }finally{await guest.close();}
});

test('structured interview discovery and social controls preserve privacy through moderation and account deletion',async({page,context,baseURL})=>{
 await page.goto('/interviews');await expect((await applicationNavigation(page)).getByRole('link',{name:'Interviews',exact:true})).toHaveAttribute('aria-current','page');
 await closeApplicationMenu(page);
 await page.getByRole('link',{name:'Share an interview experience',exact:true}).click();await expect(page.getByRole('link',{name:'Sign in',exact:true})).toBeVisible();
 const author=await member(page);const suffix=randomBytes(4).toString('hex'),role=`Synthetic browser engineer ${suffix}`,title=`${role} · Interview experience`;
 await page.goto('/interviews/new');await expect(page.getByRole('combobox',{name:/^Room/})).toHaveValue('waiting-room');
 await page.getByLabel('Find a listed company',{exact:true}).fill(`nomatchcompany${suffix}`);await page.getByLabel('Find a listed company',{exact:true}).press('Enter');await expect(page.getByRole('status').filter({hasText:'No approved active companies matched'})).toBeVisible();await expect(page).toHaveURL(/\/interviews\/new$/);
 await page.getByLabel('Target role/title',{exact:true}).fill(role);await page.getByLabel('Company name (self-reported, optional)',{exact:true}).fill('Synthetic unlisted browser company');
 await page.getByLabel('Topics and skills (optional)',{exact:true}).fill('NeedleBrowserSkill, Testing');await page.getByLabel('Personal narrative',{exact:true}).fill('Synthetic browser interview fixture, not a genuine interview story.');
 await page.getByLabel('Preparation and advice (optional)',{exact:true}).fill('Synthetic structured preparation marker.');await page.getByLabel('Approximate month (optional)',{exact:true}).fill('2026-10');await page.getByRole('combobox',{name:/^Self-reported outcome/}).selectOption('rejected');
 await page.getByLabel('I have reviewed this for personal and confidential information and understand it will be public.',{exact:true}).check();
 await page.getByRole('button',{name:'Publish interview experience',exact:true}).focus();await page.keyboard.press('Enter');const validation=page.locator('form[aria-busy] p[role=alert]');
 await expect(validation).toContainText('Choose one to nine interview stages');
 await expect(validation).toBeFocused();
 await page.getByLabel('Recruiter screen',{exact:true}).check();await page.getByLabel('Technical interview',{exact:true}).check();
 const publishing=page.waitForResponse(r=>r.url().endsWith('/api/interviews')&&r.request().method()==='POST');await page.getByRole('button',{name:'Publish interview experience',exact:true}).focus();await page.keyboard.press('Enter');expect((await publishing).status()).toBe(201);
 await expect(page).toHaveURL(/\/posts\/[0-9a-f-]+$/);const detail=page.url(),id=detail.split('/').at(-1)!;
 await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();await expect(page.getByRole('link',{name:`@${author.username}`,exact:true}).first()).toBeVisible();
 for(const heading of ['Role and context','Interview process','Topics and skills','Personal narrative','Preparation and advice','Self-reported outcome'])await expect(page.getByRole('heading',{name:heading,exact:true})).toBeVisible();
 await expect(page.getByText('Company name (self-reported): Synthetic unlisted browser company. This is not a reviewed directory entry.',{exact:true})).toBeVisible();
 await page.reload();await expect(page.getByText('Synthetic structured preparation marker.',{exact:true})).toBeVisible();
 await (await applicationNavigation(page)).getByRole('link',{name:'Interviews',exact:true}).click();await page.getByLabel('Search experiences',{exact:true}).fill('NeedleBrowserSkill');await page.getByLabel('Filter by role',{exact:true}).fill(suffix);await page.getByRole('combobox',{name:/^Interview stage/}).selectOption('technical');await page.getByRole('combobox',{name:/^Outcome/}).selectOption('rejected');
 await page.getByRole('button',{name:'Find experiences'}).focus();await page.keyboard.press('Enter');await expect(page).toHaveURL(/role=/);await page.getByRole('link',{name:title,exact:true}).click();await expect(page).toHaveURL(detail);await page.goBack();await expect(page.getByRole('link',{name:title,exact:true})).toBeVisible();await page.reload();await expect(page.getByRole('link',{name:title,exact:true})).toBeVisible();
 const otherContext=await context.browser()!.newContext({baseURL});const other=await otherContext.newPage();
 try{
  const reviewer=await member(other);await other.goto(detail);await expect(other.getByRole('button',{name:'Delete your post'})).toHaveCount(0);
  await other.getByRole('button',{name:'Like post',exact:true}).click();await expect(other.getByRole('button',{name:'Unlike post',exact:true})).toHaveAttribute('aria-pressed','true');
  await other.getByRole('button',{name:'Save post',exact:true}).click();await expect(other.getByRole('button',{name:'Unsave post',exact:true})).toBeEnabled();
  await other.getByLabel('Reply to this post',{exact:true}).fill('Synthetic surviving interview reply.');await other.getByRole('button',{name:'Publish reply',exact:true}).click();await expect(other.getByText('Synthetic surviving interview reply.',{exact:true})).toBeVisible();
  await other.getByRole('article').filter({has:other.getByRole('heading',{name:title,exact:true})}).getByRole('button',{name:'Report',exact:true}).click();const report=other.getByRole('dialog',{name:'Report this post'});await expect(report.getByLabel('Reason')).toBeFocused();await report.getByLabel('Reason').selectOption('privacy');await report.getByRole('button',{name:'Submit report'}).click();await expect(report.getByRole('status')).toContainText('Your report was received');await report.getByRole('button',{name:'Done'}).click();
  expect((await other.request.get('/api/moderation/queue')).status()).toBe(403);await ownerQuery("SELECT identity.set_moderator($1,true,'SYNTHETIC-INTERVIEW-BROWSER')",[reviewer.profileId]);
  await page.bringToFront();
  await page.goto(detail);
  await page.getByRole('link',{name:'Edit your experience',exact:true}).click();
  await page.getByLabel('Preparation and advice (optional)',{exact:true}).fill('Synthetic revised preparation marker.');
  await page.getByLabel('Personal narrative',{exact:true}).fill('Synthetic revised browser interview narrative.');
  await page.getByLabel('I have reviewed this for personal and confidential information and understand it will be public.',{exact:true}).check();
  await page.getByRole('button',{name:'Save changes',exact:true}).click();
  await expect(page.locator('form[aria-busy] p[role=status]').filter({hasText:'Changes saved.'})).toBeFocused();
  await other.bringToFront();
  await other.goto(`/moderation/posts/${id}`);
  await expect(other.getByText('Synthetic revised preparation marker.',{exact:true})).toBeVisible();
  await other.getByText('Review interview revision 0',{exact:true}).focus();
  await other.keyboard.press('Enter');
  await expect(other.getByText('Synthetic structured preparation marker.',{exact:true})).toBeVisible();
  await expect(other.getByText(author.email,{exact:true})).toHaveCount(0);
  await other.getByRole('button',{name:'Hide post',exact:true}).click();const hide=other.getByRole('dialog',{name:'Confirm hide'});await expect(hide.getByRole('button',{name:'Cancel'})).toBeFocused();await hide.getByRole('button',{name:'Confirm decision'}).click();await expect(other.getByRole('button',{name:'Restore post'})).toBeVisible();
  expect((await page.request.get(`/api/posts/${id}`)).status()).toBe(404);expect((await page.request.get(`/api/interviews/${id}`)).status()).toBe(403);const hidden=await(await page.request.get(`/api/interviews?q=${suffix}`)).json();expect(hidden.posts).toHaveLength(0);
  await other.getByRole('button',{name:'Restore post'}).click();await other.getByRole('dialog',{name:'Confirm restore'}).getByRole('button',{name:'Confirm decision'}).click();await expect(other.getByRole('button',{name:'Hide post',exact:true})).toBeVisible();
  await page.bringToFront();await page.goto(detail);await expect(page.getByRole('button',{name:'Delete your post'})).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.goto('/settings/account');await page.getByRole('button',{name:'Delete my account'}).click();const deletion=page.getByRole('dialog',{name:'Delete your account?'});await deletion.getByLabel('Current password').fill(author.password);await deletion.getByLabel('Type DELETE to confirm').fill('DELETE');expect((await deletion.getByLabel('Current password').inputValue())===author.password).toBe(true);const deletionResponse=page.waitForResponse(r=>r.url().endsWith('/api/account/delete'));await deletion.getByRole('button',{name:'Confirm account deletion'}).click();expect((await deletionResponse).status()).toBe(200);await expect(page.getByRole('heading',{name:'Your account has been deleted.'})).toBeFocused();
  expect((await other.request.get(`/api/posts/${id}`)).status()).toBe(404);await other.goto('/my-posts');await expect(other.getByText('Synthetic surviving interview reply.',{exact:true})).toBeVisible();
  expect((await ownerQuery('SELECT count(*)::int AS n FROM community.interview_experiences WHERE post_id=$1',[id])).rows[0].n).toBe(0);
  for(const table of ['interview_report_evidence','interview_edit_requests'])expect((await ownerQuery(`SELECT count(*)::int AS n FROM identity.${table} WHERE post_id=$1`,[id])).rows[0].n).toBe(0);
 }finally{await otherContext.close();}
});

test('interview editing is owner-only, prefilled, keyboard usable and conflict safe without losing the draft',async({page,context,baseURL})=>{
 const author=await member(page),suffix=randomBytes(4).toString('hex'),role=`Synthetic edit engineer ${suffix}`;
 await page.goto('/interviews/new');
 await page.getByLabel('Target role/title',{exact:true}).fill(role);
 await page.getByLabel('Technical interview',{exact:true}).check();
 await page.getByLabel('Personal narrative',{exact:true}).fill('Synthetic original editing journey narrative.');
 await page.getByLabel('Preparation and advice (optional)',{exact:true}).fill('Synthetic original advice.');
 await page.getByLabel('I have reviewed this for personal and confidential information and understand it will be public.',{exact:true}).check();
 await page.getByRole('button',{name:'Publish interview experience',exact:true}).click();
 await expect(page).toHaveURL(/\/posts\/[0-9a-f-]+$/);
 expect((await page.request.get(`/api/interviews/${page.url().split('/').at(-1)!}`)).status()).toBe(200);
 const detail=page.url(),id=detail.split('/').at(-1)!,editURL=`/interviews/${id}/edit`;
 const guestContext=await context.browser()!.newContext({baseURL});
 const guest=await guestContext.newPage();
 const tab=await context.newPage();
 try{
  await guest.goto(detail);
 await expect(guest.getByRole('link',{name:'Edit your experience',exact:true})).toHaveCount(0);
 expect((await guest.request.get(`/api/interviews/${id}`)).status()).toBe(401);
  const b=await member(guest);void b;
 await guest.goto(detail);
 await expect(guest.getByRole('link',{name:'Edit your experience',exact:true})).toHaveCount(0);
 expect((await guest.request.get(`/api/interviews/${id}`)).status()).toBe(404);
  await page.bringToFront();
  await page.getByRole('link',{name:'Edit your experience',exact:true}).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`${editURL}$`));
  await expect(page.getByLabel('Target role/title',{exact:true})).toHaveValue(role);
  await expect(page.getByLabel('Technical interview',{exact:true})).toBeChecked();
  await expect(page.getByLabel('Personal narrative',{exact:true})).toHaveValue('Synthetic original editing journey narrative.');
  await expect(page.getByRole('combobox',{name:/^Room/})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Save changes',exact:true})).toBeDisabled();
  await tab.goto(editURL);
  await page.getByLabel('Personal narrative',{exact:true}).fill('Synthetic unsaved local edit.');
 await page.getByLabel('Technical interview',{exact:true}).uncheck();
 await page.getByLabel('I have reviewed this for personal and confidential information and understand it will be public.',{exact:true}).check();
 await page.getByRole('button',{name:'Save changes',exact:true}).focus();
 await page.keyboard.press('Enter');
 const error=page.locator('form[aria-busy] p[role=alert]');
 await expect(error).toContainText('Choose one to nine interview stages');
 await expect(error).toBeFocused();
 await page.getByLabel('Technical interview',{exact:true}).check();
  page.once('dialog',dialog=>dialog.dismiss());
 await page.getByRole('link',{name:'Back to your experience',exact:true}).click();
 await expect(page).toHaveURL(new RegExp(`${editURL}$`));
 await expect(page.getByLabel('Personal narrative',{exact:true})).toHaveValue('Synthetic unsaved local edit.');
  await tab.bringToFront();
 await tab.getByLabel('Preparation and advice (optional)',{exact:true}).fill('Synthetic newer advice from another tab.');
 await tab.getByRole('combobox',{name:/^Self-reported outcome/}).selectOption('offer');
 await tab.getByLabel('I have reviewed this for personal and confidential information and understand it will be public.',{exact:true}).check();
 await tab.getByRole('button',{name:'Save changes',exact:true}).focus();
 await tab.keyboard.press('Enter');
 const success=tab.locator('form[aria-busy] p[role=status]').filter({hasText:'Changes saved.'});
 await expect(success).toBeFocused();
 await expect(success).toContainText('Your experience has been updated');
  await page.bringToFront();
 await page.getByRole('button',{name:'Save changes',exact:true}).click();
 await expect(error).toContainText('conflicts with the latest content');
 await expect(error).toBeFocused();
 await expect(page.getByLabel('Personal narrative',{exact:true})).toHaveValue('Synthetic unsaved local edit.');
 await expect(page.getByRole('button',{name:'Save changes',exact:true})).toBeDisabled();
  page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('link',{name:'Load latest version',exact:true}).click();
 await expect(page.getByLabel('Preparation and advice (optional)',{exact:true})).toHaveValue('Synthetic newer advice from another tab.');
 await expect(page.getByLabel('Personal narrative',{exact:true})).toHaveValue('Synthetic original editing journey narrative.');
 await expect(page.getByRole('combobox',{name:/^Self-reported outcome/})).toHaveValue('offer');
  await page.getByLabel('Target role/title',{exact:true}).fill(`${role} revised`);
 await page.getByLabel('Topics and skills (optional)',{exact:true}).fill('EditBrowserNeedle');
 await page.getByLabel('Personal narrative',{exact:true}).fill('Synthetic final public editing journey narrative.');
 await page.getByLabel('I have reviewed this for personal and confidential information and understand it will be public.',{exact:true}).check();
 await page.getByRole('button',{name:'Save changes',exact:true}).focus();
 await page.keyboard.press('Enter');
 await expect(page.locator('form[aria-busy] p[role=status]').filter({hasText:'Changes saved.'})).toBeFocused();
 await page.getByRole('link',{name:'View your updated experience',exact:true}).click();
 await expect(page).toHaveURL(detail);
 await expect(page.getByRole('heading',{name:`${role} revised · Interview experience`,exact:true})).toBeVisible();
 await expect(page.getByText('Synthetic final public editing journey narrative.',{exact:true})).toBeVisible();
 await expect(page.getByText(/^Edited /)).toBeVisible();
  await guest.goto(`/interviews?q=EditBrowserNeedle&role=${suffix}`);
 await guest.getByRole('link',{name:`${role} revised · Interview experience`,exact:true}).click();
 await expect(guest).toHaveURL(detail);
 await expect(guest.getByText(author.email,{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 }finally{await tab.close();
 await guestContext.close();}
});

const recoveryKey='unlinked:interview-draft:v1';
const recoveryConsent='Allow saving a recovery copy in this tab';
const privacyConsent='I have reviewed this for personal and confidential information and understand it will be public.';
async function interviewForm(page:Page,role='Synthetic recovery engineer'){
 await page.goto('/interviews/new');await page.getByLabel('Target role/title',{exact:true}).fill(role);await page.getByLabel('Technical interview',{exact:true}).check();await page.getByLabel('Personal narrative',{exact:true}).fill('Synthetic recovery fixture, not a real interview story.');
}
async function saveRecovery(page:Page){
 await page.getByLabel(recoveryConsent,{exact:true}).check();await page.getByRole('button',{name:'Save Draft',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'Draft saved for up to two hours'})).toBeFocused();
}
async function reloadUnsaved(page:Page){page.once('dialog',dialog=>dialog.accept());await page.reload();await expect(page.getByLabel('Target role/title',{exact:true})).toBeVisible();}

test('explicit interview draft recovery survives reload and history, validates keyboard errors, then clears after publication',async({page})=>{
 const user=await member(page);await interviewForm(page);
 await page.evaluate(()=>{sessionStorage.setItem('synthetic-other-storage','preserved');localStorage.setItem('synthetic-preview-sentinel','preserved');});
 expect(await page.evaluate(key=>sessionStorage.getItem(key),recoveryKey)).toBeNull();await expect(page.getByLabel(recoveryConsent,{exact:true})).not.toBeChecked();await expect(page.getByRole('button',{name:'Save Draft',exact:true})).toBeDisabled();
 await saveRecovery(page);const stored=await page.evaluate(key=>sessionStorage.getItem(key),recoveryKey);expect(stored).not.toBeNull();const draft=JSON.parse(stored!);expect(draft.owner).toBe(user.profileId);expect(Object.keys(draft).sort()).toEqual(['schema','owner','postId','expectedVersion','savedAt','operationId','fields'].sort());for(const secret of [user.email,user.password,'accountId','sessionId','token'])expect(stored).not.toContain(secret);
 await page.getByLabel('Personal narrative',{exact:true}).fill('Synthetic later changes are not saved automatically.');await reloadUnsaved(page);
 await expect(page.getByLabel('Target role/title',{exact:true})).toHaveValue('');await expect(page.getByLabel(recoveryConsent,{exact:true})).not.toBeChecked();await expect(page.getByRole('button',{name:'Restore saved draft',exact:true})).toBeDisabled();
 await page.getByLabel(recoveryConsent,{exact:true}).check();await page.getByRole('button',{name:'Restore saved draft',exact:true}).focus();await page.keyboard.press('Enter');await expect(page.getByRole('status').filter({hasText:'Draft restored. Review every field'})).toBeFocused();await expect(page.getByLabel('Personal narrative',{exact:true})).toHaveValue('Synthetic recovery fixture, not a real interview story.');await expect(page.getByLabel(privacyConsent,{exact:true})).not.toBeChecked();
 await deferClickFrames(page,'Publish interview experience');
 await page.getByRole('button',{name:'Publish interview experience',exact:true}).focus();await page.keyboard.press('Enter');
 const error=page.locator('form[aria-busy] p[role=alert]');
 await expect(error).toBeFocused();await expect(error).toContainText('privacy reminder');
 await page.getByRole('link',{name:'Review this field',exact:true}).focus();await page.keyboard.press('Enter');
 await expect(page.getByLabel(privacyConsent,{exact:true})).toBeFocused();await expect(page.getByLabel(privacyConsent,{exact:true})).toHaveAttribute('aria-invalid','true');await releaseClickFrames(page);await expect(page.getByLabel(privacyConsent,{exact:true})).toBeFocused();
 // Capture only this synthetic interview form; no credentials, mail tokens or private settings.
 await page.screenshot({path:resolve(`.tmp/phase-2c6-${test.info().project.name}.png`),fullPage:true,animations:'disabled'});
 page.once('dialog',dialog=>dialog.accept());await page.getByRole('link',{name:'Interview experiences',exact:true}).first().click();await expect(page).toHaveURL(/\/interviews$/);await page.goBack();await expect(page).toHaveURL(/\/interviews\/new$/);await expect(page.getByLabel('Target role/title',{exact:true})).toBeVisible();await page.goForward();await expect(page).toHaveURL(/\/interviews$/);await page.goBack();await expect(page).toHaveURL(/\/interviews\/new$/);
 await page.getByLabel(recoveryConsent,{exact:true}).check();await page.getByRole('button',{name:'Restore saved draft',exact:true}).click();await expect(page.getByLabel('Target role/title',{exact:true})).toHaveValue('Synthetic recovery engineer');
 let committedId:string|undefined;await page.route('**/api/interviews',async route=>{if(route.request().method()==='POST'){const response=await route.fetch();expect(response.status()).toBe(201);committedId=(await response.json()).post.id;await route.abort('failed');}else await route.continue();});
 await page.getByLabel(privacyConsent,{exact:true}).check();await page.getByRole('button',{name:'Publish interview experience',exact:true}).click();await expect(error).toContainText('could not be confirmed');await expect(error).toBeFocused();expect(committedId).toBeTruthy();expect(await page.evaluate(key=>sessionStorage.getItem(key),recoveryKey)).not.toBeNull();await page.unroute('**/api/interviews');
 await reloadUnsaved(page);await page.getByLabel(recoveryConsent,{exact:true}).check();await page.getByRole('button',{name:'Restore saved draft',exact:true}).click();await page.getByLabel(privacyConsent,{exact:true}).check();await page.getByRole('button',{name:'Publish interview experience',exact:true}).click();await expect(page).toHaveURL(new RegExp(`/posts/${committedId}$`));expect((await ownerQuery('SELECT count(*)::int AS n FROM community.posts WHERE profile_id=$1',[user.profileId])).rows[0].n).toBe(1);
 expect(await page.evaluate(key=>sessionStorage.getItem(key),recoveryKey)).toBeNull();expect(await page.evaluate(()=>sessionStorage.getItem('synthetic-other-storage'))).toBe('preserved');expect(await page.evaluate(()=>localStorage.getItem('synthetic-preview-sentinel'))).toBe('preserved');
});

test('draft opt-out, discard, corruption, expiry and unavailable storage never silently restore or claim a successful save',async({page})=>{
 await member(page);await interviewForm(page);await saveRecovery(page);await page.getByLabel(recoveryConsent,{exact:true}).uncheck();await expect(page.getByRole('status').filter({hasText:'Saved draft discarded.'})).toBeFocused();expect(await page.evaluate(key=>sessionStorage.getItem(key),recoveryKey)).toBeNull();await expect(page.getByLabel('Target role/title',{exact:true})).toHaveValue('Synthetic recovery engineer');
 await saveRecovery(page);await page.getByRole('button',{name:'Discard saved draft',exact:true}).click();await expect(page.getByLabel(recoveryConsent,{exact:true})).not.toBeChecked();expect(await page.evaluate(key=>sessionStorage.getItem(key),recoveryKey)).toBeNull();
 await saveRecovery(page);await page.evaluate(key=>{const data=JSON.parse(sessionStorage.getItem(key)!);data.savedAt=Date.now()-2*60*60*1000;sessionStorage.setItem(key,JSON.stringify(data));},recoveryKey);await reloadUnsaved(page);
 await expect.poll(()=>page.evaluate(key=>sessionStorage.getItem(key),recoveryKey)).toBeNull();
 await expect(page.getByRole('button',{name:'Restore saved draft',exact:true})).toBeDisabled();
 await page.evaluate(key=>sessionStorage.setItem(key,'{corrupted'),recoveryKey);await page.reload();await expect(page.getByLabel('Target role/title',{exact:true})).toHaveValue('');await expect.poll(()=>page.evaluate(key=>sessionStorage.getItem(key),recoveryKey)).toBeNull();
 await page.evaluate(key=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(name,value){if(name===key)throw new DOMException('Synthetic blocked storage','QuotaExceededError');original.call(this,name,value);};},recoveryKey);
 await page.getByLabel('Target role/title',{exact:true}).fill('Synthetic storage failure');await page.getByLabel(recoveryConsent,{exact:true}).check();await page.getByRole('button',{name:'Save Draft',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'The draft could not be saved.'})).toBeFocused();expect(await page.evaluate(key=>sessionStorage.getItem(key),recoveryKey)).toBeNull();
 await page.getByLabel('Technical interview',{exact:true}).check();await page.getByLabel('Personal narrative',{exact:true}).fill('Synthetic offline typing must remain in memory.');await page.getByLabel(privacyConsent,{exact:true}).check();await page.route('**/api/me',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({message:'Synthetic account check unavailable'})}));await page.getByRole('button',{name:'Publish interview experience',exact:true}).click();await expect(page.getByRole('button',{name:'Retry account check',exact:true})).toBeVisible();await page.unroute('**/api/me');await page.getByRole('button',{name:'Retry account check',exact:true}).click();await expect(page.getByLabel('Personal narrative',{exact:true})).toHaveValue('Synthetic offline typing must remain in memory.');
});

test('shared-browser user switching, logout and account deletion invalidate recovery without mixing contributors',async({page,context})=>{
 await member(page);await interviewForm(page,'Synthetic first contributor draft');await saveRecovery(page);const first=await page.evaluate(key=>sessionStorage.getItem(key),recoveryKey);
 page.once('dialog',dialog=>dialog.accept());const nav=await applicationNavigation(page);await nav.locator('summary').click();await nav.getByRole('link',{name:'Your space',exact:true}).click();await expect(page).toHaveURL(/\/me$/);
 const other=await context.newPage();try{
  const b=await member(other);await page.bringToFront();await page.route('**/api/me',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({message:'Synthetic unavailable identity check'})}));await page.goBack();await expect(page).toHaveURL(/\/interviews\/new$/);
  // Next may restore the old form or render a fresh one; neither may show text without a current owner check.
  await expect(page.getByText(/Your account changed or signed out/).or(page.getByRole('button',{name:'Retry account check',exact:true}))).toBeVisible();
  await expect(page.getByRole('textbox',{name:'Personal narrative',exact:true})).toHaveCount(0);
  await page.unroute('**/api/me');await expect.poll(()=>page.evaluate(key=>sessionStorage.getItem(key),recoveryKey)).toBeNull();
  await other.bringToFront();await other.evaluate(({key,value})=>sessionStorage.setItem(key,value!),{key:recoveryKey,value:first});await other.goto('/interviews/new');await expect(other.getByLabel('Target role/title',{exact:true})).toHaveValue('');await expect.poll(()=>other.evaluate(key=>sessionStorage.getItem(key),recoveryKey)).toBeNull();await expect(other.getByRole('button',{name:'Restore saved draft',exact:true})).toBeDisabled();
  await other.getByLabel('Target role/title',{exact:true}).fill('Synthetic second contributor');await saveRecovery(other);other.once('dialog',dialog=>dialog.accept());await other.goto('/me');await other.getByRole('button',{name:'Sign out',exact:true}).click();await expect(other).toHaveURL(/\/sign-in$/);expect(await other.evaluate(key=>sessionStorage.getItem(key),recoveryKey)).toBeNull();
  await signIn(other,b.email,b.password);await expect(other).toHaveURL(/\/me$/);await interviewForm(other,'Synthetic deletable recovery');await saveRecovery(other);const deletedCopy=await other.evaluate(key=>sessionStorage.getItem(key),recoveryKey);
  other.once('dialog',dialog=>dialog.accept());await other.goto('/settings/account');await other.getByRole('button',{name:'Delete my account'}).click();const dialog=other.getByRole('dialog',{name:'Delete your account?'});await dialog.getByLabel('Current password').fill(b.password);await dialog.getByLabel('Type DELETE to confirm').fill('DELETE');await dialog.getByRole('button',{name:'Confirm account deletion'}).click();await expect(other.getByRole('heading',{name:'Your account has been deleted.'})).toBeFocused();expect(await other.evaluate(key=>sessionStorage.getItem(key),recoveryKey)).toBeNull();
  await other.evaluate(({key,value})=>sessionStorage.setItem(key,value!),{key:recoveryKey,value:deletedCopy});await other.goto('/interviews/new');await expect(other.getByRole('link',{name:'Sign in',exact:true})).toBeVisible();await expect.poll(()=>other.evaluate(key=>sessionStorage.getItem(key),recoveryKey)).toBeNull();await expect(other.getByRole('button',{name:'Restore saved draft',exact:true})).toHaveCount(0);
 }finally{await other.close();}
});

test('restored editing drafts keep the original expected version and cannot bypass newer or hidden server content',async({page})=>{
 const user=await member(page);await interviewForm(page,'Synthetic revision recovery');await page.getByLabel(privacyConsent,{exact:true}).check();await page.getByRole('button',{name:'Publish interview experience',exact:true}).click();await expect(page).toHaveURL(/\/posts\/[0-9a-f-]+$/);const id=page.url().split('/').at(-1)!;
 await page.getByRole('link',{name:'Edit your experience',exact:true}).click();await page.getByLabel('Personal narrative',{exact:true}).fill('Synthetic saved old-version draft.');await saveRecovery(page);
 const context=await(await page.request.get(`/api/interviews/${id}`)).json();const newer=await page.request.patch(`/api/interviews/${id}`,{headers:{origin:new URL(page.url()).origin,'Idempotency-Key':randomUUID()},data:{...context.input,narrative:'Synthetic newer server narrative.',expectedVersion:context.version}});expect(newer.status()).toBe(200);
 await reloadUnsaved(page);await expect(page.getByLabel('Personal narrative',{exact:true})).toHaveValue('Synthetic newer server narrative.');await page.getByLabel(recoveryConsent,{exact:true}).check();await page.getByRole('button',{name:'Restore saved draft',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'Draft restored for comparison only.'})).toBeFocused();await expect(page.getByLabel('Personal narrative',{exact:true})).toHaveValue('Synthetic saved old-version draft.');await expect(page.getByRole('button',{name:'Save changes',exact:true})).toBeDisabled();expect((await(await page.request.get(`/api/interviews/${id}`)).json()).version).toBe(1);
 page.once('dialog',dialog=>dialog.accept());await page.getByRole('link',{name:'Load latest version',exact:true}).click();await expect(page.getByLabel('Personal narrative',{exact:true})).toHaveValue('Synthetic newer server narrative.');await page.getByRole('button',{name:'Discard saved draft',exact:true}).click();await page.getByLabel('Preparation and advice (optional)',{exact:true}).fill('Synthetic successful revised advice.');await saveRecovery(page);await page.getByLabel(privacyConsent,{exact:true}).check();await page.getByRole('button',{name:'Save changes',exact:true}).click();await expect(page.locator('form[aria-busy] p[role=status]').filter({hasText:'Changes saved.'})).toBeFocused();expect(await page.evaluate(key=>sessionStorage.getItem(key),recoveryKey)).toBeNull();
 await page.getByLabel('Preparation and advice (optional)',{exact:true}).fill('Synthetic blocked hidden-content draft.');await saveRecovery(page);await ownerQuery("SELECT identity.set_moderator($1,true,'SYNTHETIC-DRAFT-HIDDEN')",[user.profileId]);
 const review=await(await page.request.get(`/api/moderation/posts/${id}`)).json();expect((await page.request.post(`/api/moderation/posts/${id}/actions`,{headers:{origin:new URL(page.url()).origin},data:{action:'hide',version:review.post.version}})).status()).toBe(200);
 await page.getByRole('button',{name:'Restore saved draft',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'Recovery could not be confirmed.'})).toBeFocused();page.once('dialog',dialog=>dialog.accept());await page.reload();await expect(page.getByRole('heading',{name:'This experience cannot be edited.'})).toBeVisible();expect((await page.request.get(`/api/posts/${id}`)).status()).toBe(404);
});

test('repeated keyboard account deletion keeps success focus after native modal teardown and foreground changes',async({page,context})=>{
 const background=await context.newPage();try{
  for(let cycle=0;cycle<3;cycle++){
   await page.bringToFront();const user=await member(page);await page.goto('/settings/account');const open=page.getByRole('button',{name:'Delete my account'});await open.click();await page.keyboard.press('Escape');await expect(open).toBeFocused();await open.click();const dialog=page.getByRole('dialog',{name:'Delete your account?'});await expect(dialog.getByLabel('Current password')).toBeFocused();await dialog.getByLabel('Current password').fill(user.password);await dialog.getByLabel('Type DELETE to confirm').fill('DELETE');const response=page.waitForResponse(r=>r.url().endsWith('/api/account/delete'));await dialog.getByRole('button',{name:'Confirm account deletion'}).focus();await page.keyboard.press('Enter');
   if(cycle===0){await background.goto('/interviews');await background.bringToFront();}
   expect((await response).status()).toBe(200);
   const success=page.getByRole('heading',{name:'Your account has been deleted.'});
   await expect(success).toBeVisible();await page.bringToFront();
   await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
   await expect(success).toBeFocused();
   // macOS WebKit follows platform keyboard-navigation settings; Option-Tab includes links.
   await page.keyboard.press(test.info().project.name==='mobile-webkit'?'Alt+Tab':'Tab');
   await expect(page.getByRole('link',{name:'Return to Unlink',exact:true})).toBeFocused();
   expect((await page.request.get('/api/me')).status()).toBe(401);
  }
 }finally{await background.close();}
});

test('delayed opening-frame work cannot steal focus from account deletion confirmation',async({page})=>{
 const user=await member(page);await page.goto('/settings/account');
 await deferClickFrames(page,'Delete my account');
 await page.getByRole('button',{name:'Delete my account'}).click();const dialog=page.getByRole('dialog',{name:'Delete your account?'});await expect(dialog.getByLabel('Current password')).toBeFocused();await dialog.getByLabel('Current password').fill(user.password);await dialog.getByLabel('Type DELETE to confirm').fill('DELETE');
 await releaseClickFrames(page);
 await expect(dialog.getByLabel('Type DELETE to confirm')).toBeFocused();
 expect((await dialog.getByLabel('Current password').inputValue())===user.password).toBe(true);
 const response=page.waitForResponse(r=>r.url().endsWith('/api/account/delete'));await dialog.getByRole('button',{name:'Confirm account deletion'}).click();expect((await response).status()).toBe(200);await expect(page.getByRole('heading',{name:'Your account has been deleted.'})).toBeFocused();
});

test('Insider scoped conversations, private history, reporting and moderator controls work without public author links',async({page,browser,baseURL})=>{
 await page.goto('/insider');
 await expect(page).toHaveURL(/\/sign-in$/);
 const a=await member(page);
 await page.goto('/insider/new');
 await expect(page.getByText(/writing and context can identify/)).toBeVisible();
 await page.getByLabel('Discussion title',{exact:true}).fill('Synthetic Insider browser privacy discussion');
 await page.getByLabel('Category',{exact:true}).selectOption('management');
 await page.getByLabel('Your discussion',{exact:true}).fill('Synthetic workplace discussion fixture. No genuine activity.');
 await page.getByLabel(/I understand the privacy risks/).check();
 await page.getByRole('button',{name:'Publish discussion',exact:true}).click();
 await expect(page).toHaveURL(/\/insider\/[0-9a-f-]{36}$/);
 const path=new URL(page.url()).pathname;
 await expect(page.getByText('Contributor 1',{exact:true})).toBeVisible();
 await expect(page.getByText(a.username,{exact:true})).toHaveCount(0);
 await expect(page.locator('a[href^="/u/"]')).toHaveCount(0);
 await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content',/noindex/);
 const context=await browser.newContext({baseURL,...devices[test.info().project.name==='mobile-webkit'?'iPhone 13':'Desktop Chrome']});try{
 const other=await context.newPage();
 const b=await member(other);
 await other.goto(path);
 await other.getByLabel('Your reply',{exact:true}).fill('Synthetic second contributor reply');
 await other.getByLabel(/I understand the privacy risks/).check();
 await other.getByRole('button',{name:'Publish reply',exact:true}).click();
 await expect(other.getByText('Contributor 2',{exact:true})).toBeVisible();
 await page.reload();
 await expect(page.getByText('Synthetic second contributor reply',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Reply to Contributor 2',exact:true}).click();
 await expect(page.getByLabel('Your reply',{exact:true})).toBeFocused();
 await page.getByLabel('Your reply',{exact:true}).fill('Synthetic nested reply from first contributor');
 await page.getByLabel(/I understand the privacy risks/).check();
 await page.getByRole('button',{name:'Publish reply',exact:true}).click();
 await expect(page.getByText('Synthetic nested reply from first contributor',{exact:true})).toBeVisible();
 await page.goto('/insider/moderation');
 await expect(page.getByRole('heading',{name:'Insider moderation',exact:true})).toBeVisible();
 expect((await page.request.get('/api/insider/moderation')).status()).toBe(403);
 await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
 await expect(page.getByRole('main').getByRole('alert')).toContainText('not permitted');
 await page.goto(path);
 const root=other.getByRole('article').filter({has:other.getByText('Synthetic workplace discussion fixture. No genuine activity.',{exact:true})});
 await root.getByRole('button',{name:'Report',exact:true}).click();
 const dialog=other.getByRole('dialog');
 await expect(dialog.getByRole('button',{name:'Cancel',exact:true})).toBeFocused();
 await other.keyboard.press('Escape');
 await expect(root.getByRole('button',{name:'Report',exact:true})).toBeFocused();
 await root.getByRole('button',{name:'Report',exact:true}).click();
 await dialog.getByLabel('Reason',{exact:true}).selectOption('privacy');
 await dialog.getByLabel('Optional explanation').fill('Synthetic moderation concern');
 await dialog.getByRole('button',{name:'Submit report',exact:true}).click();
 await expect(dialog).not.toBeVisible();
 await ownerQuery("SELECT identity.set_moderator($1,true,'SYNTHETIC-INSIDER-BROWSER')",[b.profileId]);
 await other.goto('/insider/moderation');
 await other.getByRole('link',{name:'Review contribution',exact:true}).click();
 await expect(other.getByText('Synthetic moderation concern',{exact:true})).toBeVisible();await scanInsider(other,'moderation');
 await expect(other.getByText(a.username,{exact:true})).toHaveCount(0);
 await other.getByRole('button',{name:'Hide contribution',exact:true}).click();
 await other.getByRole('dialog',{name:'Confirm hide',exact:true}).getByRole('button',{name:'Confirm decision',exact:true}).click();
 await expect(other.getByRole('button',{name:'Restore contribution',exact:true})).toBeVisible();
 await page.reload();
 await expect(page.getByRole('main').getByRole('alert')).toContainText('unavailable');
 await other.getByRole('button',{name:'Restore contribution',exact:true}).click();
 await other.getByRole('dialog',{name:'Confirm restore',exact:true}).getByRole('button',{name:'Confirm decision',exact:true}).click();
 await expect(other.getByRole('button',{name:'Hide contribution',exact:true})).toBeVisible();
 await page.goto(path);
 await expect(page.getByText('Synthetic second contributor reply',{exact:true})).toBeVisible();
 await page.screenshot({path:`.tmp/phase-2d1-${test.info().project.name}.png`,fullPage:true});
 const authorRoot=page.getByRole('article').filter({has:page.getByText('Synthetic workplace discussion fixture. No genuine activity.',{exact:true})});
 await authorRoot.getByRole('button',{name:'Delete contribution',exact:true}).click();
 const deletion=page.getByRole('dialog');
 await expect(deletion.getByRole('button',{name:'Cancel',exact:true})).toBeFocused();
 await deletion.getByRole('button',{name:'Confirm deletion',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Removed discussion',exact:true})).toBeVisible();
 await expect(page.getByText('Synthetic second contributor reply',{exact:true})).toBeVisible();
 await expect(page.getByLabel('Your reply',{exact:true})).toHaveCount(0);
 await page.goto(`/u/${a.username}`);
 await expect(page.getByText('Synthetic nested reply from first contributor',{exact:true})).toHaveCount(0);
 await page.goto('/explore?q=Synthetic%20Insider');
 await expect(page.getByText('Synthetic Insider browser privacy discussion',{exact:true})).toHaveCount(0);
 await other.goto('/insider/mine');
 await expect(other.getByText('Synthetic second contributor reply',{exact:true})).toBeVisible();
 await expect(other.getByText('Synthetic nested reply from first contributor',{exact:true})).toHaveCount(0);
 }finally{await context.close();}
});

test('Insider account deletion revokes access and preserves unrelated replies with removed authorship',async({page,browser,baseURL})=>{
 const a=await member(page);
 await page.goto('/insider/new');
 await page.getByLabel('Discussion title',{exact:true}).fill('Synthetic account lifecycle discussion');
 await page.getByLabel('Your discussion',{exact:true}).fill('Synthetic account-owned Insider text');
 await page.getByLabel(/I understand the privacy risks/).check();
 await page.getByRole('button',{name:'Publish discussion',exact:true}).click();
 await expect(page).toHaveURL(/\/insider\/[0-9a-f-]{36}$/);
 const path=new URL(page.url()).pathname;
 const context=await browser.newContext({baseURL,...devices[test.info().project.name==='mobile-webkit'?'iPhone 13':'Desktop Chrome']});try{const other=await context.newPage();
 await member(other);
 await other.goto(path);
 await other.getByLabel('Your reply',{exact:true}).fill('Synthetic surviving unrelated Insider reply');
 await other.getByLabel(/I understand the privacy risks/).check();
 await other.getByRole('button',{name:'Publish reply',exact:true}).click();
 await expect(other.getByText('Synthetic surviving unrelated Insider reply',{exact:true})).toBeVisible();
 await page.goto('/settings/account');
 await page.getByRole('button',{name:'Delete my account',exact:true}).click();
 await page.getByLabel('Current password',{exact:true}).fill(a.password);
 await page.getByLabel(/Type DELETE/).fill('DELETE');
 await page.getByRole('dialog').getByRole('button',{name:'Confirm account deletion',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Your account has been deleted.',exact:true})).toBeVisible();
 await page.goto('/insider/mine');
 await expect(page).toHaveURL(/\/sign-in$/);
 await other.goto(path);
 await expect(other.getByRole('heading',{name:'Removed discussion',exact:true})).toBeVisible();
 await expect(other.getByText('Synthetic account-owned Insider text',{exact:true})).toHaveCount(0);
 await expect(other.getByText('Synthetic surviving unrelated Insider reply',{exact:true})).toBeVisible();
 await expect(other.locator('a[href^="/u/"]')).toHaveCount(0);
 }finally{await context.close();}
});


async function scanInsider(page:Page,state:string,wholeDocument=false){
 await page.addScriptTag({path:resolve('node_modules/axe-core/axe.min.js')});
 const result=await page.evaluate(async({reviewIncomplete,wholeDocument})=>{
  const axe=(window as typeof window&{axe:typeof import('axe-core')}).axe;
  const r=await axe.run(wholeDocument?document:{include:[['header'],['main']]},{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}});
  const contrastReview=[];
  if(reviewIncomplete){
   axe.setup(document);
   try{for(const issue of r.incomplete.filter(issue=>issue.id==='color-contrast'))for(const node of issue.nodes){
    const target=node.target[0],element=typeof target==='string'?document.querySelector(target):null,dialog=element?.closest('dialog');
    if(!element||!dialog)throw new Error('Review incomplete contrast outside the expected native dialog');
    const diagnosticDom=axe.commons.dom as typeof axe.commons.dom&{getTextElementStack(node:Element):Element[][]};
    const style=getComputedStyle(element),canvas=getComputedStyle(dialog),stacks=diagnosticDom.getTextElementStack(element);
    const visibleStacks=stacks.map(stack=>stack.slice(0,stack.indexOf(dialog)+1)),same=(first:Element[],second:Element[])=>first.length===second.length&&first.every((entry,index)=>entry===second[index]);
    const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT),rects:DOMRect[]=[];
    while(walker.nextNode()){if(!walker.currentNode.textContent?.trim())continue;const range=document.createRange();range.selectNodeContents(walker.currentNode);rects.push(...range.getClientRects());}
    const bounds=dialog.getBoundingClientRect(),points=rects.filter(rect=>rect.width&&rect.height).flatMap(rect=>[.1,.5,.9].map(fraction=>({x:rect.left+rect.width*fraction,y:rect.top+rect.height/2})));
    const opaquePath=[];for(let parent:Element|null=element;parent;parent=parent.parentElement){const computed=getComputedStyle(parent);opaquePath.push(computed.opacity==='1'&&computed.backgroundImage==='none'&&computed.filter==='none'&&computed.mixBlendMode==='normal');if(parent===dialog)break;}
    contrastReview.push({tag:element.tagName,paragraph:[...dialog.querySelectorAll<Element>('p')].indexOf(element),alert:element.getAttribute('role')==='alert',modal:dialog.matches(':modal'),color:style.color,background:canvas.backgroundColor,transparentTextBackground:style.backgroundColor==='rgba(0, 0, 0, 0)',opaqueDialog:/^rgb\(/.test(canvas.backgroundColor)&&canvas.opacity==='1',plainPath:opaquePath.every(Boolean),textLines:rects.length,sampledPoints:points.length,allTextHits:points.every(point=>{const hit=document.elementFromPoint(point.x,point.y);return hit===element||Boolean(hit&&element.contains(hit));}),textWithinDialog:points.every(point=>point.x>bounds.left&&point.x<bounds.right&&point.y>bounds.top&&point.y<bounds.bottom),allStacksContainDialog:stacks.every(stack=>stack.includes(dialog)),sameVisibleStack:visibleStacks.every(stack=>same(stack,visibleStacks[0])),differentUnderlyingStacks:stacks.some(stack=>!same(stack,stacks[0])),stackTags:stacks.map(stack=>stack.map(entry=>({tag:entry.tagName,insideDialog:dialog.contains(entry)})))});
   }}finally{axe.teardown();}
  }
  return {
   version:axe.version,
   contrastReview,
   contrastFailures:wholeDocument&&location.pathname==='/'?r.violations.filter(issue=>issue.id==='color-contrast').flatMap(issue=>issue.nodes.map(node=>{
    const target=node.target[0],element=typeof target==='string'?document.querySelector(target):null,style=element?getComputedStyle(element):null,ancestors=[];
    for(let parent=element?.parentElement;parent&&ancestors.length<4;parent=parent.parentElement){const computed=getComputedStyle(parent);ancestors.push({tag:parent.tagName,background:computed.backgroundColor,opacity:computed.opacity});}
    return {tag:element?.tagName,className:element?.className,color:style?.color,background:style?.backgroundColor,fontSize:style?.fontSize,fontWeight:style?.fontWeight,ancestors};
   })):[],
   targetSizes:r.violations.filter(v=>v.id==='target-size').flatMap(v=>v.nodes.map(n=>{const selector=n.target[0],element=typeof selector==='string'?document.querySelector(selector):null,box=element?.getBoundingClientRect();return {tag:element?.tagName,parent:element?.parentElement?.tagName,context:element?.closest('nav')?.getAttribute('aria-label')??null,x:box?.x,y:box?.y,width:box?.width,height:box?.height};})),
   violations:r.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.length})),
   incomplete:r.incomplete.map(v=>({id:v.id,nodes:v.nodes.map(n=>{
    const selector=n.target[0];
    const element=typeof selector==='string'?document.querySelector(selector):null;
    const style=element?getComputedStyle(element):null;
    const ancestors=[];
    for(let parent=element?.parentElement;parent&&ancestors.length<4;parent=parent.parentElement){
     const p=getComputedStyle(parent);
     ancestors.push({tag:parent.tagName,background:p.backgroundColor,opacity:p.opacity});
    }
    return {
     tag:element?.tagName??'unknown',inDialog:!!element?.closest('dialog'),
     alert:element?.getAttribute('role')==='alert',empty:!element?.textContent?.trim(),
     checks:[...n.any,...n.all,...n.none].map(c=>({id:c.id,messageKey:typeof c.data?.messageKey==='string'?c.data.messageKey:null})),
     color:style?.color,background:style?.backgroundColor,appearance:style?.appearance,ancestors,
    };
   })})),
  };
 },{reviewIncomplete:state.startsWith('sensitive-'),wholeDocument});
 // Never persist DOM text, selectors, values or raw axe nodes: reports can contain private text.
 await(await import('node:fs/promises')).writeFile(`.tmp/phase-2e1-axe-${test.info().project.name}-${state}.json`,JSON.stringify(result,null,2),{mode:0o600});expect(result.violations.map(v=>v.id)).toEqual([]);
 for(const sample of result.contrastReview){expect(sample.modal&&sample.opaqueDialog&&sample.plainPath&&sample.transparentTextBackground&&sample.allTextHits&&sample.textWithinDialog&&sample.allStacksContainDialog&&sample.sameVisibleStack).toBe(true);expect(sample.sampledPoints).toBeGreaterThan(0);expect(sensitiveContrast(sample.color,sample.background)).toBeGreaterThanOrEqual(4.5);}
}
async function insiderFixture(page:Page,origin:string,path:string,data:object){const response=await page.request.post(path,{headers:{origin,'Idempotency-Key':randomUUID()},data});expect(response.status()).toBe(201);return response.json();}

test('Insider privacy: missed account broadcasts cannot carry drafts or private history into a new session',async({page,browser,baseURL})=>{
 await page.addInitScript(()=>{Object.defineProperty(window,'BroadcastChannel',{value:class{constructor(){throw new DOMException('Unavailable','SecurityError');}}});});
 const a=await member(page),secondary=await browser.newContext({baseURL,...devices[test.info().project.name==='mobile-webkit'?'iPhone 13':'Desktop Chrome']});
 try{
 const other=await secondary.newPage(),b=await member(other);await page.goto('/insider/new');await page.getByLabel('Discussion title',{exact:true}).fill('Synthetic private unsent title');await page.getByLabel('Your discussion',{exact:true}).fill('Synthetic unsent first-account narrative');
 await page.request.post('/api/auth/sign-out',{headers:{origin:baseURL!},data:{}});await page.request.post('/api/auth/sign-in/email',{headers:{origin:baseURL!},data:{email:b.email,password:b.password}});
 const checked=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/insider');await page.evaluate(()=>window.dispatchEvent(new Event('focus')));expect((await checked).status()).toBe(409);await expect(page.getByRole('main').getByRole('alert')).toContainText('sign-in changed');await expect(page.getByLabel('Your discussion',{exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Reload Insider',exact:true}).click();await expect(page.getByLabel('Your discussion',{exact:true})).toHaveValue('');await expect(page.getByLabel('Discussion title',{exact:true})).toHaveValue('');
 const root=await insiderFixture(page,baseURL!,'/api/insider',{title:'Synthetic second-account history',category:'culture',body:'Synthetic private second-account history marker',privacyAcknowledged:true});
 await page.goto('/insider/mine');await expect(page.getByText('Synthetic private second-account history marker',{exact:true})).toBeVisible();await page.getByRole('article').filter({has:page.getByText('Synthetic private second-account history marker',{exact:true})}).getByRole('button',{name:'Report',exact:true}).click();await page.getByRole('dialog').getByLabel('Optional explanation').fill('Synthetic private report draft during account switch');
 await page.request.post('/api/auth/sign-out',{headers:{origin:baseURL!},data:{}});await page.request.post('/api/auth/sign-in/email',{headers:{origin:baseURL!},data:{email:a.email,password:a.password}});
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});await page.route('**/api/insider/mine*',async route=>{await gate;await route.continue();});
 const revalidation=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/insider/mine');await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.getByText('Synthetic private second-account history marker',{exact:true})).not.toBeVisible();await expect(page.getByRole('dialog')).not.toBeVisible();release();expect((await revalidation).status()).toBe(409);await page.unroute('**/api/insider/mine*');await page.getByRole('button',{name:'Reload Insider',exact:true}).click();await expect(page.getByText('No contributions to show yet.',{exact:true})).toBeVisible();await scanInsider(page,'history');await expect(page.getByText('Synthetic private second-account history marker',{exact:true})).toHaveCount(0);
 const storage=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}));expect(storage.includes('Synthetic private')).toBe(false);expect(storage.includes(root.id)).toBe(false);await page.getByRole('link',{name:'Community feed',exact:true}).click();await expect(page).toHaveURL(/\/feed$/);await page.goBack();await expect(page).toHaveURL(/\/insider\/mine$/);await expect(page.getByText('Synthetic private second-account history marker',{exact:true})).toHaveCount(0);
 }finally{await secondary.close();}
});

test('Insider usability: long-thread context, report cleanup, keyboard errors and responsive accessibility',async({page,browser,baseURL})=>{
 await member(page);const secondary=await browser.newContext({baseURL,...devices[test.info().project.name==='mobile-webkit'?'iPhone 13':'Desktop Chrome']});
 try{const other=await secondary.newPage();await member(other);const root=await insiderFixture(page,baseURL!,'/api/insider',{title:'Synthetic long discussion for navigation',category:'culture',body:'Synthetic long-thread root',privacyAcknowledged:true});
 let parent='';for(let i=0;i<25;i++){const entry=await insiderFixture(i%2?page:other,baseURL!,`/api/insider/${root.id}/replies`,{body:`Synthetic long-thread reply ${i}`,parentId:i===24?parent:root.id,privacyAcknowledged:true});if(i===0)parent=entry.id;}
 const first=await(await page.request.get(`/api/insider/${root.id}`)).json();await page.goto(`/insider/${root.id}?cursor=${first.nextCursor}`);await expect(page.getByText('Synthetic long-thread reply 24',{exact:true})).toBeVisible();await page.getByRole('link',{name:'View parent reply',exact:true}).click();await expect(page).toHaveURL(new RegExp(`context=${parent}`));await expect(page.getByText('Synthetic long-thread reply 0',{exact:true})).toBeVisible();await expect(page.locator(`#message-${parent}`)).toBeFocused();await page.goBack();await expect(page).toHaveURL(new RegExp(`cursor=${first.nextCursor}`));await expect(page.getByText('Synthetic long-thread reply 24',{exact:true})).toBeVisible();
 const rootCard=page.getByRole('article',{name:'Discussion',exact:true});await rootCard.getByRole('button',{name:'Report',exact:true}).click();const dialog=page.getByRole('dialog');await expect(dialog.getByRole('button',{name:'Cancel',exact:true})).toBeFocused();await dialog.getByLabel('Optional explanation').fill('Synthetic sensitive explanation');await dialog.getByRole('button',{name:'Cancel',exact:true}).click();await expect(rootCard.getByRole('button',{name:'Report',exact:true})).toBeFocused();await rootCard.getByRole('button',{name:'Report',exact:true}).click();await expect(dialog.getByLabel('Optional explanation')).toHaveValue('');const reason=dialog.getByLabel('Reason',{exact:true});await expect(reason).toHaveCSS('color',await page.locator('body').evaluate(el=>getComputedStyle(el).color));await expect(reason).toHaveCSS('background-color','rgb(255, 255, 255)');await reason.selectOption('privacy');await expect(reason).toHaveValue('privacy');await expect(dialog).toHaveCSS('background-color','rgb(255, 255, 255)');await scanInsider(page,'report');await page.screenshot({path:`.tmp/phase-2d3-report-${test.info().project.name}.png`,fullPage:true});await page.keyboard.press('Escape');
 await page.getByLabel('Your reply',{exact:true}).fill('   ');await page.getByLabel(/I understand the privacy risks/).check();await page.getByRole('button',{name:'Publish reply',exact:true}).click();const error=page.getByRole('main').getByRole('alert');await expect(error).toContainText('Contribution must');await expect(error).toBeFocused();await error.getByRole('link',{name:'Review discussion text',exact:true}).press('Enter');await expect(page.getByLabel('Your reply',{exact:true})).toBeFocused();await scanInsider(page,'validation');
 await page.emulateMedia({reducedMotion:'reduce'});expect(await page.evaluate(()=>getComputedStyle(document.documentElement).scrollBehavior)).toBe('auto');await page.getByLabel('Your reply',{exact:true}).fill('');const original=page.viewportSize()!;
 const sizes=await page.locator('header *, main *').evaluateAll(nodes=>nodes.filter(n=>n instanceof HTMLElement).map(node=>({node:node as HTMLElement,size:parseFloat(getComputedStyle(node).fontSize),before:(node as HTMLElement).style.fontSize})).map(({node,size,before})=>{node.setAttribute('data-test-font',before);node.style.fontSize=`${size*2}px`;return size;}));expect(sizes.length>0).toBe(true);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1)).toBe(true);
 await page.locator('[data-test-font]').evaluateAll(nodes=>nodes.forEach(node=>{(node as HTMLElement).style.fontSize=node.getAttribute('data-test-font')??'';node.removeAttribute('data-test-font');}));await page.setViewportSize({width:320,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1)).toBe(true);await page.setViewportSize(original);
 const publishReply=page.getByRole('button',{name:'Publish reply',exact:true});await publishReply.scrollIntoViewIfNeeded();await expect(publishReply).toBeInViewport();expect(await publishReply.evaluate(button=>{const r=button.getBoundingClientRect();const hit=document.elementFromPoint(r.left+Math.min(24,r.width/2),r.top+r.height/2);return hit===button||!!hit&&button.contains(hit);})).toBe(true);await expect(page.getByLabel(/I understand the privacy risks/)).toBeVisible();await page.screenshot({path:`.tmp/phase-2d3-composer-${test.info().project.name}.png`});
 await page.screenshot({path:`.tmp/phase-2d3-${test.info().project.name}.png`,fullPage:true});await scanInsider(page,'conversation');await page.goto('/insider?category=culture');await page.getByLabel('Category',{exact:true}).selectOption('management');await page.getByRole('button',{name:'Filter discussions'}).click();await expect(page).toHaveURL(/category=management/);await page.goBack();await expect(page.getByLabel('Category',{exact:true})).toHaveValue('culture');await scanInsider(page,'discovery');const targetsMeetMinimum=await page.locator('main button,nav[aria-label="Insider"] a').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect()).filter(r=>r.width&&r.height).every(r=>r.width>=24&&r.height>=24));expect(targetsMeetMinimum).toBe(true);
 }finally{await secondary.close();}
});

test('Insider reliability: revalidation preserves keyboard focus and interrupted publishing retries exactly once',async({page,baseURL})=>{
 await member(page);await page.goto('/insider/new');const titleControl=page.getByLabel('Discussion title',{exact:true});await titleControl.focus();const nextKey=test.info().project.name==='mobile-webkit'?'Alt+Tab':'Tab';for(const control of [page.getByLabel('Category',{exact:true}),page.getByLabel('Your discussion',{exact:true}),page.getByLabel(/I understand the privacy risks/),page.getByRole('button',{name:'Publish discussion',exact:true})]){await page.keyboard.press(nextKey);await expect(control).toBeFocused();}await titleControl.fill('Synthetic interrupted publishing');const text=page.getByLabel('Your discussion',{exact:true});await text.fill('Synthetic retry body');await text.focus();
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});await page.route('**/api/insider?*',async route=>{await gate;await route.continue();});const validated=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/insider');await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.getByText('Revalidating Insider…',{exact:true})).toBeVisible();release();await validated;await page.unroute('**/api/insider?*');await expect(text).toBeVisible();await expect(text).toBeFocused();await expect(text).toHaveValue('Synthetic retry body');
 let releaseAgain!:()=>void;const secondGate=new Promise<void>(resolve=>{releaseAgain=resolve;});await page.route('**/api/insider?*',async route=>{await secondGate;await route.continue();});const checkedAgain=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/insider');await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.getByText('Revalidating Insider…',{exact:true})).toBeVisible();const navigation=page.getByRole('link',{name:'Community feed',exact:true});await navigation.focus();releaseAgain();await checkedAgain;await page.unroute('**/api/insider?*');await expect(text).toBeVisible();await expect(navigation).toBeFocused();
 await scanInsider(page,'composer');let releasePublish!:()=>void;const publishGate=new Promise<void>(resolve=>{releasePublish=resolve;});const keys:string[]=[];let count=0;await page.route('**/api/insider',async route=>{if(route.request().method()!=='POST'){await route.continue();return;}keys.push(route.request().headers()['idempotency-key']);await publishGate;const result=await route.fetch();if(++count===1)await route.abort('connectionfailed');else await route.fulfill({response:result});});
 await page.getByLabel(/I understand the privacy risks/).check();await page.getByRole('button',{name:'Publish discussion',exact:true}).click();await expect(page.getByRole('button',{name:'Publishing…',exact:true})).toBeDisabled();await page.keyboard.press('Enter');await expect.poll(()=>keys.length).toBe(1);releasePublish();await expect(page.getByRole('main').getByRole('alert')).toBeVisible();await expect(text).toHaveValue('Synthetic retry body');await page.getByRole('button',{name:'Publish discussion',exact:true}).click();await expect(page).toHaveURL(/\/insider\/[0-9a-f-]{36}$/);expect(keys.length).toBe(2);expect(keys[0]===keys[1]).toBe(true);const mine=await(await page.request.get('/api/insider/mine')).json();expect(mine.items.filter((m:{title:string})=>m.title==='Synthetic interrupted publishing').length).toBe(1);await scanInsider(page,'published');void baseURL;
});


test('community images: accessible ordered composition, public persistence, reporting, hide/restore and deletion',async({page,browser,baseURL})=>{
 const author=await member(page);await page.goto('/rooms/dev-room');await openPostComposer(page);
 const png=await sharp({create:{width:160,height:100,channels:3,background:'#39281D'}}).png().toBuffer();
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});await page.route('**/api/media',async route=>{await gate;await route.continue();});
 await expect(page.getByLabel('Add images',{exact:true})).toBeEnabled();await page.getByLabel('Add images',{exact:true}).setInputFiles([{name:'untrusted-filename.exe',mimeType:'image/png',buffer:png},{name:'second.png',mimeType:'image/png',buffer:png}]);
 await expect(page.getByRole('button',{name:'Publish post',exact:true})).toBeDisabled();await page.getByRole('button',{name:'Remove image 2',exact:true}).click();release();await expect(page.getByText('Image 1 ready.',{exact:true})).toBeVisible();await expect(page.getByText('Image 2 ready.',{exact:true})).toHaveCount(0);await page.unroute('**/api/media');await expect(page.getByLabel('Add images',{exact:true})).toBeEnabled();await page.getByLabel('Add images',{exact:true}).setInputFiles({name:'second-ready.png',mimeType:'image/png',buffer:png});await expect(page.getByText('Image 2 ready.',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Remove image 2',exact:true}).press('Enter');await expect(page.getByRole('heading',{name:'Images (optional)',exact:true})).toBeFocused();
 await expect(page.getByLabel('Add images',{exact:true})).toBeEnabled();await page.getByLabel('Add images',{exact:true}).setInputFiles({name:'corrupt.png',mimeType:'image/png',buffer:Buffer.from('MZ synthetic non-image')});await expect(page.getByRole('alert').filter({hasText:'Only genuine'})).toBeVisible();await expect(page.getByRole('button',{name:'Publish post',exact:true})).toBeDisabled();await page.getByRole('button',{name:'Remove image 2',exact:true}).click();
 await expect(page.getByLabel('Add images',{exact:true})).toBeEnabled();await page.getByLabel('Add images',{exact:true}).setInputFiles({name:'replacement.png',mimeType:'image/png',buffer:png});await expect(page.getByText('Image 2 ready.',{exact:true})).toBeVisible();
 const title=`Synthetic browser image post ${randomBytes(4).toString('hex')}`;await page.getByLabel('Title',{exact:true}).fill(title);await page.getByRole('button',{name:'Publish post',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'Describe each image'})).toBeFocused();await page.getByLabel('Description for image 1',{exact:true}).fill('First synthetic brown rectangle');await page.getByLabel('Description for image 2',{exact:true}).fill('Second synthetic brown rectangle');
 await scanInsider(page,'media-composer');await page.screenshot({path:`.tmp/phase-2e1-composer-${test.info().project.name}.png`,fullPage:true});
 await page.getByRole('button',{name:'Publish post',exact:true}).press('Enter');await expect(page.getByRole('status').filter({hasText:'Post published.'})).toBeVisible();const card=page.getByRole('article').filter({has:page.getByRole('heading',{name:title,exact:true})});await expect(card.getByRole('img',{name:'First synthetic brown rectangle',exact:true})).toBeVisible();
 await card.getByRole('link',{name:title,exact:true}).click();await expect(page).toHaveURL(/\/posts\/[0-9a-f-]{36}$/);const detail=page.url();await page.reload();await expect(page.getByRole('img',{name:'Second synthetic brown rectangle',exact:true})).toBeVisible();await expect.poll(()=>page.getByRole('article').getByRole('img').evaluateAll(nodes=>nodes.every(n=>(n as HTMLImageElement).naturalWidth>0))).toBe(true);const images=await page.getByRole('article').getByRole('img').evaluateAll(nodes=>nodes.map(n=>({src:(n as HTMLImageElement).getAttribute('src'),loaded:(n as HTMLImageElement).naturalWidth>0})));expect(images.length).toBe(2);expect(images.every(i=>i.loaded)).toBe(true);const imageURL=images[0].src!;
 await page.screenshot({path:`.tmp/phase-2e1-feed-${test.info().project.name}.png`,fullPage:true});await scanInsider(page,'media-detail');
 const secondary=await browser.newContext({baseURL});try{const other=await secondary.newPage();const moderator=await member(other);await other.goto(detail);await expect(other.getByRole('img',{name:'First synthetic brown rectangle',exact:true})).toBeVisible();expect((await other.request.get('/api/moderation/queue')).status()).toBe(403);
 await other.getByRole('article').filter({has:other.getByRole('heading',{name:title,exact:true})}).getByRole('button',{name:'Report',exact:true}).click();
 await other.screenshot({path:`.tmp/phase-2e1-report-debug-${test.info().project.name}.png`,fullPage:true});
 const report=other.getByRole('dialog',{name:'Report this post',exact:true});
 await expect(report).toBeVisible();
 await expect(report.getByText(/including every image/)).toBeVisible();
 await report.getByLabel('Reason').selectOption('privacy');await report.getByLabel('Explanation (optional)',{exact:true}).fill('Synthetic concern about image 2.');await report.getByRole('button',{name:'Submit report',exact:true}).click();
 await expect(report.getByRole('status')).toContainText('received');
 await report.getByRole('button',{name:'Done',exact:true}).click();
 await ownerQuery("SELECT identity.set_moderator($1,true,'E2E-IMAGE-REVIEW')",[moderator.profileId]);await other.goto('/moderation');await other.getByRole('link',{name:title,exact:true}).click();await expect(other.getByRole('img',{name:'Second synthetic brown rectangle',exact:true})).toBeVisible();await other.getByRole('button',{name:'Hide post',exact:true}).click();await other.getByRole('dialog',{name:'Confirm hide',exact:true}).getByRole('button',{name:'Confirm decision',exact:true}).click();await expect(other.getByRole('button',{name:'Restore post',exact:true})).toBeVisible();expect((await page.request.get(imageURL)).status()).toBe(404);
 await other.getByRole('button',{name:'Restore post',exact:true}).click();await other.getByRole('dialog',{name:'Confirm restore',exact:true}).getByRole('button',{name:'Confirm decision',exact:true}).click();await expect(other.getByRole('button',{name:'Hide post',exact:true})).toBeVisible();expect((await page.request.get(imageURL)).status()).toBe(200);
 }finally{await secondary.close();}
 await page.getByRole('button',{name:'Delete your post',exact:true}).click();const deletion=page.getByRole('dialog',{name:'Delete your post?',exact:true});await expect(deletion.getByRole('button',{name:'Cancel',exact:true})).toBeFocused();await deletion.getByRole('button',{name:'Delete post and images',exact:true}).click();await expect(deletion.getByRole('status')).toContainText('Removed');expect((await page.request.get(imageURL)).status()).toBe(404);void author;
});

test('community image account switching clears private previews and account deletion revokes image access',async({page,browser,baseURL})=>{
 await page.addInitScript(()=>{Object.defineProperty(window,'BroadcastChannel',{value:class{constructor(){throw new DOMException('Unavailable','SecurityError');}}});});
 const a=await member(page);const secondary=await browser.newContext({baseURL});try{const other=await secondary.newPage(),b=await member(other);await page.goto('/feed');await openPostComposer(page);
 const png=await sharp({create:{width:80,height:50,channels:3,background:'#FFFFFF'}}).png().toBuffer();await expect(page.getByLabel('Add images',{exact:true})).toBeEnabled();await page.getByLabel('Add images',{exact:true}).setInputFiles({name:'private-preview.png',mimeType:'image/png',buffer:png});await expect(page.getByText('Image 1 ready.',{exact:true})).toBeVisible();const preview=await page.getByRole('img',{name:'Preview of image 1',exact:true}).getAttribute('src');
 await page.request.post('/api/auth/sign-out',{headers:{origin:baseURL!},data:{}});await page.request.post('/api/auth/sign-in/email',{headers:{origin:baseURL!},data:{email:b.email,password:b.password}});await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.getByRole('img',{name:'Preview of image 1',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Publish post',exact:true})).toBeDisabled();expect((await page.request.get(preview!)).status()).toBe(404);await page.getByRole('button',{name:'Reload composer',exact:true}).click();await openPostComposer(page);await expect(page.getByLabel('Add images',{exact:true})).toBeEnabled();await expect(page.getByLabel('Post text',{exact:true})).toHaveValue('');
 await signIn(page,a.email,a.password);await expect(page).toHaveURL(/\/me$/);await expect(page.getByRole('heading',{name:`@${a.username}`,exact:true})).toBeVisible();await page.goto('/rooms/dev-room');await openPostComposer(page);await expect(page.getByLabel('Add images',{exact:true})).toBeEnabled();await page.getByLabel('Add images',{exact:true}).setInputFiles({name:'owned.png',mimeType:'image/png',buffer:png});await expect(page.getByText('Image 1 ready.',{exact:true})).toBeVisible();const title=`Synthetic lifecycle image ${randomBytes(4).toString('hex')}`;await page.getByLabel('Title',{exact:true}).fill(title);await page.getByLabel('Description for image 1',{exact:true}).fill('Synthetic lifecycle rectangle');await page.getByRole('button',{name:'Publish post',exact:true}).click();const card=page.getByRole('article').filter({has:page.getByRole('heading',{name:title,exact:true})});await expect(card).toBeVisible();const imageURL=await card.getByRole('img',{name:'Synthetic lifecycle rectangle',exact:true}).getAttribute('src');
 await page.goto('/settings/account');await page.getByRole('button',{name:'Delete my account',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Delete your account?',exact:true});await dialog.getByLabel('Current password',{exact:true}).fill(a.password);await dialog.getByLabel('Type DELETE to confirm',{exact:true}).fill('DELETE');await dialog.getByRole('button',{name:'Confirm account deletion',exact:true}).click();await expect(page.getByRole('heading',{name:'Your account has been deleted.',exact:true})).toBeFocused();expect((await page.request.get('/api/me')).status()).toBe(401);expect((await other.request.get(imageURL!)).status()).toBe(404);
 }finally{await secondary.close();}
});


test('community video: mixed composition, native playback, persistence, privacy, moderation and account deletion',async({page,browser,baseURL})=>{
 const fixtures=syntheticVideos(true);const secondary=await browser.newContext({baseURL,...(test.info().project.name==='mobile-webkit'?devices['iPhone 13']:{})});
 try{
  const author=await member(page);await page.goto('/rooms/dev-room');await openPostComposer(page);await expect(page.getByLabel('Add video',{exact:true})).toBeEnabled();
  await page.getByLabel('Add video',{exact:true}).setInputFiles(resolve(fixtures,'brief.mp4'));await expect(page.getByRole('status').filter({hasText:'Video queued for processing.'})).toBeVisible();await expect(page.getByRole('button',{name:'Publish post',exact:true})).toBeDisabled();
  expect(processSyntheticVideoJobs(process.env.MEDIA_TEST_STORAGE_DIR!,baseURL).processed).toBe(1);await expect(page.getByRole('status').filter({hasText:'Video ready to publish.'})).toBeVisible();
  await page.getByLabel('Video description',{exact:true}).fill('Synthetic moving shapes with a tone');await page.getByLabel(/Transcript/).fill('A synthetic tone. No speech.');
  const png=await sharp({create:{width:120,height:80,channels:3,background:'#39281D'}}).png().toBuffer();await page.getByLabel('Add images',{exact:true}).setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:png});await expect(page.getByText('Image 1 ready.',{exact:true})).toBeVisible();await page.getByLabel('Description for image 1',{exact:true}).fill('Synthetic brown rectangle');
  const title=`Synthetic browser mixed media ${randomBytes(4).toString('hex')}`;await page.getByLabel('Title',{exact:true}).fill(title);await scanInsider(page,'video-composer');await page.screenshot({path:`.tmp/phase-2e2-composer-${test.info().project.name}.png`,fullPage:true});
  await page.getByRole('button',{name:'Publish post',exact:true}).press('Enter');const card=page.getByRole('article').filter({has:page.getByRole('heading',{name:title,exact:true})});await expect(card).toBeVisible();await card.getByRole('link',{name:title,exact:true}).click();await expect(page).toHaveURL(/\/posts\/[a-f0-9-]{36}$/);await page.reload();
  const video=page.locator('article video').first();await expect(video).toBeVisible();expect(await video.getAttribute('autoplay')).toBeNull();expect(await video.getAttribute('playsinline')).not.toBeNull();expect(await video.getAttribute('preload')).toBe('none');expect(await video.locator('track[kind=captions]').count()).toBe(1);
  const source=await video.locator('source').getAttribute('src');expect(source).toMatch(/^\/api\/videos\/[a-f0-9-]{36}$/);const detail=page.url();
  await video.focus();await expect(video).toBeFocused();await video.click();await video.evaluate(async node=>{const v=node as HTMLVideoElement;v.muted=true;await v.play();});await expect.poll(()=>video.evaluate(node=>(node as HTMLVideoElement).currentTime)).toBeGreaterThan(0);await video.evaluate(node=>(node as HTMLVideoElement).pause());
  await page.getByText('Contributor-provided transcript',{exact:true}).click();await expect(page.getByText('A synthetic tone. No speech.',{exact:true})).toBeVisible();await scanInsider(page,'video-detail');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:`.tmp/phase-2e2-detail-${test.info().project.name}.png`,fullPage:true});
  const other=await secondary.newPage();await other.bringToFront();const reviewer=await member(other);
  await other.goto(detail);
  await expect(other.locator('video')).toBeVisible();
  const saving=other.waitForResponse(response=>response.request().method()==='PUT'&&new URL(response.url()).pathname.endsWith('/saved'));
  await other.getByRole('button',{name:'Save post',exact:true}).click();
  expect((await saving).status()).toBe(200);
  await expect(other.getByRole('button',{name:'Unsave post',exact:true})).toBeVisible();
  await other.goto('/saved');
  await expect(other.locator('video')).toBeVisible();
  await other.goto(detail);await other.bringToFront();await other.getByRole('button',{name:'Report',exact:true}).click();const report=other.getByRole('dialog');await expect(report.getByLabel('Reason')).toBeFocused();await report.getByLabel('Reason').selectOption('privacy');await report.getByRole('button',{name:'Submit report',exact:true}).click();await expect(report.getByRole('status')).toContainText('Your report was received.');await report.getByRole('button',{name:'Done',exact:true}).click();
  const postId=new URL(detail).pathname.split('/').at(-1)!;
  await ownerQuery("SELECT identity.set_moderator($1,true,'SYNTHETIC-VIDEO-BROWSER')",[reviewer.profileId]);
  const review=await other.request.get(`/api/moderation/posts/${postId}`);expect(review.status()).toBe(200);
  expect((await review.json()).attachments.filter((item:{kind:string})=>item.kind==='video')).toHaveLength(1);
  const reviewed=await other.goto(`/moderation/posts/${postId}`);expect(reviewed?.status()).toBe(200);
  await expect(other.getByRole('heading',{name:title,exact:true})).toBeVisible();
  await expect(other.locator('video')).toBeVisible();
  const decision=await other.request.post(`/api/moderation/posts/${postId}/actions`,{headers:{origin:baseURL!},data:{action:'hide',version:0}});expect(decision.status()).toBe(200);expect((await page.request.get(source!)).status()).toBe(404);expect((await other.request.get(source!.replace('/api/videos/','/api/moderation/videos/'))).status()).toBe(200);
  expect((await other.request.post(`/api/moderation/posts/${postId}/actions`,{headers:{origin:baseURL!},data:{action:'restore',version:1}})).status()).toBe(200);
  await page.bringToFront();await page.goto('/settings/account');await page.getByRole('button',{name:'Delete my account',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Delete your account?',exact:true});await dialog.getByLabel('Current password',{exact:true}).fill(author.password);await dialog.getByLabel('Type DELETE to confirm',{exact:true}).fill('DELETE');await dialog.getByRole('button',{name:'Confirm account deletion',exact:true}).click();await expect(page.getByRole('heading',{name:'Your account has been deleted.',exact:true})).toBeFocused();for(const suffix of ['','/poster','/captions'])expect((await other.request.get(source!+suffix)).status()).toBe(404);
 }finally{await secondary.close();await rm(fixtures,{recursive:true,force:true});}
});

test('community video: cancellation, invalid files and account switching preserve isolation and focus',async({page,browser,baseURL})=>{
 const fixtures=syntheticVideos(true);const secondary=await browser.newContext({baseURL});
 try{
  const first=await member(page),other=await secondary.newPage();await other.goto(baseURL!);await member(other);
  await page.goto('/feed');await openPostComposer(page);await expect(page.getByLabel('Add video',{exact:true})).toBeEnabled();await page.getByLabel('Add video',{exact:true}).setInputFiles({name:'forged.mp4',mimeType:'video/mp4',buffer:Buffer.from('<svg>synthetic invalid video</svg>')});await expect(page.getByRole('alert').filter({hasText:'not a supported MP4'})).toBeVisible();await expect(page.getByRole('button',{name:'Publish post',exact:true})).toBeDisabled();await page.getByRole('button',{name:'Remove video',exact:true}).press('Enter');await expect(page.getByRole('heading',{name:'Video (optional)',exact:true})).toBeFocused();
  await page.getByLabel('Add video',{exact:true}).setInputFiles(resolve(fixtures,'brief.mp4'));await expect(page.getByRole('status').filter({hasText:'Video queued for processing.'})).toBeVisible();expect(processSyntheticVideoJobs(process.env.MEDIA_TEST_STORAGE_DIR!,baseURL).processed).toBe(1);await expect(page.getByRole('status').filter({hasText:'Video ready to publish.'})).toBeVisible();
  await page.context().clearCookies();await page.context().addCookies(await secondary.cookies());await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.getByRole('alert').filter({hasText:'Your sign-in changed.'})).toBeVisible();await expect(page.getByLabel('Processed video preview',{exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Publish post',exact:true})).toBeDisabled();
  expect((await page.request.post('/api/videos',{headers:{origin:baseURL!,'Content-Type':'video/mp4','Idempotency-Key':randomUUID(),'X-Unlinked-Profile':first.profileId},data:await readFile(resolve(fixtures,'brief.mp4'))})).status()).toBe(409);
 }finally{await secondary.close();await rm(fixtures,{recursive:true,force:true});}
});

function sensitiveContrast(first:string,second:string){
 const luminance=(value:string)=>{const channels=(value.match(/[\d.]+/g)??[]).slice(0,3).map(Number).map(n=>{const c=n/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;});return channels[0]*.2126+channels[1]*.7152+channels[2]*.0722;};const a=luminance(first),b=luminance(second);return(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
}
async function inspectSensitiveDialog(page:Page,screen:string,theme:string,width:number){
 const samples=await page.evaluate(()=>[...document.querySelectorAll('dialog[open] p,dialog[open] select')].filter(node=>node.getBoundingClientRect().height>0&&(node.tagName==='SELECT'||Boolean(node.textContent?.trim()))).map(node=>{const style=getComputedStyle(node),dialog=node.closest('dialog')!,box=node.getBoundingClientRect(),bounds=dialog.getBoundingClientRect();let parent:Element|null=node,background='';while(parent){background=getComputedStyle(parent).backgroundColor;if(background!=='rgba(0, 0, 0, 0)'&&background!=='transparent')break;parent=parent.parentElement;}const hit=document.elementFromPoint(box.left+box.width/2,box.top+box.height/2);return{tag:node.tagName,color:style.color,background,centerHitInside:hit===node||Boolean(hit&&node.contains(hit)),clipped:box.top<bounds.top+dialog.clientTop||box.bottom>bounds.top+dialog.clientTop+dialog.clientHeight,dialogScrollTop:dialog.scrollTop,appearance:style.appearance};}));
 const results=samples.map(sample=>({...sample,contrast:sensitiveContrast(sample.color,sample.background)}));for(const item of results)expect(item.contrast).toBeGreaterThanOrEqual(4.5);await writeFile(`.tmp/phase-2f5b/dialog-contrast-${screen}-${theme}-${width}-${test.info().project.name}.json`,JSON.stringify(results,null,2));
}

async function captureSensitiveUI(page:Page,screen:string,stage:string,open?:()=>Promise<void>){
 const measures:unknown[]=[];
 for(const theme of ['light','dark']){
  await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);
  if(open)await open();
  for(const width of [1440,1024,768,390,320]){
   await page.setViewportSize({width,height:900});await page.evaluate(()=>document.fonts.ready);
   const geometry=await page.evaluate(()=>({viewport:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,mainWidth:document.querySelector('main')!.getBoundingClientRect().width}));measures.push({theme,width,...geometry});
   if(stage==='after')expect(geometry.scroll).toBeLessThanOrEqual(geometry.viewport);
   if(width===1440||width===390){if(stage==='after'&&open)await inspectSensitiveDialog(page,screen,theme,width);await scanInsider(page,`sensitive-${stage}-${screen}-${theme}-${width}`);await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:`.tmp/phase-2f5b/${stage}-${screen}-${theme}-${width}-${test.info().project.name}.png`,fullPage:true,caret:'initial',animations:'disabled'});}
  }
  if(open)await page.keyboard.press('Escape');
  if(stage==='after'&&!open){await page.setViewportSize({width:1440,height:900});const zoom=await page.addStyleTag({content:'body {zoom:2}'});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await zoom.evaluate(el=>el.parentNode?.removeChild(el));await page.setViewportSize({width:720,height:450});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);}
 }
 await writeFile(`.tmp/phase-2f5b/${stage}-${screen}-measurements-${test.info().project.name}.json`,JSON.stringify(measures,null,2));
}

test('sensitive interfaces: Insider conversations, private history, reports and review across themes',async({page,browser,baseURL})=>{
 const stage=process.env.UNLINKED_SENSITIVE_CAPTURE==='before'?'before':'after',errors:string[]=[];page.on('pageerror',()=>errors.push('page-error'));page.on('console',message=>{if(message.type()==='error'&&/hydrat|did not match|server rendered/i.test(message.text()))errors.push('hydration');});
 const author=await member(page),suffix=randomBytes(4).toString('hex'),title=`Synthetic rehearsal scheduling ${suffix}`,body='Synthetic fictional rehearsal and shared classroom discussion. No real employer, incident or identifying detail.';
 await page.goto('/insider');await expect(page.getByRole('button',{name:'Refresh discussions',exact:true})).toBeVisible();await captureSensitiveUI(page,'insider-discovery',stage);
 await page.goto('/insider/new');await expect(page.getByLabel('Your discussion',{exact:true})).toBeVisible();await captureSensitiveUI(page,'insider-new',stage);if(stage==='after')expect(await page.getByLabel('Your discussion',{exact:true}).evaluate(node=>parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);
 await page.getByLabel('Discussion title',{exact:true}).fill(title);await page.getByLabel('Your discussion',{exact:true}).fill(body);await page.getByLabel(/I understand the privacy risks/).check();await page.getByRole('button',{name:'Publish discussion',exact:true}).click();await expect(page).toHaveURL(/\/insider\/[0-9a-f-]{36}$/);const id=new URL(page.url()).pathname.split('/').at(-1)!;await expect(page.getByText(body,{exact:true})).toBeVisible();
 const secondary=await browser.newContext({baseURL,...devices[test.info().project.name==='mobile-webkit'?'iPhone 13':'Desktop Chrome']});
 try{const other=await secondary.newPage(),reviewer=await member(other);await insiderFixture(other,baseURL!,`/api/insider/${id}/replies`,{body:'Synthetic second participant reply about shared spaces.',parentId:id,privacyAcknowledged:true});await page.reload();await expect(page.getByText('Synthetic second participant reply about shared spaces.',{exact:true})).toBeVisible();await expect(page.getByRole('main').getByText(author.username,{exact:true})).toHaveCount(0);await expect(page.getByRole('main').getByText(reviewer.username,{exact:true})).toHaveCount(0);await expect(page.getByRole('link',{name:/^@/})).toHaveCount(0);await captureSensitiveUI(page,'insider-conversation',stage);
 const root=page.getByRole('article',{name:'Discussion',exact:true});await captureSensitiveUI(page,'insider-report',stage,async()=>{await root.getByRole('button',{name:'Report',exact:true}).click();await expect(page.getByRole('dialog').getByRole('button',{name:'Cancel',exact:true})).toBeFocused();});
 if(stage==='after'){
  await page.getByRole('button',{name:'Reply to Contributor 2',exact:true}).click();await expect(page.getByLabel('Your reply',{exact:true})).toBeFocused();await page.getByRole('button',{name:'Reply to discussion instead',exact:true}).click();await expect(page.getByLabel('Your reply',{exact:true})).toBeFocused();
  await page.route('**/api/insider/*/reports',route=>route.abort('connectionfailed'));await root.getByRole('button',{name:'Report',exact:true}).click();const errorDialog=page.getByRole('dialog');await errorDialog.getByRole('button',{name:'Submit report',exact:true}).click();await expect(errorDialog.getByRole('alert')).toBeFocused();await expect(errorDialog.getByRole('alert')).not.toBeEmpty();await scanInsider(page,'sensitive-report-error');await page.screenshot({path:`.tmp/phase-2f5b/finalization-report-error-${test.info().project.name}.png`,fullPage:true,caret:'initial',animations:'disabled'});await page.unroute('**/api/insider/*/reports');await page.keyboard.press('Escape');await expect(root.getByRole('button',{name:'Report',exact:true})).toBeFocused();
 }
 await page.goto('/insider/mine');await expect(page.getByText(body,{exact:true})).toBeVisible();await captureSensitiveUI(page,'insider-history',stage);
 await other.goto(`/insider/${id}`);await expect(other.getByText(body,{exact:true})).toBeVisible();await other.getByRole('article',{name:'Discussion',exact:true}).getByRole('button',{name:'Report',exact:true}).click();const dialog=other.getByRole('dialog');await dialog.getByLabel('Reason',{exact:true}).selectOption('privacy');await dialog.getByLabel('Optional explanation').fill('Synthetic private concern for interface testing.');await dialog.getByRole('button',{name:'Submit report',exact:true}).click();await expect(dialog).not.toBeVisible();
 expect((await other.request.get('/api/insider/moderation')).status()).toBe(403);await ownerQuery("SELECT identity.set_moderator($1,true,'SYNTHETIC-SENSITIVE-INSIDER')",[reviewer.profileId]);await other.goto('/insider/moderation');await expect(other.getByText(body,{exact:true})).toBeVisible();await captureSensitiveUI(other,'insider-moderation-queue',stage);
 await other.goto(`/insider/moderation/${id}`);await expect(other.getByRole('heading',{name:'Reported contribution',exact:true})).toBeVisible();await captureSensitiveUI(other,'insider-moderation-review',stage);
 if(stage==='after'){
  await other.getByRole('button',{name:'Hide contribution',exact:true}).click();const confirmation=other.getByRole('dialog',{name:'Confirm hide',exact:true});await expect(confirmation.getByRole('button',{name:'Cancel',exact:true})).toBeFocused();await other.keyboard.press('Escape');await expect(other.getByRole('button',{name:'Hide contribution',exact:true})).toBeFocused();await other.getByRole('button',{name:'Hide contribution',exact:true}).click();await confirmation.getByRole('button',{name:'Confirm decision',exact:true}).click();await expect(other.getByRole('button',{name:'Restore contribution',exact:true})).toBeVisible();await expect(other.getByRole('status').filter({hasText:'Decision recorded.'})).toBeFocused();expect((await page.request.get(`/api/insider/${id}`)).status()).toBe(404);
  await other.getByRole('button',{name:'Restore contribution',exact:true}).click();await other.getByRole('dialog',{name:'Confirm restore',exact:true}).getByRole('button',{name:'Confirm decision',exact:true}).click();await expect(other.getByRole('button',{name:'Hide contribution',exact:true})).toBeVisible();
  await other.getByRole('button',{name:'Hide contribution',exact:true}).click();const concurrent=await other.request.get(`/api/insider/moderation/${id}`),current=await concurrent.json();expect((await other.request.post(`/api/insider/moderation/${id}`,{headers:{origin:baseURL!,'X-Unlinked-Insider-Context':concurrent.headers()['x-unlinked-insider-context']},data:{action:'hide',version:current.entry.version}})).status()).toBe(200);
  const stale=other.waitForResponse(response=>new URL(response.url()).pathname===`/api/insider/moderation/${id}`&&response.request().method()==='POST');await other.getByRole('dialog',{name:'Confirm hide',exact:true}).getByRole('button',{name:'Confirm decision',exact:true}).click();expect((await stale).status()).toBe(409);await expect(other.getByRole('dialog').getByRole('alert')).toBeFocused();await other.getByRole('dialog').getByRole('button',{name:'Refresh review',exact:true}).click();await expect(other.getByRole('button',{name:'Restore contribution',exact:true})).toBeVisible();await expect(other.getByRole('dialog')).not.toBeVisible();

 }
 for(const path of ['/api/posts',`/api/explore?q=${suffix}&type=posts`])expect((await(await page.request.get(path)).text()).includes(title)).toBe(false);
 expect(errors).toEqual([]);
 }finally{await secondary.close();}
});

test('sensitive interfaces: community moderation and attributable curation retain private workflow boundaries',async({page,baseURL})=>{
 const stage=process.env.UNLINKED_SENSITIVE_CAPTURE==='before'?'before':'after',errors:string[]=[];page.on('pageerror',()=>errors.push('page-error'));page.on('console',message=>{if(message.type()==='error'&&/hydrat|did not match|server rendered/i.test(message.text()))errors.push('hydration');});const user=await member(page),suffix=randomBytes(4).toString('hex'),title=`Synthetic gallery access ${suffix}`;
 const created=await page.request.post('/api/posts',{headers:{origin:baseURL!,'Idempotency-Key':randomUUID()},data:{roomSlug:'breakroom',title,body:'Synthetic fictional arts and education post. No real community activity.'}});expect(created.status()).toBe(201);const post=(await created.json()).post;
 await page.goto(`/posts/${post.id}`);await expect(page.getByRole('heading',{level:1,name:title,exact:true})).toBeVisible();await captureSensitiveUI(page,'community-report',stage,async()=>{await page.getByRole('button',{name:'Report',exact:true}).click();await expect(page.getByRole('dialog').getByRole('combobox',{name:'Reason',exact:true})).toBeFocused();});
 expect((await page.request.post(`/api/posts/${post.id}/reports`,{headers:{origin:baseURL!},data:{reason:'privacy',explanation:'Synthetic private reporting concern.'}})).status()).toBe(201);
 await page.goto('/curation');await expect(page.getByRole('heading',{name:'Curator access unavailable',exact:true})).toBeVisible();await captureSensitiveUI(page,'curation-denied',stage);expect((await page.request.get('/api/moderation/queue')).status()).toBe(403);
 await ownerQuery("SELECT identity.set_moderator($1,true,'SYNTHETIC-SENSITIVE-MODERATION')",[user.profileId]);await page.goto('/moderation');await expect(page.getByRole('link',{name:title,exact:true})).toBeVisible();await captureSensitiveUI(page,'moderation-queue',stage);
 await page.goto(`/moderation/posts/${post.id}`);await expect(page.getByRole('button',{name:'Hide post',exact:true})).toBeVisible();await captureSensitiveUI(page,'moderation-review',stage);await captureSensitiveUI(page,'moderation-confirmation',stage,async()=>{await page.getByRole('button',{name:'Hide post',exact:true}).click();await expect(page.getByRole('dialog',{name:'Confirm hide',exact:true}).getByRole('button',{name:'Cancel',exact:true})).toBeFocused();});
 const originalNarrative='Synthetic original reported interview narrative. No real interview or identity.';
 const interviewResponse=await page.request.post('/api/interviews',{headers:{origin:baseURL!,'Idempotency-Key':randomUUID()},data:{roomSlug:'waiting-room',roleTitle:`Synthetic conservatory tutor ${suffix}`,companySlug:null,unlistedCompany:null,experienceType:'other',stages:['portfolio'],format:'onsite',topics:['SyntheticPortfolio'],preparation:null,narrative:originalNarrative,experienceMonth:null,outcome:'prefer_not_to_say'}});expect(interviewResponse.status()).toBe(201);const interview=(await interviewResponse.json()).post;
 expect((await page.request.post(`/api/posts/${interview.id}/reports`,{headers:{origin:baseURL!},data:{reason:'privacy',explanation:'Synthetic revision review concern.'}})).status()).toBe(201);const edit=await(await page.request.get(`/api/interviews/${interview.id}`)).json();const{roomSlug:ignoredRoom,...mutable}=edit.input;void ignoredRoom;expect((await page.request.patch(`/api/interviews/${interview.id}`,{headers:{origin:baseURL!,'Idempotency-Key':randomUUID(),'X-Unlinked-Profile':user.profileId},data:{...mutable,narrative:'Synthetic revised interview narrative for protected evidence review.',expectedVersion:edit.version}})).status()).toBe(200);
 await page.goto(`/moderation/posts/${interview.id}`);const evidence=page.getByRole('region',{name:'Protected reported versions',exact:true});await expect(evidence).toBeVisible();await evidence.locator('summary').focus();await page.keyboard.press('Enter');await expect(evidence.getByText(originalNarrative,{exact:true})).toBeVisible();await captureSensitiveUI(page,'moderation-evidence',stage);if(stage==='after')expect(await page.getByRole('region',{name:'Moderation decisions',exact:true}).evaluate((node)=>{const evidence=document.querySelector('[aria-label=\"Protected reported versions\"]');return Boolean(evidence&&(evidence.compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING));})).toBe(true);expect((await(await page.request.get(`/api/posts/${interview.id}`)).text()).includes(originalNarrative)).toBe(false);
 await ownerQuery("SELECT identity.set_company_curator($1,true,'SYNTHETIC-SENSITIVE-CURATION')",[user.profileId]);await page.goto('/curation');await expect(page.getByLabel('Review command')).toBeVisible();await captureSensitiveUI(page,'curation-workspace',stage);if(stage==='after')expect(await page.getByLabel('Review command').evaluate(node=>parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);
 const slug=`synthetic-source-${suffix}`,now=new Date().toISOString(),proposed={slug,name:`Synthetic museum workshop ${suffix}`,website:`https://${slug}.example/`,industry:null,description:null,aliases:[],sourceType:'official_site',sourceUrl:`https://${slug}.example/about`,reviewedAt:now,status:'active',mergedIntoId:null};const provenance=Object.fromEntries(['name','website'].map(field=>[field,{url:proposed.sourceUrl,sourceType:'official_site',checkedAt:now,locator:'Synthetic bounded source locator, not actual research.'}]));
 async function command(action:string,payload:object){await page.getByLabel('Review command').fill(JSON.stringify({action,requestId:action==='read'?null:randomUUID(),payload:action==='read'?payload:{operatorRef:'SYNTHETIC-SENSITIVE',reason:'Synthetic private operator decision',...payload}},null,2));await page.getByLabel('Confirm password',{exact:true}).fill(action==='read'?'':user.password);const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/curation'&&r.request().method()==='POST');await page.getByRole('button',{name:'Run explicit command',exact:true}).click();expect((await response).status()).toBe(200);const result=page.getByLabel('Private command result',{exact:true});await expect(result).toBeFocused();await expect(page.getByLabel('Confirm password',{exact:true})).toHaveValue('');return JSON.parse((await result.textContent())!).result;}
 let review=await command('save',{id:null,version:0,companyId:null,companyVersion:0,correctionId:null,proposed,provenance,rights:{status:'minimal_facts_only',basis:'Synthetic rights assessment only. No real source approval.',referenceUrl:null}});await command('read',{kind:'review',id:review.id,limit:20,cursor:null});await captureSensitiveUI(page,'curation-draft-evidence',stage);
 review=await command('submit',{id:review.id,version:review.version});await command('read',{kind:'reviews',id:null,limit:20,cursor:null});await captureSensitiveUI(page,'curation-awaiting-review',stage);
 review=await command('approve',{id:review.id,version:review.version,confirmation:'APPROVE'});await command('read',{kind:'approved',id:null,limit:20,cursor:null});await captureSensitiveUI(page,'curation-approved',stage);expect((await page.request.get(`/api/companies/${slug}`)).status()).toBe(404);
 review=await command('publish',{id:review.id,version:review.version,confirmation:'PUBLISH'});await command('read',{kind:'review',id:review.id,limit:20,cursor:null});await captureSensitiveUI(page,'curation-published',stage);const company=(await(await page.request.get(`/api/companies/${slug}`)).json()).company;expect(company.name).toBe(proposed.name);
 await command('correction',{companyId:company.id,category:'outdated',sourceUrl:proposed.sourceUrl});await command('read',{kind:'corrections',id:null,limit:20,cursor:null});await captureSensitiveUI(page,'curation-corrections',stage);expect((await page.request.post(`/api/companies/${slug}/corrections`,{headers:{origin:baseURL!},data:{reason:'Synthetic public intake must stay disabled.'}})).status()).toBe(503);
 if(stage==='after'){
  let requests=0,phase='prepare';page.on('request',request=>{if(new URL(request.url()).pathname==='/api/curation')requests++;});
  try{
   await page.getByLabel('Queue',{exact:true}).selectOption('approved');
   await page.getByRole('button',{name:'Prepare read command',exact:true}).click();
   await expect(page.getByLabel('Review command')).toBeFocused();
   expect(JSON.parse(await page.getByLabel('Review command').inputValue())).toEqual({action:'read',requestId:null,payload:{kind:'approved',id:null,limit:20,cursor:null}});expect(requests).toBe(0);
   phase='invalid-json';await page.getByLabel('Review command').fill('{broken');
   await page.getByRole('button',{name:'Run explicit command',exact:true}).click();
   await expect(page.getByRole('main').getByRole('alert')).toBeFocused();
   await expect(page.getByRole('main').getByRole('alert')).toHaveText('Use a valid JSON command.');await scanInsider(page,'sensitive-curation-error');
  }catch(error){const state=await page.evaluate(()=>({active:document.activeElement?.tagName,activeRole:document.activeElement?.getAttribute('role'),editorFocused:document.activeElement===document.querySelector('textarea'),alerts:[...document.querySelectorAll('[role=alert]')].map(node=>({focused:node===document.activeElement,visible:!!node.getClientRects().length,jsonError:node.textContent==='Use a valid JSON command.'}))}));await writeFile(`.tmp/phase-2f5b/curation-focus-${test.info().project.name}.json`,JSON.stringify({phase,...state,strictLocator:error instanceof Error&&error.message.includes('strict mode violation'),roleAlertCount:await page.getByRole('alert').count(),mainAlertCount:await page.getByRole('main').getByRole('alert').count(),roleAlertTags:await page.getByRole('alert').evaluateAll(nodes=>nodes.map(node=>node.tagName))},null,2));throw error;}
 }

 expect(errors).toEqual([]);
});

test('multi-field foundation: public Room discovery, field search, history and publishing stay independent of identity',async({page})=>{
 await mkdir('.tmp/phase-2g1',{recursive:true});const geometry:unknown[]=[];
 async function capture(screen:string){
  for(const theme of ['light','dark']){
   await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);
   for(const width of [1440,1024,768,390,320]){
    await page.setViewportSize({width,height:900});await page.evaluate(()=>document.fonts.ready);
    const bounds=await page.evaluate(()=>({viewport:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));geometry.push({screen,theme,width,...bounds});expect(bounds.scroll).toBeLessThanOrEqual(bounds.viewport);
    if(width===1440||width===390){await scanInsider(page,`fields-${screen}-${theme}-${width}`);await page.screenshot({path:`.tmp/phase-2g1/${screen}-${theme}-${width}-${test.info().project.name}.png`,fullPage:true,caret:'initial',animations:'disabled'});}
   }
   await page.setViewportSize({width:1440,height:900});const zoom=await page.addStyleTag({content:'body {zoom:2}'});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await zoom.evaluate(node=>node.parentNode?.removeChild(node));await page.setViewportSize({width:720,height:450});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
  }
 }
 const opened=await page.goto('/rooms');await writeFile(`.tmp/phase-2g1/room-readiness-${test.info().project.name}.json`,JSON.stringify({status:opened?.status(),lists:await page.getByRole('list',{name:'Open Rooms',exact:true}).count(),links:await page.getByRole('list',{name:'Open Rooms',exact:true}).getByRole('link').count(),fieldLabels:await page.getByRole('combobox',{name:'Field',exact:true}).count(),fieldRoles:await page.getByRole('combobox',{name:'Field',exact:true}).count(),options:await page.getByRole('combobox',{name:'Field',exact:true}).getByRole('option').count(),errorBoundary:await page.getByRole('heading',{name:'Community unavailable',exact:true}).count()},null,2));const rooms=page.getByRole('list',{name:'Open Rooms',exact:true});await expect(rooms.getByRole('link')).toHaveCount(4);await expect(page.getByRole('combobox',{name:'Field',exact:true}).getByRole('option')).toHaveCount(13);await capture('rooms-all');
 await page.getByLabel('Search Rooms',{exact:true}).focus();await page.keyboard.press('Tab');await expect(page.getByRole('combobox',{name:'Field',exact:true})).toBeFocused();expect(await page.getByRole('combobox',{name:'Field',exact:true}).evaluate(node=>parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);const control=await page.getByRole('combobox',{name:'Field',exact:true}).evaluate(node=>({height:node.getBoundingClientRect().height,minHeight:getComputedStyle(node).minHeight,fontSize:getComputedStyle(node).fontSize,appearance:getComputedStyle(node).appearance,color:getComputedStyle(node).color,background:getComputedStyle(node).backgroundColor}));await writeFile(`.tmp/phase-2g1/control-${control.appearance==='none'?'styled':'native'}-${test.info().project.name}.json`,JSON.stringify(control,null,2));expect((await page.getByRole('combobox',{name:'Field',exact:true}).boundingBox())?.height).toBeGreaterThanOrEqual(44);
 await page.getByRole('combobox',{name:'Field',exact:true}).selectOption('healthcare-medicine');await page.keyboard.press('Tab');await expect(page.getByRole('button',{name:'Find Rooms',exact:true})).toBeFocused();await page.keyboard.press('Enter');await expect(page).toHaveURL(/field=healthcare-medicine/);await expect(page.getByRole('region',{name:'Selected field',exact:true})).toContainText('Healthcare and medicine');await expect(rooms.getByRole('link')).toHaveCount(3);await expect(rooms.getByRole('link',{name:'The Dev Room',exact:true})).toHaveCount(0);await expect(rooms.getByText('Shared across fields',{exact:true})).toHaveCount(3);await capture('rooms-field');
 await page.reload();
 await expect(page.getByRole('combobox',{name:'Field',exact:true})).toHaveValue('healthcare-medicine');await page.goBack();
 await writeFile(`.tmp/phase-2g1/history-${test.info().project.name}.json`,JSON.stringify({path:new URL(page.url()).pathname,query:new URL(page.url()).search,field:await page.getByRole('combobox',{name:'Field',exact:true}).inputValue(),defaults:await page.getByRole('combobox',{name:'Field',exact:true}).evaluate(node=>[...(node as HTMLSelectElement).options].filter(option=>option.defaultSelected).map(option=>option.value)),rooms:await rooms.getByRole('link').count()},null,2));
 await expect(page.getByRole('combobox',{name:'Field',exact:true})).toHaveValue('');await writeFile(`.tmp/phase-2g1/history-verified-${test.info().project.name}.json`,JSON.stringify({query:new URL(page.url()).search,field:await page.getByRole('combobox',{name:'Field',exact:true}).inputValue(),rooms:await rooms.getByRole('link').count()},null,2));
 await page.goForward();await expect(page.getByRole('combobox',{name:'Field',exact:true})).toHaveValue('healthcare-medicine');
 await page.goto('/explore?q=education&type=fields');await expect(page.getByRole('list',{name:'Search results',exact:true}).getByRole('link',{name:'Education',exact:true})).toBeVisible();await capture('explore-fields');
 await page.getByRole('list',{name:'Search results',exact:true}).getByRole('link',{name:'Education',exact:true}).click();await expect(page).toHaveURL(/field=education/);await expect(rooms.getByRole('link')).toHaveCount(3);
 await page.goto('/explore?q=work&type=posts&field=education');await expect(page.getByRole('combobox',{name:'Field',exact:true})).toHaveValue('education');const searchInput=page.getByLabel('Search public conversations',{exact:true});await searchInput.fill('Synthetic pending search');await page.evaluate(async()=>{window.dispatchEvent(new PopStateEvent('popstate',{state:history.state}));await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));});await expect(searchInput).toHaveValue('Synthetic pending search');await searchInput.fill('work');await capture('explore-filtered');await page.getByRole('combobox',{name:'Result type',exact:true}).selectOption('fields');await expect(page.getByRole('combobox',{name:'Field',exact:true})).toHaveCount(0);await page.getByRole('main').getByRole('button',{name:'Search',exact:true}).click();await expect(page).not.toHaveURL(/field=/);await page.goBack();await expect(page.getByRole('combobox',{name:'Result type',exact:true})).toHaveValue('posts');await expect(page.getByRole('combobox',{name:'Field',exact:true})).toHaveValue('education');await page.goForward();await expect(page.getByRole('combobox',{name:'Result type',exact:true})).toHaveValue('fields');await expect(page.getByRole('combobox',{name:'Field',exact:true})).toHaveCount(0);
 const author=await member(page),marker=`Synthetic field publishing ${randomBytes(4).toString('hex')}`;
 for(const slug of ['breakroom','dev-room']){await page.goto(`/rooms/${slug}`);await openPostComposer(page);await page.getByLabel('Title',{exact:true}).fill(marker+' '+slug);await page.getByLabel('Post text',{exact:true}).fill('Synthetic isolated field discovery discussion. No real workplace information.');await page.getByRole('button',{name:'Publish post',exact:true}).press('Enter');await expect(page.getByRole('article').getByRole('heading',{name:marker+' '+slug,exact:true})).toBeVisible();}
 for(const[field,count]of [['healthcare-medicine',1],['technology-computing',2]] as const){const response=await page.request.get(`/api/explore?q=${encodeURIComponent(marker)}&type=posts&field=${field}`);expect(response.status()).toBe(200);const result=await response.json();expect(result.results).toHaveLength(count);expect(JSON.stringify(result)).not.toContain(author.email);}
 expect((await page.request.get('/api/insider')).status()).toBe(200);expect((await(await page.request.get('/api/me')).json()).username).toBe(author.username);
 await writeFile(`.tmp/phase-2g1/layout-${test.info().project.name}.json`,JSON.stringify(geometry,null,2));
});

test('private field interests: optional choices, Following history, account isolation and responsive controls',async({page,context})=>{
 await mkdir('.tmp/phase-2g2',{recursive:true});const geometry:unknown[]=[];
 async function capture(screen:string){for(const theme of ['light','dark']){await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);for(const width of [1440,1024,768,390,320]){await page.setViewportSize({width,height:900});await page.evaluate(()=>document.fonts.ready);const bounds=await page.evaluate(()=>({viewport:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));geometry.push({screen,theme,width,...bounds});expect(bounds.scroll).toBeLessThanOrEqual(bounds.viewport);if(width===1440||width===390){await scanInsider(page,`private-fields-${screen}-${theme}-${width}`);await page.screenshot({path:`.tmp/phase-2g2/${screen}-${theme}-${width}-${test.info().project.name}.png`,fullPage:true,caret:'initial',animations:'disabled'});}}await page.setViewportSize({width:1440,height:900});const zoom=await page.addStyleTag({content:'body {zoom:2}'});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await zoom.evaluate(node=>node.parentNode?.removeChild(node));await page.setViewportSize({width:720,height:450});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);}}
 await page.goto('/rooms?view=following');
 await writeFile(`.tmp/phase-2g2/guest-readiness-${test.info().project.name}.json`,JSON.stringify({alerts:await page.getByRole('main').getByRole('alert').count(),signInCopy:await page.getByText('Sign in with a confirmed email to continue.',{exact:true}).count(),roomHeading:await page.getByRole('heading',{name:'Rooms',exact:true}).count(),errorBoundary:await page.getByRole('heading',{name:'Community unavailable',exact:true}).count()}));
 try{await expect(page.getByRole('main').getByRole('alert')).toContainText('Sign in with a confirmed email');}catch(error){await writeFile(`.tmp/phase-2g2/guest-failure-${test.info().project.name}.json`,JSON.stringify({firstLine:error instanceof Error?error.message.split('\n')[0]:'unknown',alerts:await page.getByRole('main').getByRole('alert').allTextContents(),apiStatus:(await page.request.get('/api/me/rooms')).status()},null,2));throw error;}
 const a=await member(page);
 await page.goto('/rooms?view=following');await expect(page.getByText('No active interests selected.',{exact:false})).toBeVisible();await capture('following-empty');
 await page.getByRole('navigation',{name:'Room discovery',exact:true}).getByRole('link',{name:'Private interests',exact:true}).click();await expect(page.getByRole('heading',{name:'Private interests',exact:true})).toBeVisible();await expect(page.getByRole('checkbox')).toHaveCount(12);await expect(page.getByRole('checkbox',{checked:true})).toHaveCount(0);await capture('interests-empty');
 const arts=page.getByRole('checkbox',{name:'Arts and performance',exact:true}),photography=page.getByRole('checkbox',{name:'Photography and creative media',exact:true}),technology=page.getByRole('checkbox',{name:'Technology and computing',exact:true});
 await page.getByRole('checkbox',{name:'Technology and computing',exact:true}).focus();await page.keyboard.press('Space');await expect(technology).toBeChecked();await page.keyboard.press('Space');await expect(technology).not.toBeChecked();expect(await technology.evaluate(node=>getComputedStyle(node).outlineStyle)).not.toBe('none');
 await arts.check();await photography.check();await page.getByLabel('Find fields',{exact:true}).fill('Education');await page.getByRole('button',{name:'Find fields',exact:true}).click();await expect(page.getByRole('checkbox',{name:'Education',exact:true})).toBeVisible();await expect(page.getByRole('checkbox')).toHaveCount(3);await expect(arts).toBeChecked();await expect(photography).toBeChecked();await page.getByLabel('Find fields',{exact:true}).fill('');await page.getByRole('button',{name:'Find fields',exact:true}).click();await expect(page.getByRole('checkbox')).toHaveCount(12);await page.getByRole('button',{name:'Save interests',exact:true}).press('Enter');await expect(page.getByRole('main').getByRole('status').filter({hasText:'Interests saved.'})).toBeVisible();await expect(page.getByRole('main').getByRole('status').filter({hasText:'Interests saved.'})).toBeFocused();await page.reload();await expect(arts).toBeChecked();await expect(photography).toBeChecked();await expect(technology).not.toBeChecked();await capture('interests-selected');
 await page.getByRole('link',{name:'Browse Following Rooms',exact:true}).click();const following=page.getByRole('list',{name:'Following Rooms',exact:true});await expect(following.getByRole('link')).toHaveCount(3);await expect(following.getByRole('link',{name:'The Dev Room',exact:true})).toHaveCount(0);await capture('following-selected');
 await page.getByLabel('Search Following Rooms',{exact:true}).fill('Breakroom');await page.getByRole('button',{name:'Find Rooms',exact:true}).click();await expect(page).toHaveURL(/view=following.*q=Breakroom/);await expect(following.getByRole('link')).toHaveCount(1);await page.reload();await expect(following.getByRole('link')).toHaveCount(1);await page.goBack();await expect(page.getByLabel('Search Following Rooms',{exact:true})).toHaveValue('');await expect(following.getByRole('link')).toHaveCount(3);await page.goForward();await expect(page.getByLabel('Search Following Rooms',{exact:true})).toHaveValue('Breakroom');
 await page.goto('/settings/interests');await expect(arts).toBeChecked();const original=await page.request.get('/api/me/fields'),precondition=original.headers()['x-unlinked-fields-context'];expect(precondition).toBeTruthy();
 const concurrent=await page.request.put('/api/me/fields',{headers:{origin:new URL(page.url()).origin,'X-Unlinked-Fields-Context':precondition},data:{fieldIds:['00000000-0000-4000-8100-000000000001'],version:(await original.json()).version}});expect(concurrent.status()).toBe(200);
 await photography.uncheck();await page.getByRole('button',{name:'Save interests',exact:true}).click();await expect(page.getByRole('main').getByRole('alert')).toContainText('changed in another view');await expect(page.getByRole('main').getByRole('alert')).toBeFocused();await expect(arts).toBeChecked();await page.getByRole('button',{name:'Reload saved interests',exact:true}).click();await expect(technology).toBeChecked();await expect(arts).not.toBeChecked();await expect(page.getByRole('status').filter({hasText:'Saved interests loaded.'})).toBeFocused();
 const staleContext=(await page.request.get('/api/me/fields')).headers()['x-unlinked-fields-context'];await context.clearCookies();await signIn(page,a.email,a.password);await expect(page).toHaveURL(/\/me$/);const switched=await page.request.put('/api/me/fields',{headers:{origin:new URL(page.url()).origin,'X-Unlinked-Fields-Context':staleContext},data:{fieldIds:[],version:2}});expect(switched.status()).toBe(409);
 const staleTab=await context.newPage();await staleTab.goto('/settings/interests');await expect(staleTab.getByRole('checkbox',{name:'Technology and computing',exact:true})).toBeChecked();await page.bringToFront();
 // A second synthetic account in the same browser never inherits the first selection.
 await context.clearCookies();await page.goto('/sign-up');const b=await member(page);await page.goto('/settings/interests');await expect(page.getByRole('checkbox')).toHaveCount(12);await expect(page.getByRole('checkbox',{checked:true})).toHaveCount(0);const bResponse=await page.request.get('/api/me/fields');expect((await bResponse.json()).fields).toEqual([]);await page.goBack();await page.goForward();await expect(page.getByRole('checkbox',{checked:true})).toHaveCount(0);
 await staleTab.bringToFront();await expect(staleTab.getByRole('checkbox',{checked:true})).toHaveCount(0);const reloadStale=staleTab.getByRole('button',{name:'Reload interests',exact:true});if(await reloadStale.isVisible())await reloadStale.click();await expect(staleTab.getByRole('checkbox')).toHaveCount(12);await expect(staleTab.getByRole('checkbox',{checked:true})).toHaveCount(0);await staleTab.close();await page.bringToFront();
 const profile=await page.request.get(`/api/profiles/${a.username}`);expect(JSON.stringify(await profile.json())).not.toMatch(/field_follows|arts-performance|fieldIds|interests/);expect((await page.request.get('/api/me')).status()).toBe(200);expect(b.username).not.toBe(a.username);
 await writeFile(`.tmp/phase-2g2/layout-${test.info().project.name}.json`,JSON.stringify(geometry,null,2));
});

test('community activation: independent review, explicit coverage, safe publication and responsive operator controls',async({page,browser,baseURL})=>{
 test.setTimeout(180000);const peer=await browser.newContext({baseURL,...(test.info().project.name==='mobile-webkit'?devices['iPhone 13']:{})}),other=await peer.newPage();
 const geometry:unknown[]=[];await mkdir('.tmp/phase-2g3',{recursive:true});
 async function capture(screen:string){for(const theme of ['light','dark']){await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);for(const width of [1440,1024,768,390,320]){await page.setViewportSize({width,height:900});await page.evaluate(()=>document.fonts.ready);const bounds=await page.evaluate(()=>({viewport:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));geometry.push({screen,theme,width,...bounds});expect(bounds.scroll).toBeLessThanOrEqual(bounds.viewport);if(width===1440||width===390){await scanInsider(page,`community-activation-${screen}-${theme}-${width}`);await page.screenshot({path:`.tmp/phase-2g3/${screen}-${theme}-${width}-${test.info().project.name}.png`,fullPage:true,animations:'disabled'});}}await page.setViewportSize({width:1440,height:900});const style=await page.addStyleTag({content:'body{zoom:2}'});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await style.evaluate(node=>node.parentNode?.removeChild(node));await page.setViewportSize({width:720,height:450});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);}}
 try{
  const a=await member(page),b=await member(other);await page.goto('/community-management');await expect(page.getByRole('main').getByRole('alert')).toContainText('Individual community operator');expect((await page.request.get('/api/community-management')).status()).toBe(403);
  for(const user of [a,b])await ownerQuery("SELECT identity.set_community_operator($1,true,'SYNTHETIC-E2E-ACTIVATION')",[user.profileId]);await ownerQuery("SELECT identity.set_moderator($1,true,'SYNTHETIC-E2E-COVERAGE')",[a.profileId]);
  await page.reload();await expect(page.getByRole('link',{name:'New proposal',exact:true})).toBeVisible();await capture('queue');await page.setViewportSize({width:390,height:844});
  await page.getByRole('link',{name:'New proposal',exact:true}).click();const form=page.getByRole('form',{name:'New Room proposal',exact:true}),suffix=randomBytes(3).toString('hex'),slug=`synthetic-e2e-${process.env.UNLINKED_E2E_RUN_ID!.slice(0,8)}-${suffix}`,name=`Synthetic community workshop ${suffix}`;
  await form.getByLabel('Room name',{exact:true}).fill(name);await form.getByLabel('Stable slug',{exact:true}).fill(slug);await form.getByLabel('Purpose and scope',{exact:true}).fill('Synthetic arts, trades and community learning. No real community activation.');await form.getByLabel('Community rules',{exact:true}).fill('Discuss respectfully. Do not publish identifying details or private information.');await form.getByLabel('Expected moderation coverage',{exact:true}).fill('Synthetic consented coverage for this isolated test only.');await form.getByLabel('Arts and performance',{exact:true}).check();await form.getByLabel('Confirm password',{exact:true}).fill(a.password);await form.getByRole('button',{name:'Save draft',exact:true}).click();await expect(page).toHaveURL(/proposal=/);const url=new URL(page.url()),id=url.searchParams.get('proposal')!;
  await expect(page.getByRole('form',{name:'Edit Room proposal',exact:true})).toBeVisible();await capture('draft');await page.setViewportSize({width:390,height:844});
  async function decide(target:Page,password:string,action:string,word?:string){await target.bringToFront();const decision=target.getByRole('form',{name:'Room decision',exact:true});let step='select';try{
   await decision.getByLabel('Action',{exact:true}).selectOption({label:action});step='gates';if(action==='Approve review')for(const label of ['Scope reviewed','Rules reviewed','Duplicate and similarity review completed','Reporting workflow tested'])await decision.getByLabel(label,{exact:true}).check();step='confirmation';if(word)await decision.getByLabel('Type '+word,{exact:true}).fill(word);step='password';await decision.getByLabel('Confirm password',{exact:true}).fill(password);step='click';const response=target.waitForResponse(r=>new URL(r.url()).pathname==='/api/community-management'&&r.request().method()==='POST');await decision.getByRole('button',{name:action,exact:true}).click();step='response';return(await response).status();
  }catch(error){await writeFile(`.tmp/phase-2g3/decision-failure-${test.info().project.name}-${randomUUID()}.json`,JSON.stringify({action,step,forms:await target.getByRole('form',{name:'Room decision'}).count(),invalid:await decision.locator(':invalid').evaluateAll(nodes=>nodes.map(node=>({tag:node.tagName,name:node.getAttribute('name')}))).catch(()=>[]),status:await target.getByRole('main').getByRole('status').allTextContents(),alerts:await target.getByRole('main').getByRole('alert').allTextContents()},null,2));throw error;}}

  expect(await decide(page,a.password,'Submit for review')).toBe(200);await expect(page.getByRole('main').getByRole('status').filter({hasText:'Decision recorded.'})).toBeFocused();await other.goto(`/community-management?proposal=${id}`);expect(await decide(other,b.password,'Approve review','APPROVE')).toBe(200);await expect(other.getByRole('main').getByText('Current',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Reload saved state',exact:true}).click();await expect(page.getByRole('form',{name:'Room decision'}).getByLabel('Action')).toContainText('Accept moderation responsibility');expect(await decide(page,a.password,'Accept moderation responsibility')).toBe(200);
  await deferClickFrames(other,'Activate Room');expect(await decide(other,b.password,'Activate Room','ACTIVATE')).toBe(409);try{await expect(other.getByRole('main').getByRole('alert').filter({hasText:'Reload before trying again.'})).toBeFocused();}catch(error){await writeFile(`.tmp/phase-2g3/conflict-focus-${test.info().project.name}.json`,JSON.stringify(await other.evaluate(()=>{const feedback=document.querySelector('[class*=feedback]');return {activeTag:document.activeElement?.tagName,activeRole:document.activeElement?.getAttribute('role'),feedbackActive:document.activeElement===feedback,feedbackRole:feedback?.getAttribute('role'),feedbackVisible:!!feedback?.getClientRects().length,documentFocused:document.hasFocus(),conflictMessage:feedback?.textContent?.includes('Reload before trying again.'),contextMessage:feedback?.textContent?.includes('sign-in changed'),gateMessage:feedback?.textContent?.includes('gates'),loading:document.querySelector('main')?.textContent?.includes('Loading Room proposals')};}),null,2));throw error;}await releaseClickFrames(other);await other.getByRole('button',{name:'Reload saved state',exact:true}).click();await expect(other.getByText('Accepted by a currently authorized moderator',{exact:true})).toBeVisible();expect(await decide(other,b.password,'Activate Room','ACTIVATE')).toBe(200);
  await page.getByRole('button',{name:'Reload saved state',exact:true}).click();await expect(page.getByRole('link',{name:'Open Room',exact:true})).toBeVisible();await capture('active');
  await page.getByRole('link',{name:'Open Room',exact:true}).click();await expect(page.getByRole('heading',{level:1,name,exact:true})).toBeVisible();await page.getByText('Room rules',{exact:true}).click();await expect(page.getByText('Discuss respectfully. Do not publish identifying details or private information.',{exact:true})).toBeVisible();await page.goBack();await expect(page).toHaveURL(new RegExp('proposal='+id));await expect(page.getByRole('form',{name:'Room decision'})).toBeVisible();expect(await decide(page,a.password,'Pause Room')).toBe(200);expect((await page.request.get('/api/rooms/'+slug+'/posts')).status()).toBe(404);await expect(page.getByRole('form',{name:'Room decision'}).getByLabel('Action')).toContainText('Submit for review');expect(await decide(page,a.password,'Submit for review')).toBe(200);await expect(page.getByRole('form',{name:'Room decision'}).getByRole('option',{name:'Return to draft',exact:true})).toHaveCount(0);
  const privateBody=await(await page.request.get('/api/community-management?id='+id)).text();for(const value of [a.email,b.email,a.profileId,b.profileId])expect(privateBody).not.toContain(value);
  await writeFile(`.tmp/phase-2g3/layout-${test.info().project.name}.json`,JSON.stringify(geometry,null,2));
 }finally{await peer.close();}
});

test('product walkthrough: optional interests, cross-field discovery and first-post recovery are understandable',async({page})=>{
 const stage=process.env.UNLINKED_USABILITY_CAPTURE==='before'?'before':'after';
 await mkdir('.tmp/phase-2h',{recursive:true});const geometry:unknown[]=[];
 async function capture(screen:string){
  for(const theme of ['light','dark']){
   await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);
   if(stage==='after'&&screen==='homepage'){
    const frames=await page.evaluate(async()=>{
     const elements=[...document.querySelectorAll('.room-card small,.light-button,.cream-button')];if(elements.length!==7)throw new Error('Homepage contrast targets missing');
     const samples=[];for(let frame=0;frame<12;frame++){await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));for(const text of elements){const surface=text.closest('.room-card')??text;samples.push({target:text.matches('small')?'Room description':'Primary link',color:getComputedStyle(text).color,background:getComputedStyle(surface).backgroundColor,animations:surface.getAnimations().map(animation=>({playState:animation.playState,currentTime:animation.currentTime,duration:animation.effect?.getTiming().duration}))});}}return samples;
    });
    await writeFile(`.tmp/phase-2h/theme-frames-${theme}-${test.info().project.name}.json`,JSON.stringify(frames,null,2),{mode:0o600});
    for(const frame of frames)expect(sensitiveContrast(frame.color,frame.background)).toBeGreaterThanOrEqual(4.5);
   }
   for(const width of [1440,1024,768,390,320]){
    await page.setViewportSize({width,height:900});await page.evaluate(()=>document.fonts.ready);
    const bounds=await page.evaluate(()=>({viewport:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
    geometry.push({screen,theme,width,...bounds});expect(bounds.scroll).toBeLessThanOrEqual(bounds.viewport);
    if(width===1440||width===390){
     if(stage==='after')await scanInsider(page,`usability-${stage}-${screen}-${theme}-${width}`,true);
     await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:`.tmp/phase-2h/${stage}-${screen}-${theme}-${width}-${test.info().project.name}.png`,fullPage:true,animations:'disabled',caret:'initial'});
    }
   }
   if(screen!=='homepage'){
    await page.setViewportSize({width:1440,height:900});const zoom=await page.addStyleTag({content:'body {zoom:2}'});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await zoom.evaluate(node=>node.parentNode?.removeChild(node));
    await page.setViewportSize({width:720,height:450});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
   }
  }
 }
 await page.goto('/');await expect(page.getByRole('link',{name:'Browse public discussions',exact:true})).toBeVisible();await capture('homepage');
 await page.getByRole('link',{name:'Browse public discussions',exact:true}).click();await expect(page.getByRole('heading',{name:'Feed',exact:true})).toBeVisible();await expect(page.getByText('Sign in to share a post.',{exact:true})).toBeVisible();
 await page.goto('/rooms');await expect(page.getByRole('list',{name:'Open Rooms',exact:true}).getByRole('link')).toHaveCount(4);
 const scenarios=['healthcare-medicine','engineering-manufacturing','photography-creative-media','arts-performance','architecture-construction','business-finance'];
 for(const field of scenarios){
  await page.getByRole('combobox',{name:'Field',exact:true}).selectOption(field);await page.getByRole('button',{name:'Find Rooms',exact:true}).click();
  await expect(page).toHaveURL(new RegExp(`field=${field}`));const rooms=page.getByRole('list',{name:'Open Rooms',exact:true});
  await expect(rooms.getByRole('link')).toHaveCount(3);await expect(rooms.getByText('Shared across fields',{exact:true})).toHaveCount(3);await expect(rooms.getByRole('link',{name:'The Dev Room',exact:true})).toHaveCount(0);
 }
 if(stage==='after')await expect(page.getByText('No field-specific Rooms are open in this field yet. You can browse the shared Rooms below.',{exact:true})).toBeVisible();
 await capture('shared-rooms');
 if(stage==='after'){
  await page.goto('/rooms?field=technology-computing');await expect(page.getByRole('list',{name:'Open Rooms',exact:true}).getByRole('link')).toHaveCount(4);await expect(page.getByText(/No field-specific Rooms are open/)).toHaveCount(0);
  await page.goto('/rooms?field=healthcare-medicine&q=Breakroom');await expect(page.getByRole('list',{name:'Open Rooms',exact:true}).getByRole('link')).toHaveCount(1);await expect(page.getByText(/No field-specific Rooms are open/)).toHaveCount(0);
 }
 await page.goto('/explore?q=photography&type=posts');await expect(page.getByRole('main').getByText('No public posts matched “photography”. Try fewer or different terms.',{exact:true})).toBeVisible();
 if(stage==='after'){
  await page.getByRole('link',{name:'Search fields for “photography”',exact:true}).click();await expect(page).toHaveURL(/type=fields/);await expect(page.getByRole('list',{name:'Search results',exact:true}).getByRole('link',{name:'Photography and creative media',exact:true})).toBeVisible();
  await page.goBack();await expect(page.getByRole('combobox',{name:'Result type',exact:true})).toHaveValue('posts');
 }
 await capture('empty-search');
 const user=await member(page);await capture('new-account');
 if(stage==='after'){
  expect(await page.getByRole('main').ariaSnapshot()).toContain('region "Find conversations":');
  await page.getByRole('region',{name:'Find conversations',exact:true}).getByRole('link',{name:'Browse Rooms',exact:true}).click();await expect(page).toHaveURL(/\/rooms$/);
  await page.goBack();await expect(page.getByRole('heading',{name:`@${user.username}`,exact:true})).toBeVisible();
  await page.getByRole('link',{name:'Choose private interests',exact:true}).press('Enter');
 }else await page.goto('/settings/interests');
 await expect(page.getByRole('checkbox')).toHaveCount(12);await expect(page.getByRole('checkbox',{checked:true})).toHaveCount(0);await capture('interests');
 await page.getByRole('checkbox',{name:'Arts and performance',exact:true}).focus();await page.keyboard.press('Space');
 await page.getByRole('checkbox',{name:'Photography and creative media',exact:true}).check();await page.getByRole('button',{name:'Save interests',exact:true}).press('Enter');
 await expect(page.getByRole('status').filter({hasText:'Interests saved.'})).toBeFocused();await page.getByRole('link',{name:'Browse Following Rooms',exact:true}).click();await expect(page.getByRole('list',{name:'Following Rooms',exact:true}).getByRole('link')).toHaveCount(3);await capture('following');
 await page.getByRole('navigation',{name:'Room discovery',exact:true}).getByRole('link',{name:'All',exact:true}).click();await expect(page.getByRole('list',{name:'Open Rooms',exact:true}).getByRole('link')).toHaveCount(4);
 const existingFeed=await page.request.get('/api/rooms/breakroom/posts?limit=1');expect(existingFeed.status()).toBe(200);const hasPosts=(await existingFeed.json()).posts.length>0;
 await page.goto('/rooms/breakroom');
 if(hasPosts){await expect(page.getByRole('list',{name:'Community posts',exact:true})).toBeVisible();await expect(page.getByText('No posts yet.',{exact:true})).toHaveCount(0);}else await expect(page.getByText('No posts yet.',{exact:true})).toBeVisible();
 await writeFile(`.tmp/phase-2h/feed-state-${test.info().project.name}.json`,JSON.stringify({hasPosts,emptyStateAsserted:!hasPosts,populatedStateAsserted:hasPosts}),{mode:0o600});await capture('first-post');
 await openPostComposer(page);await page.getByLabel('Title',{exact:true}).fill('Synthetic photography and theatre rehearsal');await page.getByLabel('Post text',{exact:true}).fill('Fictional shared-space discussion for an isolated usability rehearsal.');await page.getByRole('button',{name:'Publish post',exact:true}).press('Enter');
 await expect(page.getByRole('status').filter({hasText:'Post published.'})).toBeFocused();await page.getByRole('heading',{name:'Synthetic photography and theatre rehearsal',exact:true}).getByRole('link').click();await expect(page.getByRole('heading',{level:1,name:'Synthetic photography and theatre rehearsal',exact:true})).toBeVisible();
 const publicProfile=await page.request.get(`/api/profiles/${user.username}`);expect(JSON.stringify(await publicProfile.json())).not.toMatch(/fieldIds|field_follows|interests|insider_participants/);
 await writeFile(`.tmp/phase-2h/${stage}-layout-${test.info().project.name}.json`,JSON.stringify(geometry,null,2),{mode:0o600});
});

test('interface quality: palette, landmarks, account feedback and cross-field routes',async({page})=>{
 const stage=process.env.UNLINKED_QUALITY_CAPTURE==='before'?'before':'after';
 await mkdir('.tmp/phase-2j',{recursive:true});const layout:unknown[]=[],errors:string[]=[];
 page.on('pageerror',()=>errors.push('page-error'));
 async function capture(screen:string){
  for(const theme of ['light','dark']){
   await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);
   for(const width of [1440,1024,768,390,320]){
    await page.setViewportSize({width,height:900});await page.evaluate(()=>document.fonts.ready);
    const dimensions=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));layout.push({screen,theme,...dimensions});expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width);
    if(width===1440||width===390){await scanInsider(page,`phase2j-${stage}-${screen}-${theme}-${width}`,true);await page.screenshot({path:`.tmp/phase-2j/${stage}-${screen}-${theme}-${width}-${test.info().project.name}.png`,fullPage:true,animations:'disabled'});}
   }
  }
  await page.setViewportSize({width:1440,height:900});const zoom=await page.addStyleTag({content:'body{zoom:2}'});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await zoom.evaluate(node=>node.parentNode?.removeChild(node));
 }
 await page.goto('/');await capture('home');
 const landmark=await page.getByRole('main').count();await writeFile(`.tmp/phase-2j/${stage}-landmark-${test.info().project.name}.json`,JSON.stringify({mainLandmarks:landmark}));if(stage==='after')await expect(page.getByRole('main')).toHaveCount(1);
 for(const [path,screen]of [['/sign-in','sign-in'],['/sign-up','sign-up'],['/forgot-password','recovery'],['/rooms','rooms'],['/explore','explore'],['/companies','companies'],['/interviews','interviews']]){await page.goto(path);await expect(page.getByRole('heading',{level:1})).toBeVisible();await capture(screen);}
 await page.goto('/sign-in');
 let respond:()=>Promise<void>=async()=>{};let received!:()=>void;const ready=new Promise<void>(resolve=>received=resolve),gate=new Promise<void>(resolve=>{respond=async()=>resolve();});
 await page.route('**/api/auth/sign-in/email',async route=>{received();await gate;await route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({message:'Check your email and password.'})});});
 await page.getByLabel('Email',{exact:true}).fill('synthetic-feedback@example.test');await page.getByLabel('Password',{exact:true}).fill('Synthetic-only-feedback');await page.getByRole('button',{name:'Sign in',exact:true}).click();await ready;
 await expect(page.getByRole('button',{name:stage==='before'?'One moment…':'Signing in…',exact:true})).toBeDisabled();
 await expect(page.locator('form').filter({has:page.getByLabel('Email',{exact:true})})).toHaveAttribute('aria-busy','true');
 await respond();
 await expect(page.getByText('Check your email and password.',{exact:true})).toBeVisible();
 await writeFile(`.tmp/phase-2j/${stage}-feedback-${test.info().project.name}.json`,JSON.stringify(await page.evaluate(()=>({alerts:document.querySelectorAll('[role=alert]').length,activeRole:document.activeElement?.getAttribute('role'),activeIsNotice:document.activeElement?.textContent==='Check your email and password.'}))));
 await expect(page.locator('form').filter({has:page.getByLabel('Email',{exact:true})}).getByRole('alert')).toBeFocused();await page.unroute('**/api/auth/sign-in/email');
 await member(page);
 for(const [path,screen]of [['/me','your-space'],['/settings/profile','profile-settings'],['/settings/account','account'],['/settings/interests','interests'],['/insider','insider']]){await page.goto(path);await expect(page.getByRole('heading',{level:1})).toBeVisible();await capture(screen);}
 await page.goto('/feed');await capture('feed');
 await page.emulateMedia({reducedMotion:'reduce'});await page.goto('/');await expect(page.locator('header .brand .mark')).toHaveCSS('animation-name','none');
 expect(errors).toEqual([]);await writeFile(`.tmp/phase-2j/${stage}-layout-${test.info().project.name}.json`,JSON.stringify(layout,null,2));
});

test('homepage reduced-motion scroll respects the user preference',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});await page.goto('/');
 await expect(page.locator('html')).toHaveCSS('scroll-behavior','auto');
 await expect(page.locator('header .brand .mark')).toHaveCSS('animation-name','none');
 await page.getByRole('link',{name:'Request an invite',exact:true}).click();
 await expect(page).toHaveURL(/#request-invite$/);
 await expect(page.getByRole('region',{name:'Request an invite',exact:true})).toBeInViewport();
});

test('Field Notes: create, discover, edit, discuss and remove with responsive accessible sections',async({page})=>{
 const account=await member(page);await closeApplicationMenu(page);
 const lifecycle:{event:string;route:string}[]=[];await page.exposeFunction('fieldNoteLifecycle',(value:{event:string;route:string})=>{lifecycle.push(value);});await page.addInitScript(()=>{const emit=(event:string)=>{const route=location.pathname;void (window as typeof window&{fieldNoteLifecycle:(value:{event:string;route:string})=>Promise<void>}).fieldNoteLifecycle({event,route:route.startsWith('/posts/')?'/posts/*':['/explore','/feed','/saved'].includes(route)?route:'other'}).catch(()=>{});};addEventListener('beforeunload',()=>emit('beforeunload'));addEventListener('pagehide',()=>emit('pagehide'));addEventListener('unhandledrejection',()=>emit('unhandledrejection'));});
 const requestIds=new Map<object,number>(),accountRequests=new Set<object>();let requestSequence=0;page.on('request',request=>{requestIds.set(request,++requestSequence);if(new URL(request.url()).pathname==='/api/me')accountRequests.add(request);});page.on('requestfinished',request=>accountRequests.delete(request));page.on('requestfailed',request=>accountRequests.delete(request));
 // A visible SSR result is not completed hydration. Verify account refresh before replacing its document.
 async function visitAuthenticated(path:string){const checked=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/me');await page.goto(path);const response=await checked;expect(response.status()).toBe(200);expect((await response.json()).username).toBe(account.username);await expect.poll(()=>accountRequests.size).toBe(0);}
 const networkFailures:{request:number;method:string;type:string;sameOrigin:boolean;path:string;rsc:boolean;aborted:boolean}[]=[];page.on('requestfailed',request=>{const url=new URL(request.url()),path=url.pathname;networkFailures.push({request:requestIds.get(request)??0,method:request.method(),type:request.resourceType(),sameOrigin:url.origin===new URL(page.url()).origin,path:path.startsWith('/_next/')?'/_next/*':path==='/api/me'?'/api/me':path.startsWith('/api/videos')?'/api/videos/*':path.startsWith('/api/posts')?'/api/posts/*':path.startsWith('/api/auth')?'/api/auth/*':path.startsWith('/api/')?'/api/other':path.startsWith('/posts/')?'/posts/*':path.startsWith('/u/')?'/u/*':['/explore','/feed','/saved'].includes(path)?path:'other',rsc:request.headers()['rsc']==='1',aborted:/abort|cancel/i.test(request.failure()?.errorText??'')});});
 const errors:{name:string;category:string;route:string;mechanism:string;targets:string[];words:string[];stackGroup:string;fixedMessage:string;frames:{fn:string;script:string}[]}[]=[];page.on('pageerror',error=>{const text=error.message,route=new URL(page.url()).pathname;errors.push({fixedMessage:/^(?:Unhandled Promise Rejection: )?(?:Cancel(?:led|ed)|Fetch API cannot load https?:\/\/[^\s]+) due to access control checks\.?$/.test((error.stack??text).split('\n')[0])?'Native fetch access-control diagnostic':'other',frames:(error.stack??'').split('\n').slice(1,7).map(line=>{const fn=line.match(/at ([A-Za-z_$][A-Za-z0-9_$.]*)/)?.[1]??'unknown',url=line.match(/https?:\/\/[^\s)]+/)?.[0];let script='unknown';if(url){try{const path=new URL(url).pathname;if(path.startsWith('/_next/static/chunks/'))script=path.split('/').at(-1)?.replace(/[^A-Za-z0-9_.-]/g,'').slice(0,160)??'next';}catch{}}return {fn:fn.slice(0,100),script};}),words:(text.match(/[A-Za-z]+/g)??[]).filter(word=>['unhandled','promise','rejection','load','failed','not','allowed','to','request','resource','due','access','control','checks','the','operation','is','insecure','error','typeerror','securityerror','aborterror','abort','signal','aborted','fetch','xmlhttprequest','denied','origin','cross','cannot','worker','client','network'].includes(word.toLowerCase())),stackGroup:/axe/i.test(error.stack??'')?'axe':/_next/.test(error.stack??'')?'next':/playwright/i.test(error.stack??'')?'playwright':'unknown',name:['Error','TypeError','AbortError','SecurityError','SyntaxError'].includes(error.name)?error.name:'other',category:/access.control|cross.origin/i.test(text)?'access-control':/abort|cancel|interrupted/i.test(text)?'navigation-abort':/load failed|fetch|network/i.test(text)?'network-load':/hydrat/i.test(text)?'hydration':/minified react/i.test(text)?'react':'unclassified',mechanism:/XMLHttpRequest/i.test(text)?'xhr':/fetch/i.test(text)?'fetch':'other',targets:(text.match(/https?:\/\/[^\s\"'<>]+/g)??[]).map(value=>{try{const u=new URL(value);return (u.origin===new URL(page.url()).origin?'same-origin:':'other-origin:')+(u.pathname.startsWith('/_next/')?'/_next/*':u.pathname.startsWith('/api/')?'/api/*':u.pathname.startsWith('/posts/')?'/posts/*':u.pathname.startsWith('/explore')?'/explore':'other');}catch{return 'unparsed';}}),route:route.startsWith('/posts/')?'/posts/*':route.startsWith('/u/')?'/u/*':route.startsWith('/api/')?'/api/*':['/saved','/feed','/explore'].includes(route)?route:'other'});});
 const diagnostic={phase:'composer',errors,networkFailures,lifecycle,responses:[] as {request:number;path:string;status:number}[]};Object.assign(test.info(),{fieldNoteDiagnostic:diagnostic});page.on('response',response=>{const path=new URL(response.url()).pathname;if(['/api/posts','/api/me'].includes(path))diagnostic.responses.push({request:requestIds.get(response.request())??0,path,status:response.status()});});
 await page.goto('/posts/new?kind=field-note');await expect(page.getByLabel('Title',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Publish Field Note',exact:true}).click();
 try{await expect(page.getByRole('main').getByRole('alert')).toBeFocused();}catch(error){
  const diagnostic=await page.evaluate(()=>({alerts:[...document.querySelectorAll('[role=alert]')].map(n=>({tag:n.tagName,empty:!n.textContent,focusable:n.getAttribute('tabindex'),visible:!!n.getClientRects().length})),active:document.activeElement?.tagName,pending:!!document.querySelector('form[aria-busy=true]')}));
  await mkdir('.tmp/phase-2k',{recursive:true});await writeFile(`.tmp/phase-2k/validation-${test.info().project.name}-${randomUUID()}.json`,JSON.stringify({...diagnostic,strictMode:/strict mode violation/.test((error as Error).message),timeout:/Timed out/.test((error as Error).message),headline:(error as Error).message.split('\n').slice(0,2)},null,2));throw error;
 }
 await expect(page.getByRole('main').getByRole('alert')).toContainText('title');
 const title='Synthetic Field Note '+randomBytes(4).toString('hex');await page.getByLabel('Title',{exact:true}).fill(title);await page.getByLabel('What the work is like',{exact:true}).fill('Synthetic reflection about preparing a theatre rehearsal. <script>window.fieldNoteUnsafe=true</script>');
 await page.getByText('Optional context and reflections',{exact:true}).click();await page.getByLabel('Work context',{exact:true}).fill('Theatre');await page.getByLabel('Career stage',{exact:true}).selectOption('learning');await page.getByLabel('What surprised you',{exact:true}).fill('Synthetic scenecraftreflection about preparation.');
 await page.getByRole('checkbox',{name:'I reviewed this for personal and confidential information and understand it will be public.'}).check();
 const root=resolve('.tmp/phase-2k',test.info().project.name);await mkdir(root,{recursive:true});const measurements:unknown[]=[];
 async function capture(state:string){
  for(const theme of ['light','dark'] as const){
   await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);
   for(const width of [1440,1024,768,390,320]){
    await page.setViewportSize({width,height:900});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await scanInsider(page,`field-note-${state}-${theme}-${width}`,true);
    await page.screenshot({path:resolve(root,`${state}-${theme}-${width}.png`),fullPage:true});
    measurements.push({state,theme,width,overflow:false});await writeFile(resolve(root,'layout.json'),JSON.stringify(measurements,null,2));
   }
   await page.setViewportSize({width:1440,height:900});const zoom=await page.addStyleTag({content:'body{zoom:2}'});
   await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   await zoom.evaluate(node=>node.parentNode?.removeChild(node));
  }
 }
 diagnostic.phase='composer-capture';await capture('composer');
 diagnostic.phase='publish';await page.getByRole('button',{name:'Publish Field Note',exact:true}).click();
 diagnostic.phase='publish-feedback';await expect(page.getByRole('main').getByRole('status')).toContainText('Field Note published.');await expect(page.getByRole('main').getByRole('status')).toBeFocused();
 diagnostic.phase='open-detail';await page.getByRole('link',{name:'Open your Field Note',exact:true}).click();await expect(page.getByRole('heading',{level:1,name:title})).toBeVisible();const path=new URL(page.url()).pathname;
 diagnostic.phase='detail';
 await expect(page.getByRole('heading',{name:'What surprised me',exact:true})).toBeVisible();expect(await page.evaluate(()=>Object.hasOwn(window,'fieldNoteUnsafe'))).toBe(false);await capture('detail');
 await page.getByRole('link',{name:'Edit your Field Note',exact:true}).click();await expect(page.getByLabel('Title',{exact:true})).toHaveValue(title);await page.getByLabel('Title',{exact:true}).fill(title+' edited');await capture('edit');await page.getByRole('checkbox',{name:'I reviewed this for personal and confidential information and understand it will be public.'}).check();await page.getByRole('button',{name:'Save changes',exact:true}).click();await expect(page.getByRole('main').getByRole('status')).toContainText('Changes saved.');await page.getByRole('link',{name:'Open your Field Note'}).click();
 await page.getByLabel('Reply to this post',{exact:true}).fill('Synthetic reply to a Field Note.');await page.getByRole('button',{name:'Publish reply',exact:true}).click();await expect(page.getByText('Synthetic reply to a Field Note.',{exact:true})).toBeVisible();
 const article=page.locator('article').first();await article.getByRole('button',{name:'Like post',exact:true}).click();await article.getByRole('button',{name:'Save post',exact:true}).click();await expect(article.getByRole('button',{name:'Unsave post',exact:true})).toHaveAttribute('aria-pressed','true');
 await article.getByRole('button',{name:'Report',exact:true}).click();await expect(page.getByRole('dialog',{name:'Report this post',exact:true})).toBeVisible();await page.keyboard.press('Escape');await expect(article.getByRole('button',{name:'Report',exact:true})).toBeFocused();
 diagnostic.phase='navigate-explore';const saveTransitionPending=await article.getByRole('button',{name:'Unsave post',exact:true}).isDisabled();await writeFile(`.tmp/phase-2n/field-note-navigation-${test.info().project.name}-${randomUUID()}.json`,JSON.stringify({saveTransitionPending,networkFailures},null,2));
 await expect(article.getByRole('button',{name:'Unsave post',exact:true})).toBeEnabled();await visitAuthenticated('/explore?q=scenecraftreflection&format=field-note');await expect(page.getByRole('link',{name:title+' edited',exact:true})).toBeVisible();
 await visitAuthenticated('/feed?format=field-note');await expect(page.getByRole('link',{name:title+' edited',exact:true})).toBeVisible();await visitAuthenticated('/saved');await expect(page.getByRole('link',{name:title+' edited',exact:true})).toBeVisible();await visitAuthenticated(`/u/${account.username}`);await expect(page.getByRole('link',{name:title+' edited',exact:true})).toBeVisible();
 await page.goto(path);await page.locator('article').first().getByRole('button',{name:'Delete your post',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Delete your post?',exact:true});await expect(dialog).toBeVisible();await dialog.getByRole('button',{name:'Delete post text',exact:true}).click();await expect(dialog.getByRole('status')).toContainText('Removed from public feeds');await dialog.getByRole('button',{name:'Done',exact:true}).click();await expect(page.getByRole('heading',{name:title+' edited',exact:true})).toHaveCount(0);
 const session=await page.request.get('/api/me');expect(session.status()).toBe(200);expect((await session.json()).username).toBe(account.username);
 diagnostic.phase='completed';await writeFile(resolve(root,'layout.json'),JSON.stringify(measurements,null,2));{await mkdir('.tmp/phase-2n',{recursive:true});await writeFile(`.tmp/phase-2n/field-note-pageerrors-${test.info().project.name}-${randomUUID()}.json`,JSON.stringify({errors,networkFailures},null,2));}expect(errors).toEqual([]);
});

test('Field Notes: keyboard cancellation and switched-session form isolation',async({page})=>{
 await member(page);await closeApplicationMenu(page);await page.goto('/posts/new?kind=field-note');
 const title=page.getByLabel('Title',{exact:true}),body=page.getByLabel('What the work is like',{exact:true});
 await expect(title).toBeVisible();await title.fill('Synthetic unsaved account-scoped form');await title.focus();await page.keyboard.press('Tab');await expect(body).toBeFocused();await body.fill('Synthetic unsent content must not appear after a session change.');
 page.once('dialog',dialog=>dialog.dismiss());await page.getByRole('link',{name:'Cancel',exact:true}).focus();await page.keyboard.press('Enter');await expect(page).toHaveURL(/\/posts\/new\?kind=field-note$/);await expect(body).toHaveValue('Synthetic unsent content must not appear after a session change.');
 await page.context().clearCookies();await page.evaluate(()=>window.dispatchEvent(new Event('unlinked:session-changed')));
 try{await expect(page.getByRole('main').getByRole('status')).toContainText('Your account changed or signed out.');}catch(error){await mkdir('.tmp/phase-2k',{recursive:true});await writeFile(`.tmp/phase-2k/session-${test.info().project.name}-${randomUUID()}.json`,JSON.stringify(await page.evaluate(()=>({visible:document.visibilityState,changed:document.querySelector('main')?.textContent?.includes('account changed'),paused:document.querySelector('main')?.textContent?.includes('Your form is paused'),checking:document.querySelector('main')?.textContent?.includes('Checking your account'),guest:document.querySelector('main')?.textContent?.includes('Sign in to publish'),formVisible:!!document.querySelector('main textarea'),statusCount:document.querySelectorAll('main [role=status]').length})),null,2));throw error;}await expect(page.getByLabel('Title',{exact:true})).toHaveCount(0);
 await expect(page.locator('main textarea')).toHaveCount(0);
 expect(await page.evaluate(()=>Object.values(sessionStorage).some(value=>value.includes('Synthetic unsent content')))).toBe(false);
});

test('Crossroads: balanced choices, editing, discovery, replies and responsive privacy-safe content',async({page})=>{
 const account=await member(page);await closeApplicationMenu(page);await page.goto('/posts/new?kind=crossroads');
 const title='Synthetic Crossroads '+randomBytes(4).toString('hex');await page.getByLabel('Decision title',{exact:true}).fill(title);await page.getByLabel('Context and priorities',{exact:true}).fill('Synthetic choices between further study and practical experience. No real personal decision.');
 await page.getByLabel('Choice 1 name',{exact:true}).fill('Further study');await page.getByLabel('Choice 1 trade-offs',{exact:true}).fill('Synthetic time for structured learning, with time constraints.');await page.getByLabel('Choice 2 name',{exact:true}).fill('Practical experience');await page.getByLabel('Choice 2 trade-offs',{exact:true}).fill('Synthetic experience with different responsibilities.');
 await page.getByRole('button',{name:'Add choice',exact:true}).click();await page.getByLabel('Choice 3 name',{exact:true}).fill('Synthetic third option');page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'Remove last choice',exact:true}).click();await expect(page.getByLabel('Choice 3 name',{exact:true})).toHaveCount(0);
 await page.getByText('Optional field tag and question',{exact:true}).click();await page.getByLabel('Constraints or question',{exact:true}).fill('Synthetic crossdiscovery: what experience helps compare the trade-offs?');await page.getByRole('checkbox',{name:'I reviewed this for personal and confidential information and understand it will be public.'}).check();
 const root=resolve('.tmp/phase-2l',test.info().project.name);await mkdir(root,{recursive:true});const geometry:unknown[]=[];
 async function capture(state:string){for(const theme of ['light','dark']){await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);for(const width of [1440,1024,768,390,320]){await page.setViewportSize({width,height:900});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await scanInsider(page,`crossroads-${state}-${theme}-${width}`,true);await page.screenshot({path:resolve(root,`${state}-${theme}-${width}.png`),fullPage:true});geometry.push({state,theme,width,overflow:false});await writeFile(resolve(root,'layout.json'),JSON.stringify(geometry,null,2));}await page.setViewportSize({width:1440,height:900});const zoom=await page.addStyleTag({content:'body{zoom:2}'});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await zoom.evaluate(node=>node.parentNode?.removeChild(node));}}
 await capture('composer');await page.getByRole('button',{name:'Publish Crossroads',exact:true}).click();await expect(page.getByRole('main').getByRole('status')).toHaveText('Crossroads published.');await expect(page.getByRole('main').getByRole('status')).toBeFocused();await page.getByRole('link',{name:'Open your Crossroads',exact:true}).click();await expect(page.getByRole('heading',{level:1,name:title})).toBeVisible();const path=new URL(page.url()).pathname;
 await expect(page.getByText('Crossroads · Personal decision',{exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'Further study',exact:true})).toBeVisible();await expect(page.getByText('Share relevant experience and uncertainty. Likes are not votes for a choice.',{exact:true})).toBeVisible();await capture('detail');
 await page.getByRole('link',{name:'Edit your Crossroads',exact:true}).click();await expect(page.getByLabel('Choice 1 name',{exact:true})).toHaveValue('Further study');await page.getByLabel('Choice 1 name',{exact:true}).fill('Structured study');await capture('edit');await page.getByRole('checkbox',{name:'I reviewed this for personal and confidential information and understand it will be public.'}).check();await page.getByRole('button',{name:'Save changes',exact:true}).click();await expect(page.getByRole('main').getByRole('status')).toHaveText('Changes saved.');await page.getByRole('link',{name:'Open your Crossroads',exact:true}).click();await expect(page.getByRole('heading',{name:'Structured study',exact:true})).toBeVisible();
 await page.getByLabel('Reply to this post',{exact:true}).fill('Synthetic firsthand perspective, with uncertainty.');await page.getByRole('button',{name:'Publish reply',exact:true}).click();await expect(page.getByText('Synthetic firsthand perspective, with uncertainty.',{exact:true})).toBeVisible();const article=page.locator('article').first();await article.getByRole('button',{name:'Like post',exact:true}).click();await article.getByRole('button',{name:'Save post',exact:true}).click();
 await article.getByRole('button',{name:'Report',exact:true}).click();const report=page.getByRole('dialog',{name:'Report this post',exact:true});await report.getByLabel('Reason',{exact:true}).selectOption('other');await report.getByRole('button',{name:'Submit report',exact:true}).click();await expect(report.getByRole('status')).toContainText('Your report was received.');await report.getByRole('button',{name:'Done',exact:true}).click();
 await page.goto(`${path}/edit`);await page.getByLabel('Choice 1 name',{exact:true}).fill('Structured study revised');await page.getByRole('checkbox',{name:'I reviewed this for personal and confidential information and understand it will be public.'}).check();await page.getByRole('button',{name:'Save changes',exact:true}).click();await expect(page.getByRole('main').getByRole('status')).toHaveText('Changes saved.');
 await ownerQuery("SELECT identity.set_moderator($1,true,'SYNTHETIC-CROSSROADS-E2E')",[account.profileId]);
 await page.goto(`/moderation/posts/${path.split('/').at(-1)}`);const evidence=page.getByRole('region',{name:'Protected structured versions',exact:true});await evidence.getByText('Review reported revision 1',{exact:true}).click();await expect(evidence.getByRole('heading',{name:'Structured study',exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'Structured study revised',exact:true})).toBeVisible();await expect(page.getByRole('main')).not.toContainText(account.email);
 for(const theme of ['light','dark']){await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);for(const width of [1440,390]){await page.setViewportSize({width,height:900});await scanInsider(page,`sensitive-crossroads-review-${theme}-${width}`,true);await page.screenshot({path:resolve(root,`moderation-${theme}-${width}.png`),fullPage:true});}}
 await page.getByRole('button',{name:'Hide post',exact:true}).click();await page.getByRole('dialog',{name:'Confirm hide',exact:true}).getByRole('button',{name:'Confirm decision',exact:true}).click();await expect(page.getByRole('button',{name:'Restore post',exact:true})).toBeVisible();expect((await page.request.get(`/api/posts/${path.split('/').at(-1)}`)).status()).toBe(404);
 await page.getByRole('button',{name:'Restore post',exact:true}).click();await page.getByRole('dialog',{name:'Confirm restore',exact:true}).getByRole('button',{name:'Confirm decision',exact:true}).click();await expect(page.getByRole('button',{name:'Hide post',exact:true})).toBeVisible();
 await page.goto('/explore?q=crossdiscovery&format=crossroads');await expect(page.getByRole('link',{name:title,exact:true})).toBeVisible();await page.goto('/feed?format=crossroads');await expect(page.getByRole('link',{name:title,exact:true})).toBeVisible();await page.goto('/saved');await expect(page.getByRole('link',{name:title,exact:true})).toBeVisible();
 await page.goto(path);await page.locator('article').first().getByRole('button',{name:'Delete your post',exact:true}).click();const remove=page.getByRole('dialog',{name:'Delete your post?',exact:true});await remove.getByRole('button',{name:'Delete post text',exact:true}).click();await expect(remove.getByRole('status')).toContainText('Removed from public feeds');await remove.getByRole('button',{name:'Done',exact:true}).click();await expect(page.getByRole('heading',{level:1,name:title})).toHaveCount(0);
});


test('Career Shelves: private organization, notes, removal and responsive keyboard controls',async({page,baseURL})=>{
 const account=await member(page);await closeApplicationMenu(page);const r=await page.request.post('/api/posts',{headers:{origin:baseURL!,'idempotency-key':randomUUID()},data:{roomSlug:'waiting-room',title:'Synthetic shelf browser source',body:'Synthetic source, not real activity.'}});expect(r.status()).toBe(201);const post=(await r.json()).post;expect((await page.request.put(`/api/posts/${post.id}/saved`,{headers:{origin:baseURL!},data:{}})).status()).toBe(200);
 await page.goto('/saved');await page.getByText('Create a shelf',{exact:true}).click();await page.getByLabel('Shelf name',{exact:true}).fill('Synthetic learning shelf');await page.getByRole('button',{name:'Create shelf',exact:true}).press('Enter');await expect(page.getByRole('navigation',{name:'Saved collections'}).getByRole('link',{name:'Synthetic learning shelf',exact:true})).toBeVisible();
 const entry=page.getByRole('list',{name:'Saved posts'}).getByRole('listitem').first();await entry.getByText('Organize saved item',{exact:true}).click();await entry.getByLabel('Shelf',{exact:true}).selectOption({label:'Synthetic learning shelf'});await entry.getByLabel('Private note',{exact:true}).fill('Synthetic private browser note');await entry.getByRole('button',{name:'Save organization',exact:true}).click();await expect(entry.getByRole('status').filter({hasText:'Saved.'})).toBeFocused();
 await page.getByRole('navigation',{name:'Saved collections'}).getByRole('link',{name:'Synthetic learning shelf',exact:true}).click();await expect(page).toHaveURL(/shelf=/);await expect(page.getByRole('link',{name:post.title,exact:true})).toBeVisible();await page.goBack();await expect(page).toHaveURL(/\/saved$/);await page.goForward();await expect(page).toHaveURL(/shelf=/);
 const root=resolve('.tmp/phase-2m',test.info().project.name);await mkdir(root,{recursive:true});const checks=[];
 for(const theme of ['light','dark']){await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);for(const width of [1440,1024,768,390,320]){await page.setViewportSize({width,height:900});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await scanInsider(page,`shelves-${theme}-${width}`,true);await page.screenshot({path:resolve(root,`saved-${theme}-${width}.png`),fullPage:true});checks.push({theme,width,overflow:false});}}
 await writeFile(resolve(root,'layout.json'),JSON.stringify(checks));await page.setViewportSize({width:1440,height:900});const zoom=await page.addStyleTag({content:'body{zoom:2}'});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await zoom.evaluate(node=>node.parentNode?.removeChild(node));
 await page.getByText('Manage Synthetic learning shelf',{exact:true}).click();const manage=page.locator('details').filter({has:page.getByText('Manage Synthetic learning shelf',{exact:true})}).first();await manage.getByLabel('Shelf name',{exact:true}).fill('Synthetic revised shelf');await manage.getByRole('button',{name:'Save shelf',exact:true}).click();await expect(page.getByRole('navigation',{name:'Saved collections'}).getByRole('link',{name:'Synthetic revised shelf',exact:true})).toBeVisible();page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'Delete shelf',exact:true}).click();await expect(page).toHaveURL(/\/saved$/);await expect(page.getByRole('link',{name:post.title,exact:true})).toBeVisible();
 const organization=page.locator('details').filter({has:page.getByText('Organize saved item',{exact:true})}).first();if(!await organization.evaluate(node=>node.hasAttribute('open')))await page.getByText('Organize saved item',{exact:true}).click();await expect(page.getByLabel('Private note',{exact:true})).toHaveValue('Synthetic private browser note');await page.getByLabel('Private note',{exact:true}).fill('');await page.getByRole('button',{name:'Save organization',exact:true}).click();await expect(page.getByRole('list',{name:'Saved posts'})).not.toContainText(account.email);
 const resave=async()=>{expect((await page.request.delete(`/api/posts/${post.id}/saved`,{headers:{origin:baseURL!},data:{}})).status()).toBe(200);expect((await page.request.put(`/api/posts/${post.id}/saved`,{headers:{origin:baseURL!},data:{}})).status()).toBe(200);};
 const refresh=async()=>{const received=page.waitForResponse(response=>new URL(response.url()).pathname==='/saved'&&response.request().headers()['rsc']==='1');await page.getByRole('button',{name:'Refresh',exact:true}).click();await received;await expect(page.getByRole('button',{name:'Refresh',exact:true})).toBeEnabled();};
 await resave();await refresh();await expect(page.getByLabel('Private note',{exact:true})).toHaveValue('');await page.getByLabel('Private note',{exact:true}).fill('Synthetic stale form after resave');await resave();await refresh();
 const stale=await page.getByLabel('Private note',{exact:true}).inputValue();if(stale){await writeFile(resolve(root,'incarnation-form-diagnostic.json'),JSON.stringify({serverReplacementRequested:true,staleFormVisible:true}));}await expect(page.getByLabel('Private note',{exact:true})).toHaveValue('');
 await page.context().clearCookies();await page.evaluate(()=>window.dispatchEvent(new Event('unlinked:session-changed')));await expect(page.getByText('Checking your private collection.',{exact:false})).toBeVisible();await expect(page.getByLabel('Private note',{exact:true})).toHaveCount(0);
});


test('Follow-Up: original author publishes, corrects and retracts a public update',async({page,baseURL})=>{
 await member(page);await closeApplicationMenu(page);const input={kind:'crossroads',roomSlug:'waiting-room',title:'Synthetic Follow-Up browser decision',body:'Synthetic choices across study and practice.',crossroads:{fieldId:null,choices:[{name:'Study',tradeoffs:'Synthetic learning time.'},{name:'Practice',tradeoffs:'Synthetic practical context.'}],question:null}};
 const response=await page.request.post('/api/posts',{headers:{origin:baseURL!,'idempotency-key':randomUUID()},data:input});expect(response.status()).toBe(201);const post=(await response.json()).post;await page.goto(`/posts/${post.id}`);await page.getByRole('link',{name:'Add a Follow-Up',exact:true}).focus();await page.keyboard.press('Enter');const update=page.getByRole('region',{name:'Author Follow-Up',exact:true});await expect(update).toBeVisible();await update.getByRole('checkbox',{name:'Include a public Follow-Up',exact:true}).check();await update.getByLabel('Self-reported update',{exact:true}).selectOption('learned');await update.getByLabel('Update context (optional)',{exact:true}).fill('Synthetic firsthand update, with uncertainty. No real career result.');await update.getByRole('checkbox',{name:'Include a public Follow-Up',exact:true}).uncheck();await expect(update.getByLabel('Update context (optional)',{exact:true})).toBeHidden();await update.getByRole('checkbox',{name:'Include a public Follow-Up',exact:true}).check();await expect(update.getByLabel('Update context (optional)',{exact:true})).toHaveValue('Synthetic firsthand update, with uncertainty. No real career result.');await page.getByRole('checkbox',{name:'I reviewed this for personal and confidential information and understand it will be public.'}).check();
 const root=resolve('.tmp/phase-2n',test.info().project.name);await mkdir(root,{recursive:true});const checks:unknown[]=[];
 async function capture(state:string){for(const theme of ['light','dark']){await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption(theme);for(const width of [1440,1024,768,390,320]){await page.setViewportSize({width,height:900});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await scanInsider(page,`follow-up-${state}-${theme}-${width}`,true);await page.screenshot({path:resolve(root,`${state}-${theme}-${width}.png`),fullPage:true});checks.push({state,theme,width,overflow:false});}await page.setViewportSize({width:1440,height:900});const zoom=await page.addStyleTag({content:'body{zoom:2}'});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await zoom.evaluate(node=>node.parentNode?.removeChild(node));}await writeFile(resolve(root,'layout.json'),JSON.stringify(checks));}
 await capture('edit');await page.getByRole('button',{name:'Save changes',exact:true}).click();await expect(page.getByRole('main').getByRole('status')).toHaveText('Changes saved.');await expect(page.getByRole('main').getByRole('status')).toBeFocused();await page.getByRole('link',{name:'Open your Crossroads',exact:true}).click();const shown=page.getByRole('region',{name:'Update from the original author',exact:true});await expect(shown).toContainText('I learned something useful');await expect(shown).toContainText('Synthetic firsthand update');await capture('detail');
 await page.getByRole('link',{name:'Edit or retract your Follow-Up',exact:true}).click();await expect(page.getByLabel('Update context (optional)',{exact:true})).toHaveValue('Synthetic firsthand update, with uncertainty. No real career result.');await page.getByLabel('Update context (optional)',{exact:true}).fill('Synthetic corrected account of what happened.');await page.getByRole('checkbox',{name:'I reviewed this for personal and confidential information and understand it will be public.'}).check();await page.getByRole('button',{name:'Save changes',exact:true}).click();await page.getByRole('link',{name:'Open your Crossroads',exact:true}).click();await expect(shown).toContainText('Synthetic corrected account');
 await page.getByRole('link',{name:'Edit or retract your Follow-Up',exact:true}).click();await page.getByRole('checkbox',{name:'Include a public Follow-Up',exact:true}).uncheck();await page.getByRole('checkbox',{name:'I reviewed this for personal and confidential information and understand it will be public.'}).check();await page.getByRole('button',{name:'Save changes',exact:true}).click();await page.getByRole('link',{name:'Open your Crossroads',exact:true}).click();await expect(shown).toHaveCount(0);await expect(page.getByRole('heading',{name:input.title,exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'Study',exact:true})).toBeVisible();const data=await(await page.request.get(`/api/posts/${post.id}`)).json();expect(data.post.structured.crossroads.followUp).toBeNull();expect(data.post.structured.followUpEditedAt).toBeNull();
});

test('Career Shelves: late account checks cannot restore a previous member’s private notes',async({page,browser,baseURL})=>{
 const a=await member(page),peer=await browser.newContext({baseURL,...(test.info().project.name==='mobile-webkit'?devices['iPhone 13']:{})});
 let releaseOld=()=>{};
 try{
  const other=await peer.newPage(),b=await member(other);await page.bringToFront();
  const source=await page.request.post('/api/posts',{headers:{origin:baseURL!,'idempotency-key':randomUUID()},data:{roomSlug:'waiting-room',title:'Synthetic account-switch shelf source',body:'Synthetic isolated source.'}});expect(source.status()).toBe(201);const post=(await source.json()).post;
  expect((await page.request.put(`/api/posts/${post.id}/saved`,{headers:{origin:baseURL!},data:{}})).status()).toBe(200);
  const entry=(await(await page.request.get('/api/me/saved')).json()).entries.find((row:{id:string})=>row.id===post.id);
  expect((await page.request.post('/api/me/shelves',{headers:{origin:baseURL!,'idempotency-key':randomUUID()},data:{action:'item',target:post.id,expectedVersion:entry.version,input:{token:entry.token,shelfId:null,note:'Synthetic first-account private note'}}})).status()).toBe(200);
  await page.goto('/saved');await page.getByText('Organize saved item',{exact:true}).click();await expect(page.getByLabel('Private note',{exact:true})).toHaveValue('Synthetic first-account private note');
  let hold=true,held=0,finished=0,currentFinished=0;const oldRequests=new Set<object>(),currentRequests=new Set<object>();const barrier=new Promise<void>(resolve=>releaseOld=resolve);
  page.on('requestfinished',request=>{if(oldRequests.has(request))finished++;if(currentRequests.has(request))currentFinished++;});
  await page.route('**/api/me',async route=>{const old=hold,response=await route.fetch();if(old){expect((await response.json()).username).toBe(a.username);held++;oldRequests.add(route.request());await barrier;}else currentRequests.add(route.request());await route.fulfill({response});});
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect.poll(()=>held).toBeGreaterThanOrEqual(2);
  hold=false;await page.context().clearCookies();await page.context().addCookies(await peer.cookies());
  const current=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/me');await page.evaluate(()=>window.dispatchEvent(new Event('focus')));const checked=await current;expect(checked.status()).toBe(200);expect((await checked.json()).username).toBe(b.username);await checked.finished();await expect.poll(()=>currentFinished).toBeGreaterThanOrEqual(2);
  await expect(page.getByLabel('Private note',{exact:true})).toHaveCount(0);
  releaseOld();await expect.poll(()=>finished).toBe(held);
  // Flush the state updates after the deliberately reordered response, without a time-based sleep.
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await writeFile(`.tmp/phase-2n/shelf-race-${test.info().project.name}-${randomUUID()}.json`,JSON.stringify({held,finished,currentFinished,staleFormPresent:await page.getByLabel('Private note',{exact:true}).count()>0}));
  await expect(page.getByLabel('Private note',{exact:true})).toHaveCount(0);await expect(page.getByRole('main')).not.toContainText('Synthetic first-account private note');
  await page.unroute('**/api/me');await page.reload();await expect(page.getByText('No saved posts yet.',{exact:true})).toBeVisible();await expect(page.getByRole('link',{name:post.title,exact:true})).toHaveCount(0);
 }finally{releaseOld();await page.unroute('**/api/me');await peer.close();}
});
