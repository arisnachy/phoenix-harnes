import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { ExpertSpec, ExpertAsset, ExpertAssetResult, ExpertCapability, ExpertRequest } from './contracts.ts'

// Fixed release identities. Local SHA pins (not publisher checksums) are explicitly labeled.
export const expertCatalog: readonly ExpertSpec[] = [
  {
    'id': 'anatomy-segment',
    'backend': 'totalsegmentator',
    'assets': [
      {
        'directory': 'TotalSegmentator',
        'file': 'Dataset291_TotalSegmentator_part1_organs_1559subj.zip',
        'bytes': 233742255,
        'sha256': '2cde8e6bcfb5b6a02183648a7036c3d6b28bc854576f8e1c34fbd6b4dd5c6c5b',
        'revision': 'wasserth/TotalSegmentator@v2.0.0-weights',
        'provenance': 'local-sha256',
      },
      {
        'directory': 'TotalSegmentator',
        'file': 'Dataset292_TotalSegmentator_part2_vertebrae_1532subj.zip',
        'bytes': 234050721,
        'sha256': '60606af6777eaa7c4fc923d24d9cc7defcd1037ee7bacdb4af9eccfabab9c90a',
        'revision': 'wasserth/TotalSegmentator@v2.0.0-weights',
        'provenance': 'local-sha256',
      },
      {
        'directory': 'TotalSegmentator',
        'file': 'Dataset293_TotalSegmentator_part3_cardiac_1559subj.zip',
        'bytes': 234190318,
        'sha256': 'efd6398f73cbcc86d42e1e676009b924b00ccb601a6d82eb8e9a54560c6e7259',
        'revision': 'wasserth/TotalSegmentator@v2.0.0-weights',
        'provenance': 'local-sha256',
      },
      {
        'directory': 'TotalSegmentator',
        'file': 'Dataset294_TotalSegmentator_part4_muscles_1559subj.zip',
        'bytes': 233625081,
        'sha256': 'e28029d73a3f0cbb3dd21b86c42725262533dc28da22a522d77f8df2a4c87036',
        'revision': 'wasserth/TotalSegmentator@v2.0.0-weights',
        'provenance': 'local-sha256',
      },
      {
        'directory': 'TotalSegmentator',
        'file': 'Dataset295_TotalSegmentator_part5_ribs_1559subj.zip',
        'bytes': 234016576,
        'sha256': '95f208a7da99cd4671c94a1025d95d95cc58b33adcf053a287a8b46dc91edb5e',
        'revision': 'wasserth/TotalSegmentator@v2.0.0-weights',
        'provenance': 'local-sha256',
      },
      {
        'directory': 'TotalSegmentator',
        'file': 'Dataset850_TotalSegMRI_part1_organs_1088subj.zip',
        'bytes': 231681650,
        'sha256': '8c6249783a270e2f6a23c1d554e03f2643771309474c58225c984f5df3d27835',
        'revision': 'wasserth/TotalSegmentator@v2.5.0-weights',
        'provenance': 'local-sha256',
      },
      {
        'directory': 'TotalSegmentator',
        'file': 'Dataset851_TotalSegMRI_part2_muscles_1088subj.zip',
        'bytes': 232156399,
        'sha256': '2465a428297605e5d6d5c02e278bb619b4e4888ecbd832336fb6e1f70699c365',
        'revision': 'wasserth/TotalSegmentator@v2.5.0-weights',
        'provenance': 'local-sha256',
      },
    ],
  },
  {
    'id': 'ecg-image',
    'backend': 'llama-cpp',
    'assets': [
      {
        'directory': 'PULSE-ECG-7B',
        'file': 'PULSE-7B-Q5_K_M.gguf',
        'bytes': 4783162592,
        'sha256': 'b9ca436b26b4cbcb150d339bf634c54330fa8e48b0695ef5d0ac8fd0c2c97ce1',
        'revision': 'PULSE-ECG/PULSE-7B@3b497b425ade2717f76ba0b14202823b83668011+llama.cpp-b13726-Q5_K_M',
        'provenance': 'local-sha256',
      },
      {
        'directory': 'PULSE-ECG-7B',
        'file': 'mmproj-F16.gguf',
        'bytes': 624451200,
        'sha256': 'bdf81944c935f70f3bfde1b3e284aac5d54166889e271eb5a83f9d76fbf268b2',
        'revision': 'PULSE-ECG/PULSE-7B@3b497b425ade2717f76ba0b14202823b83668011+llama.cpp-b13726-F16',
        'provenance': 'local-sha256',
      },
    ],
  },
  {
    'id': 'music-original',
    'backend': 'acestep-cpp',
    'assets': [
      {
        'directory': 'ACE-Step-1.5',
        'file': 'Qwen3-Embedding-0.6B-Q8_0.gguf',
        'bytes': 784144960,
        'sha256': '972f23255e46adfe744a0eb9a0039f3c63988f65753b0968d776e8b27168c321',
        'revision': 'Serveurperso/ACE-Step-1.5-GGUF@666ac70204440867d8c01ba4b119cc79c95b370a',
        'provenance': 'publisher-sha256',
      },
      {
        'directory': 'ACE-Step-1.5',
        'file': 'acestep-5Hz-lm-4B-Q8_0.gguf',
        'bytes': 4457323648,
        'sha256': '972f91147a167f0c041f1b158d67985a82c0f6a852e68cdf70e46030cf08b1bc',
        'revision': 'Serveurperso/ACE-Step-1.5-GGUF@666ac70204440867d8c01ba4b119cc79c95b370a',
        'provenance': 'publisher-sha256',
      },
      {
        'directory': 'ACE-Step-1.5',
        'file': 'acestep-v15-turbo-Q8_0.gguf',
        'bytes': 2549528000,
        'sha256': '288f708a61cfc241013a98a62f98ba331f83fe34d0d3559acdd9b0f6a2f7cd6b',
        'revision': 'Serveurperso/ACE-Step-1.5-GGUF@666ac70204440867d8c01ba4b119cc79c95b370a',
        'provenance': 'publisher-sha256',
      },
      {
        'directory': 'ACE-Step-1.5',
        'file': 'vae-BF16.gguf',
        'bytes': 337420928,
        'sha256': '0599862ac5d15cd308e1d2e368373aea6c02e25ebd1737ad4a4562a0901b0ef8',
        'revision': 'Serveurperso/ACE-Step-1.5-GGUF@666ac70204440867d8c01ba4b119cc79c95b370a',
        'provenance': 'publisher-sha256',
      },
    ],
  },
]

