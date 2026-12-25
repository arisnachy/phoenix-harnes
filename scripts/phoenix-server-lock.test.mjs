import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireServerLock } from './phoenix-server-lock.mjs'
test('one server owns the data directory and releases it on shutdown',t=>{
  const root=mkdtempSync(join(tmpdir(),'phoenix-lock-'))
  const path=join(root,'lock.sqlite')
  const release=acquireServerLock(path)
  t.after(()=>{release();rmSync(root,{recursive:true,force:true})})
  assert.throws(()=>acquireServerLock(path),/already in use/)
  release()
  const next=acquireServerLock(path)
  next();next()
})
