import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

const hex = /^[a-f0-9]{64}$/u
const id = /^[a-z0-9][a-z0-9_-]{0,63}$/u
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const bounded = (value: unknown, limit = 4000) => typeof value === 'string' && value.length > 0 && value.length <= limit && !value.includes('\0')
const natural = (value: number, min = 0) => Number.isSafeInteger(value) && value >= min
const schemaVersion = 1
const schema = `
CREATE TABLE IF NOT EXISTS project (id TEXT PRIMARY KEY CHECK(length(id)<=64));
CREATE TABLE IF NOT EXISTS revisions (
  episode INTEGER NOT NULL, revision INTEGER NOT NULL, sha TEXT NOT NULL, draft TEXT NOT NULL, cast TEXT NOT NULL,
  PRIMARY KEY(episode,revision), UNIQUE(episode,sha));
CREATE TABLE IF NOT EXISTS checkpoints (
  episode INTEGER PRIMARY KEY, revision INTEGER NOT NULL, completed INTEGER NOT NULL, total INTEGER NOT NULL,
  artifact TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN('draft','rendering','rendered-unreviewed')),
  snapshot_sha TEXT NOT NULL, FOREIGN KEY(episode,revision) REFERENCES revisions(episode,revision));
CREATE TABLE IF NOT EXISTS checkpoint_history (
  episode INTEGER NOT NULL, revision INTEGER NOT NULL, snapshot_sha TEXT NOT NULL, snapshot TEXT NOT NULL,
  PRIMARY KEY(episode,snapshot_sha), FOREIGN KEY(episode,revision) REFERENCES revisions(episode,revision));
CREATE TABLE IF NOT EXISTS story_drafts (
  episode INTEGER NOT NULL, revision_sha TEXT NOT NULL, content_sha TEXT NOT NULL, story TEXT NOT NULL,
  PRIMARY KEY(episode,revision_sha,content_sha), FOREIGN KEY(episode,revision_sha) REFERENCES revisions(episode,sha));
CREATE TABLE IF NOT EXISTS evidence (
  episode INTEGER NOT NULL, revision_sha TEXT NOT NULL, shot INTEGER NOT NULL, receipt_sha TEXT NOT NULL,
  candidate_sha TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN('observed','rejected','inconclusive')),
  evidence TEXT NOT NULL, PRIMARY KEY(episode,revision_sha,shot,receipt_sha),
  FOREIGN KEY(episode,revision_sha) REFERENCES revisions(episode,sha));
CREATE INDEX IF NOT EXISTS evidence_candidate ON evidence(candidate_sha);
`

export interface StoryCheckpoint {
  seriesId: string
  episode: number
  draft: { scenes: readonly string[]; storyDraft?: StoryDraft }
  cast: string
  completed: number
  published: boolean
  artifact: string
}

export interface StoryDraft {
  entities: readonly { id: string; kind: 'character' | 'extra' | 'prop' | 'location'; name: string }[]
  beats: readonly { id: string; shot: number; storyTime: number; presentation: number }[]
  versions: readonly {
    entityId: string
    attribute: 'wardrobe' | 'voice' | 'appearance' | 'position' | 'holder' | 'state' | 'physical' | 'psychological' | 'location' | 'health' | 'relationship' | 'goal' | 'life-status'
    storyTime: number
    value: string
  }[]
  facts: readonly { id: string; text: string; knownBy: readonly string[]; storyTime: number; audienceRevealPresentation?:number }[]
  obligations: readonly { id: string; setup: string; resolution: string | null; dueStoryTime?:number; dueEpisode?:number }[]
}

export interface StoryObservation {
  episode: number
  shot: number
  revisionSha: string
  candidateSha: string
  receiptSha: string
  status: 'observed' | 'rejected' | 'inconclusive'
  storyTime: number | null
  presentation: number | null
  observation: unknown
  narrativeTimeSource?: 'authored-plan' | 'unknown'
  source?: 'accepted-niko'
}