function component(value: string): boolean {
  return value !== '.' && value !== '..' && /^[A-Za-z0-9_.-]+$/.test(value)
}
function contained(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

/** Called on explicit verification/admission, not on every chat turn. No path or file contents in public results. */
/** Cache only full digests computed by this Host process. Every use still opens
 * the exact contained file and verifies its filesystem identity and nanosecond
 * change/modify times. A changed file or expected digest always rehashes. */
export function createExpertAssetVerifier(){
  const verified=new Map<string,string>()
  let hashed=0,reused=0
  const stamp=(v:BigIntStats)=>JSON.stringify([v.dev,v.ino,v.size,v.mtimeNs,v.ctimeNs,v.birthtimeNs].map(String))
  const verify=async(root:string,asset:ExpertAsset,signal?:AbortSignal):Promise<ExpertAssetResult>=>{
    const result=(status:ExpertAssetResult['status']):ExpertAssetResult=>({ file:asset.file,status })
    signal?.throwIfAborted()
    if(!component(asset.directory)||!component(asset.file)||!asset.revision||!Number.isSafeInteger(asset.bytes)||asset.bytes<=0||!/^[a-f0-9]{64}$/.test(asset.sha256))return result('invalid')
    try{
      const base=await realpath(root)
      const target=await realpath(resolve(base,asset.directory,asset.file))
      if(!contained(base,target))return result('invalid')
      const handle=await open(target,'r')
      try{
        const before=await handle.stat({ bigint:true })
        if(!before.isFile()||before.size!==BigInt(asset.bytes))return result('invalid')
        const identity=stamp(before),key=JSON.stringify([target,asset.sha256,asset.revision])
        // Some virtual or network filesystems cannot attest stable file IDs.
        const cacheable=before.ino>0n&&before.ctimeNs>0n&&before.mtimeNs>0n
        const saved=cacheable&&verified.get(key)===identity
        if(saved){
          const after=await handle.stat({ bigint:true })
          signal?.throwIfAborted()
          if(stamp(after)!==identity||await realpath(resolve(base,asset.directory,asset.file))!==target){
            verified.delete(key);return result('invalid')
          }
          reused++
          return result('verified')
        }
        verified.delete(key)
        const hash=createHash('sha256')
        hashed++
        const stream=handle.createReadStream({ autoClose:false,signal,highWaterMark:1024*1024 })
        for await(const chunk of stream)hash.update(chunk)
        const after=await handle.stat({ bigint:true })
        signal?.throwIfAborted()
        if(stamp(after)!==identity||await realpath(resolve(base,asset.directory,asset.file))!==target)return result('invalid')
        if(hash.digest('hex')!==asset.sha256)return result('invalid')
        if(cacheable){
          if(verified.size>=256){const oldest=verified.keys().next().value;if(oldest!==undefined)verified.delete(oldest)}
          verified.set(key,identity)
        }
        return result('verified')
      }finally{await handle.close()}
    }catch(error){
      signal?.throwIfAborted()
      return result((error as NodeJS.ErrnoException).code==='ENOENT'?'missing':'invalid')
    }
  }
  return { verify,metrics:()=>({ hashed,reused }) }
}
const hostAssetVerifier=createExpertAssetVerifier()
export const verifyExpertAsset=hostAssetVerifier.verify
/** Weight integrity alone can never produce a qualified capability. Runtime qualification is Host-owned. */
export async function resolveExpertCapabilities(root: string, signal?: AbortSignal): Promise<ExpertCapability[]> {
  const capabilities: ExpertCapability[] = []
  for (const spec of expertCatalog) {
    const assets: ExpertAssetResult[] = []
    for (const asset of spec.assets) assets.push(await verifyExpertAsset(root,asset,signal))
    capabilities.push({ expertId:spec.id,assets,status:assets.every(a=>a.status === 'verified')?'downloaded':assets.some(a=>a.status === 'invalid')?'disabled':'missing' })
  }
  return capabilities
}

type Admission = { ok:true } | { ok:false;reason:string }
const deny = (reason: string): Admission => ({ ok:false,reason })

/** Admission uses Host-owned capabilities; never trust a caller's claimed qualification. */
export function validateExpertRequest(input: ExpertRequest, available: readonly ExpertCapability[]): Admission {
  if (!expertCatalog.some(x=>x.id === input.expertId)) return deny('unknown-expert')
  if (available.find(x=>x.expertId===input.expertId)?.status !== 'qualified') return deny('expert-not-qualified')
  if (typeof input.locale !== 'string' || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(input.locale)) return deny('invalid-locale')
  if (!Array.isArray(input.attachments) || input.attachments.some(a=>!a || typeof a.ref !== 'string' || !/^(?:sha256:[a-f0-9]{64}|[A-Za-z0-9_-]{1,128})$/.test(a.ref))) return deny('invalid-attachment-ref')
  const matching = input.attachments.length > 0 && input.attachments.every(a=>a.kind === input.modality)
  switch (input.expertId) {
    case 'ecg-signal':
      return deny('unknown-expert')
    case 'ecg-image':
      return input.intent==='analyze' && (input.modality==='image'||input.modality==='ecg-signal') && input.attachments.length===1 && matching ? { ok:true }:deny('ecg-attachment-required')
    case 'anatomy-segment':
      return input.intent==='segment' && (input.modality==='ct-volume'||input.modality==='mr-volume') && matching ? { ok:true }:deny('volume-required')
    case 'music-original':
      return input.intent==='generate-original' && input.modality==='text' && input.attachments.length===0 ? { ok:true }:deny('original-music-request-required')
    case 'medgemma-fast':
    case 'medgemma-image':
      return deny('unknown-expert')
  }
}
