/**
 * Evidence-first MLB research dossier. This module gathers observed MLB facts,
 * preserves missing information, and never invents winners or probabilities.
 * The analyst (Kira) uses this structured dossier to reason about markets.
 */
import { getFeed,hasSportsPermission,type MarketOutcome } from './sports.ts'
import { discoverEditorialResearch } from './sports-editorial-discovery.ts'

type Obj=Record<string,unknown>
const obj=(v:unknown):Obj=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Obj:{}
const arr=(v:unknown):unknown[]=>Array.isArray(v)?v:[]
const word=(v:unknown,n=130):string=>(typeof v==='string'||typeof v==='number'
  ?String(v).replace(/[\u0000-\u001f]/gu,' ').trim().slice(0,n):'')
const numeric=(v:unknown):number|null=>{
  if(typeof v!=='number'&&typeof v!=='string')return null
  const n=Number(v)
  return Number.isFinite(n)?n:null
}
const id=(v:unknown):number|null=>{
  const n=numeric(v)
  return n!==null&&Number.isSafeInteger(n)&&n>0&&n<100000000?n:null
}
const day=(s:string)=>/^\d{4}-\d{2}-\d{2}$/u.test(s)&&
  !Number.isNaN(Date.parse(s+'T00:00:00Z'))&&
  new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s
const iso=(t:number)=>new Date(t).toISOString()
const normalize=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/gu,'')
  .toLowerCase().replace(/[^a-z0-9]/gu,'')
const trimNum=(n:number|null)=>n===null?'—':String(n)
const scoreOf=(team:Obj):number|null=>numeric(team.score)
const allowedMetric=(v:unknown)=>v===null||v===undefined||v===''?null:word(v,22)
/** Receipt for an observed MLB research endpoint, including empty and failed retrievals. */
export type MlbSource={ endpoint:string;observedAt:string;status:'verified'|'empty'|'error';detail?:string }
/** Official team identity, game side, observed score and probable starter if reported. */
export type MlbTeam={ id:number;name:string;side:'home'|'away';score:number|null;probableStarter:{ id:number;name:string }|null }
/** Official MLB game identifier, scheduled date, state, teams and venue. */
export type MlbFixture={ gamePk:number;date:string;status:string;league:'mlb';home:MlbTeam;away:MlbTeam;venue:{ id:number|null;name:string } }
/** Recent team results and home/away record with run totals. */
export type MlbForm={ games:number
  wins:number
  losses:number
  runsFor:number
  runsAgainst:number
  home:{ wins:number;losses:number }
  away:{ wins:number;losses:number }
  lastResults:Array<{ date:string;opponentId:number;scored:number;allowed:number;side:'home'|'away' }> }
/** Player evidence including role, handedness, lineup confirmation, season and recent performance. */
export type MlbAthlete={ id:number
  name:string
  teamId:number
  role:'batter'|'pitcher'
  batSide:string
  pitchHand:string
  lineupOrder:number|null
  lineupConfirmed:boolean
  position:string
  season:Record<string,string>
  lastFive:Record<string,string>
  reliefUsage72h:Array<{ date:string
    opponentId:number|null
    innings:string
    pitches:string
    earnedRuns:string
    strikeouts:string
    walks:string }>
  recentStarts:Array<{ date:string
    opponentId:number|null
    innings:string
    pitches:string
    earnedRuns:string
    strikeouts:string
    walks:string }>
  evidence:'observed'|'partial'|'missing' }
/** Batter-pitcher comparison preserving missing evidence and requiring human review. */
export type MlbMatchup={ batterId:number
  batter:string
  pitcherId:number
  pitcher:string
  pitcherRole:'probable-starter'|'active-bullpen'
  batterSide:string
  pitcherHand:string
  observations:string[]
  bvp:Record<string,string>|null
  missing:string[]
  assessment:'requires-review' }
/** Observed venue-area weather without inferring roof status or wind direction relative to the field. */
export type MlbWeather={ time:string
  temperatureC:number|null
  humidityPercent:number|null
  precipitationPercent:number|null
  windSpeedKmh:number|null
  windDirectionDegrees:number|null
  rooftop:'unknown'
  windRelativeToField:'unknown' }
/** Unpriced research candidate or abstention with missing evidence and readiness indicators. */
export type MlbOpportunity={ eventId:string
  sport:'baseball'
  league:'mlb'
  source:'MLB Stats API'
  matchup:string
  state:'investigate'|'abstain'
  reason:string
  evidenceCount:number
  missingEvidence:string[]
  marketResearchReady:boolean
  priced:false }
/** Exact-game baseball research dossier with official source receipts and bounded supporting evidence. */
export type MlbCase={
  fixture:MlbFixture
  checkedAt:string
  season:number
  sources:MlbSource[]
  teamForm:Record<'home'|'away',MlbForm|null>
  seasonRecord:Record<'home'|'away',{ wins:number;losses:number }|null>
  rosters:Record<'home'|'away',MlbAthlete[]>
  starters:Record<'home'|'away',MlbAthlete|null>
  bullpen:Record<'home'|'away',MlbAthlete[]>
  lineupStatus:Record<'home'|'away','confirmed'|'unconfirmed'>
  matchups:MlbMatchup[]
  venue:{ name:string
    latitude:number|null
    longitude:number|null
    roof:'unknown'
    roofType:'Open'|'Indoor'|'Retractable'|'unknown'
    turfType:string|null
    dimensionsFt:{ leftLine:number|null;center:number|null;rightLine:number|null } }
  weather:MlbWeather|null
  injuries:Array<{ team:string;name:string;status:'listed-in-injured-roster' }>
  news:Array<{ headline:string;published:string;source:string }>
  externalHeadlines:Array<{ headline:string;published:string|null;source:string;status:'headline-only' }>
  odds:MarketOutcome[]
  scenarioAnalysis:string[]
  missingEvidence:string[]
  opportunity:MlbOpportunity
  uiBlock:{ component:'sports_espn_dashboard'
    version:1
    props:{
      view:'event'
      title:string
      subtitle:string
      source:string
      checkedAt:string
      sections:Array<{ heading:string
        kind:'list'|'metrics'|'articles'
        items:Array<{ label:string;value:string;detail?:string }> }>
      note:string } }
}
type RawStats={ stats?:Array<{ splits?:Array<{ stat?:Obj;date?:string }> }> }
type GameFeed={ dates?:Array<{ games?:unknown[] }> }
const fields=(v:Obj,names:string[]):Record<string,string>=>Object.fromEntries(names.flatMap((k)=>{
  const t=allowedMetric(v[k])
  return t===null?[]:[[k,t]]
}))
const battingFields=['gamesPlayed','plateAppearances','atBats','hits','doubles','triples',
  'homeRuns','baseOnBalls','strikeOuts','avg','obp','slg','ops','rbi','stolenBases']
