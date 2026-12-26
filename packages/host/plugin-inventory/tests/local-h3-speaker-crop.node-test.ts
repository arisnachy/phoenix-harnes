import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { findH3SpeakerCrop } from '../src/local-h3-local-vision.ts'

const selectedModelId = 'strata:qwen4-test'
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000004000000040008060000001f15c489', 'hex')
const input = { png, sha: createHash('sha256').update(png).digest('hex'), speaker: 'Ana', traits: 'Adult, green coat and blue ribbon.' }
const manager = {
  snapshot: () => ({ phase: 'running', selectedModelId }),
  selectedModelMetadata: () => ({ backend: 'strata', id: selectedModelId, vision: true }),
  waitForMediaRestore: async () => {},
}
const common = { baseURL: 'http://127.0.0.1:17842/v1', manager, mediaLeaseReleased: () => true }
const answer = (content: object): typeof fetch => async () =>
  Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] })
const signal = new AbortController().signal
const proof={ sameIdentity:true,face:'visible',otherPeople:false,portrait:true }
const unique={ match:'unique',speaker:'Ana',visiblePeople:1,identity:'match',face:'visible',otherPeopleInBox:false,coordinateSystem:'pixels',box:[102,204,308,615] }

test('only returns a CPU crop of the original group image at an exact bounded, unambiguous box', async () => {
  let calls=0
  const result = await findH3SpeakerCrop(input, { ...common, fetcher: async()=>answer(++calls===1?unique:proof)('',{}),
    cropPng: async (original, rect) => {
      assert.equal(original, png)
      assert.deepEqual(rect, { left: 102, top: 204, width: 206, height: 411 })
      const crop = Buffer.from(png)
      crop.writeUInt32BE(rect.width, 16); crop.writeUInt32BE(rect.height, 20)
      return crop
    } }, signal)
  assert.equal(result?.speaker, 'Ana')
  assert.equal(result?.sourceSha, input.sha)
})

test('does not crop ambiguous, ungrounded, other-person or scene-wide results', async () => {
  for (const data of [
    { ...unique, match: 'ambiguous' },
    { ...unique, speaker: 'Otra' },
    { ...unique, box: [-1,204,308,615] },
    { ...unique, box: [0,0,1024,1024] },
  ]) {
    let attempts = 0
    assert.equal(await findH3SpeakerCrop(input, { ...common, fetcher: answer(data),
      cropPng: async () => { attempts++; return png } }, signal), undefined)
    assert.equal(attempts, 0)
  }
})

test('pixel schema is corrected once; ambiguous identity never triggers a new guess',async()=>{
  const cropPng=async (_original:Buffer,rect:{ width:number;height:number })=>{
    const crop=Buffer.from(png);crop.writeUInt32BE(rect.width,16);crop.writeUInt32BE(rect.height,20);return crop
  }
  let calls=0,diagnostic=''
  const fetcher:typeof fetch=async(_url,options)=>{
    calls++
    const body=JSON.parse(String(options?.body))
    if(calls===3)return answer(proof)('',{})
    assert.match(body.messages[0].content,/1024.*1024/u)
    if(calls===2)assert.match(body.messages[0].content,/Corrección/u)
    return answer(calls===1?{ ...unique,box:[.1,.2,.3,.6] }:unique)('',{})
  }
  const result=await findH3SpeakerCrop(input,{ ...common,fetcher,cropPng,onDiagnostic:(r)=>{diagnostic=r} },signal)
  assert.equal(calls,3);assert.ok(result);assert.equal(diagnostic,'')
  calls=0
  const unresolved=await findH3SpeakerCrop(input,{ ...common,fetcher:async()=>{calls++;return answer({ ...unique,match:'ambiguous' })('',{})},
    cropPng,onDiagnostic:(r)=>{diagnostic=r} },signal)
  assert.equal(unresolved,undefined);assert.equal(calls,1);assert.match(diagnostic,/ambigua/u)
})

test('only an explicitly verified sole actor can use a larger distinct crop',async()=>{
  for(const mode of ['sole','multiple','uncertain'] as const){
    let calls=0,crops=0,diagnostic=''
    const fetcher:typeof fetch=async()=>{
      calls++
      if(calls===1)return answer({ ...unique,visiblePeople:mode==='multiple'?2:1,box:[70,70,950,950] })('',{})
      return answer({ sameIdentity:mode==='sole',face:'visible',otherPeople:false,portrait:true })('',{})
    }
    const result=await findH3SpeakerCrop(input,{ ...common,fetcher,onDiagnostic:(r)=>{diagnostic=r},
      cropPng:async(_original,rect)=>{crops++
        const crop=Buffer.from(png);crop.writeUInt32BE(rect.width,16);crop.writeUInt32BE(rect.height,20);return crop} },signal)
    assert.equal(!!result,mode==='sole')
    assert.equal(calls,mode==='multiple'?1:2)
    assert.equal(crops,mode==='multiple'?0:1)
    if(mode!=='sole')assert.ok(diagnostic)
    else assert.notEqual(result?.sha,input.sha)
  }
})

