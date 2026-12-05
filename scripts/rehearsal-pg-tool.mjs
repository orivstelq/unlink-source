#!/usr/bin/env node
// Private generated wrappers call this bridge; no archive path is mounted into PostgreSQL.
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
const tool=process.argv[2],args=process.argv.slice(3),container=process.env.UNLINKED_REHEARSAL_CONTAINER;
const hostname=process.env.UNLINKED_REHEARSAL_TOOL_HOST??'127.0.0.1';
if(!['pg_dump','pg_restore'].includes(tool)||!/^unlinked-rehearsal-[a-f0-9]{12}$/.test(container??''))throw new Error('Invalid isolated PostgreSQL tool');
if(hostname!=='127.0.0.1'&&hostname!==`restore-${container.slice(-12)}.rehearsal.invalid`)throw new Error('Invalid isolated PostgreSQL hostname');
let output,input;
if(tool==='pg_dump'&&args.includes('--file')){const i=args.indexOf('--file');output=args[i+1];args.splice(i,2);}
if(tool==='pg_restore'&&!args.includes('--version')){input=args.pop();}
for(const path of [input,output].filter(Boolean))if(!resolve(path).startsWith(resolve('.tmp')+'/restore-drill-')||realpathSync(dirname(path))!==dirname(resolve(path)))throw new Error('Private drill archive required');
const result=spawnSync('/Applications/Docker.app/Contents/Resources/bin/docker',['--context','desktop-linux','exec','-i','-e',`PGHOST=${hostname}`,'-e','PGDATABASE','-e','PGUSER','-e','PGPASSWORD','-e','PGOPTIONS','-e','PGSSLMODE=verify-full','-e','PGSSLROOTCERT=/run/rehearsal/ca.crt',container,tool,...args],{input:input?readFileSync(input):undefined,maxBuffer:16*1024*1024,timeout:90000});
if(result.status!==0){process.stderr.write('Isolated PostgreSQL archive command failed\n');process.exit(1);}
if(output)writeFileSync(output,result.stdout,{flag:'wx',mode:0o600});else process.stdout.write(result.stdout);
