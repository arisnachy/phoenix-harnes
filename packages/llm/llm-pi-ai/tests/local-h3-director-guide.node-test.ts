import { test } from 'node:test'
import assert from 'node:assert/strict'
import { localH3PreflightGuide } from '../src/media-routing.ts'

test('the offline H3 director guide separates identity, composition and audio roles and discourages repeated planning',()=>{
  const guide=localH3PreflightGuide.join(' ')
  assert.match(guide,/una identidad estable por personaje/u)
  assert.match(guide,/no uses la hoja de contacto como referencia primaria/u)
  assert.match(guide,/no heredes postura, picaportes ni objetos/u)
  assert.match(guide,/sin API ni servicios de pago/u)
  assert.match(guide,/no repitas una llamada que ya agotó/u)
  assert.match(guide,/validador en CPU/u)
})

test('multi-clip delivery uses original clips and blocks an unresolved seam instead of hiding it',()=>{
  const guide=localH3PreflightGuide.join(' ')
  assert.match(guide,/clips originales/u)
  assert.match(guide,/color, brillo y nitidez/u)
  assert.match(guide,/requiere revisión, no entregues/u)
  assert.match(guide,/no corrijas sobre un video ya corregido/u)
})

void test('the director plans realistic part-whole manipulation and constant object geometry before rendering',()=>{
  const guide=localH3PreflightGuide.join(' ')
  assert.match(guide,/objeto completo.*componente/u)
  assert.match(guide,/herramienta.*escala/u)
  assert.match(guide,/gravedad/u)
  assert.match(guide,/forma.*deformaciones/u)
})


void test('the local compiler requests scoped physical props and observable camera-relative beats',()=>{
  const guide=localH3PreflightGuide.join(' ')
  assert.match(guide,/\[prop: nombre \| estado físico/iu)
  assert.match(guide,/por segundos.*contacto.*agarre.*liberación/iu)
  assert.match(guide,/trayectoria.*velocidad.*encuadre final/iu)
})
