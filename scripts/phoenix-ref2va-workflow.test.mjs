import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRef2vaGraph, ref2vaOutput } from './phoenix-ref2va-workflow.mjs';

test('uses fixed verified nodes, one image, four Euler steps and user-controlled style', () => {
  const g=buildRef2vaGraph('Anime 2D, una taza.', 306024);
  assert.equal(g['9'].inputs.steps,4);
  assert.equal(g['9'].inputs.mode,'ref2va');
  assert.equal(g['11'].inputs.cfg,1);
  assert.equal(g['20'].class_type,'MiniMaxH3SparkAttentionSM86');
  assert.deepEqual(g['5'].inputs['ref_images.ref_image_0'],['16',0]);
  assert.equal(g['5'].inputs.prompt,'Anime 2D, una taza.');
  assert.equal(g['5'].inputs.width,864);
  assert.equal(g['5'].inputs.length,124);
  assert.equal(g['14'].inputs.fps,24);
  assert.throws(()=>buildRef2vaGraph('bad',-1));
  assert.throws(()=>buildRef2vaGraph('a'.repeat(2501),42));
});
test('rejects traversal and anything not from the expected local output', () => {
  const history=name=>({outputs:{'15':{images:[{filename:name,subfolder:'',type:'output'}]}}});
  assert.equal(ref2vaOutput(history('phoenix-ref2va_00001_.mp4')),'phoenix-ref2va_00001_.mp4');
  assert.throws(()=>ref2vaOutput(history('../phoenix-ref2va_00001_.mp4')));
  assert.throws(()=>ref2vaOutput({outputs:{'15':{images:[{filename:'phoenix-ref2va_00001_.mp4',subfolder:'../wrong',type:'output'}]}}}));
});

test('continues with a second guide and enough frames to trim to 15s', () => {
  const g = buildRef2vaGraph('Amanecer', 42, 15, true);
  assert.equal(g['5'].inputs.length, 362);
  assert.deepEqual(g['5'].inputs['ref_images.ref_image_1'], ['90', 0]);
  assert.equal(g['90'].inputs.image, 'previous.png');
  assert.throws(() => buildRef2vaGraph('Plano', 42, 16));
});
