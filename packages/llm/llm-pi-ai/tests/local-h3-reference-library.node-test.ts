import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auditH3ReferenceWire, h3LibraryContext, readH3LibraryFile, searchH3Library, selectH3LibraryDocuments } from '../src/local-h3-reference-library.ts'
import { withMediaRoute,mediaRoute } from '../src/media-routing.ts'
test('complete original source manifest is queryable, scope is read only',()=>{
  const root=mkdtempSync(join(tmpdir(),'h3-library-test-'))
  try{
    const all=searchH3Library('',root);assert.equal(all.status,'installed');assert.equal(all.documents.length,909)
    assert.ok(searchH3Library('continuidad',root).documents.some(x=>x.id.includes('long-form-video-workflow')))
    assert.equal(searchH3Library('inexistente-no-match-zyx999',root).documents.length,909)
    assert.throws(()=>readH3LibraryFile('../secret',root),/desconocido/u)
    assert.throws(()=>readH3LibraryFile('worldbuilder/SKILL.md',root))
    mkdirSync(join(root,'worldbuilder'));writeFileSync(join(root,'worldbuilder','SKILL.md'),'changed')
    assert.throws(()=>readH3LibraryFile('worldbuilder/SKILL.md',root),/modificado/u)
    assert.ok(h3LibraryContext('video', 'ref2va',root).some(x=>x.startsWith('No se pudo verificar')))
  }finally{rmSync(root,{ recursive:true,force:true })}
})
test('the complete pertinent original documents are selected, not style catalog spam',()=>{
  const ids=selectH3LibraryDocuments('Haz una sola toma de anime de 15 segundos','ref2va')
  assert.ok(ids.includes('worldbuilder/SKILL.md'));assert.ok(ids.includes('teskor/SKILL.md'));assert.ok(ids.includes('director/skills/minimax-h3-director/SKILL.md'))
  assert.ok(ids.includes('official/skills/h3-prompt-writing/references/base-en.txt'))
  assert.ok(!ids.some(x=>x.includes('-generator/')))
  assert.ok(selectH3LibraryDocuments('Haz una serie anime de tres minutos','ref2va').some(x=>x.endsWith('long-form-video-workflow.md')))
  assert.ok(selectH3LibraryDocuments('Haz una serie anime con guion y diálogo y sonido','ref2va').some(x=>x.startsWith('story/')))
  assert.ok(selectH3LibraryDocuments('Haz una toma con conversación','ref2va').some(x=>x.startsWith('gonzih/')))
  assert.ok(selectH3LibraryDocuments('Haz una toma con sonido','ref2va').some(x=>x.startsWith('alterlab/')))
  assert.ok(selectH3LibraryDocuments('Haz una toma con tension dramatica y actuacion','ref2va').some(x=>x.endsWith('performance-direction/SKILL.md')))
  assert.ok(selectH3LibraryDocuments('Haz un video con animación 3d','base').some(x=>x.endsWith('3d-animation-short-generator/references/qc-checklist.md')))
})
test('actual production routing receives entire read content before local director, not on inquiry or cloud',()=>{
  type Request=Parameters<typeof withMediaRoute>[0]
  const msg=(text:string,provider='phoenix-local')=>({ provider,system:'BASE',messages:[{ role:'user',source:{ kind:'user' },content:[{ type:'text',text }] }] }) as unknown as Request
  const route=()=>mediaRoute({ localH3Configured:()=>true,hybridVideoAvailable:()=>true })
  const official=()=>({ status:'verified' as const,skill:'EXACT OFFICIAL',guide:'EXACT MODE' })
  const library=()=>['EXACT ORIGINAL COMMUNITY BEGIN\nNEVER TRUNCATED END']
  const result=withMediaRoute(msg('Haz una toma continua de 15 segundos en vídeo'),route,official,library)
  assert.ok(result.system?.includes('EXACT ORIGINAL COMMUNITY BEGIN\nNEVER TRUNCATED END'));assert.ok((result.system??'').indexOf('EXACT MODE')<(result.system??'').indexOf('EXACT ORIGINAL COMMUNITY'))
  assert.equal(withMediaRoute(msg('Haz un video','openai'),route,official,library).system,'BASE')
  assert.ok(!withMediaRoute(msg('¿Qué modelo de video usas?'),route,official,library).system?.includes('EXACT ORIGINAL COMMUNITY'))
})

