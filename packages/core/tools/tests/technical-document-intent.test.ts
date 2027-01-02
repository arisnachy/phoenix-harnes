import assert from 'node:assert/strict'
import test from 'node:test'
import { parseNaturalTechnicalDocument } from '../src/technical-document-intent.ts'

const actualPublicQA = 'Busca la ficha técnica oficial del procesador Intel Xeon W-2145 (solo información pública del fabricante). Verifica en la página del fabricante el tipo y las velocidades de memoria soportadas, capacidad máxima de memoria del procesador y si admite ECC. Incluye la URL oficial exacta y diferencia la capacidad del procesador de la de una placa concreta. No uses archivos personales ni datos de este equipo, no hagas cambios y no inventes información si no logras verificar la página. Utiliza búsqueda técnica y fuentes oficiales.'
void test('detects the exact public QA with safe bounded limiting clauses', () => {
  assert.ok(actualPublicQA.length > 200)
  assert.deepEqual(parseNaturalTechnicalDocument(actualPublicQA), { namedSubject: 'Intel Xeon', model: 'W-2145' })
  assert.deepEqual(parseNaturalTechnicalDocument('Find the official datasheet for AMD Ryzen 9-7950X.'), { namedSubject: 'AMD Ryzen', model: '9-7950X' })
  assert.deepEqual(parseNaturalTechnicalDocument('Intel Xeon W-2145 technical specifications'), { namedSubject: 'Intel Xeon', model: 'W-2145' })
  assert.deepEqual(parseNaturalTechnicalDocument('HP Z4 G4 manual oficial'), { namedSubject: 'HP', model: 'Z4 G4' })
  assert.deepEqual(parseNaturalTechnicalDocument('Busca la ficha técnica oficial del procesador Intel Xeon W-2145. No uses archivos personales.'), { namedSubject: 'Intel Xeon', model: 'W-2145' })
})
void test('ordinary, ambiguous, denied or compound tasks are not the direct technical lane', () => {
  for (const text of [
    'Hola', '¿Me sirve esta RAM en mi PC?', 'W-2145 official specifications', 'Intel Xeon specs', 'Intel Xeon W-2145 price',
    'No busques en internet la ficha técnica Intel Xeon W-2145', 'Intel Xeon W-2145 manual. No uses internet.',
    'Intel Xeon W-2145 manual. Send the result to my colleague.', 'Intel Xeon W-2145 manual. Verifica también mi correo.',
    'Intel Xeon W-2145 manual. Verifica las especificaciones y envía un correo.',
    'Intel Xeon W-2145 manual. Consulta mis datos personales.', 'Intel Xeon W-2145 manual. Verifica la contraseña.',
    'Intel Xeon W-2145 and W-2146 specifications', 'Intel Xeon W-2145 vs W-2146 specifications',
    'Intel Xeon W-2145 site:intel.com specifications', 'Intel Xeon W-2145 filetype:pdf manual',
    'Intel Xeon W-2145 official https://example.test', 'DOI 10.1234/sample', 'Qué significa RD en República Dominicana',
    'Intel Xeon W-2145 manual. No consultes la web.', 'Intel Xeon W-2145 manual. No busques fuentes oficiales.',
    'Intel Xeon W-2145 manual. Use my local data.', 'Intel Xeon W-2145 manual. ' + 'x'.repeat(801),
  ]) assert.equal(parseNaturalTechnicalDocument(text), undefined, text.slice(0, 80))
})

void test('quoted names accept bounded public maker syntax, never path or URL syntax', () => {
  assert.deepEqual(parseNaturalTechnicalDocument('Find the official datasheet for "Acme 3M Devices" W-2145.'),
    { namedSubject: 'Acme 3M Devices', model: 'W-2145' })
  for (const text of [
    '"C:\\Users\\Alice" W-2145 datasheet',
    '"E:/Users/Alice" W-2145 technical specifications',
    'Find the official manual for "/home/alice" W-2145.',
    '"\\\\server\\share" W-2145 manual',
    '"file:///tmp/local" W-2145 datasheet',
    '"Acme:Secrets" W-2145 manual',
    '"Acme@example.test" W-2145 manual',
    '".." W-2145 manual',
    '"Acme/Devices" W-2145 manual',
  ]) assert.equal(parseNaturalTechnicalDocument(text), undefined, text)
})

void test('front product identity wins over a bounded trailing specification list and literal publisher', () => {
  for (const text of [
    'Intel Xeon W-2145: memoria DDR4 máxima soportada por el procesador, velocidades compatibles y soporte ECC según ark.intel.com',
    'Intel Xeon W-2145 official specifications memory channels DDR4 max speed ECC support ark.intel.com',
  ]) assert.deepEqual(parseNaturalTechnicalDocument(text), { namedSubject: 'Intel Xeon', model: 'W-2145', publisherHost: 'ark.intel.com' })
  assert.deepEqual(parseNaturalTechnicalDocument('Acme Devices ZX900012-XN official specifications voltage power dimensions'),
    { namedSubject: 'Acme Devices', model: 'ZX900012-XN' })
  for (const text of [
    'DDR4 max speed specifications', 'Intel Xeon W-2145: memoria DDR4',
    'Intel Xeon W-2145 versus W-2146 official specifications memory DDR4 max speed',
    'Intel Xeon W-2145 official specifications for W-2146 memory speed',
    'Intel Xeon W-2145 official specifications memory speed and send email',
    'Intel Xeon W-2145: memoria DDR4 según ark.intel.com y revisa mi correo',
    'Intel Xeon W-2145 official specifications site:ark.intel.com',
    'Intel Xeon W-2145 official specifications memory speed https://ark.intel.com',
    'Intel Xeon W-2145 official specifications memory speed. No uses internet.',
    'Intel Xeon W-2145 official specifications memory speed 127.0.0.1',
    'Intel Xeon W-2145 official specifications memory speed /home/alice/docs',
    'Intel Xeon W-２１４５ official specifications memory speed ark.intel.com',
    'Intel Xeon W-2145 official specifications memory speed ark．intel．com',
    'Intel Xeon W-２１４５ official specifications',
    '"Acme ZX900012-XN" ZX900013-XN official specifications voltage power',
    'Intel Xeon W-2145 official specifications memory speed publisher.corp',
    'Intel Xeon W-2145 official specifications memory speed publisher.test',
    'Intel Xeon W-2145 official specifications memory speed publisher.internal',
    'Intel Xeon W-2145 official specifications memory speed publisher.example',
    'Intel Xeon W-2145 official specifications memory speed publisher.home.arpa',
  ]) assert.equal(parseNaturalTechnicalDocument(text), undefined, text)
})