test('localized pixel box is not evidence of portrait: wrong actual crop is never returned', async()=>{
  let calls=0
  const result=await findH3SpeakerCrop(input,{ ...common,
    fetcher:async()=>answer(++calls===1?unique:{ sameIdentity:false,face:'unclear',otherPeople:false,portrait:false })('',{}),
    cropPng:async(_original,rect)=>{
      const crop=Buffer.from(png);crop.writeUInt32BE(rect.width,16);crop.writeUInt32BE(rect.height,20);return crop
    },
  },signal)
  assert.equal(result,undefined)
  assert.equal(calls,2)
})

test('wrong coordinate space uses one smaller actual image then maps back to native and verifies the crop',async()=>{
  let calls=0, resized=0
  const rects:unknown[]=[]
  const result=await findH3SpeakerCrop(input,{ ...common,
    fetcher:async(_url,opts)=>{
      calls++
      const body=JSON.parse(String(opts?.body))
      if(calls===3)assert.match(body.messages[0].content,/768 x 768/)
      return answer(calls===1?unique:calls===2?{ ...proof,face:'unclear',portrait:false }:calls===3?{ ...unique,box:[160,150,310,410] }:proof)('',{})
    },
    resizePng:async(source,w,h)=>{
      assert.equal(source,png);resized++;const b=Buffer.from(source);b.writeUInt32BE(w,16);b.writeUInt32BE(h,20);return b
    },
    cropPng:async(source,rect)=>{
      assert.equal(source,png);rects.push(rect);const b=Buffer.from(png)
      b.writeUInt32BE(rect.width,16);b.writeUInt32BE(rect.height,20);return b
    },
  },signal)
  assert.equal(calls,4);assert.equal(resized,1)
  assert.deepEqual(rects[1],{ left:213,top:200,width:201,height:347 })
  assert.deepEqual(result?.rect,rects[1]);assert.equal(result?.sourceSha,input.sha)
})

test('coordinate-free tile fallback uses actual crops and exact label, then independently verifies selection',async()=>{
  let calls=0,composites=0
  const rects:unknown[]=[]
  const sheet=Buffer.from(png);sheet.writeUInt32BE(800,16);sheet.writeUInt32BE(800,20)
  const result=await findH3SpeakerCrop(input,{ ...common,
    fetcher:async(_url,opts)=>{
      calls++
      const body=JSON.parse(String(opts?.body))
      if(calls===3){assert.match(body.messages[0].content,/paneles/);return answer({ match:'unique',speaker:'Ana',tile:'B' })('',{})}
      return answer(calls===1?{ ...unique,visiblePeople:2 }:calls===2?{ ...proof,portrait:false }:proof)('',{})
    },
    cropPng:async(source,rect)=>{
      assert.equal(source,png);rects.push(rect)
      const b=Buffer.from(png)
      b.writeUInt32BE(rect.width,16);b.writeUInt32BE(rect.height,20);return b
    },
    composeContactSheet:async (panels,_signal,maxPanel)=>{composites++;assert.equal(maxPanel,600);assert.deepEqual(panels.map(p=>p.label),['A','B','C']);return sheet},
  },signal)
  assert.equal(calls,4);assert.equal(composites,1);assert.equal(rects.length,4)
  assert.deepEqual(result?.rect,rects[2]);assert.equal(result?.visiblePeople,2)
})

test('tile fallback rejects invalid labels, ambiguity and the wrong selected portrait without further requests',async()=>{
  for(const mode of ['invalid','ambiguous','wrong-portrait'] as const){
    let calls=0
    const result=await findH3SpeakerCrop(input,{ ...common,
      fetcher:async()=>{
        calls++
        if(calls===1)return answer({ ...unique,visiblePeople:2 })('',{})
        if(calls===3)return answer({ match:mode==='ambiguous'?'ambiguous':'unique',speaker:'Ana',tile:mode==='invalid'?'D':'B' })('',{})
        return answer({ ...proof,sameIdentity:false })('',{})
      },
      cropPng:async(_source,rect)=>{
        const b=Buffer.from(png)
        b.writeUInt32BE(rect.width,16);b.writeUInt32BE(rect.height,20);return b
      },
      composeContactSheet:async()=>png,
      resizePng:async()=>{throw Error('must never return to coordinate guess')},
    },signal)
    assert.equal(result,undefined)
    assert.equal(calls,mode==='wrong-portrait'?4:3)
  }
})

