import { test } from 'node:test'
import assert from 'node:assert/strict'
import { h3CastVote } from '../src/local-h3-dialogue.ts'

void test('native dialogue requires two literal readings and preserves Dominican speech',()=>{
  const line='Vamos a jugar.'
  assert.equal(h3CastVote(line,'es-DO',['Vamo a jugar','Vamos a jugar.']),true)
  assert.equal(h3CastVote(line,'es-DO',['Vamos a jugar.']), 'review')
  assert.equal(h3CastVote(line,'es-DO',['Vamos a jugar','Hi','Vamos a jugar.']),true)
  assert.equal(h3CastVote(line,'es-DO',['Vamos a jugar voz masculina','Vamos a jugar voz de caricatura']),false)
  for(const bad of ['Vamos','Ahora vamos a jugar','Vamos a jugar a jugar','Let us play']){
    assert.equal(h3CastVote(line,'es-DO',[bad,bad,line]),false)
  }
  assert.equal(h3CastVote('','es',['','']),true)
  assert.equal(h3CastVote('','es',['hola','ruido verbal']),false)
  assert.equal(h3CastVote('','es',['','hola']),'review')
})


void test('corroborated omissions are independent of reader order',()=>{
  for(const pair of [['Vamo','Vamos'],['Vamos','Vamo']]){
    assert.equal(h3CastVote('Vamos a jugar','es-DO',pair),false)
  }
})