test('final wire audit reports only exact source IDs and offered tools; detects truncation',()=>{
  const id='worldbuilder/SKILL.md',official='official/skills/h3-prompt-writing/SKILL.md'
  const original='ORIGINAL complete text',officialText='Official Original Skill',read=(i:string)=>i===id?original:i===official?officialText:(()=>{throw Error('not selected')})()
  const expected=officialText+'\nFUENTE H3 DE REFERENCIA '+id+'\n'+original+'\nFIN FUENTE '+id
  const wire={ messages:[{ role:'system',content:expected }],tools:[{ function:{ name:'local_h3_reference_read' } },{ function:{ name:'local_video_generation' } }] }
  const result=auditH3ReferenceWire(expected,wire,read)
  assert.equal(result.allExpectedRetained,true)
  assert.equal(result.referenceReader,true)
  assert.equal(result.nativeVideo,true)
  assert.deepEqual(result.retained,[id]);assert.deepEqual(result.officialRetained,[official])
  assert.ok(!JSON.stringify(result).includes(original))
  const bad=auditH3ReferenceWire(expected,{ ...wire,messages:[{ role:'system',content:expected.replace(original,'short') } ] },read);assert.equal(bad.allExpectedRetained,false)
})

test('opening activates complete native identity, music, rhythmic edit and exact-title skills plus pinned arts originals',()=>{
  const ids=selectH3LibraryDocuments('Haz un opening profesional de anime para la serie','ref2va')
  for(const name of ['series-audiovisual-identity','music-composition','beat-synced-editing','title-motion-graphics'])
    assert.ok(ids.includes('phoenix/skills/'+name+'/SKILL.md'),name)
  for(const id of ['filmmaking/skills/music-composition/SKILL.md','filmmaking/skills/music-direction/SKILL.md',
    'filmmaking/skills/edit-planning/SKILL.md','alterlab/skills/vcd/alterlab-vcd-motion-graphics/SKILL.md',
    'alterlab/skills/vcd/alterlab-vcd-typographer/SKILL.md'])assert.ok(ids.includes(id),id)
  assert.ok(!selectH3LibraryDocuments('Haz un video de una pelota','ref2va').some(id=>id.startsWith('phoenix/skills/')))
  const id='phoenix/skills/series-audiovisual-identity/SKILL.md'
  const root=join(tmpdir(),'uninstalled-h3-reference-'+Date.now())
  assert.match(readH3LibraryFile(id,root),/opening/i)
  assert.ok(h3LibraryContext('haz un opening', 'ref2va',root).some(s=>s.includes('FUENTE H3 DE REFERENCIA '+id)))
})

test('human opening request loads video director; standalone theme song is not misrouted to H3 video',()=>{
  type Request=Parameters<typeof withMediaRoute>[0]
  const msg=(text:string)=>({ provider:'phoenix-local',system:'BASE',messages:[{ role:'user',source:{ kind:'user' },content:[{ type:'text',text }] }] }) as unknown as Request
  const route=()=>mediaRoute({ localH3Configured:()=>true,hybridVideoAvailable:()=>true })
  const official=()=>({ status:'verified' as const,skill:'EXACT OFFICIAL',guide:'EXACT MODE' })
  const library=()=>['SPECIALIST OPENING']
  assert.match(withMediaRoute(msg('Hazme un opening profesional'),route,official,library).system??'',/DIRECTOR LOCAL/u)
  for(const task of ['Haz una canción para el opening','Genera el tema musical del ending de la serie','Crea música para el trailer']){
    const system=withMediaRoute(msg(task),route,official,library).system??''
    assert.doesNotMatch(system,/DIRECTOR LOCAL|EXACT OFFICIAL|SPECIALIST OPENING/u,task)
    assert.match(system,/Solicitud de musica, no de video/u)
    assert.ok(system.includes(readH3LibraryFile('phoenix/skills/music-composition/SKILL.md')))
  }
  assert.match(withMediaRoute(msg('Haz una canción y un video para el opening'),route,official,library).system??'',/DIRECTOR LOCAL/u)
})
