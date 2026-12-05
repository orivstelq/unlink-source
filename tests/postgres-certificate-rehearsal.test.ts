import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import type {Client} from 'pg';
import {selectImmutableCertificate, requireLiveCertificate, requireCertificateFile, type CertificateObservation} from '../scripts/postgres-certificate-rehearsal';
const expected:CertificateObservation={fingerprint:'synthetic-new-certificate',san:'DNS:restore.example.invalid',issuer:'synthetic CA',serial:'02',expires:'synthetic expiry'};
test('certificate activation requires a fresh verified encrypted handshake with the exact leaf',()=>{
  assert.doesNotThrow(()=>requireLiveCertificate(expected,{fingerprint:expected.fingerprint,encrypted:true,authorized:true,reused:false}));
  for(const changed of [{fingerprint:'old-leaf'},{authorized:false},{encrypted:false},{reused:true},{fingerprint:undefined}]){
    assert.throws(()=>requireLiveCertificate(expected,{fingerprint:expected.fingerprint,encrypted:true,authorized:true,reused:false,...changed}));
  }
});
test('disk identity and reload acknowledgement alone cannot satisfy live certificate activation',()=>{
  assert.throws(()=>requireLiveCertificate(expected,{}));
  assert.throws(()=>requireLiveCertificate(expected,{fingerprint:expected.fingerprint}));
});

test('a truncated container-visible certificate is rejected before selecting its path',()=>{
  const complete=Buffer.from('synthetic certificate bytes including its final line');
  const hash=(v:Buffer)=>createHash('sha256').update(v).digest('hex');
  assert.doesNotThrow(()=>requireCertificateFile(hash(complete),hash(complete)));
  assert.throws(()=>requireCertificateFile(hash(complete),hash(complete.subarray(0,10))));
  assert.throws(()=>requireCertificateFile(hash(complete),''));
});

test('immutable selection rejects a command-line certificate override before touching files',async()=>{
  let queries=0,dockerCalls=0;
  const admin={query:async(sql:string)=>{queries++;assert.equal(sql,"SELECT source FROM pg_settings WHERE name='ssl_cert_file'");return {rows:[{source:'command line'}]};}} as unknown as Client;
  await assert.rejects(selectImmutableCertificate(admin,async()=>{dockerCalls++;return '';},'unlinked-rehearsal-012345abcdef','/not-an-owned-directory','candidate.crt',Buffer.alloc(0)),/command-line override/);
  assert.equal(queries,1);assert.equal(dockerCalls,0);
});
