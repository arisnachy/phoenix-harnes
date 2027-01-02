// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { assessmentCatalog, findAssessment, resolveGeneratedAssessment } from '../src/client/chat/AssessmentCatalog.ts'
import { buildAssessmentPdfBytes, generateAssessmentPdf } from '../src/client/chat/AssessmentReportPdf.ts'
import { scaleAssessmentReport, smartAssessmentReport } from '../src/client/chat/AssessmentReportModel.ts'
import { parseScaleForm, scoreScale, ScaleForm } from '../src/client/chat/ScaleForm.tsx'
import { starterForms } from '../src/client/chat/SmartFormLibrary.ts'
import { calculateSmartForm, initialSmartValues } from '../src/client/chat/SmartFormEngine.ts'
import { SmartFormWorkspace } from '../src/client/chat/SmartFormSurface.tsx'
afterEach(cleanup)
const identity={
  participant:'Caso de prueba 001',professional:'Dra. Evaluadora, matrícula 123',
  context:'Cribado en consulta; primera entrevista.',observations:'Paciente colaborador.',
  recommendations:'Revisión clínica y seguimiento según evolución.',
}
function answers(specId:string,score:number) {
  const entry=assessmentCatalog.find(item=>item.id===specId)!
  const spec=entry.spec!
  return { spec,values:Object.fromEntries(spec.props.items.map(item=>[
    item.id,item.options.findIndex(option=>option.score===score),
  ])) }
}
const pdfText=(bytes:Uint8Array):string=>Array.from(bytes).map(b=>String.fromCharCode(b)).join('')

