/** Local certificate preparation only. This module never changes macOS trust. */
import assert from 'node:assert/strict';
import {X509Certificate,createPrivateKey,randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,writeFile,readFile,stat,lstat,realpath,chmod,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const execute=promisify(execFile);

export async function nativeTLS(directory:string){
 const root=await realpath(directory);
 assert.equal(root,resolve(directory));assert.equal(resolve(root,'..'),resolve('.tmp'));
 assert.match(root.split('/').at(-1)!,/^native-https-[a-f0-9]{12}$/);
 assert.equal((await stat(root)).mode&0o077,0);
 for(const file of ['server.key','server.crt','manifest.json']){const info=await lstat(join(root,file));assert.ok(info.isFile()&&!info.isSymbolicLink());assert.equal(info.uid,process.getuid!());assert.equal(info.mode&0o077,0);}
 const cert=await readFile(join(root,'server.crt'),'utf8'),key=await readFile(join(root,'server.key'),'utf8');
 const x=new X509Certificate(cert),manifest=JSON.parse(await readFile(join(root,'manifest.json'),'utf8'));
 assert.equal(x.ca,false);assert.ok(x.verify(x.publicKey));assert.ok(x.checkPrivateKey(createPrivateKey(key)));
 assert.equal(x.checkIP('127.0.0.1'),'127.0.0.1');assert.equal(x.checkHost('localhost'),'localhost');
 assert.equal(x.subjectAltName,'DNS:localhost, IP Address:127.0.0.1');
 assert.ok(Date.parse(x.validFrom)<=Date.now()&&Date.parse(x.validTo)>Date.now());
 assert.ok(Date.parse(x.validTo)-Date.parse(x.validFrom)<=86400000);
 assert.equal(x.fingerprint256,manifest.sha256);assert.equal(manifest.id,root.split('-').at(-1));
 return {cert,key,manifest,root};
}

export async function createNativeCertificate(){
 assert.equal(JSON.parse(await readFile('package.json','utf8')).name,'unlinked');
 const id=randomBytes(6).toString('hex'),root=resolve('.tmp/native-https-'+id);
 await mkdir(root,{mode:0o700});
 try{
 const config=`[req]\nprompt=no\ndistinguished_name=subject\nx509_extensions=server\n[subject]\nCN=Unlink Safari localhost ${id}\n[server]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n`;
 await writeFile(join(root,'server.conf'),config,{mode:0o600});
 await execute('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','1','-config',join(root,'server.conf'),'-keyout',join(root,'server.key'),'-out',join(root,'server.crt')]);
 for(const file of ['server.key','server.crt'])await chmod(join(root,file),0o600);
 const x=new X509Certificate(await readFile(join(root,'server.crt')));
 const manifest={id,name:x.subject,sha256:x.fingerprint256,sha1:x.fingerprint,notBefore:x.validFrom,expires:x.validTo,san:x.subjectAltName,ca:x.ca,trust:'NOT APPROVED; generation is not trust enrollment',origin:'https://127.0.0.1:<owned-port>',scope:'temporary user-domain SSL policy for 127.0.0.1 only; no System Keychain'};
 await writeFile(join(root,'manifest.json'),JSON.stringify(manifest,null,2),{mode:0o600});await nativeTLS(root);
 return {directory:root,...manifest};
 }catch(error){await rm(root,{recursive:true});throw error;}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))console.log(JSON.stringify(await createNativeCertificate(),null,2));
