import { describe,expect,it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import LlmRuntime,{ createUserMessage,type ContentBlock } from '@phoenix-ai/dsh-llm'
import SessionStore,{ SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime,{ defineContentToolFixture } from '@phoenix-ai/dsh-tools'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import { MockAdapter,textResponse } from './mock-adapter.ts'
import { candidateRecognizesEcg,ecgImageRoute,ECG_IMAGE_TOOL } from '../src/local-ecg-routing.ts'

const photo={ type:'image',attachment:{ attachmentId:'fixture-image',mediaType:'image/png',bytes:500,width:432,height:325 } } as ContentBlock
const user=(text?:string)=>createUserMessage({ content:[...(text?[{ type:'text' as const,text }]:[]),photo],source:{ kind:'user' } })
const route=(text?:string,called=false)=>ecgImageRoute('phoenix-local',[ECG_IMAGE_TOOL],[user(text)],called)
const baseCandidate='Veo un ECG de 12 derivaciones. El trazado tiene complejos QRS y cambios en V1.'
async function harness(adapter:MockAdapter){
  const ctx=new Context()
  await ctx.plugin(LlmRuntime);await ctx.plugin(SessionStore);await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime);await ctx.plugin(AgentRegistry);await ctx.plugin(AgentLoop,{ agents:[] })
  ctx.llm.registerAdapter(['phoenix-local'],adapter)
  let calls=0
  ctx.tools.register(defineContentToolFixture({ name:ECG_IMAGE_TOOL,description:'PULSE report for authorized ECG image',
    parameters:{ locale:{ type:'string' } },async execute(){
      calls++;return [{ type:'text',text:'PULSE test receipt; report verified by fixture only.' }]
    } }))
  return { ctx,calls:()=>calls }
}
describe('mandatory ECG image routing',()=>{
  it('offers only an actual current single image and distinguishes explicit from conditional',()=>{
    expect(route('Analiza este EKG')).toBe('explicit')
    expect(route()).toBe('conditional')
    expect(route('Que ves aqui?')).toBe('conditional')
    expect(route('No analices este EKG')).toBeUndefined()
    expect(route('Crea una imagen de un ECG')).toBeUndefined()
    expect(route('Analiza esta radiografia')).toBeUndefined()
    expect(route('Analiza este EKG',true)).toBeUndefined()
    expect(ecgImageRoute('openai',[ECG_IMAGE_TOOL],[user()],false)).toBeUndefined()
    expect(ecgImageRoute('phoenix-local',[],[user()],false)).toBeUndefined()
  })
  it('recognizes a public candidate about ECG but not other photo descriptions or a negation',()=>{
    expect(candidateRecognizesEcg(baseCandidate)).toBe(true)
    expect(candidateRecognizesEcg('Veo una radiografía del tórax.')).toBe(false)
    expect(candidateRecognizesEcg('No es un ECG; no hay QRS ni derivaciones.')).toBe(false)
    expect(candidateRecognizesEcg('Un curso de ECG, sin más.')).toBe(false)
  })
  it('bare ECG photo routes a missed specialist call before publishing base clinical prose',async()=>{
    const adapter=new MockAdapter([textResponse(baseCandidate),textResponse('Informe local disponible.')])
    const { ctx,calls }=await harness(adapter)
    try{
      const agent=ctx.agentLoop.create(SessionId('ecg-photo-fallback'),{ provider:'phoenix-local',model:'phoenix-local' })
      agent.followup(user());await agent.whenIdle()
      expect(adapter.requests[0]?.tools?.map(t=>t.name)).toContain(ECG_IMAGE_TOOL)
      expect(calls()).toBe(1)
      const events=agent.session.events
      expect(events.filter(e=>e.type==='tool/call'&&e.data.name===ECG_IMAGE_TOOL)).toHaveLength(1)
      const visible=JSON.stringify(events.filter(e=>e.type==='assistant/message'||e.type==='assistant/chunk'))
      expect(visible).not.toContain(baseCandidate)
      expect(visible).toContain('ecg-image-router')
      expect(visible).toContain('Informe local disponible.')
    }finally{await ctx.fiber.dispose()}
  })
  it('explicit ECG photo uses the specialist before any base model interpretation',async()=>{
    const adapter=new MockAdapter([textResponse('Informe local disponible.')])
    const { ctx,calls }=await harness(adapter)
    try{
      const agent=ctx.agentLoop.create(SessionId('ecg-photo-direct'),{ provider:'phoenix-local',model:'phoenix-local' })
      agent.followup(user('Analiza este EKG'));await agent.whenIdle()
      expect(calls()).toBe(1)
      expect(adapter.requests).toHaveLength(1)
      expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('PULSE test receipt')
    }finally{await ctx.fiber.dispose()}
  })
  it('ordinary photo never consumes the expert GPU',async()=>{
    const adapter=new MockAdapter([textResponse('A photograph of a cat on a chair.')])
    const { ctx,calls }=await harness(adapter)
    try{
      const agent=ctx.agentLoop.create(SessionId('non-ecg-photo'),{ provider:'phoenix-local',model:'phoenix-local' })
      agent.followup(user());await agent.whenIdle()
      expect(calls()).toBe(0)
      expect(JSON.stringify(agent.session.events.filter(e=>e.type==='assistant/message'))).toContain('photograph of a cat')
    }finally{await ctx.fiber.dispose()}
  })
})
