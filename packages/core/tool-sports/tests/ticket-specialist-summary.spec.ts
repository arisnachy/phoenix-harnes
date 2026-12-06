import { expect,test } from 'vitest'
import type { SpecialistGate } from '../src/ticket-specialist-gate.ts'
import { needsSelectedSpecialistRecheck,summarizeTicketSpecialist }
  from '../src/ticket-specialist-summary.ts'

const checkedAt='2026-11-13T18:00:00Z'
const nba:SpecialistGate={
  sport:'basketball',league:'nba',eventId:'synthetic-game',
  specialist:'NBA/WNBA',status:'researched',approvedForBetting:false,
  checkedAt,verifiedSteps:[],pendingSteps:[],
}

test('reruns missing and unavailable dossiers, and incomplete basketball and hockey checklists',()=>{
  const partial={ ...nba,checklist:checklist(false) }
  expect(needsSelectedSpecialistRecheck({ sport:'basketball' })).toBe(true)
  expect(needsSelectedSpecialistRecheck({ sport:'soccer' },{ ...nba,status:'unavailable' })).toBe(true)
  expect(needsSelectedSpecialistRecheck({ sport:'basketball' },nba)).toBe(true)
  expect(needsSelectedSpecialistRecheck({ sport:'basketball' },partial)).toBe(true)
  expect(needsSelectedSpecialistRecheck({ sport:'hockey' },partial)).toBe(true)
  expect(needsSelectedSpecialistRecheck({ sport:'soccer' },partial)).toBe(false)
  expect(needsSelectedSpecialistRecheck({ sport:'hockey' },{ ...nba,checklist:checklist(true) })).toBe(false)
})

function checklist(complete:boolean):NonNullable<SpecialistGate['checklist']>{
  return {
    sport:'basketball',checkedAt,complete,
    verified:complete?2:0,partial:complete?0:1,missing:complete?0:1,
    criticalPending:complete?[]:['Synthetic starters','Synthetic starters','Injuries','Form','Not shown'],
    fullSteps:[],fullVerified:0,fullPartial:0,fullMissing:0,fullComplete:false,
    steps:[
      { key:'starters',title:'Starters',critical:true,state:complete?'verified':'missing',detail:'Synthetic observation',sources:[] },
      { key:'injuries',title:'Injuries',critical:true,state:complete?'verified':'partial',detail:'Synthetic observation',sources:[] },
    ],
  }
}

test('requires completion for documented research and reports partial evidence and deduplication',()=>{
  const complete=summarizeTicketSpecialist({ ...nba,checklist:checklist(true) },'basketball')
  expect(complete.state).toBe('documented')
  expect(complete.verified).toBe(2)
  expect(complete.pendingEvidence).toEqual([expect.stringContaining('ambos confirmados'),
    expect.stringContaining('informe de disponibilidad verificado')])

  const team={ name:'Synthetic team',matched:true,injuries:[] }
  const incomplete=summarizeTicketSpecialist({
    ...nba,checklist:checklist(false),injuryAudit:{
      status:'partial',league:'nba',checkedAt,feedUpdatedAt:null,source:'Fixture',
      officialSource:null,home:team,away:team,notes:[],
    },
  },'basketball')
  expect(incomplete.state).toBe('partial')
  expect(incomplete.detail).toContain('NBA/WNBA parcial')
  expect(incomplete.partial).toBe(1)
  expect(incomplete.missing).toBe(1)
  expect(incomplete.pendingEvidence).toEqual([expect.stringContaining('sin confirmación'),
    expect.stringContaining('parte oficial definitivo pendiente'),'Synthetic starters','Injuries','Form'])
})

test('keeps verified legacy evidence and sources partial, never documented',()=>{
  const sources:NonNullable<SpecialistGate['sourceChecks']>=[
    { provider:'NHL Web API',status:'partial',url:'https://example.invalid/fixture',checkedAt,detail:'Partial' },
    { provider:'NHL Web API',status:'verified',url:'https://example.invalid/fixture',checkedAt,detail:'Verified' },
  ]
  expect(summarizeTicketSpecialist({ ...nba,verifiedSteps:['Legacy evidence'] },'hockey').state).toBe('partial')
  expect(summarizeTicketSpecialist({ ...nba,sourceChecks:sources },'hockey').detail).toMatch(/^Expediente parcial/)
  expect(summarizeTicketSpecialist({ ...nba,sourceChecks:sources.slice(0,1) },'hockey').state).toBe('unavailable')
})

test('explains missing evidence and prioritizes a bounded actionable failure',()=>{
  expect(summarizeTicketSpecialist(undefined,'hockey').detail).toContain('sin fuentes acreditadas')
  expect(summarizeTicketSpecialist(undefined,'basketball').pendingEvidence)
    .toContain('Lesiones: parte bilateral sin verificación suficiente')
  const timeout='Timeout '+'.'.repeat(200)
  const failure=summarizeTicketSpecialist({ ...nba,status:'unavailable',pendingSteps:['Informational',timeout] },'hockey')
  expect(failure.pendingEvidence).toEqual([timeout.slice(0,180)])
  expect(failure.detail).toContain(timeout.slice(0,180))
})
