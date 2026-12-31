import { describe,expect,it } from 'vitest'
import { unzipSync } from 'fflate'
import { exportPptx } from '../src/office-export.ts'

function parts(value:object):Record<string,string>{
  return Object.fromEntries(Object.entries(unzipSync(exportPptx(JSON.stringify(value)))).map(([n,b])=>[n,new TextDecoder().decode(b)]))
}
function allSlides(rows:Record<string,string>):string[]{
  return Object.entries(rows).filter(([name])=>/^ppt\/slides\/slide\d+\.xml$/u.test(name)).map(([,body])=>body)
}

describe('native editable professional presentation design',()=>{
  it('uses a designed cover and retains editable legacy body text and safe XML',()=>{
    const rows=parts({ slides:[{ title:'Salud & ciencia',body:'Informe <editable>' },{ title:'Plan',body:'Mantener el contenido' }] })
    const cover=rows['ppt/slides/slide1.xml']!,content=rows['ppt/slides/slide2.xml']!
    expect(cover).toContain('<p:bg>')
    expect(cover).toMatch(/<a:solidFill><a:srgbClr val="(?!FFFFFF)[A-F0-9]{6}"\/>/u)
    expect(cover).toContain('Salud &amp; ciencia')
    expect(cover).toContain('Informe &lt;editable&gt;')
    expect(content).toContain('Mantener el contenido')
    expect(cover).not.toContain('<p:pic>')
    expect(content).not.toContain('<p:pic>')
  })
  it('offers distinct coherent color themes and explicit editable metric cards',()=>{
    const slides=[{ layout:'metrics',title:'Indicadores',metrics:[{ label:'Ventas',value:'RD$18,600',detail:'Semana ficticia' },{ label:'Pedidos',value:'124' },{ label:'Ticket',value:'RD$150' }] }]
    const teal=parts({ theme:'teal',slides }),plum=parts({ theme:'plum',slides })
    const t=teal['ppt/slides/slide1.xml']!,p=plum['ppt/slides/slide1.xml']!
    for(const text of ['Ventas','RD$18,600','Semana ficticia','Pedidos','124','Ticket','RD$150'])expect(t).toContain('<a:t xml:space="preserve">'+text+'</a:t>')
    expect(t).not.toBe(p)
    expect(teal['ppt/theme/theme1.xml']).not.toBe(plum['ppt/theme/theme1.xml'])
    expect(t.match(/<p:sp>/gu)?.length).toBeGreaterThanOrEqual(8)
    expect(t).not.toContain('<p:pic>')
  })
  it('creates editable distinct comparison and action layouts, with all shapes inside 16:9',()=>{
    const slides=[{ layout:'comparison',title:'Comparaci\u00f3n',columns:[{ heading:'Antes',items:['Una cuenta','Verificar existencias'] },{ heading:'Despu\u00e9s',items:['Tres cuentas','Validar semanalmente'] }] },
      { layout:'actions',title:'Acciones',items:['Revisar datos','Comprobar resultados','Entregar el informe'],footer:'Fuente: muestra ficticia' }]
    for(const content of allSlides(parts({ theme:'navy',slides }))){
      expect(content.match(/<p:sp>/gu)?.length).toBeGreaterThan(4)
      for(const m of content.matchAll(/<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/gu)){
        const [x,y,w,h]=m.slice(1).map(Number) as [number,number,number,number]
        expect(x+w).toBeLessThanOrEqual(12192000);expect(y+h).toBeLessThanOrEqual(6858000)
      }
    }
    const joined=allSlides(parts({ slides })).join('')
    for(const t of ['Antes','Despu\u00e9s','Una cuenta','Tres cuentas','Revisar datos','Entregar el informe','Fuente: muestra ficticia'])expect(joined).toContain(t)
  })
  it('paginates a long editable slide without silently dropping its words',()=>{
    const words=Array.from({ length:170 },(_,i)=>'concepto'+String(i+100))
    const rows=allSlides(parts({ slides:[{ layout:'content',title:'Contenido largo',body:words.join(' ') }] }))
    expect(rows.length).toBeGreaterThan(1)
    const plain=rows.join(' ')
    for(const word of words)expect(plain).toContain(word)
  })
  it('limits long native body pages to the measured readable line budget',()=>{
    const body=Array.from({ length:140 },(_,i)=>'concepto'+String(i+100)).join(' ')
    const slides=allSlides(parts({ slides:[{ layout:'content',title:'Contenido',body }] }))
    for(const slide of slides){
      const shape=/name="Body"[\s\S]*?<p:txBody>([\s\S]*?)<\/p:txBody>/u.exec(slide)?.[1]??''
      const lines=Array.from(shape.matchAll(/<a:t xml:space="preserve">([^<]*)<\/a:t>/gu),m=>m[1]??'')
      expect(lines.length).toBeLessThanOrEqual(7)
      expect(lines.every(line=>line.length<=52)).toBe(true)
    }
  })
  it('preserves every supplied value and uses two rows for four native metric cards',()=>{
    const metrics=Array.from({ length:4 },(_,i)=>({ label:'Indicador de seguimiento '+String(i+1),
      value:'RD$123,456,789.00',detail:'Fuente de muestra '+String(i+1) }))
    const result=parts({ theme:'earth',slides:[{ layout:'metrics',title:'Resultados',metrics,body:'Datos ficticios' }] })
    const slide=allSlides(result)[0]??''
    for(const m of metrics)for(const value of [m.label,m.value,m.detail])expect(slide).toContain(value)
    const yPositions=Array.from(slide.matchAll(/name="Metric card \d+"[\s\S]*?<a:off x="\d+" y="(\d+)"/gu),m=>m[1])
    expect(new Set(yPositions).size).toBe(2)
    expect(slide).toContain('Datos ficticios')
    expect(Object.values(result).join('').includes('TargetMode="External"')).toBe(false)
  })
  it('reduces a long native header before it crosses the available width',()=>{
    const title='Indicadores con etiquetas y notas de longitud exigente (2/2)'
    const slide=allSlides(parts({ slides:[{ layout:'content',title,body:'Datos de prueba' }] }))[0]??''
    const shape=/name="Slide title"[\s\S]*?<p:txBody>([\s\S]*?)<\/p:txBody>/u.exec(slide)?.[1]??''
    expect(shape).toContain('sz="2850"')
    expect(shape).toContain(title)
  })
  it('gives long structured metric details wider cards on successive slides',()=>{
    const metrics=Array.from({ length:4 },(_,i)=>({ label:'Indicador '+String(i+1),value:'123,456.78',
      detail:'Resultados de una muestra simulada sin datos personales, evaluados en un ejercicio de prueba '+String(i+1) }))
    const slides=allSlides(parts({ slides:[{ layout:'metrics',title:'Seguimiento',metrics,body:'Nota original' }] }))
    expect(slides.length).toBe(2)
    for(const item of metrics)expect(slides.join(' ')).toContain(item.detail)
    expect(slides.join(' ').match(/Nota original/gu)?.length).toBe(1)
  })
  it('keeps long inferred metric notes, comparison items and actions across editable pages',()=>{
    const notes=Array.from({ length:90 },(_,i)=>'nota'+String(i+100)).join(' ')
    const comparison=Array.from({ length:12 },(_,i)=>'comparacion'+String(i+100))
    const actions=Array.from({ length:13 },(_,i)=>'accion'+String(i+100))
    const result=allSlides(parts({ slides:[{ title:'Informe',body:'Resumen' },
      { title:'Indicadores',body:'Ventas: RD$18,600\nPedidos: 124\n'+notes },
      { layout:'comparison',title:'Comparacion',columns:[{ heading:'Antes',items:comparison },{ heading:'Despues',items:['Conservar'] }] },
      { layout:'actions',title:'Acciones',items:actions }] })).join(' ')
    for(const item of [ ...notes.split(' '),...comparison,...actions,'RD$18,600','124','Conservar' ])expect(result).toContain(item)
  })
  it('rejects invalid style or malformed metric requests instead of inventing values',()=>{
    expect(()=>parts({ theme:'unknown',slides:[{ title:'A',body:'B' }] })).toThrow()
    expect(()=>parts({ slides:[{ layout:'metrics',title:'A',metrics:[{ label:'X' }] }] })).toThrow()
    expect(()=>parts({ slides:[{ layout:'malicious',title:'A',body:'B' }] })).toThrow()
  })
})