interface EpisodeRevision {
  episode: number
  revision: number
  revisionSha: string
  completed: number
  total: number
  artifact: string
  status: 'draft' | 'rendering' | 'rendered-unreviewed'
  draft: unknown
  cast: string
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
/** Caller provides the existing authorized canonical series folder; not a tool argument. */
async function openBible(folder: string, seriesId: string, write: boolean): Promise<DatabaseSync | undefined> {
  if (!id.test(seriesId)) throw Error('Invalid story project')
  const dir = await lstat(folder)
  if (!dir.isDirectory() || dir.isSymbolicLink() || await realpath(folder) !== folder) throw Error('Unsafe story project folder')
  const path = join(folder, 'story-bible.sqlite')
  const stat = await lstat(path).catch((error) => { if (missing(error)) return undefined; throw error })
  if (!stat && !write) return undefined
  for (const file of [path, path + '-journal', path + '-wal', path + '-shm']) {
    const entry = await lstat(file).catch((error) => { if (missing(error)) return undefined; throw error })
    if (entry && (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1)) throw Error('Unsafe story database file')
  }
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path, { readOnly: !write, enableForeignKeyConstraints: true })
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF;')
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    if (!Number.isInteger(version) || version < 0 || version > schemaVersion) throw Error('Unsupported story schema version')
    if (write) {
      db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;')
      transaction(db, () => {
        db.exec(schema)
        db.prepare('INSERT INTO project(id) SELECT ? WHERE NOT EXISTS(SELECT 1 FROM project)').run(seriesId)
        verifyProject(db, seriesId)
        if (version < schemaVersion) db.exec('PRAGMA user_version=1')
      })
    } else verifyProject(db, seriesId)
    return db
  } catch (error) { db.close(); throw error }
}

function verifyProject(db: DatabaseSync, seriesId: string): void {
  const rows = db.prepare('SELECT id FROM project').all()
  if (rows.length !== 1 || rows[0]?.id !== seriesId) throw Error('Story database project mismatch')
}

function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) { db.exec('ROLLBACK'); throw error }
}

async function withWrite<T>(folder: string, project: string, fn: (db: DatabaseSync) => T): Promise<T> {
  const db = await openBible(folder, project, true)
  if (!db) throw Error('Story database unavailable')
  try { return transaction(db, () => fn(db)) } finally { db.close() }
}

function currentRevision(db: DatabaseSync, episode: number) {
  return db.prepare('SELECT c.*,r.sha FROM checkpoints c JOIN revisions r USING(episode,revision) WHERE episode=?').get(episode)
}

/** Existing episode JSON is the operational resume authority. This is a durable,
 * idempotent, transactional projection; a complete MP4 is NOT artistic canon. */
export async function recordStoryCheckpoint(folder: string, value: StoryCheckpoint): Promise<void> {
  const total = value.draft.scenes.length
  if (!id.test(value.seriesId) || !natural(value.episode,1) || !natural(value.completed) || !natural(total,1)
    || value.completed > total || typeof value.published !== 'boolean' || (value.published && value.completed !== total)
    || !bounded(value.artifact,200) || !bounded(value.cast,800)) throw Error('Invalid story checkpoint')
  const story = value.draft.storyDraft === undefined ? undefined : parseStoryDraft(value.draft.storyDraft,total)
  const serialized = JSON.stringify(value.draft)
  if (serialized.length > 4_000_000) throw Error('Story draft too large')
  const sha = storyCheckpointRevisionSha(value)
  const snapshotSha = digest(value)
  const status = value.published ? 'rendered-unreviewed' : value.completed ? 'rendering' : 'draft'
  await withWrite(folder, value.seriesId, (db) => {
    const prior = currentRevision(db,value.episode)
    const same = prior?.sha === sha
    if (same && (Number(prior?.completed) > value.completed
      || (prior?.status === 'rendered-unreviewed' && !value.published))) throw Error('Story checkpoint regression')
    const revision = same ? Number(prior?.revision) : Number(prior?.revision ?? 0)+1
    // Source JSON owns acceptance, including the existing legacy audio migration;
    // preserve prior snapshot history without calling any revision approved.
    if (!same) db.prepare('INSERT INTO revisions VALUES(?,?,?,?,?)').run(value.episode,revision,sha,serialized,value.cast)
    db.prepare('INSERT OR IGNORE INTO checkpoint_history VALUES(?,?,?,?)')
      .run(value.episode,revision,snapshotSha,JSON.stringify(value))
    db.prepare(`INSERT INTO checkpoints VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(episode) DO UPDATE SET revision=excluded.revision,completed=excluded.completed,total=excluded.total,
      artifact=excluded.artifact,status=excluded.status,snapshot_sha=excluded.snapshot_sha`)
      .run(value.episode,revision,value.completed,total,value.artifact,status,snapshotSha)
    if (story) insertStoryDraft(db,value.episode,sha,story)
  })
}

