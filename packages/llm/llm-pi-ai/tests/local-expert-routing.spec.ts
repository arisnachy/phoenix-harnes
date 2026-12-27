import { describe,it,expect } from 'vitest'
import { withMediaRoute, mediaRoute } from '../src/media-routing.ts'

type Request=Parameters<typeof withMediaRoute>[0]
const msg=(text:string,kind?:'image'|'file',provider='phoenix-local')=>({ provider,system:'BASE',messages:[{ role:'user',source:{ kind:'user' },content:[{ type:'text',text },...(kind?[{ type:kind,attachment:{ attachmentId:'fixture' } }]:[])] }] }) as unknown as Request
const route=()=>mediaRoute({ localH3Configured:()=>true,hybridVideoAvailable:()=>true })
describe('local expert routing',()=>{
  it('music for a video stays a separate original music task',()=>{
    expect(withMediaRoute(msg('Crea una pista musical original para mi video'),route).system).toContain('local_music_generation')
    expect(withMediaRoute(msg('Crea una pista musical original para mi video'),route).system).not.toContain('DIRECTOR LOCAL')
  })
  it('ordinary medical images stay with base; ECG photos, digital signals and volumes route to specialists',()=>{
    expect(withMediaRoute(msg('Analiza esta radiografía','image'),route).system).toBe('BASE')
    expect(withMediaRoute(msg('Analiza este EKG','image'),route).system).toContain('local_ecg_image_expert')
    expect(withMediaRoute(msg('Analiza esta señal digital de ECG','file'),route).system).toContain('local_ecg_expert')
    expect(withMediaRoute(msg('Segmenta esta TC','file'),route).system).toContain('local_anatomy_segmentation')
  })
  it('normal conversation, expert mention and cloud provider are not directed to local medical tools',()=>{
    expect(withMediaRoute(msg('Hola'),route).system).toBe('BASE')
    expect(withMediaRoute(msg('¿Qué es MedGemma?'),route).system).toBe('BASE')
    expect(withMediaRoute(msg('Analiza esta radiografía','image','openai'),route).system).toBe('BASE')
  })
  it('generic images and natural medical questions use the base without expert guidance',()=>{
    const generic=withMediaRoute(msg('Que ves aqui?','image'),route).system
    expect(generic).toContain('local_ecg_image_expert')
    expect(generic).toContain('debes llamar')
    expect(withMediaRoute(msg('Que significa hemoglobina 10 g/dL?'),route).system).toBe('BASE')
    expect(withMediaRoute(msg('Crea una imagen de un medico','image'),route).system).not.toContain('local_medical_expert')
    expect(withMediaRoute(msg('No analices esta imagen','image'),route).system).not.toContain('local_medical_expert')
  })
  it('does not offer an ECG signal expert for a photo',()=>{
    const image=withMediaRoute(msg('EKG','image'),route).system
    expect(image).toContain('local_ecg_image_expert')
    expect(image).not.toContain('Usa local_ecg_expert')
    expect(withMediaRoute(msg('EKG'),route).system).toBe('BASE')
    expect(withMediaRoute(msg('EKG','image','openai'),route).system).toBe('BASE')
    expect(withMediaRoute(msg('No analices este EKG','image'),route).system).not.toContain('local_ecg_image_expert')
  })
})