describe('professional assessment catalog and complete local PDF',()=>{
  it('supplies full authentic item counts and exact score ranges',()=>{
    const phq=assessmentCatalog.find(x=>x.id==='phq9-es')!
    const gad=assessmentCatalog.find(x=>x.id==='gad7-es')!
    const mini=assessmentCatalog.find(x=>x.id==='mini-cog-register')!
    expect(phq.access).toBe('reproducible')
    expect(phq.spec?.props.items).toHaveLength(9)
    expect(phq.spec?.props.scoring).toMatchObject({ min:0,max:27 })
    expect(gad.spec?.props.items).toHaveLength(7)
    expect(gad.spec?.props.scoring).toMatchObject({ min:0,max:21 })
    expect(mini.spec?.props.items).toHaveLength(2)
    expect(mini.access).toBe('external-protocol')
    expect(findAssessment('mini').some(x=>x.id==='mini-cog-register')).toBe(true)
    expect(assessmentCatalog.find(x=>x.id==='moca')?.spec).toBeUndefined()
  })

  it('calculates real PHQ-9 bands without pretending a clinical diagnosis',()=>{
    const { spec,values }=answers('phq9-es',2)
    const a=Object.fromEntries(spec.props.items.map(i=>[i.id,i.options[2]!.score]))
    expect(scoreScale(spec,a).total).toBe(18)
    const report=scaleAssessmentReport(spec,values,identity,true,new Date('2026-11-07T12:00:00Z'))
    expect(report?.score).toBe('18')
    expect(report?.classification).toContain('Moderadamente graves')
    expect(report?.warnings.some(w=>w.includes('ítem 9'))).toBe(true)
    expect(report?.rows).toHaveLength(9)
    expect(report?.rows[0]?.question).toContain('poco interés')
    expect(report?.rows[0]?.answer).toContain('Más de la mitad')
    expect(report?.participant).toContain('Caso de prueba')
    expect(report?.verified).toBe(true)
  })

  it('does not report incomplete questionnaires as completed PDF reports',()=>{
    const { spec,values }=answers('phq9-es',0)
    delete values.q9
    expect(scaleAssessmentReport(spec,values,identity,true)).toBeNull()
  })

  it('produces a parsable PDF 1.4 with every original answer and many pages',()=>{
    const { spec,values }=answers('phq9-es',0)
    const report=scaleAssessmentReport(spec,values,identity,true)!
    const bytes=buildAssessmentPdfBytes(report)
    const content=pdfText(bytes)
    expect(content.startsWith('%PDF-1.4')).toBe(true)
    expect(content).toContain('/Type /Catalog')
    expect(content).toContain('/Type /Pages')
    expect(content).toContain('/Count ')
    expect(content).toContain('xref')
    expect(content).toContain('%%EOF')
    expect(content).toContain('Caso de prueba 001')
    expect(content).toContain('Puntaje: 0')
    expect(content).toContain('9. ')
    expect(content).toContain('ANEXO')
    expect(content).toContain('Dra. Evaluadora')
    const pdf=generateAssessmentPdf(report)
    expect(pdf.type).toBe('application/pdf')
    expect(pdf.size).toBe(bytes.length)
  })

  it('exports a generic mathematical form with actual completed inputs',()=>{
    const bmi=starterForms.find(x=>x.props.id==='calculadora_imc')!
    const values={ ...initialSmartValues(bmi),peso:70,talla:168 }
    const result=calculateSmartForm(bmi,values)
    const report=smartAssessmentReport(bmi,values,result,identity)
    expect(result.ready).toBe(true)
    expect(report?.rows).toHaveLength(2)
    expect(report?.rows[0]?.answer).toBe('70')
    expect(report?.verified).toBe(false)
    expect(buildAssessmentPdfBytes(report!).length).toBeGreaterThan(2000)
  })

  it('renders actual instrument questions and a PDF control after completion',()=>{
    const spec=assessmentCatalog.find(x=>x.id==='gad7-es')!.spec!
    render(<ScaleForm spec={spec} verified />)
    expect(screen.getAllByRole('radio')).toHaveLength(32)
    fireEvent.click(screen.getByText(/Informe profesional · PDF/))
    const download=screen.getByRole('button',{ name:/Generar informe PDF completo/ })
    expect(download).toHaveProperty('disabled',true)
    for(const question of document.querySelectorAll('fieldset')){
      fireEvent.click(question.querySelector('input[type="radio"]')!)
    }
    expect(download).toHaveProperty('disabled',false)
    expect(screen.getByText('7 de 7 respuestas')).toBeTruthy()
  })

  it('requires explicit consent before sharing clinical answers for AI draft',()=>{
    const spec=assessmentCatalog.find(x=>x.id==='phq9-es')!.spec!
    const onAction=vi.fn()
    render(<ScaleForm spec={spec} verified onAction={onAction}/>)
    fireEvent.click(screen.getByText(/Informe profesional · PDF/))
    const draft=screen.getByRole('button',{ name:'Preparar borrador interpretativo con Kira' })
    expect(draft).toHaveProperty('disabled',true)
    for(const question of document.querySelectorAll('fieldset')){
      fireEvent.click(question.querySelector('input[type="radio"]')!)
    }
    expect(draft).toHaveProperty('disabled',true)
    fireEvent.click(screen.getByRole('checkbox',{
      name:/Autorizo compartir estas respuestas/,
    }))
    expect(draft).toHaveProperty('disabled',false)
    fireEvent.click(draft)
    expect(onAction).toHaveBeenCalledTimes(1)
    expect(onAction.mock.calls[0]?.[1]).toBe('draft')
    expect(onAction.mock.calls[0]?.[0]).toContain('No inventes entrevista')
  })

  it('exposes the real instruments in the universal form library',()=>{
    render(<SmartFormWorkspace />)
    expect(screen.getByText('Instrumentos reales · medicina, psicología y neuropsicología')).toBeTruthy()
    expect(screen.getByText('PHQ-9 · síntomas depresivos')).toBeTruthy()
    expect(screen.getByText('GAD-7 · síntomas de ansiedad')).toBeTruthy()
    expect(screen.getByText('MoCA · evaluación cognitiva')).toBeTruthy()
    const importInput=screen.getByLabelText('Importar instrumento autorizado')
    expect(importInput).toHaveProperty('disabled',true)
    fireEvent.click(screen.getByRole('checkbox',{
      name:/Confirmo que dispongo de autorización/,
    }))
    expect(importInput).toHaveProperty('disabled',false)
  })

  it('replaces generated PHQ-9 with catalog evidence and correct scored responses',()=>{
    const canonical=assessmentCatalog.find(x=>x.id==='phq9-es')!.spec!
    const generated=parseScaleForm({ component:'scale_form',version:1,props:{
      title:'PHQ-9 · síntomas durante las últimas dos semanas',
      items:canonical.props.items.map(item=>({ ...item,question:item.question+' generado' })),
    } })!
    const resolved=resolveGeneratedAssessment(generated)
    expect(resolved.verified).toBe(true)
    expect(resolved.replaced).toBe(true)
    expect(resolved.spec).toBe(canonical)
    expect(resolved.spec.props.items[0]?.question).not.toContain('generado')
    const incomplete=parseScaleForm({ ...generated,props:{ ...generated.props,
      items:generated.props.items.slice(0,8),
    } })!
    expect(resolveGeneratedAssessment(incomplete).verified).toBe(false)
  })

  it('shows a clinical classification only with catalog verification',()=>{
    const spec=assessmentCatalog.find(x=>x.id==='phq9-es')!.spec!
    const { container }=render(<ScaleForm spec={spec} verified/>)
    expect(screen.getAllByRole('radio')).toHaveLength(40)
    for(const question of container.querySelectorAll('fieldset')){
      fireEvent.click(question.querySelector('input[type="radio"]')!)
    }
    expect(screen.getByText(/Interpretación descriptiva:/)).toBeTruthy()
    expect(screen.getByText('9 de 9 respuestas')).toBeTruthy()
    expect(screen.queryByText(/Instrumento incompleto o no verificable/)).toBeNull()
  })

  it('prints a full untruncated clinical identity and score gauge in the vector PDF',()=>{
    const { spec,values }=answers('phq9-es',0)
    const longName='Paciente demostración con apellido compuesto y referencia profesional deliberadamente extensa y final'
    const report=scaleAssessmentReport(spec,values,{ ...identity,participant:longName },true)!
    const pdf=pdfText(buildAssessmentPdfBytes(report))
    expect(pdf).toContain('deliberadamente')
    expect(pdf).toContain('final')
    expect(pdf).toContain('Documento para revisión profesional')
    expect(pdf).toContain('Firma, matrícula y sello')
  })

  it('preserves the full accepted identity and rejects anything beyond 120 before emitting a PDF',()=>{
    const { spec,values }=answers('phq9-es',0)
    const participant='Paciente '+ 'W'.repeat(94) + ' IDENTIDAD-FINAL!'
    const professional='Profesional '+ 'W'.repeat(88) + ' MATRICULA-ULTIMO-99'
    expect(participant.length).toBe(120)
    expect(professional.length).toBe(120)
    const report=scaleAssessmentReport(spec,values,{ ...identity,participant,professional },true)!
    const pdf=pdfText(buildAssessmentPdfBytes(report))
    // Text may occupy multiple PDF text runs; inspect complete data in order, not an arbitrary substring.
    const runs=[...pdf.matchAll(/Tm \(([^()]*)\) Tj ET/gu)].map(match=>match[1]??'')
    const evalStart=runs.indexOf('Evaluado/a'), professionalStart=runs.indexOf('Profesional'), areaStart=runs.indexOf('\u00c1rea')
    expect(evalStart).toBeGreaterThanOrEqual(0)
    expect(professionalStart).toBeGreaterThan(evalStart)
    expect(areaStart).toBeGreaterThan(professionalStart)
    expect(runs.slice(evalStart+1,professionalStart).join('').replace(/ /gu,'')).toBe(participant.replace(/ /gu,''))
    expect(runs.slice(professionalStart+1,areaStart).join('').replace(/ /gu,'')).toBe(professional.replace(/ /gu,''))
    expect(pdf).toContain('MATRICULA-ULTIMO-99')
    expect(pdf).toContain('ANEXO')
    expect(()=>buildAssessmentPdfBytes({ ...report,participant:participant+'X' })).toThrow(/120/u)
    expect(()=>buildAssessmentPdfBytes({ ...report,professional:professional+'X' })).toThrow(/120/u)
  })

  it('rejects identity characters that cannot round trip through the PDF encoding',()=>{
    const { spec,values }=answers('phq9-es',0)
    const participant='Jos\u00e9 (D\u00edaz) \\ A'
    const professional='Dra. Mu\u00f1oz'
    const report=scaleAssessmentReport(spec,values,{ ...identity,participant,professional },true)!
    const pdf=pdfText(buildAssessmentPdfBytes(report))
    expect(pdf).toContain('Jos\u00e9 \\(D\u00edaz\\) \\\\ A')
    expect(pdf).toContain('Dra. Mu\u00f1oz')
    const lossyNames=['\u5f20\u4f1f','\u041e\u043b\u044c\u0433\u0430','\u0141ukasz','Jose\u0301','Ana\u2019s',
      'A\nB','A\u0000B','A\u00adB','A\u00a0B','A  B',' A']
    for(const lossy of lossyNames){
      expect(()=>buildAssessmentPdfBytes({ ...report,participant:lossy })).toThrow(/sin modificar/u)
      expect(()=>buildAssessmentPdfBytes({ ...report,professional:lossy })).toThrow(/sin modificar/u)
    }
    expect(pdfText(buildAssessmentPdfBytes({ ...report,participant:'',professional:'' }))).toContain('No consignado')
  })

  it('keeps the professional identity, signature and review date on the same content page near a page boundary',()=>{
    const { spec,values }=answers('phq9-es',0)
    const professional='Profesional '+ 'W'.repeat(88) + ' MATRICULA-ULTIMO-99'
    const report=scaleAssessmentReport(spec,values,{ ...identity,professional },true)!
    // Cross successive line-fill positions rather than depending on one hard-coded layout offset.
    for(let lines=0;lines<42;lines++){
      const observations='Nota verificable '.repeat(lines*5)
      const pdf=pdfText(buildAssessmentPdfBytes({ ...report,observations }))
      const streams=[...pdf.matchAll(/\nstream\n([\s\S]*?)\nendstream/gu)].map(match=>match[1]??'')
      const pages=streams.filter(page=>page.includes('VALIDACI\u00d3N PROFESIONAL'))
      expect(pages, 'padding '+String(lines)).toHaveLength(1)
      expect(pages[0]).toContain('Estado documental: borrador calculado autom\u00e1ticamente')
      expect(pages[0]).toContain('Profesional responsable:')
      expect(pages[0]).toContain('MATRICULA-ULTIMO-99')
      expect(pages[0]).toContain('Firma, matr\u00edcula y sello:')
      expect(pages[0]).toContain('Fecha de revisi\u00f3n:')
      expect(pages[0]).toContain('Documento para revisi\u00f3n profesional')
      expect(pages[0]).not.toContain('ANEXO')
    }
  })

  it('reports the identity limit to the user without initiating a PDF download',()=>{
    const { spec }=answers('phq9-es',0)
    const view=render(<ScaleForm spec={spec}/>)
    for(const question of view.container.querySelectorAll('[data-generative-ui="scale_form"] fieldset')){
      const radio=question.querySelector('input[type="radio"]')
      if(radio)fireEvent.click(radio)
    }
    const details=view.container.querySelector('details')
    if(details===null)throw Error('Missing report details')
    details.open=true
    const participant=screen.getByLabelText(/Nombre o c\u00f3digo de la persona evaluada/u) as HTMLInputElement
    expect(participant.maxLength).toBe(120)
    // Simulates an imported/externally assigned state exceeding the native input limit.
    fireEvent.change(participant,{ target:{ value:'X'.repeat(121) } })
    const create=vi.fn(()=> 'blob:synthetic')
    const previous=Object.getOwnPropertyDescriptor(URL,'createObjectURL')
    Object.defineProperty(URL,'createObjectURL',{ configurable:true,value:create })
    try {
      fireEvent.click(screen.getByRole('button',{ name:'Generar informe PDF completo' }))
      expect(screen.getByText(/m\u00e1ximo 120 caracteres/u).getAttribute('role')).toBe('alert')
      expect(create).not.toHaveBeenCalled()
      fireEvent.change(participant,{ target:{ value:'\u5f20\u4f1f' } })
      fireEvent.click(screen.getByRole('button',{ name:'Generar informe PDF completo' }))
      expect(screen.getByText(/sin modificar/u).getAttribute('role')).toBe('alert')
      expect(create).not.toHaveBeenCalled()
    } finally {
      if(previous)Object.defineProperty(URL,'createObjectURL',previous)
      else Reflect.deleteProperty(URL,'createObjectURL')
    }
  })

  it('rejects incomplete or misleading scoring definitions through native parsing',()=>{
    const phq=assessmentCatalog.find(x=>x.id==='phq9-es')!.spec!
    expect(parseScaleForm(phq)).not.toBeNull()
    expect(parseScaleForm({ ...phq,props:{ ...phq.props,
      items:phq.props.items.map((x,i)=>i===1?{ ...x,options:[] }:x),
    } })).toBeNull()
    expect(()=>buildAssessmentPdfBytes({ ...scaleAssessmentReport(phq,
      Object.fromEntries(phq.props.items.map(item=>[item.id,0])),identity,true)!,
    rows:[] })).toThrow()
  })
})
