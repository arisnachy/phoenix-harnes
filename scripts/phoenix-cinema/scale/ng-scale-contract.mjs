/** CPU-only planning/qualification contract for bounded NG local video. */
const FPS=24, EDIT=96, head=22;
const integer=Number.isSafeInteger;
const fail=m=>{throw Error(m)};
export const gridCeil=frames=>{
  if(!integer(frames)||frames<1)fail('Invalid editorial frame count');
  return 5+17*Math.ceil((frames-5)/17);
};
export function prepareScale({durationSeconds,fixture}){
  if(![16,20,24,60].includes(durationSeconds)||!fixture?.director||!Array.isArray(fixture.contexts))fail('Only bounded qualification or CPU planning');
  const total=durationSeconds/4, editorialFrames=durationSeconds*FPS, rawFrames=gridCeil(editorialFrames);
  const f=structuredClone(fixture),d=f.director;
  if(d.width!==864||d.height!==480||d.chunk_seconds!==4||d.mode!=='ref2va'||d.continuity!=='video_audio'||String(d.pin_frames)!=='22')fail('Unqualified model geometry');
  let doc;try{doc=JSON.parse(d.shots)}catch{fail('Requires explicit editorial shots')};
  if(doc?.format!=='h3-director-shots'||doc.schema_version!==1||!Array.isArray(doc.shots)||doc.shots.length!==total||new Set(doc.shots.map(s=>s.id)).size!==total||doc.shots.some((s,i)=>typeof s.id!=='string'||!s.id||s.start!==i*4||s.end!==(i+1)*4||!s.text?.trim()))fail('Editorial shot identity/timing changed');
  if(d.project_seconds!==durationSeconds)fail('Input duration differs from editorial contract');
  d.project_seconds=rawFrames/FPS;
  return {fixture:f,shotIds:doc.shots.map(s=>s.id),durationSeconds,total,editorialFrames,rawFrames,trimFrames:rawFrames-editorialFrames};
}
export function confirmScalePreview(contract,preview){
  if(!preview?.ok||preview.fps!==FPS||preview.width!==864||preview.height!==480||preview.requested_frames!==contract.rawFrames||preview.total_frames!==contract.rawFrames||preview.chunks?.length!==contract.total)fail('Unexpected planner geometry');
  let cursor=0;
  const seen=new Set(),parts=[];
  for(let i=0;i<preview.chunks.length;i++){
    const c=preview.chunks[i];
    if(c.index!==i||c.mode!=='ref2va'||c.story_start_f!==cursor||!integer(c.story_end_f)||c.story_end_f<=cursor||c.story_end_f-cursor!==c.delivered_frames||c.head_frames!==(i?head:0)||c.sampled_frames!==c.delivered_frames+c.head_frames||c.sampled_frames<1||c.sampled_frames>158||(c.sampled_frames-5)%17!==0)fail('Unexpected native part grid');
    for(const s of c.shots??[]){
      const ordinal=contract.shotIds.indexOf(s.shot_id);
      if(ordinal<0||s.shot_start_f!==ordinal*EDIT||s.shot_end_f!==(ordinal+1)*EDIT)fail('Shot identity or range changed');
      seen.add(ordinal);
    }
    parts.push({index:i,startFrame:cursor,endFrame:c.story_end_f,headFrames:c.head_frames,sampledFrames:c.sampled_frames});
    cursor=c.story_end_f;
  }
  if(cursor!==contract.rawFrames||seen.size!==contract.total)fail('Missing editorial identity');
  const warnings=(preview.issues??[]).map(x=>x.code);
  const qualifies16=contract.durationSeconds===16&&parts.every(p=>p.sampledFrames<=124)&&warnings.length===0;
  // Conservative collection estimate: float32 full RGB buffer plus one concat,
  // excludes VAE windows, model staging, audio and Python overhead.
  const onePictureBufferBytes=contract.rawFrames*864*480*3*4;
  return {parts,warnings,qualifies16,requiresAudioDriftReview:warnings.includes('audio_dulling'),estimatedCollectionBytes:2*onePictureBufferBytes,
    qualificationOnly:true,requiresFinalSpeechProof:contract.trimFrames>0,renderReady:false};
}
export function gateSixteen({contract,bound,availableRAMBytes,hardwareMemoryProfileVerified,operatorQualifiedOptIn}){
  if(operatorQualifiedOptIn!==true||hardwareMemoryProfileVerified!==true||!bound.qualifies16||contract.durationSeconds!==16)fail('Longer rendering not qualified');
  // This floor is conservative gating, NOT a proven prediction of maximum RSS.
  if(!integer(availableRAMBytes)||availableRAMBytes<Math.max(12*1024**3,bound.estimatedCollectionBytes+8*1024**3))fail('Insufficient free system RAM before qualification');
  return {allowed:true,qualificationOnly:true,deadlineMs:35*60_000,requireMemoryTelemetry:true,requireExclusiveGpuLease:true,requireAbortAndResumeEvidence:true};
}
