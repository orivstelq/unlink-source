import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync,spawnSync} from 'node:child_process';
const code="const {default:c}=await import('./next.config.ts');console.log(JSON.stringify({output:c.output??null,images:c.images,excluded:c.outputFileTracingExcludes}))";
function environment(extra:Record<string,string|undefined>={}):NodeJS.ProcessEnv{return {PATH:process.env.PATH,NODE_ENV:'production' as const,...extra};}
test('standalone packaging is opt-in and retains live media visibility policy',()=>{
 const normal=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code],{env:environment(),encoding:'utf8'}));assert.equal(normal.output,null);
 const packaged=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code],{env:environment({UNLINKED_ARTIFACT_BUILD:'standalone'}),encoding:'utf8'}));assert.equal(packaged.output,'standalone');assert.deepEqual(packaged.images.localPatterns,[]);
 for(const item of ['./.tmp/**/*','./.secrets/**/*','./.env','./.env.*','./tests/**/*'])assert.ok(packaged.excluded['/*'].includes(item));
});
test('invalid artifact profiles and HTTP-test mixing are rejected',()=>{
 for(const extra of [{UNLINKED_ARTIFACT_BUILD:'unknown'},{UNLINKED_ARTIFACT_BUILD:'standalone',UNLINKED_HTTP_TEST_RUN_ID:'00000000-0000-4000-8000-000000000000'}])assert.notEqual(spawnSync(process.execPath,['--input-type=module','-e',code],{env:environment(extra)}).status,0);
});

test('production enforces HTTPS for the host without changing framing and privacy headers', () => {
  const readHeaders = "const { default: config } = await import('./next.config.ts'); console.log(JSON.stringify(await config.headers()));";
  for (const phase of ['production', 'development'] as const) {
    const rules: { source: string; headers: { key: string; value: string }[] }[] = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', readHeaders], {
        env: environment({ NODE_ENV: phase }), encoding: 'utf8',
      }),
    );
    const site = rules.find(rule => rule.source === '/:path*');
    assert.ok(site);
    assert.deepEqual(site.headers.find(header => header.key === 'X-Frame-Options')?.value, 'DENY');
    assert.equal(site.headers.find(header => header.key === 'Strict-Transport-Security')?.value,
      phase === 'production' ? 'max-age=31536000' : undefined);
    assert.ok(rules.some(rule => rule.headers.some(header => header.value === "frame-ancestors 'none'")));
    assert.ok(rules.some(rule => rule.source === '/api/insider/:path*' &&
      rule.headers.some(header => header.key === 'Cache-Control' && header.value === 'private, no-store')));
  }
});

test('artifact qualification refuses unsupported architecture and unsafe local build budgets before allocating resources',()=>{
 for(const args of [['--platform','linux/386'],['--build-memory-mib','8192'],['--build-memory-mib','0']]){
  const run=spawnSync('python3',['-B','scripts/staging-artifact-rehearsal.py','--confirm-disposable-artifact',...args],{encoding:'utf8'});assert.equal(run.status,2);assert.match(run.stderr,/invalid choice/);
 }
});

test('4 GiB qualification requires host headroom before creating Docker resources',()=>{
 const load="import runpy; f=runpy.run_path('scripts/staging-artifact-rehearsal.py')['verify_build_capacity']; ";
 for(const gb of [0,3.825,5.99]){const r=spawnSync('python3',['-B','-c',load+`f(4096,${gb}*1024**3)`],{encoding:'utf8'});assert.equal(r.status,1);assert.match(r.stderr,/at least 6 GiB/);}
 assert.equal(spawnSync('python3',['-B','-c',load+'f(4096,6*1024**3)']).status,0);
});
