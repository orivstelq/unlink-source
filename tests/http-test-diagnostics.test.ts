import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {isolatedHttpDiagnostics,safeHttpError,parseHttpTestDiagnostics} from '../src/lib/http-test-diagnostics';
const env={NODE_ENV:'development',UNLINKED_DATABASE_TARGET:'test',UNLINKED_HTTP_DIAGNOSTICS:'1',UNLINKED_DATABASE_REHEARSAL:'012345abcdef',UNLINKED_HTTP_TEST_RUN_ID:'00000000-0000-4000-8000-000000000001',AUTH_BASE_URL:'http://127.0.0.1:40500',TEST_AUTH_DATABASE_URL:'postgresql://unlinked_rehearsal_012345abcdef_test_auth:synthetic@127.0.0.1:40501/unlinked_rehearsal_012345abcdef_test'} as const;
test('HTTP diagnostics require an explicitly isolated loopback development environment',()=>{
 assert.equal(isolatedHttpDiagnostics(env,'delete-1'),true);
 for(const patch of [{NODE_ENV:'production'},{UNLINKED_DATABASE_TARGET:'development'},{UNLINKED_HTTP_DIAGNOSTICS:''},{UNLINKED_DATABASE_REHEARSAL:'unknown'},{AUTH_BASE_URL:'https://external.invalid'},{TEST_AUTH_DATABASE_URL:'postgresql://synthetic@127.0.0.1/unlinked_test'}])assert.equal(isolatedHttpDiagnostics({...env,...patch},'delete-1'),false);
 assert.equal(isolatedHttpDiagnostics(env,'private-cookie-token'),false);
});
test('HTTP error evidence retains safe codes and known source frames without message or identity data',()=>{
 const error=new Error('sensitive-password email@example.test session-cookie postgres://private');Object.assign(error,{code:'P2010',meta:{driverAdapterError:{cause:{originalCode:'40P01'}}}});
 error.stack+='\n at privateToken (/private/repository/src/server/auth/account-deletion.ts:25:10)\n at secret (/private/privateToken.js:1:2)';
 const value=safeHttpError(error);assert.equal(value.code,'P2010');assert.equal(value.postgresCode,'40P01');assert.deepEqual(value.frames,[{file:'src/server/auth/account-deletion.ts',line:25,column:10}]);
 for(const secret of ['sensitive-password','email@example.test','session-cookie','postgres://private','privateToken'])assert.ok(!JSON.stringify(value).includes(secret));
});
test('diagnostic parser rejects injected credentials, unknown frames and malformed marker records',()=>{
 const row={correlation:'delete-1',phase:'route-error',at:1,error:safeHttpError(new Error('secret'))};
 const encode=(v:unknown)=>'UNLINK_HTTP_DIAGNOSTIC '+JSON.stringify(v);
 assert.equal(parseHttpTestDiagnostics(encode(row)).length,1);
 for(const value of [{...row,cookie:'secret'},{...row,phase:'secret'},{...row,error:{...row.error,message:'secret'}},{...row,error:{...row.error,frames:[{file:'secret',line:1,column:1}]}}])assert.deepEqual(parseHttpTestDiagnostics(encode(value)),[]);
 assert.deepEqual(parseHttpTestDiagnostics('UNLINK_HTTP_DIAGNOSTIC {malformed'),[]);
});

test('diagnostic inspection cannot replace the original failure when an error has throwing accessors',()=>{
 const error=Object.defineProperty({},'stack',{get(){throw Error('sensitive accessor');}});
 assert.deepEqual(safeHttpError(error),{kind:'unknown',categories:[],frames:[]});
});


test('failed diagnostic sinks and header inspection cannot interrupt deletion callsites',()=>{
 const script=`
  import assert from 'node:assert/strict';
  import {recordDeletionDiagnostic} from './src/lib/http-test-diagnostics.ts';
  let calls=0;
  console.error=()=>{calls++;throw new Error('synthetic sink failure');};
  recordDeletionDiagnostic(new Headers({'x-unlink-test-request':'delete-1'}),'deletion-call-committed');
  assert.equal(calls,1,'exercise an enabled diagnostic sink, not a disabled guard');
  recordDeletionDiagnostic({get(){throw new Error('synthetic header failure');}},'route-enter');
  assert.equal(calls,1);
 `;
 const result=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',script],{
  cwd:process.cwd(),env:{PATH:process.env.PATH,...env},encoding:'utf8',timeout:15000,
 });
 assert.equal(result.error,undefined);
 assert.equal(result.status,0,result.stderr);
 assert.equal(result.stdout,'');
});