test('an oversized but uniquely identified face may recover via verified native tiles without redrawing the scene',async()=>{
  let calls=0,composites=0
  const rects:unknown[]=[]
  const sheet=Buffer.from(png);sheet.writeUInt32BE(800,16);sheet.writeUInt32BE(800,20)
  const result=await findH3SpeakerCrop(input,{ ...common,
    fetcher:async(_url,opts)=>{
      calls++
      const body=JSON.parse(String(opts?.body))
      if(calls===2){assert.match(body.messages[0].content,/paneles/);return answer({ match:'unique',speaker:'Ana',tile:'A' })('',{})}
      return answer(calls===1?{ ...unique,visiblePeople:2,box:[120,40,700,1000] }:proof)('',{})
    },
    cropPng:async(source,rect)=>{
      assert.equal(source,png);rects.push(rect)
      const b=Buffer.from(png)
      b.writeUInt32BE(rect.width,16);b.writeUInt32BE(rect.height,20);return b
    },
    composeContactSheet:async (panels)=>{composites++;assert.deepEqual(panels.map(p=>p.label),['A','B','C']);return sheet},
  },signal)
  assert.equal(calls,3);assert.equal(composites,1);assert.equal(rects.length,3)
  assert.deepEqual(result?.rect,rects[0]);assert.equal(result?.sourceSha,input.sha)
})

test('a single returning actor at the side of an approved frame retains full portrait height and physical count',async()=>{
  let calls=0
  const rects:{ left:number;top:number;width:number;height:number }[]=[]
  const result=await findH3SpeakerCrop({ ...input,canonical:png },{ ...common,
    fetcher:async()=>{
      calls++
      return answer(calls===1?unique:calls===2?{ ...proof,portrait:false }:calls===3?{ match:'unique',speaker:'Ana',tile:'B' }:proof)('',{})
    },
    cropPng:async(source,rect)=>{
      assert.equal(source,png);rects.push(rect)
      const b=Buffer.from(png)
      b.writeUInt32BE(rect.width,16);b.writeUInt32BE(rect.height,20);return b
    },
    composeContactSheet:async()=>png,
  },signal)
  assert.ok(result)
  assert.equal(result.visiblePeople,1)
  assert.equal(result.rect.left,1024-Math.ceil(1024*.56))
  assert.equal(result.rect.height,Math.ceil(1024*.86))
  assert.equal(result.sourceSha,input.sha)
  assert.equal(calls,4)
})

test('a sole canonically identified actor can be checked as one real crop when overlapping panel labels are ambiguous',async()=>{
  let calls=0
  const result=await findH3SpeakerCrop({ ...input,canonical:png },{ ...common,
    fetcher:async()=>answer(++calls===1?unique:calls===2?{ ...proof,portrait:false }:calls===3?{ match:'ambiguous',speaker:'Ana',tile:null }:proof)('',{}),
    cropPng:async(_source,rect)=>{const b=Buffer.from(png)
      b.writeUInt32BE(rect.width,16);b.writeUInt32BE(rect.height,20);return b},
    composeContactSheet:async()=>png,
  },signal)
  assert.ok(result);assert.equal(result.sourceSha,input.sha);assert.equal(result.visiblePeople,1);assert.equal(calls,4)
})
test('sole-actor overlap cannot accept an independently rejected crop or use previous actions as traits',async()=>{
  for(const mode of ['wrong-identity','other-person','unclear-face'] as const){
    let calls=0
    const result=await findH3SpeakerCrop({ ...input,traits:'The actor holds a closed envelope.',canonical:png },{ ...common,
      fetcher:async(_url,opts)=>{
        calls++
        assert.doesNotMatch(String(opts?.body),/closed envelope/)
        return answer(calls===1?unique:calls===2?{ ...proof,portrait:false }:calls===3?{ match:'ambiguous',speaker:'Ana',tile:null }:{ ...proof,...(mode==='wrong-identity'?{ sameIdentity:false }:mode==='other-person'?{ otherPeople:true }:{ face:'unclear' }) })('',{})
      },
      cropPng:async(_source,rect)=>{const b=Buffer.from(png)
        b.writeUInt32BE(rect.width,16);b.writeUInt32BE(rect.height,20);return b},
      composeContactSheet:async()=>png,
    },signal)
    assert.equal(result,undefined);assert.equal(calls,4)
  }
})

