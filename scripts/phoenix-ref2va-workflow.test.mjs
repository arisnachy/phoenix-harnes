import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRef2vaGraph, prepareRef2vaWav, ref2vaOutput } from './phoenix-ref2va-workflow.mjs';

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
  assert.equal(g['92'].class_type, 'MiniMaxH3AddGuide');
  assert.deepEqual(g['92'].inputs.image, ['90', 0]);
  assert.equal(g['92'].inputs.frame_idx, 0);
  assert.deepEqual(g['11'].inputs.positive, ['92', 0]);
  assert.deepEqual(g['14'].inputs.audio, ['13', 0]);
  assert.throws(() => buildRef2vaGraph('Plano', 42, 16));
});

test('the supplied WAV guides frame zero and is also the exported soundtrack', () => {
  const guided = buildRef2vaGraph('Habla', 42, 5, false, true);
  assert.equal(guided['91'].class_type, 'LoadAudio');
  assert.equal(guided['92'].class_type, 'MiniMaxH3AddGuide');
  assert.equal(guided['92'].inputs.frame_idx, 0);
  assert.deepEqual(guided['92'].inputs.audio, ['91', 0]);
  assert.deepEqual(guided['11'].inputs.positive, ['92', 0]);
  assert.deepEqual(guided['14'].inputs.audio, ['91', 0]);
  assert.equal(guided['13'], undefined);
  const native = buildRef2vaGraph('Habla', 42, 5);
  assert.deepEqual(native['11'].inputs.positive, ['5', 0]);
  assert.deepEqual(native['14'].inputs.audio, ['13', 0]);
});
test('pads a PCM WAV with silence to the MiniMax frame grid without cutting speech', () => {
  const input = Buffer.alloc(44 + 48000 * 2, 0);
  input.write('RIFF'); input.writeUInt32LE(input.length - 8, 4); input.write('WAVEfmt ', 8);
  input.writeUInt32LE(16, 16); input.writeUInt16LE(1, 20); input.writeUInt16LE(1, 22);
  input.writeUInt32LE(48000, 24); input.writeUInt32LE(96000, 28);
  input.writeUInt16LE(2, 32); input.writeUInt16LE(16, 34);
  input.write('data', 36); input.writeUInt32LE(input.length - 44, 40); input.writeInt16LE(123, 44);
  const padded = prepareRef2vaWav(input, 5);
  assert.equal(padded.length, 44 + 248000 * 2);
  assert.equal(padded.readInt16LE(44), 123);
  assert.equal(padded.readInt16LE(padded.length - 2), 0);
  assert.throws(() => prepareRef2vaWav(Buffer.alloc(44), 5));
  assert.throws(() => prepareRef2vaWav(input, 0));
});

test('includes named cast references without replacing either transition or native audio', () => {
  const continuation = buildRef2vaGraph('Una toma', 42, 5, true, false, 2);
  assert.deepEqual(continuation['5'].inputs['ref_images.ref_image_0'], ['16', 0]);
  assert.deepEqual(continuation['5'].inputs['ref_images.ref_image_1'], ['90', 0]);
  assert.deepEqual(continuation['5'].inputs['ref_images.ref_image_2'], ['93', 0]);
  assert.deepEqual(continuation['5'].inputs['ref_images.ref_image_3'], ['94', 0]);
  assert.equal(continuation['93'].inputs.image, 'character-ref-0.png');
  assert.equal(continuation['94'].inputs.image, 'character-ref-1.png');
  assert.deepEqual(continuation['14'].inputs.audio, ['13', 0]);
  const first = buildRef2vaGraph('Una toma', 42, 5, false, false, 1);
  assert.deepEqual(first['5'].inputs['ref_images.ref_image_1'], ['93', 0]);
  assert.throws(() => buildRef2vaGraph('Una toma', 42, 5, false, false, 3));
});

test('native high detail keeps joint audio and 24 fps without changing preview defaults', () => {
  const g = buildRef2vaGraph('Quiet room', 43, 5, true, false, 1, '768p');
  assert.deepEqual([g['5'].inputs.width, g['5'].inputs.height], [1344, 768]);
  assert.deepEqual(g['14'].inputs.audio, ['13', 0]);
  assert.equal(g['14'].inputs.fps, 24);
  assert.throws(() => buildRef2vaGraph('Quiet room', 43, 5, false, false, 0, '8k'));
});

test('selects the pinned baked TurboFusion checkpoint without AnyFlow LoRA or scheduler', () => {
  const graph = buildRef2vaGraph('A roof at sunset', 42, 6, false, false, 0, '480p', 'singularity-v3-turbofusion8');
  assert.match(graph['1'].inputs.unet_name, /SingularityV3.*TurboFusion8s.*int8/);
  assert.equal(graph['9'].class_type, 'BasicScheduler');
  assert.equal(graph['9'].inputs.steps, 8);
  assert.equal(graph['9'].inputs.scheduler, 'simple');
  assert.equal(graph['20'].inputs.steps, 8);
  assert.equal(graph['7'].inputs.shift_video, 12);
  assert.equal(graph['7'].inputs.shift_audio, 3);
  assert.equal(graph['10'].inputs.sampler_name, 'euler');
  assert.equal(Object.values(graph).some(node => /lora/i.test(node.class_type)), false);
});

test('Singularity uses the previous silent video frames for continuity and retains native audio', () => {
  const graph = buildRef2vaGraph('Continue the motion', 42, 6, true, false, 0, '480p', 'singularity-v3-turbofusion8');
  const [components] = graph['5'].inputs['ref_videos.ref_video_0'];
  const [load] = graph[components].inputs.video;
  assert.equal(graph[components].class_type, 'GetVideoComponents');
  assert.deepEqual(graph[load], { class_type: 'LoadVideo', inputs: { file: 'previous.mp4' } });
  assert.equal(graph['5'].inputs['ref_video_audios.ref_video_audio_0'], undefined);
  assert.equal(graph['14'].inputs.audio[0], '13');
});

test('rejects accidental selection of an unknown renderer profile', () => {
  assert.throws(() => buildRef2vaGraph('A roof at sunset', 42, 6, false, false, 0, '480p', 'unknown'), /profile/i);
});

test('original Ref2VA is a distinct four-step profile, never the hybrid or baked model', () => {
  const g=buildRef2vaGraph('A quiet conversation',42,5,false,false,0,'480p','original-anyflow4');
  assert.equal(g['1'].inputs.unet_name,'minimax_h3_ref2va_pruned_int8_convrot.safetensors');
  assert.equal(g['8'].class_type,'AnyFlow2LoraLoader');
  assert.equal(g['9'].class_type,'AnyFlow2Sigmas');
  assert.equal(g['9'].inputs.steps,4);
  assert.equal(g['14'].inputs.fps,24);
  assert.throws(()=>buildRef2vaGraph('Unqualified long take',42,15,false,false,0,'480p','original-anyflow4'));
});
