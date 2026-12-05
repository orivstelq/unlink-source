/** Sanitized, opt-in isolated HTTP diagnostics. Never serialize headers or error messages. */
const sourceFiles=[
 'src/app/api/account/delete/route.ts','src/server/auth/account-deletion.ts',
 'src/server/auth/auth.ts','src/server/auth/identity.ts','src/server/auth/http.ts','src/server/db/clients.ts',
 'node_modules/pg/lib/client.js','node_modules/pg-pool/index.js',
 'node_modules/next/dist/server/base-server.js','node_modules/next/dist/server/next-server.js',
 'node_modules/next/dist/server/route-modules/app-route/module.js',
 'node_modules/better-auth/dist/api/routes/sign-out.mjs','node_modules/better-auth/dist/api/routes/password.mjs',
];
const codes=['42P01','42703','25P02','55P03','57P01','P0001','ENOENT','EACCES','ENOSPC','P2010','P2024','P1001','P1002','P1017','40001','40P01','42501','57014','53300','08006','UL409','UL412','UL429','28000','ECONNRESET','ECONNREFUSED','ETIMEDOUT','ERR_HTTP_HEADERS_SENT','ERR_MODULE_NOT_FOUND','MODULE_NOT_FOUND'];
export function isolatedHttpDiagnostics(env:Readonly<Record<string,string|undefined>>,correlation:unknown){
 if(env.NODE_ENV!=='development'||env.UNLINKED_DATABASE_TARGET!=='test'||env.UNLINKED_HTTP_DIAGNOSTICS!=='1'||
  !/^[a-f0-9]{12}$/.test(env.UNLINKED_DATABASE_REHEARSAL??'')||!/^[a-f0-9-]{36}$/.test(env.UNLINKED_HTTP_TEST_RUN_ID??'')||typeof correlation!=='string'||!/^delete-[1-9][0-9]{0,5}$/.test(correlation))return false;
 try{const origin=new URL(env.AUTH_BASE_URL!),db=new URL(env.TEST_AUTH_DATABASE_URL!);return origin.protocol==='http:'&&origin.hostname==='127.0.0.1'&&Number(origin.port)>1024&&db.hostname==='127.0.0.1'&&db.pathname===`/unlinked_rehearsal_${env.UNLINKED_DATABASE_REHEARSAL}_test`&&decodeURIComponent(db.username)===db.pathname.slice(1)+'_auth';}catch{return false;}
}
type SafeError={kind:string;status?:number;code?:string;postgresCode?:string;categories:string[];frames:{file:string;line:number;column:number}[]};
function inspectHttpError(error:unknown):SafeError{
 const value=error&&typeof error==='object'?error as {name?:unknown;code?:unknown;message?:unknown;stack?:unknown;status?:unknown;cause?:unknown}:{};
 const names=['Error','TypeError','ReferenceError','RangeError','AccountAccessError','PrismaClientKnownRequestError','PrismaClientUnknownRequestError','PrismaClientInitializationError','APIError'];
 const kind=typeof value.name==='string'&&names.includes(value.name)?value.name:error instanceof Response?'Response':'unknown';
 const status=typeof value.status==='number'&&value.status>=400&&value.status<=599?value.status:undefined;
 const code=typeof value.code==='string'&&codes.includes(value.code)?value.code:undefined;
 const message=typeof value.message==='string'?value.message:'';
 const patterns:[string,RegExp][]=[['module-loading',/Cannot find module|MODULE_NOT_FOUND|module factory|failed to load chunk/i],['database-timeout',/P2024|pool timeout|query timeout|Timed out fetching/i],['database-transport',/ECONNRESET|ECONNREFUSED|connection terminated/i],['stream-abort',/aborted|stream.*closed|ECONNABORTED/i],['headers-state',/ERR_HTTP_HEADERS_SENT|headers.*sent/i]];
 const categories=patterns.filter(([,pattern])=>pattern.test(message)).map(([name])=>name);
 const frames=[];
 if(typeof value.stack==='string')for(const line of value.stack.split('\n').slice(1,21)){
  const file=sourceFiles.find(file=>line.includes(file)),position=line.match(/:(\d{1,7}):(\d{1,7})\)?\s*$/);
  if(file&&position)frames.push({file,line:Number(position[1]),column:Number(position[2])});
 }
 const meta=value as typeof value&{meta?:{code?:unknown;driverAdapterError?:{cause?:{originalCode?:unknown}}}};
 const originalCode=meta.meta?.driverAdapterError?.cause?.originalCode??meta.meta?.code;
 const postgresCode=typeof originalCode==='string'&&codes.includes(originalCode)?originalCode:undefined;
 return {kind,...(postgresCode?{postgresCode}:{}),...(status===undefined?{}:{status}),...(code?{code}:{}),categories,frames};
}
export function safeHttpError(error:unknown):SafeError{
 try{return inspectHttpError(error);}catch{return {kind:'unknown',categories:[],frames:[]};}
}
export function recordDeletionDiagnostic(headers:Headers,phase:string,error?:unknown,status?:number){
 // Diagnostics are best effort: neither header inspection nor a failed log sink
 // may change authorization, committed deletion, cookie clearing or retry behavior.
 try{
  const correlation=headers.get('x-unlink-test-request');if(!isolatedHttpDiagnostics(process.env,correlation)||!phases.includes(phase))return;
  console.error('UNLINK_HTTP_DIAGNOSTIC '+JSON.stringify({correlation,phase,at:Date.now(),...(status===undefined?{}:{status}),...(error===undefined?{}:{error:safeHttpError(error)})}));
 }catch{/* diagnostic failure must never replace the application result */}
}

