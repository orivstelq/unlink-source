/** External operator witness binding. Not a new signing scheme or durable witness store. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
// Keep the custody verifier independent of provider/CLI modules when bundled.
function object(value:unknown):Record<string,unknown>{assert.ok(value&&typeof value==='object'&&!Array.isArray(value));return value as Record<string,unknown>;}
export type RecoveryWitness={sequence:number;checkpointSha256:string;archiveKeyIds:string[];ledgerKeyIds:string[]};
export type RecoveryCheckpoint={version:1;run:string;sequence:number;previousSha256:string|null;manifestSha256:string;ledgerSha256:string;archiveKeyId:string;ledgerKeyId:string;issuedAtMs:number;expiresAtMs:number};
export function verifyRecoveryCheckpoint(bytes:Buffer|undefined,witness:RecoveryWitness|undefined,expected:{run:string;manifestSha256:string;ledgerSha256:string;snapshotCompletedAtMs:number},now=Date.now()):RecoveryCheckpoint{
 try{
  assert.ok(bytes&&witness&&bytes.length<16384);assert.match(witness.checkpointSha256,/^[a-f0-9]{64}$/);assert.ok(Number.isSafeInteger(witness.sequence)&&witness.sequence>0);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),witness.checkpointSha256);
  const c=object(JSON.parse(bytes.toString()));assert.deepEqual(Object.keys(c).sort(),['version','run','sequence','previousSha256','manifestSha256','ledgerSha256','archiveKeyId','ledgerKeyId','issuedAtMs','expiresAtMs'].sort());
  assert.equal(c.version,1);assert.equal(c.run,expected.run);assert.match(String(c.run),/^[a-f0-9]{12}$/);assert.equal(c.sequence,witness.sequence);
  assert.ok(c.previousSha256===null||typeof c.previousSha256==='string'&&/^[a-f0-9]{64}$/.test(c.previousSha256));
  for(const key of ['manifestSha256','ledgerSha256'] as const){assert.match(String(c[key]),/^[a-f0-9]{64}$/);assert.equal(c[key],expected[key]);}
  for(const key of ['archiveKeyId','ledgerKeyId'])assert.match(String(c[key]),/^[a-zA-Z0-9-]{1,64}$/);
  assert.ok(Array.isArray(witness.archiveKeyIds)&&witness.archiveKeyIds.includes(String(c.archiveKeyId)));assert.ok(Array.isArray(witness.ledgerKeyIds)&&witness.ledgerKeyIds.includes(String(c.ledgerKeyId)));
  assert.ok(Number.isFinite(c.issuedAtMs)&&Number.isFinite(c.expiresAtMs)&&Number.isFinite(now)&&Number.isFinite(expected.snapshotCompletedAtMs));
  assert.ok(Number(c.issuedAtMs)>=expected.snapshotCompletedAtMs&&Number(c.issuedAtMs)<=now&&now<Number(c.expiresAtMs)&&Number(c.expiresAtMs)-Number(c.issuedAtMs)<=24*3600e3);
  return c as RecoveryCheckpoint;
 }catch{throw Error('RECOVERY_CUSTODY_BLOCKED: current independent witness, artifact binding or key reference unavailable');}
}