function unique(items: readonly { id: string }[]): boolean {
  return items.every(item => typeof item.id === 'string' && id.test(item.id)) && new Set(items.map(item => item.id)).size === items.length
}

const object = (raw: unknown): raw is Record<string,unknown> => !!raw && typeof raw === 'object' && !Array.isArray(raw)
const keys = (raw: unknown, expected: readonly string[], optional:readonly string[]=[]) => object(raw)
  && Object.keys(raw).every(key=>expected.includes(key)||optional.includes(key)) && expected.every(key => Object.hasOwn(raw,key))
const rowLists = {
  entities: ['id','kind','name'], beats: ['id','shot','storyTime','presentation'],
  versions: ['entityId','attribute','storyTime','value'], facts: ['id','text','knownBy','storyTime'],
  obligations: ['id','setup','resolution'],
} as const

/** Parse model-facing narrative data as an intended plan, never an observation.
 * @param raw - Untrusted authored proposal.
 * @param total - Existing validated editorial shot count.
 * @returns Normalized copy of the exact structured narrative.
 */
export function parseStoryDraft(raw:unknown, total:number):StoryDraft {
  if (!natural(total,1) || !object(raw) || !keys(raw,Object.keys(rowLists))) throw Error('Invalid story draft')
  for (const [field, expected] of Object.entries(rowLists)) {
    if (!Array.isArray(raw[field]) || !raw[field].every(row => keys(row,expected,field==='facts'?['audienceRevealPresentation']:
      field==='obligations'?['dueStoryTime','dueEpisode']:[]))) throw Error('Invalid story draft rows')
  }
  const data = JSON.stringify(raw)
  if (data.length > 500_000) throw Error('Story draft too large')
  const story = JSON.parse(data) as StoryDraft
  if (!unique(story.entities) || !unique(story.beats) || !unique(story.facts) || !unique(story.obligations)) throw Error('Invalid story IDs')
  const entities = new Set(story.entities.map(e => e.id))
  if (story.entities.some(e => typeof e.id !== 'string' || !bounded(e.name,120)
    || !['character','extra','prop','location'].includes(e.kind))
    || story.beats.some(b => typeof b.id !== 'string' || !natural(b.shot,1) || b.shot > total
      || !natural(b.storyTime) || !natural(b.presentation,1))
    || new Set(story.beats.map(b => b.presentation)).size !== story.beats.length
    || story.versions.some(v => !entities.has(v.entityId) || !natural(v.storyTime)
      || !['wardrobe','voice','appearance','position','holder','state','physical','psychological','location','health','relationship','goal','life-status'].includes(v.attribute) || !bounded(v.value))
    || story.facts.some(f => typeof f.id !== 'string' || !bounded(f.text) || !natural(f.storyTime)
      || !Array.isArray(f.knownBy) || f.knownBy.some(k => !entities.has(k))
      || (f.audienceRevealPresentation!==undefined&&!natural(f.audienceRevealPresentation,1)))
    || story.obligations.some(o => typeof o.id !== 'string' || !bounded(o.setup)
      || (o.resolution !== null && !bounded(o.resolution))
      || (o.dueStoryTime!==undefined&&!natural(o.dueStoryTime)) || (o.dueEpisode!==undefined&&!natural(o.dueEpisode,1)))) throw Error('Invalid story references')
  return story
}

function insertStoryDraft(db:DatabaseSync, episode:number, revisionSha:string, story:StoryDraft):void {
  db.prepare('INSERT OR IGNORE INTO story_drafts VALUES(?,?,?,?)').run(episode,revisionSha,digest(story),JSON.stringify(story))
}

/** A planning document only. Narrative time and audience/presentation time
 * are different clocks; a future reveal is not a character's current knowledge. */
export async function recordStoryDraft(folder:string, project:string, episode:number, revisionSha:string, story:StoryDraft):Promise<void> {
  if (!natural(episode,1) || !hex.test(revisionSha)) throw Error('Invalid story draft')
  await withWrite(folder,project,(db) => {
    const current = currentRevision(db,episode)
    if (current?.sha !== revisionSha) throw Error('Story revision mismatch')
    insertStoryDraft(db,episode,revisionSha,parseStoryDraft(story,Number(current.total)))
  })
}

