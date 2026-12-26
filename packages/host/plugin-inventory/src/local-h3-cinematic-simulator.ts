import { createHash } from 'node:crypto'
import type { H3WorldReceipt } from './local-h3-world-state.ts'
import { assessLocalH3SpeechBudget } from './local-h3-director.ts'

type Visibility='visible'|'offscreen'|'occluded'|'absent'|'unknown'
type Node={ id:string;space:string;zone:string;position?:readonly [number,number,number];boundary?:'entrance'|'exit'|'both' }
type Edge={ from:string;to:string;mode:'walk'|'door'|'ladder'|'stairs'|'vehicle';minSeconds?:number;bidirectional?:boolean }
type Actor={ id:string;role:'principal'|'extra';location:string|null;observedId?:string;visibility:Visibility;evidence?:string }
type Prop={ id:string;holder:string|null|'unknown';location:string|null;observedId?:string;evidence?:string }
type EventBase={ actor:string;start:number;end:number;minSeconds?:number;evidence?:string;ownerEvidence?:string }
type Event=EventBase&(
  { kind:'move';path:readonly string[];mode?:Edge['mode'] }
  |{ kind:'act';action:string;channel?:'body'|'expression'|'gaze'|'hands';evidence?:string }
  |{ kind:'speak';text:string;language?:string;delivery?:string;offscreen?:boolean;intentionalOverlap?:boolean }
  |{ kind:'pickup'|'putdown';prop:string }
  |{ kind:'handoff';prop:string;recipient:string }
  |{ kind:'visibility';visibility:Visibility;reason?:string;cause?:'physical-entry-exit'|'story-time-jump'|'fantasy';rule?:string }
  |{ kind:'teleport';destination:string;rule:string;cause:string }
)
type Shot={
  ordinal:number
  durationSeconds:number
  camera:{
    axis:string|null
    transition:'cut'|'continuous'
    reason?:string
    visible?:readonly string[]
  }
  events:readonly Event[]
}
export interface H3CinematicSimulation {
  readonly nodes:readonly Node[]
  readonly edges:readonly Edge[]
  readonly actors:readonly Actor[]
  readonly props:readonly Prop[]
  readonly fantasyRules?:readonly { id:string;description:string }[]
  readonly shots:readonly Shot[]
}
export interface H3SimulationIssue {
  readonly severity:'invalid'|'unclear'
  readonly shot:number
  readonly time:number
  readonly code:string
  readonly entity:string
  readonly detail:string
}
type SimActor={ id:string;location:string|null;visibility:Visibility;certainty:'observed'|'planned'|'unknown' }
type SimProp={ id:string;holder:string|null|'unknown';location:string|null;certainty:'observed'|'planned'|'unknown' }
export type H3GraphNormalization={ code:'unique-node-alias'|'duplicate-event';shot:number;entity:string;from:string;to:string }
export interface H3SimulationResult {
  readonly status:'valid-plan'|'needs-review'|'replan'
  readonly source:'simulation-only'
  readonly issues:readonly H3SimulationIssue[]
  readonly normalization?:readonly H3GraphNormalization[]
  readonly shots:readonly { ordinal:number;sourcePrompt:string;endActors:readonly SimActor[];endProps:readonly SimProp[] }[]
}
const named=(s:unknown):s is string=>typeof s==='string'&&s.trim().length>0&&s.length<=160
const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)
const key=(s:string)=>s.trim().normalize('NFKC').toLowerCase()
/** An opaque prose action is not a measured exclusive motor operation.
 * Only an explicit channel and literal authored action/excerpt prove exclusivity.
 * Structured graph motion and ownership operations have intrinsic channels. */
const groundedActionChannel=(e:Event,scene:string):boolean=>e.kind!=='act'||(
  !!e.channel&&['body','expression','gaze','hands'].includes(e.channel)&&named(e.evidence)&&named(e.action)
    &&scene.includes(e.evidence)&&key(e.evidence).includes(key(e.action)))
