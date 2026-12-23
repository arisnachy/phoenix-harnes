import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {prepareScale,confirmScalePreview} from './ng-scale-contract.mjs';
import {gateTwentyFour} from './scale24-contract.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const row=JSON.parse(fs.readFileSync(new URL('./synthetic-cpu-plan-fixtures.json',import.meta.url)))['24'];
const contract=prepareScale({durationSeconds:24,fixture:row.fixture}),bound=confirmScalePreview(contract,row.preview);
const hardwareProfileSha=sha('synthetic same hardware');
const stream16Proof={profileSha:hardwareProfileSha,durationSeconds:16,collector:'NGCollectVideo',rawFrames:396,exactFrames:384,verifiedMaster:true,exclusiveLeaseVerified:true,retainedLatentIdentityVerified:true,audioReviewed:true,visualReviewed:true,receiptSha:sha('synthetic receipt'),rawMasterSha:sha('raw'),exactMasterSha:sha('exact'),peakVRAMBytes:11*1024**3,totalVRAMBytes:12*1024**3,peakAdditionalSystemCommitBytes:10*1024**3};
const input={contract,bound,availableRAMBytes:20*1024**3,hardwareProfileSha,stream16Proof,operatorQualifiedOptIn:true};
test('actual CPU 24 plan accepts only synthetic qualified proof, mandatory drift review and no approval',()=>{
 const result=gateTwentyFour(input);assert.equal(result.candidateOnly,true);assert.equal(result.requireAudioDriftReview,true);assert.equal(result.approved,false);assert.equal(result.collector,'NGCollectVideo');
});
test('old direct 16 render, absent telemetry, different profile or insufficient RAM do not enable 24',()=>{
 for(const change of [{stream16Proof:undefined},{stream16Proof:{...stream16Proof,collector:'NGCollect'}},{stream16Proof:{...stream16Proof,peakVRAMBytes:12*1024**3}},{hardwareProfileSha:sha('different')},{availableRAMBytes:15*1024**3},{operatorQualifiedOptIn:false}])assert.throws(()=>gateTwentyFour({...input,...change}));
 assert.throws(()=>gateTwentyFour({...input,bound:{...bound,warnings:['late_change']}}));
});
