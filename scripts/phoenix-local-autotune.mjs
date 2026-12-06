// Advisory policy functions. These do not install artifacts, run benchmarks, or change runtime settings.
// Manifest authenticity must be verified by the trusted Host before calling the planner.
export function selectTunedProfile(baseline, candidates, limits) {
  const valid = r => r && typeof r.id === 'string' && r.id.length > 0 && typeof r.fingerprint === 'string' && r.fingerprint.length > 0
    && ['decodeTokensPerSecond','ttftMs','peakHostBytes','peakGpuBytes','qualityScore'].every(k => Number.isFinite(r[k]) && r[k] >= 0)
    && r.decodeTokensPerSecond > 0 && r.qualityScore <= 1 && Number.isSafeInteger(r.samples) && r.samples >= 3
    && r.toolRoundTrip === true && r.stable === true
  if (!limits || !['maxHostBytes','maxGpuBytes','maxTtftRegression','minSpeedGain','maxQualityDrop'].every(k => Number.isFinite(limits[k]) && limits[k] >= 0)) return {status:'invalid-policy'}
  if (!valid(baseline) || baseline.peakHostBytes > limits.maxHostBytes || baseline.peakGpuBytes > limits.maxGpuBytes) return {status:'baseline-unverified'}
  if (!Array.isArray(candidates)) return {status:'invalid-candidates'}
  const eligible = candidates.filter(r => valid(r) && r.fingerprint === baseline.fingerprint
    && r.peakHostBytes <= limits.maxHostBytes && r.peakGpuBytes <= limits.maxGpuBytes
    && r.ttftMs <= baseline.ttftMs * (1 + limits.maxTtftRegression)
    && r.qualityScore >= baseline.qualityScore - limits.maxQualityDrop
    && r.decodeTokensPerSecond > baseline.decodeTokensPerSecond
    && r.decodeTokensPerSecond >= baseline.decodeTokensPerSecond * (1 + limits.minSpeedGain))
    .sort((a,b) => b.decodeTokensPerSecond-a.decodeTokensPerSecond || a.ttftMs-b.ttftMs || a.peakGpuBytes-b.peakGpuBytes || a.id.localeCompare(b.id))
  return eligible.length ? {status:'candidate',profileId:eligible[0].id,speedGain:eligible[0].decodeTokensPerSecond/baseline.decodeTokensPerSecond-1}
    : {status:'retain-baseline',profileId:baseline.id}
}

export function planVerifiedDependencies(requiredIds, manifest, installed, policy) {
  if (!Array.isArray(requiredIds) || !Array.isArray(manifest) || !Array.isArray(installed) || !policy || !Array.isArray(policy.allowedOrigins) || !Number.isSafeInteger(policy.freeDiskBytes) || policy.freeDiskBytes < 0) return {status:'invalid-input'}
  if (manifest.length>128 || requiredIds.length>128) return {status:'invalid-input'}
  const byId=new Map()
  for(const entry of manifest){
    if(!entry || typeof entry.id!=='string' || !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(entry.id) || byId.has(entry.id)) return {status:'invalid-manifest'}
    byId.set(entry.id,entry)
  }
  const visiting=new Set(), done=new Set(), actions=[];let bytes=0
  function visit(id) {
    if(done.has(id))return null
    if(visiting.has(id))return 'dependency-cycle'
    const e=byId.get(id)
    if(!e)return 'missing-dependency'
    if(typeof e.version!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79}$/.test(e.version)||typeof e.sha256!=='string'||!/^[a-f0-9]{64}$/.test(e.sha256)||!Number.isSafeInteger(e.bytes)||e.bytes<=0||!Array.isArray(e.dependsOn)||!Array.isArray(e.platforms)||!e.platforms.includes(policy.platform)||typeof e.requiresElevation!=='boolean')return 'invalid-artifact'
    // Deliberately narrow canonical HTTPS artifact syntax; the downloader must also reject redirects.
    const origin=typeof e.url==='string'&&/^https:\/\/([a-z0-9.-]+)\/[a-zA-Z0-9._~/%+-]+$/.exec(e.url)
    if(!origin||!policy.allowedOrigins.includes('https://'+origin[1])||e.url.includes('\\'))return 'invalid-origin'
    visiting.add(id)
    for(const dep of e.dependsOn){const error=visit(dep);if(error)return error}
    visiting.delete(id);done.add(id)
    if(installed.some(x=>x&&x.id===id&&x.version===e.version&&x.sha256===e.sha256&&x.verified===true))return null
    if(e.requiresElevation)return 'approval-required'
    bytes+=e.bytes
    if(!Number.isSafeInteger(bytes)||bytes>policy.freeDiskBytes)return 'disk-headroom'
    actions.push({id,version:e.version,url:e.url,sha256:e.sha256,bytes:e.bytes})
    return null
  }
  for(const id of requiredIds){const reason=visit(id);if(reason)return {status:'blocked',reason}}
  return {status:'planned',downloadBytes:bytes,actions}
}
