import assert from 'node:assert/strict';
import test from 'node:test';
import {chmod,rm,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createNativeCertificate,nativeTLS} from '../scripts/native-https-certificate';

test('native HTTPS preparation has exact localhost identity, private files and no trust enrollment',async()=>{
 const prepared=await createNativeCertificate();
 try{
  const material=await nativeTLS(prepared.directory);assert.equal(material.manifest.ca,false);assert.match(material.manifest.trust,/NOT APPROVED/);assert.equal(material.manifest.sha256,prepared.sha256);
  await chmod(join(prepared.directory,'server.key'),0o644);await assert.rejects(nativeTLS(prepared.directory));await chmod(join(prepared.directory,'server.key'),0o600);
  const manifest=await readFile(join(prepared.directory,'manifest.json'),'utf8');await writeFile(join(prepared.directory,'manifest.json'),manifest.replace(prepared.sha256,'wrong-fingerprint'));await assert.rejects(nativeTLS(prepared.directory));
 }finally{await rm(prepared.directory,{recursive:true});}
});