/** A bounded read-only projection of ONE exact revision, not the full history.
 * @param folder - Existing authorized project folder.
 * @param project - Stable project ID.
 * @param episode - Exact requested episode.
 * @param expected - When provided, verify against authoritative JSON revision and progress.
 * @returns Planned context or undefined, never an approval.
 */
export async function readStoryContext(folder:string, project:string, episode:number,
  expected?:{ revisionSha:string; completed:number; published:boolean }) {
  if (!natural(episode,1)) throw Error('Invalid story episode')
  const db = await openBible(folder,project,false)
  if (!db) return undefined
  try {
    db.exec('BEGIN')
    const current = currentRevision(db,episode)
    if (!current || typeof current.sha !== 'string' || (expected !== undefined && (current.sha !== expected.revisionSha
      || current.completed !== expected.completed || (current.status === 'rendered-unreviewed') !== expected.published))) return undefined
    const row = db.prepare('SELECT story,content_sha FROM story_drafts WHERE episode=? AND revision_sha=? ORDER BY rowid DESC LIMIT 1')
      .get(episode,current.sha)
    const story = row ? parseStoryDraft(JSON.parse(String(row.story)),Number(current.total)) : undefined
    if (story && digest(story) !== row?.content_sha) throw Error('Story draft digest mismatch')
    const max = 20_000
    const truncated = !!story && JSON.stringify(story).length > max
    const selection:StoryDraft | undefined = !story ? undefined : !truncated ? story : {
      entities:story.entities.slice(0,16), beats:story.beats.slice(0,16), versions:story.versions.slice(-12),
      facts:story.facts.slice(-8), obligations:story.obligations.slice(0,8),
    }
    // If very verbose records still exceed the envelope, return identity/counts
    // rather than partial text or a malformed draft. No additional plan limit.
    const selected = selection && JSON.stringify(selection).length <= max ? selection : undefined
    const evidence=db.prepare('SELECT evidence FROM evidence WHERE episode=? AND revision_sha=? AND shot<=? ORDER BY shot DESC LIMIT 3')
      .all(episode,current.sha,Number(current.completed)).map(r=>JSON.parse(String(r.evidence)) as StoryObservation)
    const observed=evidence.filter(item=>item.source==='accepted-niko').map((item)=>{
      const raw=object(item.observation)?item.observation:undefined
      const endpoint=raw&&object(raw.endpoint)?raw.endpoint:undefined
      const value={ shot:item.shot,status:item.status,candidateSha:item.candidateSha,receiptSha:item.receiptSha,
        storyTime:item.storyTime,presentation:item.presentation,narrativeTimeSource:item.narrativeTimeSource,
        source:'observed-not-canon' as const,...(endpoint?{ endpoint }:{} ) }
      if(JSON.stringify(value).length<=10_000)return value
      const { endpoint:_endpoint,...identity }=value
      return { ...identity,truncated:true as const }
    })
    db.exec('COMMIT')
    return { source:'planned-not-observed'  as const, episode, revision:Number(current.revision),
      revisionSha:current.sha, checkpointSha:String(current.snapshot_sha), status:String(current.status),
      completed:Number(current.completed), total:Number(current.total),
      truncated, observed, ...(selected ? { story:selected } : {}),
      ...(story ? { counts:Object.fromEntries(Object.keys(rowLists).map(k => [k,story[k as keyof StoryDraft].length])) } : {}) }
  } finally { db.close() }
}

export interface HistoricalStoryQuery {
  storyTime:number
  audienceThroughEpisode:number
  audienceThroughPresentation:number
}

/** Two clocks: simulations of authored historical state do not establish
 * physical canon, while an intended audience reveal follows presentation.
 * @param folder - Authorized project folder.
 * @param project - Stable project ID.
 * @param query - Story instant plus independent presentation cursor.
 * @returns Bounded provenance-rich authored state, never approved observations.
 */