const channel=(e:Event,scene:string)=>{
  if(e.kind==='speak')return 'voice'
  if(e.kind==='visibility')return 'visibility'
  if(['pickup','putdown','handoff'].includes(e.kind))return 'hands'
  // Only a separate, explicitly staged action with a literal source excerpt
  // may run in a distinct channel. An unproven label stays the body channel.
  if(e.kind==='act'&&e.channel&&['expression','gaze','hands'].includes(e.channel)&&groundedActionChannel(e,scene))return e.channel
  return 'body'
}
const propOf=(e:Event)=>'prop'in e?e.prop:undefined
const overlaps=(a:Event,b:Event)=>a.start<b.end&&b.start<a.end
const clone=<T extends object>(items:Iterable<T>):T[]=>[...items].map(v=>({ ...v }))

/** Canonicalize only unambiguous node references and byte-identical duplicate
 * act/move scheduling entries. Never add a location, edge, object or action. */
function normalizeGraph(spec:H3CinematicSimulation){
  const normalization:H3GraphNormalization[]=[]
  const record=(entry:H3GraphNormalization)=>{if(normalization.length<256)normalization.push(entry)}
  const nodeRef=(value:string|null,shot:number,entity:string):string|null=>{
    if(!named(value)||spec.nodes.some(n=>n.id===value))return value
    const idMatches=spec.nodes.filter(n=>named(n.id)&&key(n.id)===key(value))
    const zones=spec.nodes.filter(n=>named(n.zone)&&key(n.zone)===key(value))
    const matches=idMatches.length?idMatches:zones
    if(matches.length!==1||!named(matches[0]?.id))return value
    const canonical=matches[0].id
    record({ code:'unique-node-alias',shot,entity,from:value,to:canonical })
    return canonical
  }
  const normalized:H3CinematicSimulation={ ...spec,
    edges:spec.edges.map(e=>({ ...e,from:nodeRef(e.from,0,'edge')??e.from,to:nodeRef(e.to,0,'edge')??e.to })),
    actors:spec.actors.map(a=>({ ...a,location:nodeRef(a.location,0,a.id) })),
    props:spec.props.map(p=>({ ...p,location:nodeRef(p.location,0,p.id) })),
    shots:spec.shots.map((shot)=>{
      if(!Array.isArray(shot.events)||shot.events.some(e=>!e||typeof e!=='object'))return shot
      const seen=new Set<string>()
      const events=shot.events.flatMap((e:Event):Event[]=>{
        if(e.kind==='act'||e.kind==='move'){
          const encoded=JSON.stringify(e)
          if(seen.has(encoded)){
            record({ code:'duplicate-event',shot:shot.ordinal,entity:e.actor,from:e.kind,to:'identical-entry-removed' })
            return []
          }
          seen.add(encoded)
        }
        if(e.kind==='move'&&Array.isArray(e.path))
          return [{ ...e,path:e.path.map((part:string)=>nodeRef(part,shot.ordinal,e.actor)??part) }]
        if(e.kind==='teleport')return [{ ...e,destination:nodeRef(e.destination,shot.ordinal,e.actor)??e.destination }]
        return [e]
      })
      return { ...shot,events }
    }),
  }
  return { spec:normalized,normalization }
}

/** A deterministic plan check; never a reconstruction of the actual video. No
 * inferred metric coordinates, screen-space motion, or natural-language keyword gates. */
