import { test } from 'node:test'
import assert from 'node:assert/strict'
import { projectDelivery } from '../src/delivery.ts'

test('exposes only display data from inert published versions', () => {
  const data = { document: '# Enero', visuals: [{ title: 'Ventas', data: {
    visualType: 'chart', chartType: 'bar', xKey: 'mes', series: [{ dataKey: 'n', label: 'Valor' }],
    data: [{ mes: 'Enero', n: 21, secret: 'omit' }],
  } }] }
  const artifact = { id: 'delivery-abc-1', mime: 'application/vnd.phoenix.delivery+json', title: 'v1', executable: false, data }
  const result = projectDelivery({ artifact })
  assert.equal(result?.text, '# Enero')
  assert.deepEqual(result?.figures[0]?.rows, [['Enero',21]])
  assert.ok(!JSON.stringify(result).includes('omit'))
  for (const patch of [{ executable:true }, { mime:'text/html' }, { id:'other' }]) {
    assert.equal(projectDelivery({ artifact:{ ...artifact, ...patch } }),undefined)
  }
})

test('retains table cells, scientific footer and chart coordinates without raw metadata',()=>{
  const artifact={ id:'delivery-table-1',mime:'application/vnd.phoenix.delivery+json',title:'v2',executable:false,data:{
    document:'Informe',visuals:[{ title:'Tabla 1',caption:'Resultados',source:'Datos de prueba',note:'n=2',data:{
      visualType:'table',columns:['Grupo','N'],rows:[['A',12],['B',14]],private:'omit',
    } }] } }
  const result=projectDelivery({ artifact })
  assert.deepEqual(result?.figures[0],{ title:'Tabla 1',bars:false,labels:['Grupo','N'],rows:[['A',12],['B',14]],caption:'Resultados',source:'Datos de prueba',note:'n=2' })
  assert.ok(!JSON.stringify(result).includes('omit'))
})


test('direct native chart is projected without requiring Live Delivery',()=>{
  const artifact={ id:'visual-1',mime:'application/vnd.phoenix.visual+json',title:'Ventas',executable:false,data:{ visualType:'chart',chartType:'line',xKey:'month',series:[{ dataKey:'value',label:'Unidades' }],data:[{ month:'Enero',value:12 },{ month:'Febrero',value:15 }],source:'Datos del usuario',private:'omit' } }
  const result=projectDelivery({ artifact })
  assert.deepEqual(result?.figures[0],{ title:'Ventas',bars:false,chartType:'line',labels:['month','Unidades'],rows:[['Enero',12],['Febrero',15]],source:'Datos del usuario' })
  assert.ok(!JSON.stringify(result).includes('omit'))
  assert.equal(projectDelivery({ artifact:{ ...artifact,executable:true } }),undefined)
})