test('two-person reference fallback isolates each half before independent portrait proof',async()=>{
  const group=Buffer.from(png);group.writeUInt32BE(1536,16);group.writeUInt32BE(1024,20)
  const sourceSha=createHash('sha256').update(group).digest('hex')
  let calls=0
  const rects:{ left:number;top:number;width:number;height:number }[]=[]
  const result=await findH3SpeakerCrop({ ...input,png:group,sha:sourceSha },{ ...common,
    fetcher:async()=>{
      calls++
      if(calls===1)return answer({ ...unique,visiblePeople:2,box:[450,150,750,650] })('',{})
      if(calls===2)return answer({ ...proof,otherPeople:true,portrait:false })('',{})
      if(calls===3)return answer({ match:'unique',speaker:'Ana',tile:'A' })('',{})
      // A wide left tile would include the neighboring actor at x=770.
      return answer(rects[1]!.left+rects[1]!.width<=768?proof:{ ...proof,otherPeople:true,portrait:false })('',{})
    },
    cropPng:async(source,rect)=>{assert.equal(source,group);rects.push(rect)
      const b=Buffer.from(group);b.writeUInt32BE(rect.width,16);b.writeUInt32BE(rect.height,20);return b},
    composeContactSheet:async()=>png,
  },signal)
  assert.ok(result)
  assert.equal(result.sourceSha,sourceSha)
  assert.equal(result.visiblePeople,2)
  assert.equal(calls,4)
  assert.ok(rects[1]!.left+rects[1]!.width<=768)
  assert.ok(rects[2]!.left>=768)
})


test('native mouth detail can resolve an ambiguous two-person frame by independent canonical half proofs',async()=>{
  for(const mode of ['one','both','neither'] as const){
    let calls=0
    const result=await findH3SpeakerCrop({ ...input,canonical:png,temporalDetail:true },{ ...common,
      fetcher:async()=>{
        calls++
        if(calls===1)return answer({ ...unique,match:'ambiguous',visiblePeople:2,box:null })('',{})
        if(calls===2)return answer({ match:'ambiguous',speaker:'Ana',tile:null })('',{})
        return answer({ ...proof,sameIdentity:mode==='both'||(mode==='one'&&calls===3) })('',{})
      },
      cropPng:async(_source,rect)=>{const b=Buffer.from(png)
        b.writeUInt32BE(rect.width,16);b.writeUInt32BE(rect.height,20);b[29]=rect.left&255;return b},
      composeContactSheet:async()=>png,
    },signal)
    assert.equal(Boolean(result),mode==='one')
    assert.equal(calls,mode==='neither'?6:4)
    if(result){assert.equal(result.rect.left,0);assert.equal(result.sourceSha,input.sha);assert.equal(result.visiblePeople,2)}
  }
})
test('native temporal proof uses tighter actual crops when the wider panels cannot verify a profile face',async()=>{
  for(const match of ['ambiguous','unique'] as const){
    let calls=0
    const rects:{ left:number;top:number;width:number;height:number }[]=[]
    const result=await findH3SpeakerCrop({ ...input,canonical:png,temporalDetail:true },{ ...common,
      fetcher:async()=>{
        calls++
        if(calls===1)return answer({ ...unique,match:'ambiguous',visiblePeople:2,box:null })('',{})
        if(calls===2)return answer({ match,speaker:'Ana',tile:match==='unique'?'A':null })('',{})
        const good=calls===(match==='unique'?4:5)
        return answer({ ...proof,sameIdentity:good })('',{})
      },
      cropPng:async(source,rect)=>{assert.equal(source,png);rects.push(rect)
        const b=Buffer.from(png)
        b.writeUInt32BE(rect.width,16);b.writeUInt32BE(rect.height,20);b[29]=rect.left&255;return b},
      composeContactSheet:async()=>png,
    },signal)
    assert.ok(result);assert.equal(result.sourceSha,input.sha);assert.equal(result.visiblePeople,2)
    assert.ok(result.rect.width<rects[0]!.width);assert.ok(result.rect.left>0)
  }
})


