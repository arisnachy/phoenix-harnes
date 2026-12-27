import { describe,expect,it } from 'vitest'
import { remoteMethods } from '@phoenix-ai/dsh-typert-protocol'
import PluginInventoryGateway from '../src/index.ts'

describe('local expert Host boundary',()=>{
  it('exposes trusted in-process bridges, never remote execution or qualification writes',()=>{
    const prototype=PluginInventoryGateway.prototype
    expect(typeof prototype.localExpertStatus).toBe('function')
    expect(typeof prototype.executeLocalExpert).toBe('function')
    const remote=remoteMethods(Object.create(prototype) as object).map(m=>m.method)
    expect(remote).not.toContain('localExpertStatus')
    expect(remote).not.toContain('executeLocalExpert')
    expect(remote).not.toContain('qualifyLocalExpert')
  })
})
