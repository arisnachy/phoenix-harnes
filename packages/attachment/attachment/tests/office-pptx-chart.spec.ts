import { describe,expect,it } from 'vitest'
import { unzipSync } from 'fflate'
import { exportPptx } from '../src/office-export.ts'

const text=(bytes:Uint8Array|undefined):string=>new TextDecoder().decode(bytes)
const chart={ type:'column',title:'Resultados ficticios',categories:['001','=literal','Abril'],
  series:[{ name:'Ingresos',values:[12.5,-3,1e-8] },{ name:'Costos',values:[2,4,7] }],
  xTitle:'Periodo',yTitle:'RD$',caption:'Figura 1. Datos de prueba.',source:'Fuente: datos simulados.' }
const payload=(value:unknown):string=>JSON.stringify({ theme:'teal',slides:[{ layout:'chart',title:'Analisis',chart:value }] })

describe('native editable presentation charts',()=>{
  it('links an actual native chart to its exact embedded editable workbook, not an image',()=>{
    const parts=unzipSync(exportPptx(payload(chart)))
    expect(text(parts['ppt/slides/slide1.xml'])).toContain('<p:graphicFrame>')
    expect(text(parts['ppt/slides/slide1.xml'])).not.toContain('<p:pic>')
    expect(text(parts['ppt/slides/slide1.xml'])).toContain('Figura 1. Datos de prueba.')
    expect(text(parts['ppt/slides/slide1.xml'])).toContain('Fuente: datos simulados.')
    expect(text(parts['ppt/slides/_rels/slide1.xml.rels'])).toContain('../charts/chart1.xml')
    const native=text(parts['ppt/charts/chart1.xml'])
    expect(native).toContain('<c:barChart>')
    expect(native).toContain('<c:externalData r:id="rId1">')
    expect(native).toContain('<c:numCache>')
    expect(native).toContain('<c:v>1e-8</c:v>')
    expect(native).toContain('<c:v>001</c:v>')
    expect(text(parts['ppt/charts/_rels/chart1.xml.rels'])).toContain('../embeddings/chart1.xlsx')
    const embedded=parts['ppt/embeddings/chart1.xlsx']
    expect(embedded).toBeDefined()
    const workbook=unzipSync(embedded??new Uint8Array())
    const sheet=text(workbook['xl/worksheets/sheet1.xml'])
    expect(sheet).toContain('r="A2" t="inlineStr"')
    expect(sheet).toContain('>001</t>')
    expect(sheet).toContain('>=literal</t>')
    expect(sheet).not.toContain('<f>')
    expect(sheet).toContain('<v>12.5</v>')
    expect(sheet).toContain('<v>-3</v>')
    expect(sheet).toContain('<v>1e-8</v>')
    expect(Object.keys(parts).some(name=>name.endsWith('.xlsx'))).toBe(true)
    expect(Object.keys(parts).filter(name=>name.endsWith('.rels')).every(name=>!text(parts[name]).includes('TargetMode="External"'))).toBe(true)
  })
  it('renders actual line, bar, pie, donut and scatter structures only for valid inputs',()=>{
    for(const [type,markup] of [['line','lineChart'],['bar','barChart'],['pie','pieChart'],['donut','doughnutChart'],['scatter','scatterChart']] as const){
      const input={ ...chart,type,categories:type==='scatter'?[1,2,3]:['A','B','C'],series:[{ name:'Muestra',values:[1,2,3] }] }
      expect(text(unzipSync(exportPptx(payload(input)))['ppt/charts/chart1.xml'])).toContain('<c:'+markup+'>')
    }
  })
  it('puts semantic category and value labels on the correct horizontal bar axes',()=>{
    const native=text(unzipSync(exportPptx(payload({ ...chart,type:'bar',xTitle:undefined,yTitle:undefined,categoryTitle:'Area',valueTitle:'Puntos' })))['ppt/charts/chart1.xml'])
    expect(/<c:catAx>[\s\S]*?<a:t>Area<\/a:t>[\s\S]*?<\/c:catAx>/u.test(native)).toBe(true)
    expect(/<c:valAx>[\s\S]*?<a:t>Puntos<\/a:t>[\s\S]*?<\/c:valAx>/u.test(native)).toBe(true)
  })
  it('rejects mismatched, invalid and manufactured chart data',()=>{
    for(const value of [ { ...chart,type:'unknown' },{ ...chart,series:[{ name:'X',values:[1,2] }] },
      { ...chart,series:[{ name:'X',values:[1,null,2] }] },{ ...chart,type:'pie',series:[{ name:'X',values:[1,-2,3] }] },
      { ...chart,type:'pie',series:[{ name:'X',values:[0,0,0] }] },{ ...chart,type:'scatter' },{ ...chart,categories:[] } ]){
      expect(()=>exportPptx(payload(value))).toThrow()
    }
  })
})
