import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp,writeFile,unlink,rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readEmbeddedStatus,verifyEmbeddedBinary } from '../src/embedded-node.ts'

void test('status exposes only the official login and a private running address',()=>{
  assert.deepEqual(readEmbeddedStatus({ State:'Running',Address:'100.70.1.2',LoginURL:'' }),{ state:'Running',address:'100.70.1.2',ready:true })
  assert.deepEqual(readEmbeddedStatus({ State:'NeedsLogin',Address:'',LoginURL:'https://login.tailscale.com/a/test',secret:'not output' }),{ state:'NeedsLogin',ready:false,loginUrl:'https://login.tailscale.com/a/test' })
  for(const url of ['https://login.tailscale.com.evil.example/a/t','http://login.tailscale.com/a/t','https://user@login.tailscale.com/a/t','https://login.tailscale.com:123/a/t']) assert.equal(readEmbeddedStatus({ State:'NeedsLogin',LoginURL:url }).loginUrl,undefined)
  assert.equal(readEmbeddedStatus({ State:'Running',Address:'8.8.8.8' }).ready,false)
  assert.equal(readEmbeddedStatus({ State:'Running',Address:'192.168.1.2' }).ready,false)
  assert.equal(readEmbeddedStatus({ State:'NeedsLogin',Address:'100.70.1.2' }).ready,false)
})
void test('native helper must be an exact packaged binary with a pinned digest',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'phoenix-native-verify-'))
  const file=join(dir,'fixture.exe'),bytes=Buffer.from('fixture-only')
  try{
    await writeFile(file,bytes)
    const sha=createHash('sha256').update(bytes).digest('hex')
    assert.equal(await verifyEmbeddedBinary(file,sha),file)
    await assert.rejects(verifyEmbeddedBinary(file,'0'.repeat(64)))
    await assert.rejects(verifyEmbeddedBinary('fixture.exe',sha))
  }finally{await unlink(file);await rmdir(dir)}
})
