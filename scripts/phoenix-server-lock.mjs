import { DatabaseSync } from 'node:sqlite'
import { closeSync,openSync } from 'node:fs'
/** A separate rollback-journal database holds a process lifetime exclusive
 * lock; the OS releases it on crash. The data directory must be private and
 * local, not a network share, and all server launchers must honor this lock. */
export function acquireServerLock(path){
  try{closeSync(openSync(path,'wx',0o600))}catch(e){if(e.code!=='EEXIST')throw e}
  const db=new DatabaseSync(path)
  try{
    db.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE;')
  }catch(error){db.close();throw new Error('server data directory already in use',{cause:error})}
  let closed=false
  return ()=>{if(!closed){closed=true;try{db.exec('ROLLBACK')}finally{db.close()}}}
}
