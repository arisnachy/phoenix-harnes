import test from 'node:test'
import assert from 'node:assert/strict'
import { sandboxDocument } from '../src/client/chat/artifact-sandbox-document.ts'

const paired = '<!doctype html><html lang="es"><head><style>:root{--ink:#eee;--paper:#221a17}'
  + 'body{color:var(--ink);background:linear-gradient(160deg,#221a17,#392c20);padding:13px}'
  + '.value{background:#181211}</style></head><body class="visual"><main class="card"><input><output class="value">Result</output></main></body></html>'
const forced = 'data-phoenix-form-theme="true"'
test('complete authored palette preserves paired foreground/background and layout while retaining opaque-preview protections', () => {
  const doc=sandboxDocument(paired,true)
  assert.ok(!doc.includes(forced))
  assert.ok(doc.includes('data-phoenix-palette-tokens="true"'))
  for(const marker of ['lang="es"','class="visual"','color:var(--ink);background:linear-gradient','phoenix-artifact-theme',
    'phoenix-artifact-height','data-phoenix-form-error',"connect-src 'none'","img-src data: blob:","form-action 'none'"]) assert.ok(doc.includes(marker),marker)
  assert.ok(doc.indexOf('body{padding:16px;box-sizing:border-box}')<doc.indexOf('padding:13px'))
})

test('ordinary and incomplete forms still receive the Host palette', () => {
  for(const html of ['<main style="background:#d6efd9"><form><input></form></main>',
    '<head><style>body{color:#eee}</style></head><body><input></body>',
    '<head><style>body{background:#111}</style></head><body><input></body>',
    '<head><style>body{color:#eee;background:none}</style></head><body><input></body>',
    '<head><style media="(prefers-color-scheme:dark)">body{color:#eee;background:#111}</style></head><body><input></body>',
    '<head><style>body{color:#eee;background:#111} body{background:none}</style></head><body><input></body>',
    '<head><style>body{color:#eee;background:#111}</style><style>body{background:none}</style></head><body><input></body>',
    '<head><style>p::after{content:"<meta name=phoenix-ui-palette content=authored>"}</style></head><body><input></body>',
    '<head><style>@media(prefers-color-scheme:dark){body{color:#eee;background:#111}}</style></head><body><input></body>',
    '<head><style>/* body{color:#eee;background:#111} */</style></head><body><input></body>',
    '<head><script>const fake="<style>body{color:#eee;background:#111}</style>";</script></head><body><input></body>']) {
    assert.ok(sandboxDocument(html,true).includes(forced),html)
  }
})
test('explicit palette intent handles conditional/custom styling and Host opt-in wins', () => {
  const explicit='<html><head><meta content="authored" name="phoenix-ui-palette"><style>.card{background:#111;color:#eee}</style></head><body><input></body></html>'
  assert.ok(!sandboxDocument(explicit,true).includes(forced))
  const host=paired.replace('<head>','<head><meta name="phoenix-ui-palette" content="host">')
  assert.ok(sandboxDocument(host,true).includes(forced))
  const conflict=explicit.replace('<head>','<head><meta name="phoenix-ui-palette" content="host">')
  assert.ok(sandboxDocument(conflict,true).includes(forced))
})
test('games and websites do not receive form palette tokens or force selectors', () => {
  for(const doc of [sandboxDocument(paired,true,true),sandboxDocument(paired,true,false,false,true)]) {
    assert.ok(!doc.includes(forced))
    assert.ok(!doc.includes('data-phoenix-palette-tokens'))
    assert.ok(!doc.includes('phoenix-artifact-theme'))
    assert.ok(doc.includes("connect-src 'none'")&&doc.includes('img-src data: blob:'))
  }
})