const pitchingFields=['gamesPlayed','gamesStarted','wins','losses','era','whip','inningsPitched',
  'strikeOuts','baseOnBalls','hits','homeRuns','numberOfPitches','strikeoutsPer9Inn','walksPer9Inn']
function asFixture(raw:unknown):MlbFixture|null{
  const game=obj(raw),teams=obj(game.teams),venue=obj(game.venue)
  const home=obj(teams.home),away=obj(teams.away)
  const make=(row:Obj,side:'home'|'away'):MlbTeam|null=>{
    const team=obj(row.team),p=obj(row.probablePitcher),tid=id(team.id)
    if(tid===null||!word(team.name))return null
    const pid=id(p.id)
    return { id:tid,name:word(team.name),side,score:scoreOf(row),
      probableStarter:pid&&word(p.fullName)?{ id:pid,name:word(p.fullName) }:null }
  }
  const h=make(home,'home'),a=make(away,'away'),gamePk=id(game.gamePk)
  if(!h||!a||!gamePk||!Number.isFinite(Date.parse(word(game.gameDate,60))))return null
  const status=obj(game.status)
  return { gamePk,date:word(game.gameDate,60),
    status:word(status.abstractGameState??status.detailedState,60),
    league:'mlb',home:h,away:a,
    venue:{ id:id(venue.id),name:word(venue.name)||'Estadio no verificado' } }
}
function defaultDate(now:number):string{
  return new Intl.DateTimeFormat('en-CA',{ timeZone:'America/Santo_Domingo',
    year:'numeric',month:'2-digit',day:'2-digit' }).format(now)
}
function lastDate(date:string,n:number):string{
  return new Date(Date.parse(date+'T12:00:00Z')-n*86_400_000).toISOString().slice(0,10)
}
async function measured<T>(endpoint:string,fetcher:typeof fetch,sources:MlbSource[],now:number)
  :Promise<T|null>{
  try{
    const data=await getFeed<T>(endpoint,fetcher)
    sources.push({ endpoint,observedAt:iso(now),status:data==null?'empty':'verified' })
    return data
  }catch(error){
    sources.push({ endpoint,observedAt:iso(now),status:'error',
      detail:error instanceof Error?error.message.slice(0,150):'Fuente no disponible' })
    return null
  }
}
async function boundedMap<T,R>(items:T[],concurrency:number,fn:(item:T)=>Promise<R>):Promise<R[]>{
  const out:Array<R>=Array(items.length)
  let cursor=0
  await Promise.all(Array.from({ length:Math.min(concurrency,items.length) },async()=>{
    while(cursor<items.length){
      const index=cursor++
      const item=items[index]
      if(item!==undefined)out[index]=await fn(item)
    }
  }))
  return out
}
function form(games:unknown[],teamId:number,cutoff:number):MlbForm{
  const valid=games.flatMap((entry)=>{
    const g=obj(entry),status=obj(g.status),t=obj(g.teams),h=obj(t.home),a=obj(t.away)
    const homeId=id(obj(h.team).id),awayId=id(obj(a.team).id)
    if(homeId!==teamId&&awayId!==teamId)return []
    const isHome=homeId===teamId
    const own=isHome?h:a,opponent=isHome?a:h
    const opponentId=id(obj(opponent.team).id)
    const d=Date.parse(word(g.gameDate))
    const scored=numeric(own.score),allowed=numeric(opponent.score)
    if(!opponentId||!Number.isFinite(d)||d>=cutoff||
      word(status.abstractGameState)!=='Final'||scored===null||allowed===null)return []
    return[{ date:word(g.gameDate),opponentId,scored,allowed,side:isHome?'home' as const:'away' as const }]
  }).sort((a,b)=>b.date.localeCompare(a.date)).slice(0,20)
  const slice=(side:'home'|'away')=>valid.filter(g=>g.side===side)
  return{ games:valid.length,wins:valid.filter(g=>g.scored>g.allowed).length,
    losses:valid.filter(g=>g.scored<g.allowed).length,
    runsFor:valid.reduce((s,g)=>s+g.scored,0),runsAgainst:valid.reduce((s,g)=>s+g.allowed,0),
    home:{ wins:slice('home').filter(g=>g.scored>g.allowed).length,
      losses:slice('home').filter(g=>g.scored<g.allowed).length },
    away:{ wins:slice('away').filter(g=>g.scored>g.allowed).length,
      losses:slice('away').filter(g=>g.scored<g.allowed).length },
    lastResults:valid }
}
function gameRoster(response:unknown,teamId:number){
  return arr(obj(response).roster).flatMap((v)=>{
    const x=obj(v),person=obj(x.person),p=obj(x.position),pid=id(person.id)
    if(!pid||!word(person.fullName))return []
    return [{ id:pid,name:word(person.fullName),teamId,
      role:word(p.type)==='Pitcher'||word(p.abbreviation)==='P'?'pitcher' as const:'batter' as const,
      position:word(p.abbreviation) }]
  })
}
function boxOrder(box:unknown,side:'home'|'away'):number[]{
  const teams=obj(obj(box).teams),entry=obj(teams[side])
  return arr(entry.battingOrder).map(id).filter((x):x is number=>x!==null).slice(0,9)
}
const hitSummary=(s:Record<string,string>)=>[
  'AVG '+(s.avg??'—'),'OPS '+(s.ops??'—'),'H '+(s.hits??'—'),
  'HR '+(s.homeRuns??'—'),'K '+(s.strikeOuts??'—')].join(' · ')
