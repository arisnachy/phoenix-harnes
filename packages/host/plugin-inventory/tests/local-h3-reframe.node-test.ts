import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { reframeH3ApprovedPortrait } from '../src/local-h3-reframe.ts'

const python=process.env.PHOENIX_H3_TEST_PYTHON
const fixtures=()=>JSON.parse(execFileSync(python!,['-I','-c',`
import json,io,base64,numpy as np
from PIL import Image
def enc(a):
    out=io.BytesIO(); Image.fromarray(a,'RGBA').save(out,format='PNG')
    return base64.b64encode(out.getvalue()).decode()
rng=np.random.default_rng(47)
g=rng.integers(0,255,(100,160,4),dtype=np.uint8)
p=g[10:70,82:148,:].copy()
a=g.copy(); a[30:90,0:66,:]=p
bad=p.copy(); bad[20,20,2]^=1
print(json.dumps(dict(group=enc(g),portrait=enc(p),expected=enc(g[:,82:148]),ambiguous=enc(a),wrong=enc(bad))))
`],{ encoding:'utf8',windowsHide:true })) as Record<string,string>

test('unique exact portrait locates the native full-height source crop; wrong or duplicate pixels cannot reframe',{ skip:!python },async()=>{
  const f=fixtures(),b=(key:string)=>Buffer.from(f[key]!,'base64'),signal=AbortSignal.timeout(20_000)
  const result=await reframeH3ApprovedPortrait(python!,b('group'),b('portrait'),signal)
  assert.deepEqual(result,b('expected'))
  assert.equal(await reframeH3ApprovedPortrait(python!,b('group'),b('wrong'),signal),undefined)
  assert.equal(await reframeH3ApprovedPortrait(python!,b('ambiguous'),b('portrait'),signal),undefined)
})