export function simulateH3CinematicPlan(scenePrompts:readonly string[],spec?:H3CinematicSimulation,
  prior?:H3WorldReceipt):H3SimulationResult {
  const issues:H3SimulationIssue[]=[],shots:H3SimulationResult['shots'][number][]=[]
  let normalization:readonly H3GraphNormalization[]=[]
  const add=(severity:H3SimulationIssue['severity'],shot:number,time:number,code:string,entity:string,detail:string)=>
    issues.push({ severity,shot,time,code,entity,detail })
  const result=():H3SimulationResult=>({ source:'simulation-only',status:issues.some(i=>i.severity==='invalid')?'replan':
    issues.length?'needs-review':'valid-plan',issues,shots,...(normalization.length?{ normalization }:{}) })
  if(prior){const { receiptSha,...draft }=prior
    if(receiptSha!==createHash('sha256').update(JSON.stringify(draft)).digest('hex')){
      add('unclear',0,0,'unverified-observed-state','director','Prior observation receipt integrity is invalid.');return result()
    }
  }
  if(!spec){add('unclear',0,0,'missing-spatial-plan','director','No structured world plan; cannot simulate the prose alone.');return result()}
  if(!Array.isArray(spec.nodes)||!Array.isArray(spec.edges)||!Array.isArray(spec.actors)||!Array.isArray(spec.props)
    ||!Array.isArray(spec.shots)||(spec.fantasyRules!==undefined&&!Array.isArray(spec.fantasyRules))||[...spec.nodes,...spec.edges,...spec.actors,...spec.props,...spec.shots].some(v=>!v||typeof v!=='object')){
    add('invalid',0,0,'invalid-shape','director','Structured world plan is malformed.');return result()
  }
  if(spec.nodes.length>96||spec.edges.length>256||spec.actors.length>36||spec.props.length>72
    ||spec.shots.length!==scenePrompts.length||spec.shots.length>240){
    add('invalid',0,0,'invalid-shape','director','Plan exceeds bounded graph or does not match the original shots.');return result()
  }
  const normalized=normalizeGraph(spec)
  spec=normalized.spec;normalization=normalized.normalization
  const nodes=new Map(spec.nodes.map(n=>[n.id,n])),actors=new Map<string,SimActor>(),props=new Map<string,SimProp>()
  if(nodes.size!==spec.nodes.length||spec.nodes.some(n=>!named(n.id)||!named(n.space)||!named(n.zone)
    ||(n.position!==undefined&&(!Array.isArray(n.position)||n.position.length!==3||n.position.some((v:unknown)=>!finite(v)))))){
    add('invalid',0,0,'invalid-stage','director','Duplicate or invalid authored stage nodes.');return result()
  }
  if(spec.edges.some(e=>!nodes.has(e.from)||!nodes.has(e.to)||e.from===e.to
    ||(e.minSeconds!==undefined&&(!finite(e.minSeconds)||e.minSeconds<=0)))){
    add('invalid',0,0,'invalid-path','director','Stage connection is invalid; define exact endpoints and durations.');return result()
  }
  const allIds=[...spec.actors,...spec.props].map(e=>e.id)
  if(new Set(allIds).size!==allIds.length||allIds.some(id=>!named(id))
    ||spec.actors.some(a=>!['principal','extra'].includes(a.role)||!['visible','offscreen','occluded','absent','unknown'].includes(a.visibility))){
    add('invalid',0,0,'identity-duplicate','director','Entity identities must be unique.');return result()
  }
  const previous=prior?.samples.at(-1)?.entities??[]
  const observedNode=(observedId:string|undefined)=>{
    const e=previous.find(x=>x.id===observedId)
    if(!e||e.visibility!=='visible'||!e.location)return undefined
    const at=e.location
    const matches=spec.nodes.filter(n=>key(n.space)===key(at.space)&&key(n.zone)===key(at.zone))
    return matches.length===1?matches[0]?.id:undefined
  }
  const observedActors=new Map(spec.actors.flatMap(a=>a.observedId?[[a.observedId,a.id] as const]:[]))
  for(const a of spec.actors){
    if(a.location!==null&&!nodes.has(a.location))add('invalid',0,0,'unknown-node',a.id,'Initial actor location is not on the stage graph.')
    const observed=observedNode(a.observedId)
    if(a.observedId&&!observed)add('unclear',0,0,'missing-observed-location',a.id,'Last visible world location is unavailable or not mapped uniquely.')
    if(observed&&a.location!==null&&a.location!==observed)add('invalid',0,0,'observed-location-conflict',a.id,
      'Authored starting location contradicts the last actual visible location; provide a transition.')
    actors.set(a.id,{ id:a.id,location:observed??a.location,visibility:a.visibility,
      certainty:observed?'observed':a.location?'planned':'unknown' })
  }
  for(const p of spec.props){
    if(p.holder!==null&&p.holder!=='unknown'&&!actors.has(p.holder))
      add('invalid',0,0,'unknown-holder',p.id,'Prop holder is not an actor in the stage.')
    if(p.location!==null&&!nodes.has(p.location))add('invalid',0,0,'unknown-node',p.id,'Initial prop location is not on stage.')
    const actual=previous.find(e=>e.id===p.observedId&&e.visibility==='visible')
    const observed=observedNode(p.observedId)
    const holder=actual?.holder==='none'?null:actual?.holder&&actual.holder!=='unknown'?observedActors.get(actual.holder):undefined
    if(holder!==undefined&&p.holder!=='unknown'&&p.holder!==holder)
      add('invalid',0,0,'observed-holder-conflict',p.id,'Authored prop holder contradicts actual observed ownership.')
    props.set(p.id,{ id:p.id,holder:holder!==undefined?holder:p.holder,location:observed??p.location,
      certainty:observed||holder!==undefined?'observed':p.location||p.holder!=='unknown'?'planned':'unknown' })
  }
  for(const e of previous){
    if(e.visibility==='visible'&&!spec.actors.some(a=>a.observedId===e.id)&&!spec.props.some(p=>p.observedId===e.id))
      add('unclear',0,0,'unmapped-observed-entity',e.id,'Visible previous entity missing from simulator; do not assume it disappeared.')
  }
  const fantasy=spec.fantasyRules??[]
  if(fantasy.some(r=>!r||!named(r.id)||!named(r.description))||new Set(fantasy.map(r=>r.id)).size!==fantasy.length){
    add('invalid',0,0,'invalid-fantasy-rules','director','Fantasy rules must be explicit and uniquely identified.');return result()
  }
  const rules=new Map(fantasy.map(r=>[r.id,r.description]))
  let priorAxis:string|null=null
  const uncertainActorLocation=new Set<string>()
  const stageEdge=(from:string,to:string,mode:Edge['mode']|undefined)=>spec.edges.find(e=>(!mode||e.mode===mode)
    &&((e.from===from&&e.to===to)||(e.bidirectional&&e.to===from&&e.from===to)))
  const location=(id:string)=>actors.get(id)?.location??null
  for(const [index,shot] of spec.shots.entries()){
    const ord=index+1
    if(!shot.camera||!['cut','continuous'].includes(shot.camera.transition)||!Array.isArray(shot.events)
      ||shot.events.some((e:Event)=>!e||typeof e!=='object'||!['move','act','speak','pickup','putdown','handoff','visibility','teleport'].includes(e.kind))
      ||(shot.camera.visible!==undefined&&!Array.isArray(shot.camera.visible))
      ||(shot.camera.axis!==null&&!named(shot.camera.axis))
      ||shot.ordinal!==ord||!finite(shot.durationSeconds)||shot.durationSeconds<=0||shot.durationSeconds>15||shot.events.length>80){
      add('invalid',ord,0,'invalid-shot','director','Shot duration, ordinal or event count is invalid.');continue
    }
    if(priorAxis&&shot.camera.axis&&key(priorAxis)!==key(shot.camera.axis)&&!named(shot.camera.reason))
      add('unclear',ord,0,'axis-change','camera','Camera axis changed without an authored motivated cut or continuous camera movement.')
    if(shot.camera.axis)priorAxis=shot.camera.axis
    const visible=shot.camera.visible
    if(visible){
      if(visible.some((id:string)=>!actors.has(id)))add('invalid',ord,0,'unknown-visible-actor','camera','Visible cast names unknown actors.')
      for(const actor of actors.values()){
        if(actor.visibility==='absent'&&visible.includes(actor.id))
          add('unclear',ord,0,'unexplained-reentry',actor.id,'Previously absent actor needs an explicit return.')
        else if(actor.visibility!=='absent')actor.visibility=visible.includes(actor.id)?'visible':'offscreen'
      }
    }
    const invalid=new Set<Event>()
    const fail=(event:Event,code:string,detail:string)=>{
      if(event.kind==='move'||event.kind==='teleport')uncertainActorLocation.add(event.actor)
      invalid.add(event);add('invalid',ord,event.start,code,event.actor,detail)
    }
    const doubt=(event:Event,code:string,detail:string)=>add('unclear',ord,event.start,code,event.actor,detail)
    for(const event of shot.events){
      if(!actors.has(event.actor)||!finite(event.start)||!finite(event.end)||event.start<0
        ||event.end<=event.start||event.end>shot.durationSeconds){
        fail(event,'invalid-clock','Actor or explicit event interval is outside the shot.');continue
      }
      if(event.minSeconds!==undefined&&(!finite(event.minSeconds)||event.minSeconds<=0||event.end-event.start<event.minSeconds))
        fail(event,'action-too-short','Authored event duration is not physically sufficient for the declared action.')
      if(event.kind==='speak'){
        if(!named(event.text))fail(event,'missing-dialogue','Dialogue is empty.')
        else if(assessLocalH3SpeechBudget({ dialogue:event.text,durationSeconds:event.end-event.start+1.25,
          language:event.language,delivery:event.delivery }).status==='replan')
          fail(event,'speech-overrun','Dialogue exceeds its scheduled speech interval.')
      }
    }
    for(let i=0;i<shot.events.length;i++)for(let j=i+1;j<shot.events.length;j++){
      const a=shot.events[i],b=shot.events[j]
      if(!a||!b)continue
      if(invalid.has(a)||invalid.has(b)||!overlaps(a,b))continue
      if(a.kind==='speak'&&b.kind==='speak'){
        if(a.actor===b.actor||!a.intentionalOverlap||!b.intentionalOverlap)
          fail(b,'dialogue-overlap','Unplanned or same-speaker overlapping lines.')
      }else if(a.actor===b.actor&&channel(a,scenePrompts[index]??'')===channel(b,scenePrompts[index]??'')){
        const scene=scenePrompts[index]??''
        // Do not turn an ungrounded supplemental annotation into a proved
        // physical conflict. Explicit graph moves and grounded exclusive
        // action channels remain hard constraints; uncertain plans are never
        // marked valid or treated as observations.
        if(groundedActionChannel(a,scene)&&groundedActionChannel(b,scene))
          fail(b,'actor-action-overlap','Actor is assigned incompatible simultaneous actions in the same grounded channel ('+channel(a,scene)+').')
        else
          doubt(b,'actor-action-overlap','Overlapping action annotations ('+a.kind+'/'+b.kind+') lack literal channel evidence; cannot establish physical incompatibility. Distinguish gaze, expression, posture and movement or schedule separate intervals.')
      }
      if(propOf(a)&&propOf(a)===propOf(b))fail(b,'prop-action-overlap','Same prop has overlapping ownership actions.')
    }
    type TimedEvent={ time:number;phase:'start'|'end';event:Event }
    const events=shot.events.flatMap((event:Event)=>[{ time:event.start,phase:'start' as const,event },{ time:event.end,phase:'end' as const,event }])
      .sort((a:TimedEvent,b:TimedEvent)=>a.time-b.time||(a.phase==='end'?-1:1)-(b.phase==='end'?-1:1))
    const activeMoves=new Set<string>()
    const movingProps=new Set<string>()
    const projected=new Map<Event,()=>void>()
    for(const item of events){
      const e=item.event,actor=actors.get(e.actor)
      if(!actor||invalid.has(e))continue
      if(item.phase==='end'){
        projected.get(e)?.();if(e.kind==='move'||e.kind==='teleport')activeMoves.delete(e.actor)
        const pendingProp=propOf(e)
        if(pendingProp)movingProps.delete(pendingProp)
        continue
      }
      if(actor.visibility==='absent'&&e.kind!=='visibility'){
        fail(e,'absent-actor-action','Absent actor cannot act without an explicit reentry.');continue
      }
      if(e.kind==='move'){
        if(!Array.isArray(e.path)||e.path.length<2||e.path.some((n:string)=>!nodes.has(n))){fail(e,'unknown-movement-path','Movement route must consist of named graph nodes.');continue}
        if(actor.location&&actor.location!==e.path[0]){fail(e,'movement-origin-conflict','Movement starts from a different location than the prior state.');continue}
        if(!actor.location)doubt(e,'unknown-movement-origin','Starting location has not been established.')
        let duration=0,unknownDuration=false
        for(let k=1;k<e.path.length;k++){
          const from=e.path[k-1],to=e.path[k]
          const edge=from!==undefined&&to!==undefined?stageEdge(from,to,e.mode):undefined
          if(!edge){fail(e,'disconnected-trajectory','No physical connection for this movement (door/ladder/route missing).');break}
          if(edge.minSeconds===undefined)unknownDuration=true;else duration+=edge.minSeconds
        }
        if(invalid.has(e))continue
        if(duration>e.end-e.start){fail(e,'movement-too-short','Declared route cannot fit the event duration.');continue}
        if(unknownDuration)doubt(e,'unmeasured-travel-time','Travel duration is unmeasured; no physical speed is invented.')
        const destination=e.path.at(-1)
        if(destination===undefined){fail(e,'unknown-movement-path','Movement destination is missing.');continue}
        activeMoves.add(actor.id)
        projected.set(e,()=>{actor.location=destination;actor.certainty='planned'})
      }else if(e.kind==='teleport'){
        if(!nodes.has(e.destination)||!named(e.cause)||!named(rules.get(e.rule))){
          fail(e,'undeclared-fantasy-transition','Teleportation requires a named fantasy rule, cause and destination.');continue
        }
        activeMoves.add(actor.id)
        projected.set(e,()=>{actor.location=e.destination;actor.certainty='planned'})
      }else if(e.kind==='visibility'){
        if(!['visible','offscreen','occluded','absent','unknown'].includes(e.visibility)){
          fail(e,'invalid-visibility','Visibility state is invalid.');continue
        }
        if(e.visibility==='absent'||actor.visibility==='absent'){
          const boundary=nodes.get(actor.location??'')?.boundary
          const physical=e.cause==='physical-entry-exit'&&
            (boundary==='both'||boundary===(e.visibility==='absent'?'exit':'entrance'))
          const exception=e.cause==='story-time-jump'&&shot.camera.transition==='cut'
            ||e.cause==='fantasy'&&!!e.rule&&named(rules.get(e.rule))
          if(!named(e.reason)||(!physical&&!exception)){
            fail(e,'unexplained-exit-or-entry','Absence/reentry needs a physical entrance/exit, deliberate time cut or declared fantasy rule.');continue
          }
        }
        projected.set(e,()=>{actor.visibility=e.visibility})
      }else if(e.kind==='speak'){
        if(actor.visibility!=='visible'&&!e.offscreen)
          doubt(e,'speaker-visibility','Speaker not known visible; mark offscreen/dialogue or establish camera visibility.')
      }else if('prop'in e){
        const prop=props.get(e.prop)
        if(!prop||movingProps.has(e.prop)){fail(e,'invalid-prop','Prop missing or already reserved by concurrent action.');continue}
        if(activeMoves.has(actor.id)||(e.kind==='handoff'&&activeMoves.has(e.recipient))){
          doubt(e,'moving-transfer','Hand contact during an ongoing trajectory has no measured intermediate location.');continue
        }
        const node=location(actor.id)
        if(e.kind==='pickup'){
          if(prop.holder&&prop.holder!=='unknown'){fail(e,'pickup-owned-prop','Prop is already held by another actor.');continue}
          if(!node||!prop.location||prop.holder==='unknown'){doubt(e,'pickup-unproved','Prop/actor co-location or ownership unknown.');continue}
          if(prop.location!==node){
            if(uncertainActorLocation.has(actor.id))doubt(e,'pickup-location-after-invalid-movement','Earlier invalid movement prevents independent location proof.')
            else fail(e,'pickup-location-conflict','Actor and prop are in different world locations.')
            continue
          }
          projected.set(e,()=>{prop.holder=actor.id;prop.location=null;prop.certainty='planned'})
        }else{
          if(prop.holder==='unknown'){doubt(e,'holder-unproved','Current holder is unknown.');continue}
          if(prop.holder!==actor.id){fail(e,'wrong-prop-owner','Only the current holder can release or transfer this prop.');continue}
          if(e.kind==='putdown'){
            if(!node){doubt(e,'putdown-location-unknown','Release location unknown.');continue}
            projected.set(e,()=>{prop.holder=null;prop.location=node;prop.certainty='planned'})
          }else if(e.kind==='handoff'){
            if(!actors.has(e.recipient)||e.recipient===actor.id){fail(e,'invalid-recipient','Handoff recipient invalid.');continue}
            const recipientLoc=location(e.recipient)
            if(!node||!recipientLoc){doubt(e,'handoff-location-unknown','Cannot establish proximity for handoff.');continue}
            if(node!==recipientLoc){fail(e,'handoff-location-conflict','Actors are in different physical locations.');continue}
            projected.set(e,()=>{prop.holder=e.recipient;prop.location=null;prop.certainty='planned'})
          }
        }
        movingProps.add(e.prop)
      }
    }
    const sourcePrompt=scenePrompts[index]
    if(sourcePrompt===undefined){add('invalid',ord,0,'invalid-shot','director','Original shot prompt is missing.');continue}
    shots.push({ ordinal:ord,sourcePrompt,endActors:clone(actors.values()),endProps:clone(props.values()) })
  }
  return result()
}
