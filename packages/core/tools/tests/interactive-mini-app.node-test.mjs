import { test } from 'node:test'
import assert from 'node:assert/strict'
import { interactiveMiniAppIntent } from '../src/interactive-mini-app.ts'
import { yes, no } from './interactive-mini-app.cases.mjs'
for (const text of yes) test('interactive deliverable: '+text.slice(0,90),()=>assert.equal(interactiveMiniAppIntent(text),true))
for (const text of no) test('preserves existing routing: '+text.slice(0,90),()=>assert.equal(interactiveMiniAppIntent(text),false))