const pitcherSummary=(s:Record<string,string>)=>[
  'ERA '+(s.era??'—'),'WHIP '+(s.whip??'—'),'IP '+(s.inningsPitched??'—'),
  'K '+(s.strikeOuts??'—'),'W-L '+(s.wins??'—')+'-'+(s.losses??'—')].join(' · ')
function rosterMatchups(batters:MlbAthlete[],starter:MlbAthlete|null,relief:MlbAthlete[],
  bvp:Map<string,Record<string,string>>):MlbMatchup[]{
  const pitchers=[...(starter?[starter]:[]),...relief]
  return batters.flatMap(b=>pitchers.map((p)=>{
    const matchupStats=bvp.get(b.id+':'+p.id)??null
    const observations=[
      ...(matchupStats?['BvP registrado: AB '+(matchupStats.atBats??'—')+
        ', H '+(matchupStats.hits??'—')+', K '+(matchupStats.strikeOuts??'—')+
        ', HR '+(matchupStats.homeRuns??'—')]:[]),
      ...(b.season.ops?['Bateador OPS temporada '+b.season.ops]:[]),
      ...(b.season.strikeOuts?['Bateador K temporada '+b.season.strikeOuts]:[]),
      ...(p.season.era?['Pitcher ERA temporada '+p.season.era]:[]),
      ...(p.season.whip?['Pitcher WHIP temporada '+p.season.whip]:[]),
      ...(p.season.strikeOuts?['Pitcher K temporada '+p.season.strikeOuts]:[]),
    ]
    return{ batterId:b.id,batter:b.name,pitcherId:p.id,pitcher:p.name,
      pitcherRole:starter?.id===p.id?'probable-starter':'active-bullpen',
      batterSide:b.batSide,pitcherHand:p.pitchHand,
      observations,bvp:matchupStats,missing:[
        ...(matchupStats?[]:['Enfrentamiento BvP específico no comprobado']),
        'Repertorio, tipos de pitcheo y splits vs mano no comprobados',
        ...(b.lineupConfirmed?[]:['Bateador no confirmado en alineación']),
        ...(starter?.id===p.id?[]:['Aparición del relevista no confirmada']),
      ],assessment:'requires-review' as const }
  }))
}
function weatherAt(v:unknown,kickoff:string):MlbWeather|null{
  const hourly=obj(obj(v).hourly),times=arr(hourly.time).map(x=>word(x,50))
  if(!times.length)return null
  const target=Date.parse(kickoff)
  const indices=times.map((s,i)=>({ i,delta:Math.abs(Date.parse(s.endsWith('Z')?s:s+'Z')-target) }))
    .filter(x=>Number.isFinite(x.delta)).sort((a,b)=>a.delta-b.delta)
  const nearest=indices[0]
  if(!nearest||nearest.delta>3_600_000)return null
  const time=times[nearest.i]
  if(time===undefined)return null
  const metric=(key:string)=>numeric(arr(hourly[key])[nearest.i])
  return{ time,temperatureC:metric('temperature_2m'),
    humidityPercent:metric('relative_humidity_2m'),
    precipitationPercent:metric('precipitation_probability'),
    windSpeedKmh:metric('wind_speed_10m'),
    windDirectionDegrees:metric('wind_direction_10m'),
    rooftop:'unknown',windRelativeToField:'unknown' }
}
function verifiedOdds(fixture:MlbFixture,quotes:MarketOutcome[],now:number):MarketOutcome[]{
  const h=normalize(fixture.home.name),a=normalize(fixture.away.name)
  const target=Date.parse(fixture.date)
  return quotes.filter((q)=>{
    const qdate=Date.parse(q.timeIso??q.time),observed=Date.parse(q.updatedAt)
    if(!Number.isFinite(qdate)||!Number.isFinite(observed)||observed>now||
      now-observed>3_600_000||Math.abs(qdate-target)>3_600_000)return false
    return normalize(q.home)===h&&normalize(q.away)===a&&
      typeof q.bookmaker==='string'&&q.bookmaker.trim().length>0&&
      typeof q.market==='string'&&q.market.trim().length>0&&
      typeof q.selection==='string'&&q.selection.trim().length>0&&
      (q.point==null||(typeof q.point==='number'&&Number.isFinite(q.point)))&&
      typeof q.price==='number'&&q.price>1&&Number.isFinite(q.price)
  }).slice(0,40)
}
function makePanel(result:Omit<MlbCase,'uiBlock'>):MlbCase['uiBlock']{
  const sections:MlbCase['uiBlock']['props']['sections']=[]
  const add=(heading:string,items:Array<{ label:string;value:string;detail?:string }>)=>{
    if(items.length)sections.push({ heading,kind:'list',items:items.slice(0,40) })
  }
  const home=result.fixture.home,away=result.fixture.away
  add('Clasificación de temporada',(['away','home'] as const).map(side=>({
    label:result.fixture[side].name,
    value:result.seasonRecord[side]?
      result.seasonRecord[side].wins+' victorias / '+result.seasonRecord[side].losses+' derrotas':
      'Récord de temporada no verificado',
    detail:'MLB standings a fecha previa al encuentro; no confundir con últimos 20 juegos',
  })))
  add('Forma y localía',(['away','home'] as const).map((side)=>{
    const team=result.fixture[side],f=result.teamForm[side]
    return { label:team.name,value:f?f.wins+'V '+f.losses+'D · carreras '+f.runsFor+'-'+f.runsAgainst:'Sin historial verificado',
      detail:f?'Últimos '+f.games+' · local '+f.home.wins+'-'+f.home.losses+
        ' · visitante '+f.away.wins+'-'+f.away.losses:'Datos de resultados no disponibles' }
  }))
  add('Abridores y últimas actuaciones',(['away','home'] as const).map((side)=>{
    const p=result.starters[side]
    return{ label:result.fixture[side].name,value:p?p.name:'Abridor no verificado',
      detail:p?pitcherSummary(p.season)+' · últimos 5: '+pitcherSummary(p.lastFive)+
        (p.recentStarts.length?' · salidas fechadas: '+p.recentStarts.map(g=>
          g.date+' vs '+(g.opponentId??'rival sin ID')+' IP '+g.innings+
          ' P '+g.pitches+' ER '+g.earnedRuns+' K '+g.strikeouts).join('; '):
          ' · sin aperturas individuales verificadas'):
        'No asumir pitcher por roster' }
  }))
  add('Rosters y alineaciones',(['away','home'] as const).flatMap(side=>
    result.rosters[side].filter(p=>p.role==='batter').slice(0,18).map(p=>({
      label:result.fixture[side].name+' · '+p.name,
      value:p.lineupOrder!==null?'Orden '+p.lineupOrder:'Roster activo (no titular confirmado)',
      detail:hitSummary(p.season)+' · últimos 5: '+hitSummary(p.lastFive) }))))
  add('Bullpen: disponibilidad por confirmar',(['away','home'] as const).flatMap(side=>
    result.bullpen[side].map(p=>({ label:result.fixture[side].name+' · '+p.name,
      value:pitcherSummary(p.season),detail:p.reliefUsage72h.length?
        'Últimos 3 días calendario a fecha de consulta (sin hora): '+
          p.reliefUsage72h.map(g=>g.date.slice(5)+' vs '+(g.opponentId??'?')+
            ' · '+g.innings+' IP · '+g.pitches+' pitcheos · '+g.earnedRuns+
            ' ER · '+g.strikeouts+' K · '+g.walks+' BB').join('; ')+
          ' · disponibilidad NO confirmada':
        'Sin relevos verificables últimos 3 días calendario; disponibilidad NO confirmada' }))))
  add('Bajas registradas por MLB',result.injuries.map(p=>({
    label:p.team+' · '+p.name,value:'En roster de lesionados según MLB',
    detail:'Confirmar fecha, disponibilidad y posible activación antes del partido' })))
  add('Noticias relacionadas',result.news.map(p=>({
    label:p.headline,value:p.source,detail:p.published||'Fecha no publicada' })))
  add('Contraste editorial externo',result.externalHeadlines.map(p=>({
    label:p.headline,value:p.source+' · titular indexado',
    detail:p.published??'Sin fecha confirmada; NO es un pick validado' })))
  add('Matriz roster contra abridores y bullpen',result.matchups.slice(0,30).map(m=>({
    label:m.batter+' vs '+m.pitcher,value:m.pitcherRole==='probable-starter'?'Abridor probable':'Bullpen posible',
    detail:[...m.observations.slice(0,3),...m.missing.slice(0,1)].join(' · ') })))
  add('Parque y clima',[{ label:result.venue.name,
    value:result.weather?'Viento '+trimNum(result.weather.windSpeedKmh)+' km/h · '+
      'temperatura '+trimNum(result.weather.temperatureC)+' °C':'Meteorología no confirmada',
    detail:'Techo estructural '+result.venue.roofType+
      ' · césped '+(result.venue.turfType??'sin verificar')+
      ' · distancias LF/CF/RF '+[result.venue.dimensionsFt.leftLine,
      result.venue.dimensionsFt.center,result.venue.dimensionsFt.rightLine]
      .map(trimNum).join('/')+' ft. Estado del techo el día del juego y orientación del viento SIN confirmar' }])
  add('Mercados de casas',result.odds.slice(0,12).map(q=>({
    label:q.bookmaker+' · '+q.market+' '+q.selection,
    value:q.price.toFixed(2)+(q.point===null||q.point===undefined?'':' · línea '+q.point),
    detail:q.updatedAt+' · '+(q.source??'Proveedor cotejado') })))
  add('Escenarios por entradas',result.scenarioAnalysis.map((value,i)=>({
    label:['Entradas 1-3','Entradas 4-5','Entradas 6-7','Entradas 8-9','Escenario alternativo'][i]??'Condiciones',
    value,detail:'Exploración razonada; no es una simulación estadística calibrada' })))
  add('Evidencia faltante',result.missingEvidence.slice(0,16).map(x=>({ label:x,value:'Pendiente' })))
  return{ component:'sports_espn_dashboard',version:1,props:{ view:'event',
    title:'PHOENIX · Investigación MLB · '+away.name+' vs '+home.name,
    subtitle:'Expediente con fuentes, roster, cruces y escenarios · '+result.fixture.status,
    source:'MLB Stats API · cuotas independientes cuando verificadas',
    checkedAt:result.checkedAt,sections,
    note:'Investigación verificable, NO probabilidad calibrada ni apuesta garantizada. '+
      'Enfrentamientos directos BvP, últimas salidas, alineaciones y bullpen deben confirmarse por fuente; '+
      'el roster activo NO confirma participación.' } }
}
/**
 * Bounded MLB slate from the official schedule, with genuine IDs.
 * @param date - Requested calendar date in YYYY-MM-DD format.
 * @param fetcher - Injected or default HTTP fetch implementation.
 * @param now - Reference observation time in milliseconds since the Unix epoch.
 * @returns Official fixtures for the requested day and their source receipts.
 */
