import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {prepareScale,confirmScalePreview,gateSixteen} from './ng-scale-contract.mjs';
const fixtures=JSON.parse(fs.readFileSync(new URL('synthetic-cpu-plan-fixtures.json',import.meta.url)));
const expected={16:[396,4,12],20:[481,5,1],24:[583,6,7],60:[1450,15,10]};
for(const [duration,row] of Object.entries(fixtures)){
 test('actual CPU planner '+duration+'s, preserves exact shot identity and bounded chunks',()=>{
  const contract=prepareScale({durationSeconds:+duration,fixture:row.fixture});
  const bound=confirmScalePreview(contract,row.preview);
  assert.deepEqual([contract.rawFrames,bound.parts.length,contract.trimFrames],expected[duration]);
  assert.equal(bound.renderReady,false);
  assert.equal(bound.qualifies16,duration==='16');
  if(duration==='16'){
    assert.equal(gateSixteen({contract,bound,availableRAMBytes:16*1024**3,hardwareMemoryProfileVerified:true,operatorQualifiedOptIn:true}).allowed,true);
    assert.throws(()=>gateSixteen({contract,bound,availableRAMBytes:8*1024**3,hardwareMemoryProfileVerified:true,operatorQualifiedOptIn:true}),/RAM/);
    assert.throws(()=>gateSixteen({contract,bound,availableRAMBytes:16*1024**3,hardwareMemoryProfileVerified:false,operatorQualifiedOptIn:true}),/not qualified/);
  }else assert.throws(()=>gateSixteen({contract,bound,availableRAMBytes:32*1024**3,hardwareMemoryProfileVerified:true,operatorQualifiedOptIn:true}),/not qualified/);
 });
}
test('reject short raw, unknown shot id, discontinuous native part and wrong sampled head',()=>{
 const row=fixtures['16'],contract=prepareScale({durationSeconds:16,fixture:row.fixture});
 for(const change of [
  p=>p.total_frames=379,
  p=>p.chunks[1].shots[0].shot_id='other',
  p=>p.chunks[1].story_start_f++,
  p=>p.chunks[2].head_frames=0
 ]){const p=structuredClone(row.preview);change(p);assert.throws(()=>confirmScalePreview(contract,p));}
});

for (const duration of [24, 60]) {
 test(`source-tree split${duration} worker resolves its shared contract and rejects unqualified invocation`, () => {
  const worker = fileURLToPath(new URL(`split${duration}/ng-split${duration}-worker.mjs`, import.meta.url));
  const run = spawnSync(process.execPath, [worker], {encoding:'utf8', timeout:10_000});
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Explicit host-owned qualification required/);
  assert.doesNotMatch(run.stderr, /ERR_MODULE_NOT_FOUND/);
 });
}
