import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verifyAssets} from './phoenix-ref2va-verified-assets.mjs';

test('persists verification but rehashes after a same-size replacement',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ref2va-assets-'));
 const file=join(dir,'model'); const cache=join(dir,'verified.json');
 await writeFile(file,'abcd');
 const expected=createHash('sha256').update('abcd').digest('hex');
 const asset={file,expected,size:4};
 assert.deepEqual(await verifyAssets([asset],cache,new AbortController().signal),{verified:1,reused:0});
 assert.deepEqual(await verifyAssets([asset],cache,new AbortController().signal),{verified:0,reused:1});
 await writeFile(file,'abce');
 await assert.rejects(verifyAssets([asset],cache,new AbortController().signal),/no verificado/);
});
test('an unexpected receipt digest and abort never skip verification',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ref2va-assets-'));
 const file=join(dir,'model'); const cache=join(dir,'verified.json');
 await writeFile(file,'valid');
 const expected=createHash('sha256').update('valid').digest('hex');
 const asset={file,expected,size:5};
 await verifyAssets([asset],cache,new AbortController().signal);
 const old=JSON.parse(await readFile(cache,'utf8'));
 old.files[file].expected='a'.repeat(64);
 await writeFile(cache,JSON.stringify(old));
 assert.deepEqual(await verifyAssets([asset],cache,new AbortController().signal),{verified:1,reused:0});
 await assert.rejects(verifyAssets([asset],cache,AbortSignal.abort()),{name:'AbortError'});
});
