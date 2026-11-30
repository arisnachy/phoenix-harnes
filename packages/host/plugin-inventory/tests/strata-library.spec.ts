import { describe, expect, it } from 'vitest'
import { parseStrataLibrary } from '../src/local-model/strata-library.ts'

describe('Strata official model catalog', () => {
  it('loads arbitrary new variants without hardcoding models or importing into Ollama', () => {
    const entries = parseStrataLibrary({families:[{title:'New upstream family',sizes:[
      {id:'future-q4',model:'Q4',installed:true,download_gb:12,memory_gb:10,on_this_pc:'fits',update_available:true},
      {id:'retired',model:'Old',offered:false},
      {id:'old-installed',model:'Old installed',offered:false,installed:true},
      {id:'../bad',model:'Bad'}]}]})
    expect(entries.map(x => x.strataId)).toEqual(['future-q4','old-installed'])
    expect(entries[0]).toMatchObject({strataInstalled:true,strataUpdate:true,downloadGb:12,memoryGb:10,fit:'fits'})
    expect(entries[0]?.installId).toBe('strata:future-q4')
    expect(entries[1]?.installId).toBeUndefined()
    expect(entries[1]?.strataOffered).toBe(false)
  })
  it('rejects malformed catalogs', () => expect(() => parseStrataLibrary({})).toThrow())
})