const phases=['route-enter','route-success','route-error','proof-present','proof-absent','session-validated','credential-attempt-validated','password-verification','deletion-call-start','deletion-call-committed','deletion-error','signout-start','signout-finished','framework-error'];
/** Ignore untrusted/forged log records instead of persisting arbitrary stdout. */
export function parseHttpTestDiagnostics(output:string){
 const result:Record<string,unknown>[]=[];
 for(const line of output.split('\n')){
  const prefix='UNLINK_HTTP_DIAGNOSTIC ',position=line.indexOf(prefix);if(position<0)continue;
  try{const row=JSON.parse(line.slice(position+prefix.length));
   if(!row||typeof row!=='object'||Object.keys(row).some(k=>!['correlation','phase','at','status','error'].includes(k))||!/^delete-[1-9][0-9]{0,5}$/.test(row.correlation)||!phases.includes(row.phase)||!Number.isSafeInteger(row.at))continue;
   if(row.status!==undefined&&(!Number.isInteger(row.status)||row.status<100||row.status>599))continue;
   const e=row.error;if(e!==undefined){
    if(!e||typeof e!=='object'||Object.keys(e).some(k=>!['kind','status','code','postgresCode','categories','frames'].includes(k))||!['Error','TypeError','ReferenceError','RangeError','AccountAccessError','PrismaClientKnownRequestError','PrismaClientUnknownRequestError','PrismaClientInitializationError','APIError','Response','unknown'].includes(e.kind))continue;
    if(e.status!==undefined&&(!Number.isInteger(e.status)||e.status<400||e.status>599))continue;
    if([e.code,e.postgresCode].some(c=>c!==undefined&&!codes.includes(c)))continue;
    if(!Array.isArray(e.categories)||!e.categories.every((c:unknown)=>['module-loading','database-timeout','database-transport','stream-abort','headers-state'].includes(String(c))))continue;
    if(!Array.isArray(e.frames)||e.frames.length>20||!e.frames.every((f:{file:string;line:number;column:number})=>f&&Object.keys(f).every(k=>['file','line','column'].includes(k))&&sourceFiles.includes(f.file)&&Number.isSafeInteger(f.line)&&Number.isSafeInteger(f.column)))continue;
   }
   result.push(row);
  }catch{/* malformed diagnostic text is never evidence */}
 }
 return result;
}
