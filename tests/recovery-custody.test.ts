import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyRecoveryCheckpoint,type RecoveryCheckpoint,type RecoveryWitness} from '../scripts/recovery-custody';
const now=Date.now(),expected={run:'abcdef123456',manifestSha256:'1'.repeat(64),ledgerSha256:'2'.repeat(64),snapshotCompletedAtMs:now-1000};
const checkpoint:RecoveryCheckpoint={version:1,run:expected.run,sequence:2,previousSha256:'3'.repeat(64),manifestSha256:expected.manifestSha256,ledgerSha256:expected.ledgerSha256,archiveKeyId:'archive-v1',ledgerKeyId:'ledger-v1',issuedAtMs:now-500,expiresAtMs:now+3600e3};
const bytes=Buffer.from(JSON.stringify(checkpoint)),witness:RecoveryWitness={sequence:2,checkpointSha256:createHash('sha256').update(bytes).digest('hex'),archiveKeyIds:['archive-v1'],ledgerKeyIds:['ledger-v1']};
test('external latest checkpoint binds ciphertext, signing/encryption key references and post-snapshot ledger cutoff',()=>{
 assert.equal(verifyRecoveryCheckpoint(bytes,witness,expected,now).sequence,2);
 for(const modified of [{sequence:1},{ledgerSha256:'4'.repeat(64)},{archiveKeyId:'other'},{issuedAtMs:now-2000}]){
  const bad=Buffer.from(JSON.stringify({...checkpoint,...modified}));assert.throws(()=>verifyRecoveryCheckpoint(bad,witness,expected,now));
  const substituted={...witness,checkpointSha256:createHash('sha256').update(bad).digest('hex')};assert.throws(()=>verifyRecoveryCheckpoint(bad,substituted,expected,now));
 }
});
test('missing witness/checkpoint, expired approvals and lost or unknown key references fail closed',()=>{
 assert.throws(()=>verifyRecoveryCheckpoint(undefined,witness,expected,now));assert.throws(()=>verifyRecoveryCheckpoint(bytes,undefined,expected,now));
 assert.throws(()=>verifyRecoveryCheckpoint(bytes,witness,expected,now+2*3600e3));assert.throws(()=>verifyRecoveryCheckpoint(bytes,{...witness,archiveKeyIds:[]},expected,now));assert.throws(()=>verifyRecoveryCheckpoint(bytes,{...witness,ledgerKeyIds:[]},expected,now));
});
