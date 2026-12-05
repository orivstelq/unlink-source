/** Local committed-source inventory only; never uploads, signs or approves a release. */
import {execFileSync} from 'node:child_process';import {createHash} from 'node:crypto';import {pathToFileURL} from 'node:url';
const git=(args:string[])=>execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const hash=(value:Buffer)=>createHash('sha256').update(value).digest('hex');
export function releaseProvenance(){
 const commit=git(['rev-parse','HEAD']),tree=git(['rev-parse','HEAD^{tree}']);
 if(!/^[a-f0-9]{40}$/.test(commit)||!/^[a-f0-9]{40}$/.test(tree))throw Error('Invalid local commit');
 const tracked=git(['ls-tree','-r','--name-only','HEAD']).split('\n');
 const paths=['package-lock.json','next.config.ts','ops/staging-rehearsal/node-image.lock.json','ops/hardened-database/image.lock.json','ops/video-worker/image.lock.json',...tracked.filter(p=>/^prisma\/migrations\/\d[^/]*\/migration\.sql$/.test(p))];
 const sourceChecksums=Object.fromEntries(paths.map(path=>[path,hash(execFileSync('git',['show',`${commit}:${path}`],{stdio:['ignore','pipe','pipe']}))]));
 const status=git(['status','--porcelain=v1']),remotes=git(['remote']);
 return {version:1,scope:'local-committed-source-inventory',commit,tree,branch:git(['branch','--show-current']),workingTree:status?'DIRTY':'CLEAN',
  configuredRemoteCount:remotes?remotes.split('\n').length:0,remoteVisibility:'NOT_VERIFIED',remoteAccess:'NOT_VERIFIED',remoteReleaseProtection:'NOT_VERIFIED',
  migrationFiles:paths.length-5,databaseChecksums:'NOT_QUERIED',sourceChecksums,
  artifactDigest:'NOT_ATTESTED_BY_THIS_COMMAND',signature:'NOT_CREATED',release:'NO_GO',staging:'NO_GO',production:'NO_GO'} as const;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{if(process.argv.length!==2)throw Error();console.log(JSON.stringify(releaseProvenance(),null,2));}
 catch{console.error(JSON.stringify({release:'NO_GO',reason:'Local source inventory unavailable; no upload or release action attempted'}));process.exitCode=1;}
}
