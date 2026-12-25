import { describe, expect, it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import { installModelSelection, PHOENIX_CODEX_AUTO_MODEL }
  from '../src/model-selection.ts'
import { agentEvents } from '../src/dispatch.ts'
import type { Agent } from '../src/runtime-types.ts'

async function fixture(structured = false) {
  const ctx=new Context()
  await ctx.plugin(SystemPrompt)
  ctx.systemPrompt.tools(()=>({schemas:[
    {name:'read',description:'read evidence',parameters:{}},
    ...(structured ? ['hardness_workflow','skill','todo_write'].map(name=>({
      name,description:name,parameters:{},
    })) : []),
  ]}))
  const events:Array<{type:string;data:unknown}>=[
    {type:'turn/start',data:{turn:1}},
    {type:'user/message',data:{source:{kind:'user'},content:[{
      type:'text',text:'Investiga el fallo de producción, corrige el código, ejecuta las pruebas y demuestra el resultado.',
    }]}},
    {type:'assistant/message',data:{turn:1,step:1,message:{
      source:{kind:'model',model:'gpt-6.2-sol'},content:[{type:'text',
        text:'**Plan:** Verificar causa raíz; ejecutar reparación y pruebas; preservar criterios y entregar evidencia.'}],
    }}},
  ]
  const steered:unknown[]=[]
  const agent={options:{},session:{events,header:{agentPreset:'kira-max'},
    append:(type:string,data:unknown)=>events.push({type,data})},
    steer:(message:unknown)=>{steered.push(message)},
  } as unknown as Agent
  ctx.agent=agent
  const dispose=installModelSelection(ctx,{
    current:{provider:'openai-codex',model:PHOENIX_CODEX_AUTO_MODEL},assembled:undefined,
  })
  const signal=new AbortController().signal
  return {ctx,events,steered,signal,
    assemble:()=>ctx.systemPrompt.assemble(),
    request:(step:number)=>agentEvents(ctx,agent).waterfall(
      'agent/request',{turn:1,step,signal},
      ()=>Promise.resolve({provider:'seed',model:'seed'})),
    stop:()=>agentEvents(ctx,agent).serial('agent/turn-stopping',{turn:1,signal}),
    close:async()=>{dispose();await ctx.fiber.dispose()},
  }
}

describe('Eclipse Sol plan → Luna execution → Sol supervision',()=>{
  it('injects the exact current plan into the Luna step, not a rewritten one',async()=>{
    const s=await fixture()
    try {
      s.events.push({type:'step/start',data:{turn:1,step:1}})
      const assembled=await s.assemble()
      const brief=assembled.sections.find(x=>x.name==='phoenix:eclipse-execution-contract')?.text
      expect(brief).toContain('Verificar causa raíz')
      expect(brief).toContain('no reinicies ni debilites')
      expect((await s.request(2)).model).toBe('gpt-6-luna')
    } finally {await s.close()}
  })
  it('supervises once only after real tool evidence, ends on the actual Sol route',async()=>{
    const s=await fixture()
    try {
      await s.assemble()
      s.events.push(
        {type:'step/start',data:{turn:1,step:2}},
        {type:'tool/call',data:{turn:1,step:2,name:'read'}},
        {type:'tool/result',data:{turn:1,step:2,message:{content:[{
          type:'tool-result',isError:false,content:[{type:'text',text:'File fixed and tests passed: 12/12'}],
        }]}}},
        {type:'assistant/message',data:{turn:1,step:2,message:{
          source:{kind:'model',model:'gpt-6-luna'},
          content:[{type:'text',text:'Reparación completada, 12 pruebas correctas con evidencia registrada.'}],
        }}},
      )
      await s.stop()
      await s.stop()
      expect(s.steered).toHaveLength(1)
      expect(JSON.stringify(s.steered[0])).toContain('Eclipse supervision')
      const selected=await s.request(3)
      expect(selected.model).toBe('gpt-6.2-sol')
      expect(selected.reasoningEffort).toBeDefined()
      const sections=await s.assemble()
      expect(sections.sections.find(x=>x.name==='phoenix:auto-visible-handoff')?.text)
        .toContain('final supervision pass')
      expect(sections.tools).toHaveLength(0)
      s.events.push({type:'assistant/message',data:{turn:1,step:3,
        message:{source:{kind:'model',model:'gpt-6.2-sol'},content:[{type:'text',
          text:'Resultado verificado: reparación y pruebas documentadas. Sin validación de producción externa.'}]}}})
      await s.stop()
      expect(s.steered).toHaveLength(1)
    } finally {await s.close()}
  })
  it('continues a Sol clinical/image assessment to Luna without erasing the lesion hypothesis',async()=>{
    const s=await fixture()
    try{
      s.events[1]={type:'user/message',data:{source:{kind:'user'},content:[
        {type:'text',text:'Crea el modelo hiperrealista educativo con la lesión y las estructuras vecinas'},
        {type:'image',attachment:{attachmentId:'ct-source'}},
      ]}}
      s.events[2]={type:'assistant/message',data:{turn:1,step:1,
        message:{source:{kind:'model',model:'gpt-6.2-sol'},
          content:[{type:'text',text:
            'En el corte axial de tomografía, el hallazgo sugiere una inflamación apendicular provisional, '+
            'sin confirmar continuidad con el ciego. Crearé una ilustración hiperrealista educativa con la '+
            'lesión como sospecha, estructuras vecinas y limitaciones documentadas.'}]}}}
      await s.assemble()
      await s.stop()
      expect(s.steered).toHaveLength(1)
      expect(JSON.stringify(s.steered[0])).toContain('qualified first-step analysis')
      const route=await s.request(2)
      expect(route.model).toBe('gpt-6-luna')
      s.events.push({type:'step/start',data:{turn:1,step:1}})
      const next=await s.assemble()
      const contract=next.sections.find(x=>x.name==='phoenix:eclipse-execution-contract')?.text
      expect(contract).toContain('inflamación apendicular')
      expect(contract).toContain('sin confirmar')
      expect(contract).toContain('no reinicies ni debilites')
    }finally{await s.close()}
  })

  it('does not terminate when Luna says she will generate an artifact but did not invoke its tool',async()=>{
    const s=await fixture()
    try{
      await s.assemble()
      s.events.push({type:'assistant/message',data:{turn:1,step:2,
        message:{source:{kind:'model',model:'gpt-6-luna'},content:[
          {type:'text',text:'Prepararé una lámina profesional con las estructuras indicadas.'},
        ]}}})
      await s.stop()
      expect(s.steered).toHaveLength(1)
      expect(JSON.stringify(s.steered[0])).toContain('next concrete action')
    }finally{await s.close()}
  })
  it('does not claim a final verification for a bare coordinator message or empty tool result',async()=>{
    const s=await fixture()
    try{
      await s.assemble()
      s.events.push({type:'assistant/message',data:{turn:1,step:2,message:{
        source:{kind:'model',model:'gpt-6-luna'},content:[{type:'text',
          text:'La implementación ya está lista, se probó exitosamente.'}]}}})
      await s.stop()
      expect(s.steered).toHaveLength(0)
    }finally{await s.close()}
  })
})

describe('Eclipse strict JSON cognitive handoff',()=>{
  const request='Devuelve únicamente un objeto JSON válido con las claves s1, s2, s3, s4 y checksum, sin texto fuera del JSON.'
  it('keeps Sol until a current-turn structured plan exists and only then hands it to Luna',async()=>{
    const s=await fixture(true)
    try {
      s.events.splice(2)
      s.events[1]={type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:request}]}}
      const initial=await s.assemble()
      expect(initial.tools.map(tool=>tool.name)).toEqual(['hardness_workflow','skill','todo_write'])
      expect(initial.sections.find(x=>x.name==='phoenix:auto-visible-handoff')?.text)
        .toContain('Do NOT emit any assistant prose')
      expect((await s.request(1)).model).toBe('gpt-6.2-sol')
      s.events.push({type:'step/start',data:{turn:1,step:1}})
      await s.assemble()
      expect((await s.request(2)).model).toBe('gpt-6.2-sol')
      s.events.push(
        {type:'step/start',data:{turn:1,step:2}},
        {type:'todo/write',data:{todos:[
          {content:'Preserve all cross-constraints; enumerate assignments',status:'in_progress'},
          {content:'Check satisfiability and checksum; never invent a solution',status:'pending'},
        ]}},
      )
      const worker=await s.assemble()
      expect(worker.tools.map(tool=>tool.name)).toContain('read')
      expect(worker.sections.find(x=>x.name==='phoenix:eclipse-execution-contract')?.text)
        .toContain('Check satisfiability and checksum')
      expect((await s.request(3)).model).toBe('gpt-6-luna')
      s.events.push({type:'assistant/message',data:{turn:1,step:3,message:{
        source:{kind:'model',model:'gpt-6-luna'},
        content:[{type:'text',text:'{"error":"unsatisfiable"}'}],
      }}})
      await s.stop()
      expect(s.steered).toHaveLength(0)
    } finally {await s.close()}
  })
  it('keeps one Sol response when the structured planner tool is absent',async()=>{
    const s=await fixture()
    try {
      s.events.splice(2)
      s.events[1]={type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:request}]}}
      const assembled=await s.assemble()
      expect(assembled.tools.map(tool=>tool.name)).toContain('read')
      expect(assembled.sections.find(x=>x.name==='phoenix:auto-visible-handoff')?.text)
        .toContain('Return the final JSON object only')
      expect((await s.request(1)).model).toBe('gpt-6.2-sol')
      await s.stop()
      expect(s.steered).toHaveLength(0)
    } finally {await s.close()}
  })
  it('does not reuse a prior turn todo plan',async()=>{
    const s=await fixture(true)
    try {
      s.events.splice(2)
      s.events.splice(0,0,{type:'todo/write',data:{todos:[
        {content:'Old plan',status:'in_progress'},{content:'Old verification',status:'pending'},
      ]}})
      s.events[2]={type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:request}]}}
      const assembled=await s.assemble()
      expect(assembled.sections.find(x=>x.name==='phoenix:eclipse-execution-contract')).toBeUndefined()
      expect((await s.request(1)).model).toBe('gpt-6.2-sol')
    } finally {await s.close()}
  })
})
