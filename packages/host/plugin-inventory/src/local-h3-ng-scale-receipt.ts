import { createHash } from 'node:crypto'
export const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
export const hex=/^[a-f0-9]{64}$/u
export const uuid=/^[a-f0-9-]{36}$/u
export const same=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b
export interface ScaleCandidateReceipt {
  state:string
  verifiedMaster:boolean
  requiresIndependentQA:boolean
  job:string
  fullReceiptSha:string
  profileSha:string
  assetProofSha:string
  master:string
  rawMaster:string
  exactMasterSha:string
  rawMasterSha:string
  technical:{ videoFrames:number;audioSamples:number }
  rawTechnical:{ videoFrames:number;audioSamples:number }
}