export async function readHistoricalStoryPlan(folder:string,project:string,query:HistoricalStoryQuery){
  if(!natural(query.storyTime)||!natural(query.audienceThroughEpisode)||!natural(query.audienceThroughPresentation))
    throw Error('Invalid historical story query')
  const db=await openBible(folder,project,false)
  if(!db)return undefined
  const cte=`WITH active AS (
    SELECT d.episode,d.revision_sha,d.story FROM story_drafts d JOIN checkpoints c ON c.episode=d.episode
    JOIN revisions r ON r.episode=c.episode AND r.revision=c.revision AND r.sha=d.revision_sha
    WHERE d.rowid=(SELECT MAX(d2.rowid) FROM story_drafts d2 WHERE d2.episode=d.episode AND d2.revision_sha=d.revision_sha)
  )`
  try{
    db.exec('BEGIN')
    type Version=StoryDraft['versions'][number]
    type Fact=StoryDraft['facts'][number]
    type Obligation=StoryDraft['obligations'][number]
    type Provenance={ episode:number;revisionSha:string }
    const decode=<T extends object>(rows:Record<string,unknown>[])=>rows.map(r=>({
      ...JSON.parse(String(r.value)) as T,episode:Number(r.episode),revisionSha:String(r.revision_sha),
    }) as T&Provenance)
    const states=decode<Version>(db.prepare(cte+`, expanded AS(
      SELECT active.episode,active.revision_sha,j.value,
        DENSE_RANK() OVER(PARTITION BY json_extract(j.value,'$.entityId'),json_extract(j.value,'$.attribute')
          ORDER BY json_extract(j.value,'$.storyTime') DESC) rank
      FROM active,json_each(active.story,'$.versions') j WHERE json_extract(j.value,'$.storyTime')<=?
    ) SELECT episode,revision_sha,value FROM expanded WHERE rank=1 ORDER BY episode DESC LIMIT 101`).all(query.storyTime))
    const facts=decode<Fact>(db.prepare(cte+`, expanded AS(
      SELECT active.episode,active.revision_sha,j.value,
        DENSE_RANK() OVER(PARTITION BY json_extract(j.value,'$.id') ORDER BY json_extract(j.value,'$.storyTime') DESC) rank
      FROM active,json_each(active.story,'$.facts') j WHERE json_extract(j.value,'$.storyTime')<=?
    ) SELECT episode,revision_sha,value FROM expanded WHERE rank=1 ORDER BY episode DESC LIMIT 101`).all(query.storyTime))
    const audienceReveals=decode<Fact>(db.prepare(cte+`
      SELECT active.episode,active.revision_sha,j.value FROM active,json_each(active.story,'$.facts') j
      WHERE json_extract(j.value,'$.audienceRevealPresentation') IS NOT NULL
        AND (active.episode<? OR (active.episode=? AND json_extract(j.value,'$.audienceRevealPresentation')<=?))
      ORDER BY active.episode DESC LIMIT 101`).all(query.audienceThroughEpisode,query.audienceThroughEpisode,query.audienceThroughPresentation))
    const obligations=decode<Obligation>(db.prepare(cte+`, expanded AS(
      SELECT active.episode,active.revision_sha,j.value,
        DENSE_RANK() OVER(PARTITION BY json_extract(j.value,'$.id') ORDER BY active.episode DESC) rank
      FROM active,json_each(active.story,'$.obligations') j
    ) SELECT episode,revision_sha,value FROM expanded WHERE rank=1 ORDER BY episode DESC LIMIT 101`).all())
    db.exec('COMMIT')
    // Equal-time conflicting state versions remain visible; never silently
    // decide the creative truth. Omitted records are identified as truncated.
    const conflictKeys=[...new Set(states.filter(a=>states.some(b=>a.entityId===b.entityId&&a.attribute===b.attribute
      &&a.storyTime===b.storyTime&&a.value!==b.value)).map(a=>a.entityId+':'+a.attribute))]
    const trim=<T>(items:T[])=>{
      const result:T[]=[]
      let bytes=0
      for(const item of items.slice(0,100)){
        const size=JSON.stringify(item).length
        if(bytes+size>8000)break
        result.push(item);bytes+=size
      }
      return result
    }
    const visible={ states:trim(states),facts:trim(facts),audienceReveals:trim(audienceReveals),obligations:trim(obligations) }
    const truncated=visible.states.length<states.length||visible.facts.length<facts.length
      ||visible.audienceReveals.length<audienceReveals.length||visible.obligations.length<obligations.length
    return { source:'authored-history-not-canon' as const,query,...visible,truncated,conflictKeys,approvals:[] as never[] }
  }finally{db.close()}
}

/** Source identity is shared with the existing JSON resume ledger. */
export function storyCheckpointRevisionSha(value:StoryCheckpoint):string {
  return digest([value.cast,value.draft,value.artifact])
}