export async function discoverMlbDay(date:string,fetcher:typeof fetch=fetch,now=Date.now()):
Promise<{ date:string;fixtures:MlbFixture[];sources:MlbSource[] }>{
  if(!day(date))throw Error('Fecha MLB inválida')
  const sources:MlbSource[]=[]
  const url='https://statsapi.mlb.com/api/v1/schedule?sportId=1&date='+date+
    '&hydrate=probablePitcher,venue'
  const response=await measured<GameFeed>(url,fetcher,sources,now)
  const fixtures=arr(response?.dates).flatMap(x=>arr(obj(x).games))
    .flatMap((x)=>{const result=asFixture(x);return result?[result]:[]})
  return{ date,fixtures,sources }
}
/**
 * Investigate one MLB game; never infer starting lineups or player availability.
 * The user must request a real gamePk present in official schedule for that day.
 * @param date - Requested calendar date in YYYY-MM-DD format.
 * @param gamePk - Exact official MLB game identifier.
 * @param fetcher - Injected or default HTTP fetch implementation.
 * @param now - Reference observation time in milliseconds since the Unix epoch.
 * @param env - Environment carrying operator sports permissions.
 * @param quotes - Observed market outcomes for exact-event comparison.
 * @returns Game-specific dossier with evidence provenance and limitations.
 */
