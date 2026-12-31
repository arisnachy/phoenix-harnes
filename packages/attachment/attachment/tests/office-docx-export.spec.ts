import { describe,expect,it } from 'vitest'
import { unzipSync } from 'fflate'
import { exportDocx } from '../src/office-export.ts'

const documentXml=(markdown:string):string=>new TextDecoder().decode(unzipSync(exportDocx(markdown))['word/document.xml'])

describe('editable Word Markdown tables',()=>{
  it('creates actual Word table rows and cells from the observed Desktop agenda request',()=>{
    const xml=documentXml('# Agenda de Bruma Café\n\n| Hora | Tarea | Responsable |\n|------|-------|-------------|\n| 08:00 | Abrir | Ana |\n| 09:00 | Revisar inventario | Luis |\n| 10:00 | Limpiar | Rosa |')
    expect(xml).toContain('<w:tbl>')
    expect(xml.match(/<w:tr>/gu)).toHaveLength(4)
    expect(xml.match(/<w:tc>/gu)).toHaveLength(12)
    expect(xml).toContain('<w:tblHeader/>')
    expect(xml).toContain('09:00')
    expect(xml).toContain('Luis')
    expect(xml).not.toContain('| Hora |')
    expect(xml).not.toContain('|------|')
  })
  it('preserves escaped cell pipes and XML text while applying explicit column alignment',()=>{
    const xml=documentXml('Nombre | Valor\n:--- | ---:\nA \\| B | <safe>& 42')
    expect(xml.match(/<w:tc>/gu)).toHaveLength(4)
    expect(xml).toContain('A | B')
    expect(xml).toContain('&lt;safe&gt;&amp; 42')
    expect(xml).toContain('<w:jc w:val="right"/>')
    expect(xml).not.toContain('<safe>')
  })
  it('leaves a fenced example as text and preserves non-table pipe prose',()=>{
    const xml=documentXml('Ejemplo: A | B\n\n~~~text\n| A | B |\n|---|---|\n| 1 | 2 |\n~~~')
    expect(xml).not.toContain('<w:tbl>')
    expect(xml).toContain('| A | B |')
    expect(xml).toContain('Ejemplo: A | B')
  })
})