function putObservation(db:DatabaseSync, input:StoryObservation):void {
  const serialized=JSON.stringify(input)
  if(serialized.length>500_000)throw Error('Observation too large')
  const prior=db.prepare('SELECT evidence FROM evidence WHERE episode=? AND revision_sha=? AND shot=? AND receipt_sha=?')
    .get(input.episode,input.revisionSha,input.shot,input.receiptSha)
  if(prior){
    if(prior.evidence!==serialized)throw Error('Conflicting evidence receipt')
    return
  }
  db.prepare('INSERT INTO evidence VALUES(?,?,?,?,?,?,?)').run(input.episode,input.revisionSha,input.shot,input.receiptSha,
    input.candidateSha,input.status,serialized)
}

/** Internal Host result, never a tool argument. The model cannot submit an
 * acceptance receipt. Recheck all three exact hashes and retained endpoint,
 * and keep candidate-local entity IDs in their original identity scope. */
export async function recordAcceptedStoryEvidence(folder:string,project:string,episode:number,revisionSha:string,
  completed:number,bundle:unknown):Promise<void>{
  if(!object(bundle)||bundle.seriesId!==project||bundle.episode!==episode||bundle.revisionSha!==revisionSha
    ||!hex.test(revisionSha)||!natural(completed,1)||!Array.isArray(bundle.records)||bundle.records.length>240)
    throw Error('Accepted story evidence revision mismatch')
  const records=bundle.records as unknown[]
  await withWrite(folder,project,(db)=>{
    const current=currentRevision(db,episode)
    if(current?.sha!==revisionSha||completed>Number(current.total))throw Error('Accepted story evidence revision mismatch')
    const row=db.prepare('SELECT story FROM story_drafts WHERE episode=? AND revision_sha=? ORDER BY rowid DESC LIMIT 1').get(episode,revisionSha)
    const story=row?parseStoryDraft(JSON.parse(String(row.story)),Number(current.total)):undefined
    const ordinals=new Set<number>(),hostRevisions=new Set<string>()
    const priorRows=db.prepare('SELECT evidence FROM evidence WHERE episode=? AND revision_sha=?').all(episode,revisionSha)
    for(const row of priorRows){
      const saved=JSON.parse(String(row.evidence)) as StoryObservation
      const raw=saved.observation
      if(saved.source==='accepted-niko'&&object(raw)&&object(raw.accepted)&&object(raw.accepted.candidate)
        &&typeof raw.accepted.candidate.planSha==='string')hostRevisions.add(raw.accepted.candidate.planSha)
    }
    for(const raw of records){
      if(!object(raw)||raw.version!==1||raw.source!=='accepted-observation'||!object(raw.accepted)
        ||typeof raw.receiptSha!=='string'||!hex.test(raw.receiptSha)||!object(raw.accepted.candidate))throw Error('Invalid accepted story receipt')
      const { receiptSha,...body }=raw
      const { candidate,candidateSha,acceptanceSha }=raw.accepted
      if(!object(candidate)||typeof candidate.planSha!=='string'||!hex.test(candidate.planSha)||typeof candidate.ordinal!=='number'
        ||!natural(candidate.ordinal,1)||candidate.ordinal>completed||ordinals.has(candidate.ordinal)
        ||!object(candidate.video)||typeof candidate.video.sha!=='string'||!hex.test(candidate.video.sha)
        ||!object(candidate.latent)||typeof candidate.latent.sha!=='string'||!hex.test(candidate.latent.sha)
        ||digest(candidate)!==candidateSha||digest({ candidate,candidateSha })!==acceptanceSha||digest(body)!==receiptSha
        ||typeof raw.retainedFrames!=='number'||!natural(raw.retainedFrames,3)||raw.retainedFrames>576
        ||!['observed-samples','unverified'].includes(String(raw.status)))throw Error('Invalid accepted story receipt')
      ordinals.add(candidate.ordinal);hostRevisions.add(candidate.planSha)
      if(hostRevisions.size>1)throw Error('Mixed accepted Host revisions')
      const endpoint=raw.endpoint
      const observed=raw.status==='observed-samples'
      if(observed&&(!object(endpoint)||endpoint.frame!==raw.retainedFrames-1
        ||typeof endpoint.frameSha!=='string'||!hex.test(endpoint.frameSha)||typeof raw.worldReceiptSha!=='string'
        ||!hex.test(raw.worldReceiptSha)||endpoint.identityScope!==raw.worldReceiptSha||!Array.isArray(endpoint.entities)))
        throw Error('Invalid retained endpoint receipt')
      if(!observed&&endpoint!==undefined)throw Error('Unverified receipt contains an observed endpoint')
      const beats=story?.beats.filter(beat=>beat.shot===candidate.ordinal)??[]
      const beat=beats.length===1?beats[0]:undefined
      const input:StoryObservation={ episode,shot:candidate.ordinal,revisionSha,candidateSha:candidate.video.sha,
        receiptSha,status:observed?'observed':'inconclusive',storyTime:beat?.storyTime??null,presentation:beat?.presentation??null,
        narrativeTimeSource:beat?'authored-plan':'unknown',source:'accepted-niko',observation:raw }
      // A different acceptance of the same immutable shot requires a new
      // authored revision; do not silently replace a previously indexed take.
      const prior=db.prepare('SELECT receipt_sha FROM evidence WHERE episode=? AND revision_sha=? AND shot=?')
        .all(episode,revisionSha,candidate.ordinal)
      if(prior.some(item=>item.receipt_sha!==receiptSha))throw Error('Conflicting accepted shot identity')
      putObservation(db,input)
    }
  })
}