test('isolates a uniquely located speaker when both actors occupy the same side panel',async()=>{
  let calls=0
  const rects:Array<{ left:number;top:number;width:number;height:number }>=[]
  const result=await findH3SpeakerCrop(input,{ ...common,
    fetcher:async()=>{
      calls++
      if(calls===1)return answer({ ...unique,visiblePeople:2,box:[20,10,440,700] })('',{})
      if(calls===2)return answer({ ...proof,otherPeople:true,portrait:false })('',{})
      if(calls===3)return answer({ match:'unique',speaker:'Ana',tile:'A' })('',{})
      if(calls===4)return answer({ ...proof,otherPeople:true,portrait:false })('',{})
      return answer(calls===5?proof:{ ...proof,sameIdentity:false,face:'unclear',portrait:false })('',{})
    },
    cropPng:async(source,rect)=>{
      assert.equal(source,png)
      rects.push(rect)
      const b=Buffer.from(png)
      b.writeUInt32BE(rect.width,16);b.writeUInt32BE(rect.height,20)
      b[24]=rects.length
      return b
    },
    composeContactSheet:async()=>png,
  },signal)
  assert.ok(result)
  assert.equal(result.sourceSha,input.sha)
  assert.equal(result.visiblePeople,2)
  assert.ok(result.rect.width<rects[1]!.width)
  assert.ok(result.rect.height<rects[1]!.height)
  assert.equal(calls,8)
})


test('compares overlapping positive portraits and accepts only a complete view of the same actor',async()=>{
  for(const sameSubject of [true,false]){
    let calls=0,boards=0
    const rects:Array<{ left:number;top:number;width:number;height:number }>=[]
    const result=await findH3SpeakerCrop(input,{ ...common,
      fetcher:async()=>{
        calls++
        if(calls===1)return answer({ ...unique,visiblePeople:2,box:[20,10,440,700] })('',{})
        if(calls===2||calls===4)return answer({ ...proof,otherPeople:true,portrait:false })('',{})
        if(calls===3)return answer({ match:'unique',speaker:'Ana',tile:'A' })('',{})
        if(calls===5||calls===6||calls===10)return answer(proof)('',{})
        if(calls===9)return answer({ speaker:'Ana',sameSubject,fullHead:true,tile:'A' })('',{})
        return answer({ ...proof,sameIdentity:false,face:'unclear',portrait:false })('',{})
      },
      cropPng:async(source,rect)=>{
        assert.equal(source,png);rects.push(rect)
        const b=Buffer.from(png);b.writeUInt32BE(rect.width,16);b.writeUInt32BE(rect.height,20);b[24]=rects.length;return b
      },
      composeContactSheet:async(panels)=>{
        boards++
        assert.deepEqual(panels.map(p=>p.label),boards===1?['A','B','C']:['A','B'])
        return png
      },
    },signal)
    assert.equal(!!result,sameSubject)
    if(result)assert.deepEqual(result.rect,rects[4])
    assert.equal(calls,sameSubject?10:9)
  }
})

test('native temporal detail in a crowd resolves invalid coordinates with a bounded grid and separate geometric proof',async()=>{
  for(const complete of [true,false]){
    let calls=0,boards=0
    const rects:Array<{ left:number;top:number;width:number;height:number }>=[]
    const result=await findH3SpeakerCrop({ ...input,canonical:png,temporalDetail:true },{ ...common,
      fetcher:async()=>{
        calls++
        if(calls<=2)return answer({ ...unique,visiblePeople:4,box:[250,290,400,1200] })('',{})
        if(calls===3)return answer({ match:'unique',speaker:'Ana',tile:'B' })('',{})
        if(calls===4)return answer(proof)('',{})
        if(calls===5)return answer({ visiblePeople:complete?1:2,eyesVisible:complete,chinVisible:true,
          crownVisible:complete,backgroundAbove:complete,decision:complete?'complete':'incomplete' })('',{})
        return answer({ match:'ambiguous',speaker:'Ana',tile:null })('',{})
      },
      cropPng:async(source,rect)=>{
        assert.equal(source,png);rects.push(rect)
        const b=Buffer.from(png);b.writeUInt32BE(rect.width,16);b.writeUInt32BE(rect.height,20);b[24]=rects.length
        return b
      },
      composeContactSheet:async(panels)=>{boards++;assert.deepEqual(panels.map(p=>p.label),['A','B','C','D','E']);return png},
    },signal)
    assert.equal(Boolean(result),complete)
    assert.equal(boards,complete?1:2)
    assert.equal(calls,complete?5:6)
    assert.equal(rects.length,complete?5:10)
    if(result){assert.deepEqual(result.rect,{ left:197,top:0,width:235,height:697 });assert.equal(result.visiblePeople,4)}
  }
})
