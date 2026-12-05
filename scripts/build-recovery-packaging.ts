/** Build context preparation only; no Docker/provider invocation or secrets accepted. */
import {build} from 'esbuild';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
const id=process.argv[2];if(!/^[a-f0-9]{12}$/.test(id??''))throw Error('Explicit local packaging run ID required');
const root=resolve('.tmp/recovery-packaging',id);await mkdir(root,{recursive:true,mode:0o700});const context=join(root,'context');await mkdir(context,{mode:0o700});
for(const file of ['Database.Dockerfile','Worker.Dockerfile','database-entrypoint.sh','postgresql.conf','pg_hba.conf','libpq-peer-pin.c','SecurityDatabase.Dockerfile','SecurityWorker.Dockerfile','check-native-linkage.sh','NobleDatabase.Dockerfile','noble-arm64.packages.lock','noble-amd64.packages.lock'])await copyFile('ops/recovery-packaging/'+file,join(context,file));
const built=await build({entryPoints:['ops/recovery-packaging/worker-entry.ts'],bundle:true,platform:'node',target:'node24',format:'esm',banner:{js:"import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);"},external:['pg-native'],outfile:join(context,'worker.mjs'),metafile:true,legalComments:'inline'});
const inputs=Object.keys(built.metafile!.inputs).sort();
if(inputs.some(p=>p.includes('next/')||p.includes('prisma')||p.includes('playwright')||p.includes('scripts/railway-')||p.includes('scripts/beta-cost-model')))throw Error('Unexpected worker runtime dependency');
await writeFile(join(root,'bundle-inventory.json'),JSON.stringify({esbuild:'0.28.2',inputs,outputSha256:createHash('sha256').update(await readFile(join(context,'worker.mjs'))).digest('hex'),bytes:(await readFile(join(context,'worker.mjs'))).length,images:JSON.parse(await readFile('ops/recovery-packaging/images.json','utf8'))},null,2));
console.log(JSON.stringify({context,inputs:inputs.length}));