/** Raw observations are never canon. Only the existing independently approved
 * Cinema ledger can certify observations; this draft index has no promotion API. */
export async function recordStoryObservation(folder:string, project:string, input:StoryObservation):Promise<void> {
  if (!['observed','rejected','inconclusive'].includes(input.status)) throw Error('Invalid observation status')
  if (!natural(input.episode,1) || !natural(input.shot,1) || input.storyTime === null || input.presentation === null
    || !natural(input.storyTime) || !natural(input.presentation,1)
    || ![input.revisionSha,input.candidateSha,input.receiptSha].every(s => hex.test(s))) throw Error('Invalid evidence identity')
  const serialized = JSON.stringify(input)
  if (serialized.length > 500_000) throw Error('Observation too large')
  await withWrite(folder,project,(db) => {
    const current = currentRevision(db,input.episode)
    if (current?.sha !== input.revisionSha || input.shot > Number(current.total)) throw Error('Evidence revision mismatch')
    const prior = db.prepare('SELECT evidence FROM evidence WHERE episode=? AND revision_sha=? AND shot=? AND receipt_sha=?')
      .get(input.episode,input.revisionSha,input.shot,input.receiptSha)
    if (prior) {
      if (prior.evidence !== serialized) throw Error('Conflicting evidence receipt')
      return
    }
    db.prepare('INSERT INTO evidence VALUES(?,?,?,?,?,?,?)').run(input.episode,input.revisionSha,input.shot,input.receiptSha,
      input.candidateSha,input.status,serialized)
  })
}

/** Read a coherent transaction snapshot without writing anything. Canon is
 * intentionally absent here: the existing independent host ledger owns it. */
export async function readStoryBible(folder:string, project:string) {
  const db = await openBible(folder,project,false)
  if (!db) return undefined
  try {
    db.exec('BEGIN')
    const episodes:EpisodeRevision[] = db.prepare(`SELECT c.episode,c.revision,r.sha revisionSha,c.completed,c.total,c.artifact,c.status,r.draft,r.cast
      FROM checkpoints c JOIN revisions r USING(episode,revision) ORDER BY c.episode`).all()
      .map(r => ({ ...r,draft:JSON.parse(String(r.draft)) }) as unknown as EpisodeRevision)
    const revisions = db.prepare('SELECT episode,revision,sha,draft,"cast" FROM revisions ORDER BY episode,revision').all()
      .map(r => ({ ...r,draft:JSON.parse(String(r.draft)) }))
    const history = db.prepare('SELECT episode,revision,snapshot_sha,snapshot FROM checkpoint_history ORDER BY rowid').all()
      .map(r => ({ ...r,snapshot:JSON.parse(String(r.snapshot)) }))
    const drafts = db.prepare('SELECT episode,revision_sha,content_sha,story FROM story_drafts ORDER BY rowid').all()
      .map(r => ({ ...r,story:JSON.parse(String(r.story)) as StoryDraft }))
    const observations = db.prepare('SELECT evidence FROM evidence ORDER BY rowid').all()
      .map(r => JSON.parse(String(r.evidence)) as StoryObservation)
    db.exec('COMMIT')
    return { project,episodes,revisions,history,drafts,observations,approvedObservations: [] as never[] }
  } finally { db.close() }
}
