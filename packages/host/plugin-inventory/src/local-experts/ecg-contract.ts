/** ECG-FM publisher's 500 Hz, 12-lead, five-second window contract.
 * Source: bowang-lab/ecg-fm@9f926f1911bb9f24789b5c6407677d58ad753054,
 * notebooks/infer_quickstart.ipynb and data/mimic_iv_ecg/labels/label_def.csv.
 * The exact label file SHA256 is pinned to prevent relabeling logits.
 */
export const ecgLeadOrder = ['I','II','III','aVR','aVL','aVF','V1','V2','V3','V4','V5','V6'] as const
export const ecgLabelFileSha256='6ca84731ef17c92ce63169eb99e2378e3c7ecbbc7c802abd8cce0f376c3f90d5'
export const ecgLabelOrder = [
  'Poor data quality','Sinus rhythm','Premature ventricular contraction','Tachycardia',
  'Ventricular tachycardia','Supraventricular tachycardia with aberrancy','Atrial fibrillation',
  'Atrial flutter','Bradycardia','Accessory pathway conduction','Atrioventricular block',
  '1st degree atrioventricular block','Bifascicular block','Right bundle branch block',
  'Left bundle branch block','Infarction','Electronic pacemaker',
] as const

export interface DigitalEcg {
  sampleRateHz:number
  unit:'mV'|'uV'
  leads:readonly { name:string;samples:readonly number[] }[]
}

/** Lossless input preparation for the initially qualified rate. No inferred voltage,
 * missing-lead imputation, partial-window truncation, or photograph digitization.
 * A validated resampler may extend this contract after independent qualification.
 */
export function prepareDigitalEcg(input:DigitalEcg) {
  if(input.sampleRateHz!==500) throw Error('ecg-unsupported-rate')
  if(input.unit!=='mV'&&input.unit!=='uV') throw Error('ecg-invalid-unit')
  if(!Array.isArray(input.leads)||input.leads.length!==12) throw Error('ecg-invalid-lead-count')
  const source:DigitalEcg['leads']=input.leads
  if(source.some(l=>!l||typeof l.name!=='string'||!Array.isArray(l.samples))) throw Error('ecg-invalid-lead')
  const names=new Set(source.map(l=>l.name))
  if(names.size!==12||ecgLeadOrder.some(l=>!names.has(l))) throw Error('ecg-invalid-lead-order')
  const n=source[0]?.samples.length??0
  if(n<2500||n>30000||n%2500!==0||source.some(l=>!Array.isArray(l.samples)||l.samples.length!==n)) {
    throw Error('ecg-invalid-window')
  }
  if(source.some(l=>l.samples.some(x=>typeof x!=='number'||!Number.isFinite(x)))) throw Error('ecg-invalid-sample')
  const byName=new Map(source.map(l=>[l.name,l.samples]))
  const leads=ecgLeadOrder.map((name)=>{
    const samples=byName.get(name)
    if(!samples) throw Error('ecg-missing-lead')
    return { name,samples:samples.map(x=>input.unit==='uV'?x/1000:x) }
  })
  const constantLeads=leads.filter(l=>l.samples.every(x=>x===l.samples[0])).map(l=>l.name)
  if(constantLeads.length===12) throw Error('ecg-flat-signal')
  return { sampleRateHz:500,unit:'mV' as const,seconds:n/500,leads,constantLeads }
}

/** Raw per-window model scores, not clinical diagnoses, calibrated probabilities,
 * clinical intervals or a fabricated aggregate. Preserve each verified time window.
 */
export function validateEcgScores(windows:readonly (readonly number[])[],seconds:number) {
  if(!Number.isSafeInteger(seconds)||seconds<5||seconds>60||seconds%5!==0||!Array.isArray(windows)||windows.length!==seconds/5) {
    throw Error('ecg-invalid-score-window')
  }
  return { medicalUse:'research-support-only' as const,windows:windows.map((window,index)=>{
    if(!Array.isArray(window)||window.length!==ecgLabelOrder.length||window.some(x=>!Number.isFinite(x)||x<0||x>1)) {
      throw Error('ecg-invalid-scores')
    }
    const scores=ecgLabelOrder.map((label,i)=>{
      const score=window[i]
      if(score===undefined) throw Error('ecg-invalid-scores')
      return { label,score }
    })
    return { startSeconds:index*5,endSeconds:(index+1)*5,scores }
  }) }
}
