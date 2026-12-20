import { createHash,randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat,readFile,rename,unlink,writeFile } from 'node:fs/promises';

function fingerprint(s) {
 return [s.dev,s.ino,s.size,s.birthtimeNs,s.mtimeNs,s.ctimeNs].join(':');
}
async function load(cache) {
 try {
  const st=await lstat(cache);
  if(!st.isFile() || st.isSymbolicLink() || st.size>65536) return {};
  const value=JSON.parse(await readFile(cache,'utf8'));
  if(value?.version===1 && value.files && typeof value.files==='object') return value.files;
 } catch { /* A missing or invalid receipt means full verification below. */ }
 return {};
}
export async function verifyAssets(assets,cache,signal) {
 signal.throwIfAborted();
 const stored=await load(cache);
 const files=Object.create(null);
 let verified=0,reused=0;
 for(const {file,size,expected} of assets){
  signal.throwIfAborted();
  const before=await lstat(file,{bigint:true});
  if(!before.isFile() || before.isSymbolicLink() || before.size!==BigInt(size))
    throw new Error('Archivo de modelo incompleto: '+file);
  const stamp=fingerprint(before);
  const receipt=Object.hasOwn(stored,file)?stored[file]:undefined;
  if(before.ino!==0n && receipt?.stamp===stamp && receipt.expected===expected){
   reused++;
  } else {
   const hash=createHash('sha256');
   for await(const chunk of createReadStream(file,{signal,highWaterMark:8*1024*1024})) hash.update(chunk);
   if(hash.digest('hex')!==expected || fingerprint(await lstat(file,{bigint:true}))!==stamp)
      throw new Error('Archivo de modelo no verificado: '+file);
   verified++;
  }
  files[file]={stamp,expected};
 }
 signal.throwIfAborted();
 if(verified>0){
  const temp=cache+'.'+randomUUID()+'.tmp';
  try{
   await writeFile(temp,JSON.stringify({version:1,files}),{signal,flag:'wx',mode:0o600});
   await rename(temp,cache);
  } catch(e) {
   await unlink(temp).catch(()=>{});
   signal.throwIfAborted();
   // A receipt-write failure may slow the next run, but never skips validation.
  }
 }
 return {verified,reused};
}
