import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, openSync, closeSync, writeFileSync, fsyncSync, readFileSync, unlinkSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { EncryptedPairingStore } from './pairing-store.ts'

const SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  'Add-Type -AssemblyName System.Security',
  '$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json',
  '$body = [Convert]::FromBase64String($payload.body)',
  '$entropy = [Text.Encoding]::UTF8.GetBytes("PHOENIX-Mobile-pairing-v1")',
  '$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser',
  'if ($payload.mode -eq "protect") { $out = [System.Security.Cryptography.ProtectedData]::Protect($body,$entropy,$scope) }',
  'elseif ($payload.mode -eq "unprotect") { $out = [System.Security.Cryptography.ProtectedData]::Unprotect($body,$entropy,$scope) }',
  'else { throw "Invalid operation" }',
  '[Console]::Out.Write([Convert]::ToBase64String($out))',
].join('\n')
function check(ok:unknown):asserts ok { if(!ok)throw Error('Mobile secure persistence unavailable') }
export function rememberedPairingAvailable():boolean{return process.platform==='win32'}

function dpapi(mode:'protect'|'unprotect',body:Buffer):Promise<Buffer>{
  check(rememberedPairingAvailable())
  return new Promise((resolve,reject)=>{
    const exe=join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
    const child=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(SCRIPT,'utf16le').toString('base64')],
      { windowsHide:true,stdio:['pipe','pipe','ignore'],shell:false })
    let result='',done=false
    const finish=(error?:Error)=>{
      if(done)return;done=true;clearTimeout(timer)
      if(error){reject(error);return}
      if(!/^[A-Za-z0-9+/=]+$/u.test(result.trim())){reject(Error('Mobile secure persistence unavailable'));return}
      resolve(Buffer.from(result.trim(),'base64'))
    }
    const timer=setTimeout(()=>{child.kill();finish(Error('Mobile secure persistence unavailable'))},10000)
    child.stdout.on('data',(chunk:Buffer)=>{result+=chunk.toString('utf8');if(result.length>32768){child.kill();finish(Error('Mobile secure persistence unavailable'))}})
    child.once('error',()=>finish(Error('Mobile secure persistence unavailable')))
    child.once('close',code=>finish(code===0?undefined:Error('Mobile secure persistence unavailable')))
    child.stdin.on('error',()=>finish(Error('Mobile secure persistence unavailable')))
    child.stdin.end(JSON.stringify({ mode,body:body.toString('base64') }))
  })
}

/** Separate durable opt-in marker; a failure reading encrypted state must not imply consent. */
function markerPath(directory:string):string{
  check(isAbsolute(directory))
  const root=join(directory,'remembered-v1')
  if(existsSync(root)){
    for(const path of [directory,root]){const info=lstatSync(path);check(info.isDirectory()&&!info.isSymbolicLink())}
  }
  return join(root,'opt-in-v1')
}
export function rememberedOptIn(directory:string):boolean{
  const path=markerPath(directory)
  if(!existsSync(path))return false
  const info=lstatSync(path);check(info.isFile()&&!info.isSymbolicLink()&&info.size===2)
  return readFileSync(path,'utf8')==='1\n'
}
export function enableRemembered(directory:string):void{
  const path=markerPath(directory)
  const fd=openSync(path,'wx',0o600)
  try{writeFileSync(fd,'1\n');fsyncSync(fd)}finally{closeSync(fd)}
}
export function disableRemembered(directory:string):void{
  const path=markerPath(directory)
  if(existsSync(path)){const info=lstatSync(path);check(info.isFile()&&!info.isSymbolicLink());unlinkSync(path)}
}

/** Open remembered state only under the explicit owner profile, never silently provision during boot. */
export async function openRememberedStore(directory:string,create=false):Promise<EncryptedPairingStore|undefined>{
  check(isAbsolute(directory))
  if(!rememberedPairingAvailable())return undefined
  const root=join(directory,'remembered-v1')
  if(!existsSync(root)){
    if(!create)return undefined
    mkdirSync(root,{ recursive:true,mode:0o700 })
  }
  for(const path of [directory,root]){
    const info=lstatSync(path);check(info.isDirectory()&&!info.isSymbolicLink())
  }
  const keyPath=join(root,'key.dpapi'),dbPath=join(root,'pairings.sqlite')
  let key:Buffer
  if(existsSync(keyPath)){
    const info=lstatSync(keyPath);check(info.isFile()&&!info.isSymbolicLink()&&info.size>0&&info.size<=16384)
    if(!create&&!existsSync(dbPath))throw Error('Mobile secure persistence unavailable')
    key=await dpapi('unprotect',readFileSync(keyPath))
  }else{
    check(!existsSync(dbPath))
    if(!create)return undefined
    key=randomBytes(32)
    try{
      const sealed=await dpapi('protect',key)
      const fd=openSync(keyPath,'wx',0o600)
      try{writeFileSync(fd,sealed);fsyncSync(fd)}finally{closeSync(fd)}
    }catch(error){key.fill(0);throw error}
  }
  try{check(key.length===32);return new EncryptedPairingStore(dbPath,key)}finally{key.fill(0)}
}
