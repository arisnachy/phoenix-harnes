// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MobileConnectionSection } from '../src/client/MobileConnectionSection.tsx'
import { en } from '../src/client/locales.ts'

afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks()})
const status={ ready:true,active:false,rememberAvailable:true,remembered:false,recoveryError:false,
  addresses:[{ address:'100.69.1.2',overlay:true }],sessions:[{ id:'s1',label:'chat' }],devices:[] }
function setup(){
  const fetch=vi.fn(async(_url:unknown,_init:RequestInit)=>({ ok:true,json:async()=>status }))
  vi.stubGlobal('fetch',fetch)
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(true)
  const props={ t:(k:string)=>(en as Record<string,string>)[k]??k } as unknown as ComponentProps<typeof MobileConnectionSection>
  render(<MobileConnectionSection {...props}/>)
  return { fetch,confirm }
}
describe('Mobile connection explicit durable choice',()=>{
  it('defaults to persistent but requires an explicit confirmation before activating',async()=>{
    const { fetch,confirm }=setup()
    const checkbox=await screen.findByRole('checkbox') as HTMLInputElement
    expect(checkbox.checked).toBe(true)
    expect(fetch.mock.calls.every(([,init])=>JSON.parse((init as RequestInit).body as string).action==='status')).toBe(true)
    fireEvent.click(screen.getByRole('button',{ name:en['mobile.start'] }))
    await waitFor(()=>expect(fetch.mock.calls.some(([,init])=>JSON.parse((init as RequestInit).body as string).remember===true)).toBe(true))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining(en['mobile.remember']))
  })
  it('allows the owner to explicitly choose temporary access',async()=>{
    const { fetch }=setup()
    const checkbox=await screen.findByRole('checkbox') as HTMLInputElement
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button',{ name:en['mobile.start'] }))
    await waitFor(()=>expect(fetch.mock.calls.some(([,init])=>
      JSON.parse(init.body as string).remember===false)).toBe(true))
  })
})
