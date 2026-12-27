import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareDigitalEcg, ecgLeadOrder, ecgLabelOrder, validateEcgScores } from '../src/local-experts/ecg-contract.ts'

const signal = () => ({
  sampleRateHz:500, unit:'mV' as const,
  leads:[...ecgLeadOrder].reverse().map((name,i)=>({ name,samples:Array.from({ length:2500 },(_,n)=>i+n/1000) })),
})

test('digital signal preserves samples and reorders exact 12 leads',()=>{
  const s=signal()
  const prepared=prepareDigitalEcg(s)
  assert.equal(prepared.sampleRateHz,500)
  assert.equal(prepared.unit,'mV')
  assert.equal(prepared.seconds,5)
  assert.deepEqual(prepared.leads.map(x=>x.name),ecgLeadOrder)
  assert.equal(prepared.leads[0]?.samples[123],s.leads[11]?.samples[123])
  const uv=prepareDigitalEcg({ ...s,unit:'uV' })
  assert.equal(uv.leads[0]?.samples[123],(s.leads[11]?.samples[123]??0)/1000)
})

test('rejects missing, duplicate, nonfinite, flat, unsupported rate and partial window',()=>{
  const s=signal()
  assert.throws(()=>prepareDigitalEcg({ ...s,leads:s.leads.slice(1) }),/lead/)
  assert.throws(()=>prepareDigitalEcg({ ...s,leads:s.leads.map(x=>({ ...x,name:'I' })) }),/lead/)
  assert.throws(()=>prepareDigitalEcg({ ...s,sampleRateHz:250 }),/rate/)
  assert.throws(()=>prepareDigitalEcg({ ...s,leads:s.leads.map(x=>({ ...x,samples:x.samples.slice(0,2499) })) }),/window/)
  assert.throws(()=>prepareDigitalEcg({ ...s,leads:s.leads.map(x=>({ ...x,samples:x.samples.map(()=>NaN) })) }),/sample/)
  assert.throws(()=>prepareDigitalEcg({ ...s,leads:s.leads.map(x=>({ ...x,samples:x.samples.map(()=>0) })) }),/flat/)
})

test('ECG-FM output maps exact publisher label order, and never invents scores',()=>{
  const labels=ecgLabelOrder.map(()=>0.2)
  const r=validateEcgScores([labels],5)
  assert.equal(r.medicalUse,'research-support-only')
  assert.equal(r.windows[0]?.scores.length,17)
  assert.equal(r.windows[0]?.scores[0]?.label,'Poor data quality')
  assert.throws(()=>validateEcgScores([labels],10),/window/)
  assert.throws(()=>validateEcgScores([labels.slice(0,16)],5),/scores/)
  assert.throws(()=>validateEcgScores([[2,...labels.slice(1)]],5),/scores/)
})
