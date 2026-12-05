import {databaseName} from "../scripts/database-env";
// Synthetic observations precede submission; do not require host and database clocks to match to the millisecond.
export function companyFields(slug:string){return {slug,name:`Synthetic company ${slug}`,website:`https://${slug}.example/`,industry:'Synthetic category',description:'Synthetic fixture, not genuine company facts.',aliases:['Synthetic former brand'],sourceType:'official_site',sourceUrl:`https://${slug}.example/about`,reviewedAt:new Date(Date.now()-60000).toISOString(),status:'active',mergedIntoId:null as string|null};}


export async function syntheticCurator(owner: import('pg').Client) {
 const {randomUUID,randomBytes}=await import('node:crypto');
 const {hashPassword}=await import('better-auth/crypto');
 const actual=(await owner.query('SELECT current_database() AS database,current_user AS role')).rows[0];
 if(actual.database!==`${databaseName("test")}`||actual.role!==`${databaseName("test")}_owner`)throw new Error('Synthetic curator requires dedicated test owner');
 const suffix=randomUUID().replaceAll('-','').slice(0,12);
 const account=(await owner.query("INSERT INTO identity.accounts(email,email_verified) VALUES($1,true) RETURNING id",[`curator_fixture_${suffix}@unlinked.example`])).rows[0].id;
 const credential=(await owner.query("INSERT INTO identity.auth_credentials(user_id,provider_id,provider_account_id,password) VALUES($1::uuid,'credential',$1::text,$2) RETURNING id",[account,await hashPassword(randomBytes(24).toString('hex'))])).rows[0].id;
 const session=(await owner.query("INSERT INTO identity.auth_sessions(user_id,token,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour') RETURNING id",[account,randomUUID()])).rows[0].id;
 const profile=(await owner.query('SELECT * FROM identity.complete_onboarding($1,$2)',[session,`Curator_${suffix}`])).rows[0].id;
 await owner.query("SELECT identity.set_company_curator($1,true,'SYNTHETIC-FIXTURE')",[profile]);
 const operator=(await owner.query('SELECT id FROM identity.company_curators WHERE account_id=$1',[account])).rows[0].id;
 return {session,credential,account,profile,operator,version:0, async cleanup(){
  await owner.query('DELETE FROM identity.account_profiles WHERE account_id=$1',[account]);
  await owner.query('DELETE FROM community.profiles WHERE id=$1',[profile]);
  await owner.query('DELETE FROM identity.accounts WHERE id=$1',[account]);
 }};
}

// Synthetic setup is deliberately outside application/production code.
export async function approveSyntheticCompany(db:import('pg').Client,slug:string){
 const {randomUUID}=await import('node:crypto');const actual=(await db.query('SELECT current_database() AS database,current_user AS role')).rows[0];if(actual.database!==`${databaseName("test")}`||![`${databaseName("test")}_owner`,`${databaseName("test")}_curator`].includes(actual.role))throw new Error('Synthetic test database only');
 const {Client}=await import('pg');const {databaseUrl}=await import('../scripts/database-env');const owner=new Client({connectionString:databaseUrl('test','owner')});await owner.connect();let actor:Awaited<ReturnType<typeof syntheticCurator>>|undefined;try{actor=await syntheticCurator(owner);
 const company=(await owner.query('SELECT community.company_for_review($1) AS company',[slug])).rows[0]?.company;
 if(!company||!company.name.startsWith('Synthetic')||company.sourceUrl&&!new URL(company.sourceUrl).hostname.endsWith('.example'))throw new Error('Synthetic company facts only');
 const companyId=company.id;const proposed={...company};delete proposed.id;delete proposed.version;proposed.reviewedAt=new Date(proposed.reviewedAt).toISOString();const provenance:Record<string,unknown>={};for(const field of ['name',...(proposed.website?['website']:[]),...(proposed.industry?['industry']:[]),...(proposed.description?['description']:[]),...(proposed.aliases.length?['aliases']:[])])provenance[field]={url:proposed.sourceUrl,checkedAt:proposed.reviewedAt,sourceType:proposed.sourceType,locator:'Synthetic fixture field, not real source evidence'};
 const base={operatorRef:'SYNTHETIC-TEST',reason:'Synthetic test workflow only; no real authorization claims'};
 const run=async(action:string,payload:object)=>(await db.query('SELECT community.company_review_command($1,$2,0,$3,$4,$5) AS result',[actor!.session,actor!.credential,action,JSON.stringify({...payload,...(action==='approve'?{confirmation:'APPROVE'}:{})}),randomUUID()])).rows[0].result;
 let result=await run('save',{...base,id:null,version:0,companyId,companyVersion:company.version,correctionId:null,proposed,provenance,rights:{status:'minimal_facts_only',basis:'Synthetic test permission only; never real source approval',referenceUrl:null}});
 result=await run('submit',{...base,id:result.id,version:result.version});result=await run('approve',{...base,id:result.id,version:result.version});return await run('publish',{...base,id:result.id,version:result.version,confirmation:'PUBLISH'});
 }finally{if(actor)await actor.cleanup();await owner.end();}
}
export async function cleanupCompanyReviewFixtures(db:import('pg').Client){
 const actual=(await db.query('SELECT current_database() AS database,current_user AS role')).rows[0];if(actual.database!==`${databaseName("test")}`||actual.role!==`${databaseName("test")}_owner`)throw new Error('Dedicated test owner required');
 if((await db.query("SELECT 1 FROM identity.company_reviews WHERE proposed->>'name' NOT LIKE 'Synthetic%' LIMIT 1")).rowCount)throw new Error('Unknown review; cleanup refused');
 await db.query('ALTER TABLE identity.company_review_events DISABLE TRIGGER company_audit_immutable');try{await db.query('DELETE FROM identity.company_curators; DELETE FROM identity.company_review_requests; DELETE FROM identity.company_review_limits; DELETE FROM identity.company_reviews; DELETE FROM identity.company_corrections; DELETE FROM identity.company_review_events');}finally{await db.query('ALTER TABLE identity.company_review_events ENABLE TRIGGER company_audit_immutable');}
}
