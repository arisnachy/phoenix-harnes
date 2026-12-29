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
