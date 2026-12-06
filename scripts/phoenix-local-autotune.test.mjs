import test from 'node:test'
import assert from 'node:assert/strict'
import { selectTunedProfile, planVerifiedDependencies } from './phoenix-local-autotune.mjs'

const baseline = {"id":"base","fingerprint":"model-revision-engine-hardware-workload","decodeTokensPerSecond":10,"ttftMs":100,"peakHostBytes":100,"peakGpuBytes":100,"qualityScore":1,"samples":3,"toolRoundTrip":true,"stable":true}
const policy = {"maxHostBytes":200,"maxGpuBytes":200,"maxTtftRegression":0.1,"minSpeedGain":0.05,"maxQualityDrop":0}
const candidate = {"id":"fast","fingerprint":"model-revision-engine-hardware-workload","decodeTokensPerSecond":15,"ttftMs":100,"peakHostBytes":100,"peakGpuBytes":100,"qualityScore":1,"samples":3,"toolRoundTrip":true,"stable":true}
const lib = {"id":"runtime","version":"1.0","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","bytes":50,"url":"https://example.com/runtime.zip","platforms":["win32-x64"],"dependsOn":[],"requiresElevation":false}
const dep = {"id":"gpu","version":"1.0","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","bytes":50,"url":"https://example.com/runtime.zip","platforms":["win32-x64"],"dependsOn":["runtime"],"requiresElevation":false}
const p = {"platform":"win32-x64","allowedOrigins":["https://example.com"],"freeDiskBytes":200}
const fixtures = [
  ["tune accepts gain", ()=>selectTunedProfile(baseline,[candidate],policy).profileId, "fast"],
  ["tune rejects broken tools", ()=>selectTunedProfile(baseline,[{...candidate,toolRoundTrip:false}],policy).profileId, "base"],
  ["tune rejects memory excess", ()=>selectTunedProfile(baseline,[{...candidate,peakGpuBytes:201}],policy).profileId, "base"],
  ["tune rejects different fingerprint", ()=>selectTunedProfile(baseline,[{...candidate,fingerprint:'other'}],policy).profileId, "base"],
  ["tune rejects quality drop", ()=>selectTunedProfile(baseline,[{...candidate,qualityScore:.9}],policy).profileId, "base"],
  ["tune rejects weak evidence", ()=>selectTunedProfile(baseline,[{...candidate,samples:1}],policy).profileId, "base"],
  ["tune rejects latency regression", ()=>selectTunedProfile(baseline,[{...candidate,ttftMs:150}],policy).profileId, "base"],
  ["plan orders dependencies", ()=>planVerifiedDependencies(['gpu'],[dep,lib],[],p).actions.map(x=>x.id).join(','), "runtime,gpu"],
  ["plan reuses verified artifact", ()=>planVerifiedDependencies(['runtime'],[lib],[{...lib,verified:true}],p).downloadBytes, 0],
  ["plan rejects untrusted origin", ()=>planVerifiedDependencies(['runtime'],[{...lib,url:'https://evil.example/file'}],[],p).reason, "invalid-origin"],
  ["plan blocks elevation", ()=>planVerifiedDependencies(['runtime'],[{...lib,requiresElevation:true}],[],p).reason, "approval-required"],
  ["plan blocks insufficient disk", ()=>planVerifiedDependencies(['runtime'],[lib],[],{...p,freeDiskBytes:1}).reason, "disk-headroom"],
  ["plan detects cycle", ()=>planVerifiedDependencies(['gpu'],[dep,{...lib,dependsOn:['gpu']}],[],p).reason, "dependency-cycle"],
  ["plan rejects invalid hash", ()=>planVerifiedDependencies(['runtime'],[{...lib,sha256:'bad'}],[],p).reason, "invalid-artifact"]
]
for (const [name, run, expected] of fixtures) test(name, () => assert.equal(run(), expected))