export async function researchMlbCase(
  date:string,gamePk:number,fetcher:typeof fetch=fetch,now=Date.now(),
  env:NodeJS.ProcessEnv=process.env,quotes:MarketOutcome[]=[],
):Promise<MlbCase>{
  if(!hasSportsPermission('mlb',env))throw Error('MLB deshabilitada')
  const slate=await discoverMlbDay(date,fetcher,now)
  const sources=slate.sources
  const fixture=slate.fixtures.find(x=>x.gamePk===gamePk)
  if(!fixture)throw Error('El juego MLB no aparece en la cartelera oficial para la fecha')
  if(Date.parse(fixture.date)<=now||!['Preview','Pre-Game','Scheduled'].includes(fixture.status))
    throw Error('Este expediente prepartido requiere un juego MLB futuro')
  const season=Number(fixture.date.slice(0,4))
  const teams=['home','away'] as const
  const [box,live,venueRaw,homeRoster,awayRoster,homeSchedule,awaySchedule]=await Promise.all([
    measured<unknown>('https://statsapi.mlb.com/api/v1/game/'+gamePk+'/boxscore',fetcher,sources,now),
    measured<unknown>('https://statsapi.mlb.com/api/v1/game/'+gamePk+'/feed/live',fetcher,sources,now),
    fixture.venue.id?measured<unknown>('https://statsapi.mlb.com/api/v1/venues?venueIds='+
      fixture.venue.id+'&hydrate=location,fieldInfo',fetcher,sources,now):Promise.resolve(null),
    measured<unknown>('https://statsapi.mlb.com/api/v1/teams/'+fixture.home.id+
      '/roster?rosterType=active',fetcher,sources,now),
    measured<unknown>('https://statsapi.mlb.com/api/v1/teams/'+fixture.away.id+
      '/roster?rosterType=active',fetcher,sources,now),
    measured<GameFeed>('https://statsapi.mlb.com/api/v1/schedule?sportId=1&teamId='+
      fixture.home.id+'&startDate='+lastDate(date,55)+'&endDate='+lastDate(date,1),
    fetcher,sources,now),
    measured<GameFeed>('https://statsapi.mlb.com/api/v1/schedule?sportId=1&teamId='+
      fixture.away.id+'&startDate='+lastDate(date,55)+'&endDate='+lastDate(date,1),
    fetcher,sources,now),
  ])
  // A venue response must match the scheduled park ID; never borrow weather
  // coordinates from an unrelated stadium returned by an upstream API.
  const venue=obj(arr(obj(venueRaw).venues).map(obj)
      .find(v=>id(v.id)===fixture.venue.id)),location=obj(venue.location)
  const coordinates=obj(location.defaultCoordinates)
  const lat=numeric(coordinates.latitude),lon=numeric(coordinates.longitude)
  const safeGeo=lat!==null&&lon!==null&&Math.abs(lat)<=90&&Math.abs(lon)<=180
  const field=obj(venue.fieldInfo)
  const roofRaw=word(field.roofType)
  const roofType:MlbCase['venue']['roofType']=roofRaw==='Open'?'Open':
    roofRaw==='Indoor'?'Indoor':roofRaw==='Retractable'?'Retractable':'unknown'
  const feet=(v:unknown)=>{const n=numeric(v);return n!==null&&n>=100&&n<=700?n:null}
  const site={ name:word(venue.name)||fixture.venue.name,
    latitude:safeGeo?lat:null,longitude:safeGeo?lon:null,roof:'unknown' as const,
    roofType,turfType:word(field.turfType)||null,
    dimensionsFt:{ leftLine:feet(field.leftLine),center:feet(field.center),
      rightLine:feet(field.rightLine) } }
  let weather:MlbWeather|null=null
  if(site.latitude!==null&&site.longitude!==null){
    const url='https://api.open-meteo.com/v1/forecast?latitude='+site.latitude+
      '&longitude='+site.longitude+
      '&hourly=temperature_2m,relative_humidity_2m,precipitation_probability,wind_speed_10m,wind_direction_10m'+
      '&wind_speed_unit=kmh&timezone=GMT&forecast_days=16'
    const meteo=await measured<unknown>(url,fetcher,sources,now)
    weather=weatherAt(meteo,fixture.date)
  }
  // Query standings as of the last fully elapsed UTC day. A future fixture
  // must not import standings from games that have not happened at checkedAt.
  const asOfDay=iso(Math.min(now,Date.parse(fixture.date))).slice(0,10)
  const standings=await measured<unknown>('https://statsapi.mlb.com/api/v1/standings?leagueId=103,104'+
    '&season='+season+'&date='+lastDate(asOfDay,1),fetcher,sources,now)
  const standingsRows=arr(obj(standings).records)
    .flatMap(group=>arr(obj(group).teamRecords))
  const record=(teamId:number)=>{
    const item=standingsRows.map(obj).find(x=>id(obj(x.team).id)===teamId)
    const wins=numeric(item?.wins),losses=numeric(item?.losses)
    return wins!==null&&losses!==null&&wins>=0&&losses>=0?{ wins,losses }:null
  }
  const seasonRecord={ home:record(fixture.home.id),away:record(fixture.away.id) }
  const teamForm={ home:homeSchedule?form(arr(obj(homeSchedule).dates).flatMap(x=>arr(obj(x).games)),
    fixture.home.id,Math.min(now,Date.parse(fixture.date))):null,
  away:awaySchedule?form(arr(obj(awaySchedule).dates).flatMap(x=>arr(obj(x).games)),
    fixture.away.id,Math.min(now,Date.parse(fixture.date))):null }
  const injuryFeeds=await Promise.all(teams.map(async side=>({ side,
    data:await measured<unknown>('https://statsapi.mlb.com/api/v1/teams/'+
      fixture[side].id+'/roster?rosterType=injured',fetcher,sources,now) })))
  const injuries=injuryFeeds.flatMap(({ side,data })=>gameRoster(data,fixture[side].id)
    .map(p=>({ team:fixture[side].name,name:p.name,
      status:'listed-in-injured-roster' as const })))
  const liveBox=obj(obj(live).liveData).boxscore
  const lineupOrders={ home:boxOrder(box,'home').length===9?boxOrder(box,'home'):
    boxOrder(liveBox,'home'),
  away:boxOrder(box,'away').length===9?boxOrder(box,'away'):
    boxOrder(liveBox,'away') }
  const rawRosters={ home:gameRoster(homeRoster,fixture.home.id),
    away:gameRoster(awayRoster,fixture.away.id) }
  // Nine unique official batting IDs must also belong to the observed active roster.
  // A partial boxscore or stale/foreign ID is not a confirmed starting lineup.
  const lineupConfirmed=(side:'home'|'away')=>{
    const order=lineupOrders[side],active=new Set(rawRosters[side]
      .filter(p=>p.role==='batter').map(p=>p.id))
    return order.length===9&&new Set(order).size===9&&order.every(pid=>active.has(pid))
  }
  const lineupStatus={ home:lineupConfirmed('home')?'confirmed' as const:'unconfirmed' as const,
    away:lineupConfirmed('away')?'confirmed' as const:'unconfirmed' as const }
  type Person={ id:number
    name:string
    teamId:number
    role:'batter'|'pitcher'
    position:string
    lineupOrder:number|null
    lineupConfirmed:boolean }
  const people:Person[]=teams.flatMap((side)=>{
    const order=lineupOrders[side]
    const team=fixture[side],start=team.probableStarter
    const entries=rawRosters[side]
    // Include a genuine probable starter absent from active roster but flag it later.
    const merged=start&&!entries.some(p=>p.id===start.id)
      ?[...entries,{ id:start.id,name:start.name,teamId:team.id,role:'pitcher' as const,position:'P' }]:entries
    return merged.map(p=>({ ...p,lineupOrder:order.indexOf(p.id)>=0?order.indexOf(p.id)+1:null,
      lineupConfirmed:lineupStatus[side]==='confirmed'&&order.includes(p.id) }))
  })
  // Batters in the official lineup first; all other active athletes remain in dossier.
  // MLB's people endpoint can resolve handedness by authoritative person ID.
  const personInfo=new Map<number,{ bat:string;pitch:string }>()
  const distinct=[...new Set(people.map(p=>p.id))]
  const chunks:Array<number[]>=[]
  for(let i=0;i<distinct.length;i+=30)chunks.push(distinct.slice(i,i+30))
  const descriptions=await boundedMap(chunks,2,part=>measured<unknown>(
    'https://statsapi.mlb.com/api/v1/people?personIds='+part.join(','),
    fetcher,sources,now))
  for(const result of descriptions)for(const raw of arr(obj(result).people)){
    const person=obj(raw),pid=id(person.id)
    if(pid)personInfo.set(pid,{ bat:word(obj(person.batSide).code)||'no verificado',
      pitch:word(obj(person.pitchHand).code)||'no verificado' })
  }
  const profiles=await boundedMap(people,7,async(p):Promise<MlbAthlete>=>{
    const group=p.role==='pitcher'?'pitching':'hitting'
    const urls=[
      'https://statsapi.mlb.com/api/v1/people/'+p.id+
        '/stats?stats=season&group='+group+'&season='+season,
      'https://statsapi.mlb.com/api/v1/people/'+p.id+
        '/stats?stats=lastXGames&group='+group+'&limit=5&season='+season,
    ]
    const [seasonResponse,recentResponse]=await Promise.all(urls.map(url=>
      measured<RawStats>(url,fetcher,sources,now)))
    // Report actual workload without declaring that an active reliever is ready.
    const gameLog=p.role==='pitcher'?await measured<RawStats>(
      'https://statsapi.mlb.com/api/v1/people/'+p.id+
        '/stats?stats=gameLog&group=pitching&season='+season,fetcher,sources,now):null
    // MLB game logs provide calendar dates, not first-pitch timestamps.
    // Use three previous calendar dates rather than pretending to know exact 72-hour usage.
    const cutoffDate=lastDate(iso(now).slice(0,10),3)
    const logs=arr(gameLog?.stats?.[0]?.splits).flatMap((raw)=>{
      const e=obj(raw),time=Date.parse(word(e.date)),st=obj(e.stat)
      // Game logs contain calendar dates, not start times: same-day entries
      // are not safely attributable to a completed game as of this snapshot.
      if(!/^\d{4}-\d{2}-\d{2}$/u.test(word(e.date))||!Number.isFinite(time)||
        word(e.date)>=iso(now).slice(0,10)||time>=Date.parse(fixture.date))return []
      return[{ date:word(e.date,20),time,opponentId:id(obj(e.opponent).id),
        innings:word(st.inningsPitched,20)||'—',
        pitches:word(st.numberOfPitches,20)||'—',
        earnedRuns:word(st.earnedRuns,20)||'—',
        strikeouts:word(st.strikeOuts,20)||'—',
        walks:word(st.baseOnBalls,20)||'—',started:numeric(st.gamesStarted)===1 }]
    }).sort((a,b)=>b.time-a.time)
    const recentAppearances=logs.filter(g=>!g.started&&g.date.slice(0,10)>=cutoffDate)
      .slice(0,5).map(g=>({ date:g.date,opponentId:g.opponentId,
        innings:g.innings,pitches:g.pitches,earnedRuns:g.earnedRuns,
        strikeouts:g.strikeouts,walks:g.walks }))
    const recentStarts=logs.filter(g=>g.started).slice(0,5).map(g=>({
      date:g.date,opponentId:g.opponentId,innings:g.innings,pitches:g.pitches,
      earnedRuns:g.earnedRuns,strikeouts:g.strikeouts,walks:g.walks }))
    const first=(r:RawStats|null|undefined)=>obj(r?.stats?.[0]?.splits?.[0]?.stat)
    const seasonStats=fields(first(seasonResponse),p.role==='pitcher'?pitchingFields:battingFields)
    const lastFive=fields(first(recentResponse),p.role==='pitcher'?pitchingFields:battingFields)
    return{ id:p.id,name:p.name,teamId:p.teamId,role:p.role,position:p.position,
      batSide:personInfo.get(p.id)?.bat??'no verificado',
      pitchHand:personInfo.get(p.id)?.pitch??'no verificado',
      lineupOrder:p.lineupOrder,lineupConfirmed:p.lineupConfirmed,
      season:seasonStats,lastFive,reliefUsage72h:recentAppearances,recentStarts,
      evidence:Object.keys(seasonStats).length&&Object.keys(lastFive).length?'observed':
        Object.keys(seasonStats).length||Object.keys(lastFive).length?'partial':'missing' }
  })
  const rosterMap={ home:profiles.filter(p=>p.teamId===fixture.home.id),
    away:profiles.filter(p=>p.teamId===fixture.away.id) }
  const getStarter=(side:'home'|'away')=>{
    const starter=fixture[side].probableStarter
    return starter?rosterMap[side].find(p=>p.id===starter.id)??null:null
  }
  const starters={ home:getStarter('home'),away:getStarter('away') }
  const bullpen={ home:rosterMap.home.filter(p=>p.role==='pitcher'&&p.id!==starters.home?.id),
    away:rosterMap.away.filter(p=>p.role==='pitcher'&&p.id!==starters.away?.id) }
  const batters=(side:'home'|'away')=>rosterMap[side].filter(p=>p.role==='batter')
    .sort((a,b)=>(a.lineupOrder??99)-(b.lineupOrder??99)||a.name.localeCompare(b.name))
    .slice(0,lineupStatus[side]==='confirmed'?9:18)
  // MLB vsPlayer requires an explicit opposingPlayerId. Batch the observed
  // opposing hitters per pitcher via people hydration; never attribute an
  // unqualified split to a pitcher just because they share the same fixture.
  const bvp=new Map<string,Record<string,string>>()
  const opponentPitchers=[...bullpen.home,...bullpen.away,
    ...[starters.home,starters.away].filter((p):p is MlbAthlete=>p!==null)]
  await boundedMap(opponentPitchers,4,async (pitcher)=>{
    const opposingBatters=pitcher.teamId===fixture.home.id?
      batters('away').slice(0,9):batters('home').slice(0,9)
    if(!opposingBatters.length)return
    const batterIds=new Set(opposingBatters.map(p=>p.id))
    const hydrate='stats(group=[hitting],type=[vsPlayer],opposingPlayerId='+
      pitcher.id+',season='+season+',sportId=1)'
    const url='https://statsapi.mlb.com/api/v1/people?personIds='+
      opposingBatters.map(p=>p.id).join(',')+'&hydrate='+encodeURIComponent(hydrate)
    const response=await measured<unknown>(url,fetcher,sources,now)
    for(const raw of arr(obj(response).people)){
      const person=obj(raw),batterId=id(person.id)
      if(!batterId||!batterIds.has(batterId))continue
      for(const statGroup of arr(person.stats)){
        for(const split of arr(obj(statGroup).splits)){
          const values=fields(obj(obj(split).stat),battingFields)
          if(!Object.keys(values).length)continue
          bvp.set(batterId+':'+pitcher.id,values)
        }
      }
    }
  })
  const matchups=[...rosterMatchups(batters('home'),starters.away,bullpen.away,bvp),
    ...rosterMatchups(batters('away'),starters.home,bullpen.home,bvp)]
  // Public journalism is supplementary: news mentioning a club is NOT a
  // confirmed medical report, starting lineup, or expert pick.
  const newsFeed=await measured<unknown>(
    'https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/news?limit=40',
    fetcher,sources,now)
  const clubNames=[fixture.home.name,fixture.away.name]
    .flatMap(name=>[normalize(name),normalize(name.split(' ').slice(-1)[0]??'')])
    .filter(name=>name.length>=5)
  const news=arr(obj(newsFeed).articles).flatMap((raw)=>{
    const a=obj(raw),headline=word(a.headline,200),description=word(a.description,320)
    if(!headline||!clubNames.some(name=>normalize(headline+' '+description).includes(name)))return []
    return[{ headline,published:word(a.published,60),source:'ESPN MLB News · titular público, no lesión confirmada' }]
  }).slice(0,12)
  const editorial=await discoverEditorialResearch(
    fixture.home.name+' '+fixture.away.name,['covers','vegasinsider'],fetcher,now)
  const externalHeadlines=editorial.hits.map(x=>({
    headline:x.headline,published:x.publishedAt,source:x.publisher,
    status:'headline-only' as const,
  }))
  const missingEvidence=[
    ...(lineupStatus.home==='unconfirmed'?['Alineación local todavía no confirmada']:[]),
    ...(lineupStatus.away==='unconfirmed'?['Alineación visitante todavía no confirmada']:[]),
    ...(!starters.home?['Abridor local no verificado']:[]),
    ...(!starters.away?['Abridor visitante no verificado']:[]),
    ...(!weather?['Clima horario no disponible']:[]),
    'Orientación del terreno, estado operativo del techo y efecto del viento no verificados',
    ...(site.roofType==='unknown'?['Tipo de techo del estadio no publicado por MLB']:[]),
    'Fatiga y disponibilidad definitivas de relevistas requieren confirmación; los game logs por fecha (3 días calendario) no aportan hora exacta ni garantizan disponibilidad',
    'Lesiones, estrellas, noticias y opiniones de expertos sin verificación específica',
    'Enfrentamientos BvP no publicados, splits de mano y repertorio siguen pendientes por jugador',
  ]
  if(!seasonRecord.home||!seasonRecord.away)missingEvidence.push('Récord de temporada sin comprobación oficial')
  if(!rawRosters.home.length||!rawRosters.away.length)
    missingEvidence.push('Rosters activos incompletos o no disponibles')
  if(!profiles.length)missingEvidence.push('Estadísticas individuales no disponibles')
  if(!news.length)missingEvidence.push('Noticias específicas de ambos equipos no verificadas')
  if(!externalHeadlines.length)missingEvidence.push('Sin titulares externos verificables sobre el encuentro')
  missingEvidence.push('Un titular de Covers/VegasInsider no verifica un pick ni su argumento completo')
  if(injuryFeeds.some(x=>x.data===null))missingEvidence.push('Parte de roster lesionado MLB incompleto')
  if(!quotes.length)missingEvidence.push('Cuotas reales no suministradas al expediente')
  const odds=verifiedOdds(fixture,quotes,now)
  if(quotes.length&&!odds.length)missingEvidence.push('Ninguna cuota coincide con ambos equipos, fecha y vigencia')
  const startersText=(side:'home'|'away')=>{const p=starters[side]
    return p?p.name+' ('+pitcherSummary(p.season)+')':'abridor sin confirmar'}
  const scenarios=[
    'Primeras tres entradas: '+fixture.away.name+' enfrenta a '+startersText('home')+
      '; '+fixture.home.name+' enfrenta a '+startersText('away')+
      '. Verificar top del lineup, splits y propensión a K antes de inferir carreras.',
    'Entradas cuatro y cinco: comprobar últimas cinco salidas de ambos abridores y riesgo de sustitución; '+
      'la evidencia disponible no prueba cuántas entradas completarán.',
    'Entradas seis y siete: bullpen local con '+bullpen.home.length+' pitchers activos identificados; '+
      'bullpen visitante con '+bullpen.away.length+
      '. Uso individual por fecha en últimos 3 días documentado cuando existe, disponibilidad final sin confirmar.',
    'Entradas ocho y nueve: estudiar cerradores, emergentes, defensa y ventaja local; '+
      'si el local ya gana, puede no batear la baja de la novena.',
    'Escenario alternativo: '+(weather?'viento '+trimNum(weather.windSpeedKmh)+
      ' km/h y temperatura '+trimNum(weather.temperatureC)+' °C; ':
      'meteorología pendiente; ')+
      'orientación del viento/techo y noticias pueden invalidar la lectura inicial.',
  ]
  const matchup=fixture.away.name+' vs '+fixture.home.name
  const basicReady=Boolean(starters.home&&starters.away&&rawRosters.home.length&&
    rawRosters.away.length&&teamForm.home&&teamForm.away)
  const opportunity:MlbOpportunity={ eventId:String(gamePk),sport:'baseball',league:'mlb',
    source:'MLB Stats API',matchup,
    state:basicReady?'investigate':'abstain',
    reason:basicReady?'Expediente inicial verificable para que Kira contraste mercados y contradicciones; NO constituye pronóstico calibrado ni apuesta aprobada.':
      'Investigación incompleta: faltan abridores, rosters o resultados previos; abstenerse de proponer una apuesta.',
    evidenceCount:profiles.filter(p=>p.evidence==='observed').length,
    missingEvidence,marketResearchReady:odds.length>0,priced:false }
  const dossier:Omit<MlbCase,'uiBlock'>={ fixture,checkedAt:iso(now),season,sources,
    teamForm,seasonRecord,rosters:rosterMap,starters,bullpen,lineupStatus,matchups,
    venue:site,weather,injuries,news,externalHeadlines,odds,scenarioAnalysis:scenarios,missingEvidence,opportunity }
  return{ ...dossier,uiBlock:makePanel(dossier) }
}
/**
 * Date-scoped, no implicit future fixtures: return a verifiable board or exact-game dossier.
 * @param date - Requested calendar date in YYYY-MM-DD format.
 * @param gamePk - Optional official game identifier; omit to discover the daily slate.
 * @param fetcher - Injected or default HTTP fetch implementation.
 * @param now - Reference observation time in milliseconds since the Unix epoch.
 * @param env - Environment carrying operator sports permissions.
 * @param quotes - Observed market outcomes for exact-event comparison.
 * @returns Schedule discovery or exact-game dossier, distinguished by mode.
 */
export async function mlbResearch(
  date=defaultDate(Date.now()),gamePk?:number,fetcher:typeof fetch=fetch,
  now=Date.now(),env:NodeJS.ProcessEnv=process.env,quotes:MarketOutcome[]=[],
):Promise<{ mode:'schedule';date:string;fixtures:MlbFixture[];sources:MlbSource[] }
  |({ mode:'dossier' }&MlbCase)>{
  if(gamePk===undefined)return{ mode:'schedule',...await discoverMlbDay(date,fetcher,now) }
  if(!id(gamePk))throw Error('ID de juego MLB inválido')
  return{ mode:'dossier',...await researchMlbCase(date,gamePk,fetcher,now,env,quotes) }
}
