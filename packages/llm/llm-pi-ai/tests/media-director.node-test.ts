import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mediaRoute, withMediaRoute } from '../src/media-routing.ts'

type Request = Parameters<typeof withMediaRoute>[0]
function request(text: string, provider = 'phoenix-local'): Request {
  return { provider, system: 'BASE', messages: [{ role: 'user', source: { kind: 'user' },
    content: [{ type: 'text', text }] }] } as unknown as Request
}
const local = () => mediaRoute({
  qwenImagePreferred: () => true, qwenImageTrialStatus: () => 'archivos_presentes',
  hybridVideoAvailable: () => true, localH3Configured: () => true,
})
const normal = 'Hazme un corto anime de la estación. Elena camina y abre la puerta; el chico la sigue. Que se vea natural.'
test('grounds actual local generation without requiring structured input from the user', () => {
  const input = request(normal)
  const output = withMediaRoute(input, local)
  assert.equal(output.messages, input.messages)
  assert.match(output.system ?? '', /DIRECTOR LOCAL/u)
  assert.match(output.system ?? '', /guion.*beats/u)
  assert.match(output.system ?? '', /corte de cámara no reinicia/u)
  assert.match(output.system ?? '', /objetos.*puertas.*iluminación/u)
  assert.match(output.system ?? '', /una frase literal/u)
  assert.match(output.system ?? '', /ficha\/recorte real.*geometría.*posición.*estado/u)
  assert.match(output.system ?? '', /libera MiniMax y restaura.*inspeccionar fotogramas reales.*labios.*reloj AV/u)
  assert.match(output.system ?? '', /Si falta inspección local, no afirmes aprobado.*no lo uses de predecesor/u)
  assert.match(output.system ?? '', /ASR no certifica la imagen/u)
  assert.match(output.system ?? '', /recibo aceptado/u)
  assert.match(output.system ?? '', /no le pidas JSON/u)
  assert.doesNotMatch(output.system ?? '', /masked39|Ethan|Geiru/u)
})

test('mentions pinned clock only as conditional qualified policy, with no invented installed route', () => {
  const hidden = withMediaRoute(request(normal), () => mediaRoute({}))
  assert.equal(hidden.system, 'BASE')
  const conditional = withMediaRoute(request(normal), local).system ?? ''
  assert.match(conditional, /solo si el Host confirma pinned22 aprobado/u)
  assert.match(conditional, /158 fotogramas.*22/u)
  assert.match(conditional, /solo la toma final/u)
  assert.match(conditional, /No inventes relojes/u)
  assert.doesNotMatch(conditional, /tomas de hasta 15 s/u)
})

test('keeps status, image-only and cloud workflows out of the director instructions', () => {
  for (const text of ['¿Cómo va el capítulo guardado?', 'Dime qué modelo de video usas.', 'Edita la imagen de referencia.', '¿Cómo se genera un video?']) {
    assert.doesNotMatch(withMediaRoute(request(text), local).system ?? '', /DIRECTOR LOCAL/u)
  }
  const cloud = request(normal, 'openai')
  assert.equal(withMediaRoute(cloud, local), cloud)
  const resume = request('Continúa la producción del capítulo guardado, sin crear otro guion.')
  assert.match(withMediaRoute(resume, local).system ?? '', /resume=true/u)
})
