/** Quote only when independently researched fixtures match fresh, same-bookmaker prices.
 * No combined-odds claims across different bookmakers or historical sources.
 */
import { evidenceTicket,matchesDailyEspnPrice,type TicketDiscoveryAudit,type TicketPreselectReviewer,type TicketQuotePreselector } from './evidence-ticket.ts'
import { dailyResearchFetcher } from './sports-daily-preload.ts'
import { auditTicketDecisions,readDecisionPolicy,ticketIsReadyForReview,type TicketDecisionAudit } from './sports-ticket-decision.ts'
import { assessPregamePreselectionRisk } from './ticket-preselection-risk.ts'
import { auditTicketMarketRisk,quoteSideNoVig,type TicketMarketRisk } from './ticket-risk-audit.ts'
import { investigateTicketSpecialists,type SpecialistGate } from './ticket-specialist-gate.ts'
import { summarizeTicketSpecialist,needsSelectedSpecialistRecheck } from './ticket-specialist-summary.ts'
import { keylessEnabled,keylessOdds,type KeylessQuote } from './keyless-odds.ts'
import { lookupExactEspnWinner,sameEspnTeam } from './sports-exact-espn-winner.ts'
import { researchPublicOddsWebsites } from './sports-public-odds-pages.ts'
import { getFeed,marketOddsDetailed,pricedTicket,type ChatBlock,type MarketSelection,type MarketOutcome,type OddsResearchObservation } from './sports.ts'
import { fetchBetBetterModels,findModelOpinion,type ModelForecast } from './betbetter-model-evidence.ts'
import { enrichSpecialistNarrative,type TicketNarrative } from './sports-ticket-narrative.ts'
import { presentObservedTicketLegs } from './ticket-quote-presentation.ts'

export type OddsAuditRow={
  source:string
  status:'disabled'|'not-configured'|'attempted'|'empty'|'observed'|'error'|'not-applicable'
  offers:number
  note:string
}
export const boundedPriced=<T>(work:Promise<T>,ms:number):Promise<T>=>{
  let timer:ReturnType<typeof setTimeout>|undefined
  const deadline=new Promise<never>((_resolve,reject)=>{
    timer=setTimeout(()=>reject(Error('Fuente de cuotas: plazo agotado')),ms)
  })
  return Promise.race([work,deadline]).finally(()=>{
    if(timer!==undefined)clearTimeout(timer)
  })
}
const audited=(source:string,status:OddsAuditRow['status'],offers:number,note:string):OddsAuditRow=>
  ({ source,status,offers,note })
const normalize=(name:string)=>name.normalize('NFD').replace(/[\u0300-\u036f]/gu,'')
  .toLowerCase().replace(/[^a-z0-9]/gu,'')
/** Known NHL mascot aliases only; no ambiguous city-only team matches. */
const sameTeam=(a:string,b:string,sport:string):boolean=>
  sameEspnTeam(a,b,sport==='hockey'?'icehockey_nhl':'strict')
const routing:Record<string,{ sport:string;market:string;oddsSportKey:string }>={
  soccer:{ sport:'football',market:'1x2',oddsSportKey:'soccer_epl' },
  basketball:{ sport:'basketball',market:'home_away',oddsSportKey:'basketball_nba' },
  baseball:{ sport:'baseball',market:'moneyline',oddsSportKey:'baseball_mlb' },
  football:{ sport:'american-football',market:'moneyline',oddsSportKey:'americanfootball_nfl' },
  hockey:{ sport:'ice-hockey',market:'home_away',oddsSportKey:'icehockey_nhl' },
  tennis:{ sport:'tennis',market:'match_winner',oddsSportKey:'tennis_atp' },
}
const leagueSportKey:Record<string,string>={
  'eng.1':'soccer_epl','esp.1':'soccer_spain_la_liga','usa.1':'soccer_usa_mls',
  'uefa.champions':'soccer_uefa_champs_league',
  'uefa.wchampions':'soccer_uefa_womens_champions_league',
  'por.1':'soccer_portugal_primeira_liga','ita.1':'soccer_italy_serie_a',
  'ger.1':'soccer_germany_bundesliga','ned.1':'soccer_netherlands_eredivisie',
  'fra.1':'soccer_france_ligue_one','mex.1':'soccer_mexico_ligamx',
  'bra.1':'soccer_brazil_serie_a','arg.1':'soccer_argentina_primera_division',
  'uefa.europa':'soccer_uefa_europa_league','nba':'basketball_nba',
  'wnba':'basketball_wnba','mlb':'baseball_mlb','nfl':'americanfootball_nfl','nhl':'icehockey_nhl',
  'mens-college-basketball':'basketball_ncaab',
  'college-football':'americanfootball_ncaaf',
}
/** Never query MLB odds for LIDOM or NFL odds for NCAA just because
 * the fixtures share a sport family; market identity includes the LEAGUE.
 * @param event Verified ESPN fixture with explicit sport and league.
 * @param soccerFallback Optional soccer route for open league discovery.
 * @returns Exact league odds key or undefined when market unsupported.
 */
export function ticketLeagueOddsKey(
  event:{ sport:string;league:string },
  soccerFallback:'dynamic'|'none'|'worldwide'='none',
):string|undefined{
  const known=leagueSportKey[event.league]
  if(known)return known
  if(event.sport==='baseball'||event.sport==='football'||
    event.sport==='basketball')return undefined
  if(event.sport==='soccer')return soccerFallback==='dynamic'?
    'soccer_espn_dynamic':soccerFallback==='worldwide'?'soccer_worldwide':undefined
  return routing[event.sport]?.oddsSportKey
}
/** A partial, same-event ESPN snapshot preserved before long NBA research. */
export type TicketPricedProgress={
  stage:'research-screened'|'quoted'
  card:ChatBlock
  verifiedEvents:number
  quotedLegs:number
  researchFixtures:Array<{ eventId:string
    sport:string
    league:string
    date:string
    home:string
    away:string
    kickoff:string }>
  checkedAt:string
}
export async function evidencePricedTicket(
  count:number,date?:string,sport?:string,stake=0,now=Date.now(),
  env:NodeJS.ProcessEnv=process.env,fetcher:typeof fetch=fetch,
  quotesProvider?:(sport:string,market:string,day:string,env:NodeJS.ProcessEnv,now:number)=>Promise<KeylessQuote[]>,
  marketPreference:'winner'|'double_chance'='winner',
  specialistResearcher:typeof investigateTicketSpecialists=investigateTicketSpecialists,
  onProgress?:(snapshot:TicketPricedProgress)=>void,
):Promise<{ card:ChatBlock
  priced:boolean
  placed:false
  complete:boolean
  verifiedEvents:number
  eventsFound:number
  quotedLegs:number
  missingQuotes:number
  conditionalLegs:number
  approvedForBetting:false
  sourceAudit:OddsAuditRow[]
  approvedLegs:number
  candidateLegs:number
  ticketReadyForReview:boolean
  multisportSatisfied:boolean
  specialistChecks:SpecialistGate[]
  researchedLegs:number
  discoveredEvents:number
  discoveryAudit:TicketDiscoveryAudit
  modelAudit:Array<{ eventId:string
    status:'support'|'contradiction'|'unavailable'
    prediction:ModelForecast|null }>
  conditional:boolean
  dossierComplete:boolean
  explanation:string
  reviewedBeforeSelection:number
  removedConflicts:number
  trackingEvents:Array<{ eventId:string
    sport:string
    league:string
    date:string
    pick:'home'|'away'
    kickoff:string }>
  researchFixtures:Array<{ eventId:string
    sport:string
    league:string
    date:string
    home:string
    away:string
    kickoff:string }>
  marketRisk?:TicketMarketRisk
  decisionAudit:TicketDecisionAudit }>{
  const researchFetcher=fetcher===fetch?dailyResearchFetcher(fetcher,env):fetcher
  const day=date??new Intl.DateTimeFormat('en-CA',{ timeZone:'America/Santo_Domingo',
    year:'numeric',month:'2-digit',day:'2-digit' }).format(new Date(now))
  const preview=new Map<string,SpecialistGate>()
  const previewFixtures=new Map<string,Parameters<TicketPreselectReviewer>[0][number]>()
  let reviewedBeforeSelection=0,removedConflicts=0
  const reviewCandidates:TicketPreselectReviewer=async (candidates)=>{
    // The historical ranking is a PRE-FILTER only. Challenge more candidates
    // before choosing the final 5/6, and retain the review by exact event ID.
    const games=candidates.map(c=>({
      sport:c.sport,league:c.league,eventId:c.eventId,date:day,
      home:c.home,away:c.away,kickoff:c.kickoff,
    }))
    // Screen candidate batches concurrently. The specialist itself cancels each
    // short probe after 5s; a 10-game serial preflight otherwise exceeds the
    // 12s reviewer budget and leaves all NBA cases without a dossier.
    const batches=Array.from({ length:Math.ceil(games.length/3) },(_,i)=>
      games.slice(i*3,i*3+3))
    const attempts:PromiseSettledResult<SpecialistGate[]>[]=[]
    // Six small batches per wave prevent mass concurrent ESPN timeouts.
    // Results already collected survive a subsequent provider failure.
    const preflightStarted=Date.now()
    const requestedBudget=Number(env.PHOENIX_SPORTS_PREFLIGHT_LEG_MS)
    const legBudget=Number.isInteger(requestedBudget)&&requestedBudget>=6_000&&
      requestedBudget<=20_000?requestedBudget:13_000
    for(let i=0;i<batches.length;i+=6){
      // Return the already reviewed evidence before the outer 65-s gate.
      if(i>0&&Date.now()-preflightStarted>=55_000)break
      const wave=await Promise.allSettled(batches.slice(i,i+6).map(batch=>
        boundedPriced(specialistResearcher(batch,researchFetcher,
          now,env,[],legBudget),Math.min(24_000,legBudget+7_000))))
      attempts.push(...wave)
    }
    const checks=attempts.flatMap(a=>a.status==='fulfilled'?a.value:[])
    reviewedBeforeSelection=checks.length
    const fixtureById=new Map(candidates.map(c=>[c.eventId,c]))
    for(const candidate of candidates)previewFixtures.set(candidate.eventId,candidate)
    return checks.flatMap((check)=>{
      const fixture=fixtureById.get(check.eventId)
      if(!fixture)return []
      preview.set(fixture.eventId,check)
      const conflicts=check.pendingSteps.some(step=>
        /equipos no coinciden|conflicto de cartelera|identidad contradictoria|identidad u horario|horario.*no coinciden/iu.test(step))
        ||check.sourceChecks?.some(source=>source.status==='conflict')===true
      if(conflicts)removedConflicts++
      const drawConflict=fixture.sport==='soccer'&&
        check.soccerDrawAudit?.requiresAlternativeReview===true
      const pending=check.checklist?.criticalPending.length??12
      const injury=check.injuryAudit
      const chosen=fixture.pick==='home'?injury?.home:injury?.away
      const absences=(chosen?.injuries??[]).filter(x=>
        /out|doubtful|questionable|day.to.day|inactive/iu.test(x.status))
        .slice(0,3).map(x=>x.athlete+' ('+x.status+')')
      // The language model, not arbitrary point allocations, compares rosters,
      // form, rest, stars and opponents. This legacy protocol has a numeric
      // priority field, but keep it neutral rather than scoring sports factors.
      const review=assessPregamePreselectionRisk(fixture,check,now)
      const priority=0
      const reason='Especialista '+check.status+
        '; críticos sin cerrar '+pending+
        '; lesiones '+(injury?.status??'sin fuente')+
        (absences.length?'; elegido: '+absences.join(', '):'')+
        (check.soccerDrawAudit?'; empate '+check.soccerDrawAudit.tier+
          ', fuente '+check.soccerDrawAudit.status:'')+
        (drawConflict?'; descartar 1X2 simple: riesgo de empate observado':'')+
        (review.observations.length?'; comparativa: '+review.observations.join(' | '):'')+
        (review.criticalUnknowns.length?'; por confirmar: '+
          review.criticalUnknowns.join(' | '):'')+
        (conflicts?'; conflicto de identidad':'')
      const bilateralEvidence=check.teamComparison!==undefined&&
        [check.teamComparison.home,check.teamComparison.away].every(side=>
          side.recentResults.length>0||side.teamStats.length>0||side.players.some(player=>player.stats.length>0))
      return[{ eventId:fixture.eventId,excluded:conflicts,bilateralEvidence,
        priority,reason }]
    })
  }
  const quoteSearch={ candidates:0,alreadyQuoted:0,exactTotal:0,
    exactAttempted:0,unattempted:0,stoppedForBudget:false }
  // Quote-FIRST screening is independent of expert risk ranking: every
  // historically supported game can earn a ticket slot, not just the first
  // five by win-loss form. One scoreboard read covers every listed game.
  // Missing embedded prices trigger bounded ESPN exact-event probes, with
  // explicit coverage limits, never guessed markets or fabricated odds.
  const quotePreselector:TicketQuotePreselector=async(candidates,scoreboardQuotes)=>{
    if(quotesProvider||marketPreference==='double_chance'||
      env.PHOENIX_SPORTS_ESPN_DISABLED==='1')return[]
    const byId=new Map(candidates.map(c=>[c.eventId,c]))
    const sportKey=(c:typeof candidates[number])=>ticketLeagueOddsKey(c,'dynamic')
    const embedded:KeylessQuote[]=scoreboardQuotes.flatMap((q)=>{
      const c=byId.get(q.eventId)
      const k=c?sportKey(c):undefined
      if(!c||!k)return[]
      return[{ eventId:q.eventId,bookmaker:q.bookmaker,
        market:c.sport==='soccer'?'1x2':'h2h',selection:q.selection,
        point:q.point,price:q.price,home:q.home,away:q.away,time:q.timeIso,
        updatedAt:q.updatedAt,...(q.observedAt?{ observedAt:q.observedAt }:{}),
        source:'ESPN Site/Core (cartelera completa)',sportKey:k }] satisfies KeylessQuote[]
    })
    const quotes=[...embedded]
    const hasPrice=(c:typeof candidates[number])=>quotes.some(q=>
      matchesDailyEspnPrice(c,q,now,quotes))
    // Examine ALL historically eligible fixtures rather than first-36;
    // stop only when the configured cumulative *provider* budget is consumed.
    // A stopped sweep reports partial coverage, not 'no prices available'.
    const remaining=candidates.filter(c=>!hasPrice(c))
    quoteSearch.candidates=candidates.length
    quoteSearch.alreadyQuoted=candidates.length-remaining.length
    quoteSearch.exactTotal=remaining.length
    const budgetInput=Number(env.PHOENIX_SPORTS_ESPN_EXACT_BUDGET_MS)
    const exactBudget=Number.isInteger(budgetInput)&&budgetInput>=15_000&&
      budgetInput<=75_000?budgetInput:60_000
    const started=Date.now()
    for(let offset=0;offset<remaining.length;offset+=6){
      if(Date.now()-started>=exactBudget){
        quoteSearch.stoppedForBudget=true
        break
      }
      const wave=remaining.slice(offset,offset+6)
      quoteSearch.exactAttempted+=wave.length
      const report=await Promise.allSettled(wave.map(async (c)=>{
        const k=sportKey(c)
        if(!k)return null
        const timeout=AbortSignal.timeout(8_000)
        const guarded:typeof fetch=(input,init)=>{
          const signal=init?.signal?AbortSignal.any([init.signal,timeout]):timeout
          return fetcher(input,{ ...init,signal })
        }
        return boundedPriced(lookupExactEspnWinner({
          sportKey:k,eventId:c.eventId,date:day,
          home:c.home,away:c.away,kickoff:c.kickoff,
          ...(k==='soccer_espn_dynamic'?{ espnLeague:c.league }:{}),
        },<T>(url:string)=>getFeed<T>(url,guarded),now),8_200)
      }))
      for(const r of report)if(r.status==='fulfilled'&&r.value)
        quotes.push(...r.value.quotes)
    }
    quoteSearch.unattempted=remaining.length-quoteSearch.exactAttempted
    // Final screening also re-validates identity and published market sides;
    // the historical list remains intact when ESPN has no valid quotation.
    return quotes.slice(0,2_400)
  }
  // Interactive fixture lookup bypasses the persisted research cache.
  const research=await evidenceTicket(count,date,sport,fetcher,now,env,
    reviewCandidates,quotePreselector)
  // Exact ESPN fixture identities allow Kira to recheck ONLY unfinished cases,
  // rather than repeating a broad daily discovery/price scan.
  const researchFixtures=research.events.map(e=>({
    eventId:e.eventId,sport:e.sport,league:e.league,date:day,
    home:e.home,away:e.away,kickoff:e.kickoff,
  }))
  // Publish a safe checkpoint BEFORE expensive player-gamelog and lineup
  // reads. If a source later stalls, Kira keeps the verified fixtures and
  // any previously matched ESPN prices instead of displaying 0/5.
  if(onProgress){
    const initialGroups=research.events.map(e=>research.preselectedQuotes.filter(q=>
      matchesDailyEspnPrice({ ...e,rank:0,level:'conditional' },q,
        now,research.preselectedQuotes)))
    const preliminary=presentObservedTicketLegs(
      Array.isArray(research.card.props.legs)?research.card.props.legs:[],
      initialGroups)
    const found=initialGroups.filter(group=>group.length>0).length
    onProgress({ stage:'research-screened',
      card:{ ...research.card,props:{ ...research.card.props,
        legs:preliminary,combinedOdds:'No disponible',
        dataCounts:{ eventsFound:research.verifiedEvents,quotedLegs:found,
          researchedLegs:0,candidateLegs:found,
          conditionalLegs:research.verifiedEvents,approvedForBetting:0 },
        note:('RECUPERACIÓN PARCIAL: ' + String(found) + '/' + String(count) +
          ' cuotas ESPN observadas en preselección; expediente NBA/NHL en curso. '+
          String(research.card.props.note??'')).slice(0,1300),
      } },verifiedEvents:research.verifiedEvents,quotedLegs:found,
      researchFixtures,checkedAt:new Date(now).toISOString() })
  }
  const leagues=[...new Map(research.events.map(e=>[e.league,e])).values()]
  const fallbackSources:Awaited<ReturnType<typeof marketOddsDetailed>>['sources']=[]
  const espnReferenceOdds:OddsResearchObservation[]=[]
  // Begin ESPN reads as soon as IDs are chosen; overlap them with the long
  // NBA/NHL specialist pass rather than using the last seconds of the tool.
  const firstPassOdds=quotesProvider?
    Promise.resolve([] as PromiseSettledResult<KeylessQuote[]>[]):
    Promise.allSettled(leagues.map(async (event)=>{
      if(event.sport==='soccer'&&marketPreference==='double_chance')return [] as KeylessQuote[]
      const sportKey=ticketLeagueOddsKey(event)
      if(!sportKey)return [] as KeylessQuote[]
      // Wrap the transport to disable the in-process ESPN odds cache for
      // ticket construction: preserve a fresh feed READ, not an old snapshot.
      const directFetcher:typeof fetch=(input,init)=>fetcher(input,init)
      const espnFirstEnv=env.PHOENIX_SPORTS_ESPN_DISABLED==='1'?env:{
        ...env,THE_ODDS_API_KEY:'',THEODDSAPI_API_KEY:'',
        THERUNDOWN_API_KEY:'',SPORTSGAMEODDS_API_KEY:'',
        PHOENIX_SPORTS_KEYLESS_ODDS_ENABLED:'0',
      }
      const report=await boundedPriced(marketOddsDetailed(
        sportKey,'h2h',espnFirstEnv,directFetcher,now),7_000)
      fallbackSources.push(...report.sources)
      // A newly fetched provider quote may be included without bookmaker updatedAt.
      // Ticket quotation is distinct from sportsbook acceptance.
      espnReferenceOdds.push(...report.observations)
      const lines=report.quotes
      return lines.flatMap((q)=>{
        const time=q.timeIso??''
        const updated=Date.parse(q.updatedAt)
        const observedAt=Date.parse(q.observedAt??'')
        const espnObserved=q.source?.startsWith('ESPN ')===true
        const currentSnapshot=Number.isFinite(observedAt)&&observedAt<=now&&
        now-observedAt<=15*60_000
        const validBookTime=Number.isFinite(updated)&&updated<=now&&
        now-updated<=3_600_000
        if(!Number.isFinite(Date.parse(time))||
        !(currentSnapshot||(!espnObserved&&validBookTime)))return []
        // Soccer 3-way victory must demonstrably include DRAW at this book.
        if(event.sport==='soccer'&&!lines.some(draw=>
          draw.eventId===q.eventId&&draw.bookmaker===q.bookmaker
        &&draw.market===q.market&&/^(?:draw|empate|tie)$/iu.test(draw.selection)))return []
        return [{
          eventId:q.eventId,bookmaker:q.bookmaker,
          market:event.sport==='soccer'?'1x2':'h2h',
          selection:q.selection,point:q.point??null,price:q.price,
          home:q.home,away:q.away,time,updatedAt:q.updatedAt,
          ...(currentSnapshot&&q.observedAt?{ observedAt:q.observedAt }:{}),
          source:q.source??'Proveedor de cuotas público',sportKey,
        }] satisfies KeylessQuote[]
      })
    }))
  // Never promote the short preflight to a final NBA dossier. Recheck all
  // selected NBA/WNBA cases that were not fully documented; retry only failed
  // preflights for other sports. Small parallel batches avoid a long waterfall.
  const pendingGames=research.events.filter((e)=>{
    const existing=preview.get(e.eventId)
    return needsSelectedSpecialistRecheck(e,existing)
  }).map(e=>({ sport:e.sport,league:e.league,eventId:e.eventId,
    date:day,home:e.home,away:e.away,kickoff:e.kickoff }))
  const batches=Array.from({ length:Math.ceil(pendingGames.length/3) },(_,i)=>
    pendingGames.slice(i*3,i*3+3))
  const attempts=await Promise.allSettled(batches.map(async (batch)=>{
    const nba=batch.some(game=>game.sport==='basketball')
    // NBA Common v3 player logs + team histories regularly exceed 18 s.
    // A 35-s selected dossier runs IN PARALLEL with ESPN price acquisition.
    // NHL retries confirmed starters too; preserve time for exact ESPN pricing.
    return boundedPriced(specialistResearcher(batch,researchFetcher,now,env,
      [],nba?105_000:45_000),nba?112_000:52_000)
  }))
  const retried=attempts.flatMap(a=>a.status==='fulfilled'?a.value:[])
  const byId=new Map(retried.map(x=>[x.eventId,x]))
  // A selected non-NBA/NHL dossier can be explicitly marked incomplete after
  // the short preflight, so it never enters pendingGames. Recover only
  // transient failures (timeouts, aborted/failed requests, or no dossier),
  // once and in a small wave. Legitimate gaps such as an unpublished lineup
  // remain conditional and are not retried blindly.
  const transientFailure=(check:SpecialistGate|undefined):boolean=>{
    if(!check||!['unavailable','incomplete'].includes(check.status))return false
    return /l[ií]mite|timeout|abort|failed|fall[oó]|error|sin expediente|no disponible|http\s*\d{3}/iu
      .test(check.pendingSteps.join(' '))
  }
  const failedBatchIds=new Set(attempts.flatMap((attempt,index)=>
    attempt.status==='rejected'?(batches[index]??[]).map(game=>game.eventId):[]))
  const recoveryCandidates=research.events.filter((event)=>{
    const latest=byId.get(event.eventId),previous=preview.get(event.eventId)
    if(latest)return transientFailure(latest)
    if(failedBatchIds.has(event.eventId))return true
    if(previous)return transientFailure(previous)
    // No final result after a selected retry is itself recoverable. The
    // candidate was already verified by evidenceTicket; this call only seeks
    // a dossier and cannot create a fixture or quote.
    return pendingGames.some(game=>game.eventId===event.eventId)
  }).slice(0,3).map(event=>({ sport:event.sport,league:event.league,
    eventId:event.eventId,date:day,home:event.home,away:event.away,
    kickoff:event.kickoff }))
  if(recoveryCandidates.length){
    const requested=Number(env.PHOENIX_SPORTS_SELECTED_RECOVERY_MS)
    const recoveryBudget=Number.isInteger(requested)&&requested>=6_000&&
      requested<=20_000?requested:12_000
    const recovery=await Promise.allSettled([boundedPriced(
      specialistResearcher(recoveryCandidates,researchFetcher,now,env,[],
        recoveryBudget),recoveryBudget+3_000)])
    const quality=(check:SpecialistGate)=>check.status==='researched'?2:
      check.status==='incomplete'?1:0
    for(const check of recovery.flatMap(result=>
      result.status==='fulfilled'?result.value:[])){
      if(!recoveryCandidates.some(game=>game.eventId===check.eventId))continue
      const previous=byId.get(check.eventId)
      if(!previous||quality(check)>quality(previous)||
        quality(check)===quality(previous)&&
        check.verifiedSteps.length>previous.verifiedSteps.length)
        byId.set(check.eventId,check)
    }
  }
  const specialistChecks:SpecialistGate[]=research.events.map((e)=>{
    const previous=preview.get(e.eventId),latest=byId.get(e.eventId)
    // A failed retry cannot erase actual evidence from the preliminary read.
    return (latest?.status==='unavailable'&&previous?.status!=='unavailable'?
      previous:latest??previous)??{
      sport:e.sport,league:e.league,eventId:e.eventId,specialist:'unavailable',
      status:'unavailable' as const,verifiedSteps:[],pendingSteps:['Sin expediente verificado'],
      approvedForBetting:false as const,checkedAt:new Date(now).toISOString(),
    }
  })
  // Preserve qualitative bilateral evidence for Kira's own comparison.
  // Source checks are independent of deciding which team should win.
  const modelReviewAt=(index:number)=>{
    const event=research.events[index],check=specialistChecks[index]
    return event&&check?assessPregamePreselectionRisk({
      sport:event.sport,pick:event.pick,kickoff:event.kickoff,
    },check,now):null
  }
  const compactTeam=(team:NonNullable<SpecialistGate['teamComparison']>['home'])=>({
    ...team,players:team.players.map(player=>({ ...player,
      stats:player.stats.slice(0,7),recent:player.recent.slice(0,4),
      splits:player.splits.slice(0,4) })),
  })
  const modelComparisonBriefs=[...previewFixtures.values()].map((fixture)=>{
    const check=preview.get(fixture.eventId)
    const review=check?assessPregamePreselectionRisk(fixture,check,now):null
    return{ eventId:fixture.eventId,sport:fixture.sport,league:fixture.league,
      home:fixture.home,away:fixture.away,kickoff:fixture.kickoff,
      provisionalPick:fixture.pick,provisionalFormRankIsNotSelection:true,
      specialistStatus:check?.status??'unavailable',
      rosterAndAvailability:review,
      teamComparison:check?.teamComparison?{
        home:compactTeam(check.teamComparison.home),
        away:compactTeam(check.teamComparison.away),
      }:null,
      evidenceDepth:'roster completo; métricas por jugador abreviadas en alternativas; ' +
        'los seleccionados incluyen estadísticas originales completas',
      quotesObserved:research.preselectedQuotes.filter(q=>q.eventId===fixture.eventId)
        .map(q=>({ bookmaker:q.bookmaker,selection:q.selection,
          market:q.market,price:q.price,observedAt:q.observedAt??null,
          source:q.source })).slice(0,8),
      verifiedFacts:check?.verifiedSteps??[],
      pendingFacts:check?.pendingSteps??[],
      checklist:check?.checklist?.steps??[],
      playerHistoryCoverage:check?.playerHistoryAudit??null,
      newsFindings:check?.newsFindings??[],
      sourceChecks:check?.sourceChecks?.slice(0,5)??[],
    }
  }).slice(0,24)
  const trackingEvents=research.events.map(e=>({
    eventId:e.eventId,sport:e.sport,league:e.league,date:day,
    pick:e.pick,kickoff:e.kickoff,
  }))
  const researchedLegs=specialistChecks.filter(x=>x.status==='researched').length
  const specialistComplete=research.events.length===count&&researchedLegs===count
  // Number of leg dossiers checked is NOT the number of research steps closed.
  // A partial injury report or candidate goalie leaves the ticket conditional.
  let checklistComplete=specialistComplete&&specialistChecks.every(x=>
    x.checklist?.complete===true)
  // A missing injury report or lineup is a conditional research gap, not an
  // automatic refusal to display a priced candidate. Explicit identity
  // conflicts must still prevent matching bookmaker outcomes.
  const identityConflict=specialistChecks.some(x=>x.pendingSteps.some(step=>
    /equipos no coinciden|conflicto de cartelera|identidad contradictoria|identidad u horario|horario.*no coinciden/iu.test(step))
    ||x.sourceChecks?.some(source=>source.status==='conflict'))
  // Independent, openly licensed probabilities are a second opinion only.
  // They are NEVER bookmaker quotations, approval, or calibrated PHOENIX EV.
  const modelKeys=[...new Set(research.events.map(e=>leagueSportKey[e.league]).filter(
    (x):x is string=>Boolean(x)))]
  const modelResults=await Promise.allSettled(modelKeys.map(key=>
    boundedPriced(fetchBetBetterModels(key,fetcher,now),4_000)))
  const forecasts=modelResults.flatMap(x=>x.status==='fulfilled'?x.value:[])
  const modelAudit=research.events.map(e=>({
    eventId:e.eventId,...findModelOpinion(forecasts,e),
  }))
  const modelDisagreements=modelAudit.filter(x=>x.status==='contradiction').length
  const decisionPolicy=readDecisionPolicy(env)
  // Evaluate and expose uncertainty even when prices cannot be found.
  const preliminaryDecisionAudit=auditTicketDecisions(research.events.map((event,index)=>({
    eventId:event.eventId,sport:event.sport,
    selection:event.pick==='home'?event.home:event.away,
    quotedPrice:null,noVigShare:null,
    specialistStatus:specialistChecks[index]?.status??'unavailable',
    checklistComplete:specialistChecks[index]?.checklist?.complete===true,
    criticalPending:specialistChecks[index]?.checklist?.criticalPending??
      ['Expediente especializado no disponible'],
    modelStatus:modelAudit[index]?.status??'unavailable',
    pregameConcerns:modelReviewAt(index)?.criticalUnknowns??[],
    pregameReviewRequired:modelReviewAt(index)?.needsRecheck??false,
  })),decisionPolicy)
  const quoteAccess=[
    keylessEnabled(env)?'OddsHarvester habilitado (sujeto al acceso del sitio)':
      'OddsHarvester inactivo: requiere instalación y habilitación por el operador',
    env.THE_ODDS_API_KEY?.trim()?'The Odds API v4 configurada':'The Odds API v4 sin clave',
    env.THEODDSAPI_API_KEY?.trim()?'TheOddsAPI configurada':'TheOddsAPI sin clave',
    env.THERUNDOWN_API_KEY?.trim()?'TheRundown configurado':'TheRundown sin clave',
    env.SPORTSGAMEODDS_API_KEY?.trim()?'SportsGameOdds configurado':'SportsGameOdds sin clave',
    'ESPN: fuente primaria sin clave; se acepta observedAt actual sin exigir updatedAt',
  ].join(' · ')
  const preliminaryLegs=Array.isArray(research.card.props.legs)?research.card.props.legs:[]
  const researchCard:ChatBlock={ ...research.card,props:{ ...research.card.props,
    discoveryAudit:research.discoveryAudit,
    modelComparisonBriefs,modelSelectionRequired:true,
    dataCounts:{ eventsFound:research.verifiedEvents,quotedLegs:0,researchedLegs,
      candidateLegs:0,
      conditionalLegs:specialistChecks.filter(x=>x.checklist?.complete!==true).length,
      approvedForBetting:0 },
    legs:preliminaryLegs.map((row,index)=>{
      const leg=row!==null&&typeof row==='object'&&!Array.isArray(row)?
        row as Record<string,unknown>:{}
      return { ...leg,narrative:enrichSpecialistNarrative(
        leg.narrative as TicketNarrative|null|undefined,specialistChecks[index],
        undefined,modelAudit[index]) }
    }),
    chatNarrative:preliminaryLegs.map((row,index)=>{
      const leg=row!==null&&typeof row==='object'&&!Array.isArray(row)?
        row as Record<string,unknown>:{}
      return enrichSpecialistNarrative(
        leg.narrative as TicketNarrative|null|undefined,specialistChecks[index],
        undefined,modelAudit[index])
    }).filter(Boolean),
    note:(String(research.card.props.note??'')+' Especialistas consultados ' + String(researchedLegs) + '/' + String(count) +
      '. Contradicciones de modelo independiente: ' + String(modelDisagreements) +
      '. Bet Better son probabilidades teóricas, NUNCA cuotas de bookmaker. Estado de fuentes de cuotas: '+quoteAccess+
      '. Los repositorios GitHub SportsbookReview/MLB son solo históricos.').slice(0,1000),
  } }
  const initialSources:OddsAuditRow[]=[
    audited('OddsHarvester',keylessEnabled(env)?'attempted':'disabled',0,
      keylessEnabled(env)?'El scraping local necesita CLI y acceso real al sitio.':
        'Scraping desactivado: PHOENIX_SPORTS_KEYLESS_ODDS_ENABLED no está habilitado.'),
    audited('The Odds API v4',env.THE_ODDS_API_KEY?.trim()?'attempted':'not-configured',0,
      'Clave opcional; configurar no demuestra disponibilidad de precios.'),
    audited('TheOddsAPI',env.THEODDSAPI_API_KEY?.trim()?'attempted':'not-configured',0,
      'Servicio de cuotas opcional independiente.'),
    audited('TheRundown',env.THERUNDOWN_API_KEY?.trim()?'attempted':'not-configured',0,
      'Gratis con clave, cuotas prepartido 5 min retrasadas y límite de datapoints.'),
    audited('SportsGameOdds',env.SPORTSGAMEODDS_API_KEY?.trim()?'attempted':'not-configured',0,
      'Gratis con clave y límites del plan; fuente por bookmaker.'),
    audited('ESPN Site/Core',env.PHOENIX_SPORTS_ESPN_DISABLED==='1'?'disabled':'attempted',0,
      'Se acepta cuota observada por ESPN con casa, mercado, evento y observedAt reciente; no implica aceptación en la casa.'),
    audited('SportsbookReview/MLB GitHub históricos','not-applicable',0,
      'NO se consultan como cuota en vivo ni permiten generar combinadas actuales.'),
  ]
  const base={ card:researchCard,priced:false as boolean,placed:false as const,
    complete:research.complete&&specialistComplete,verifiedEvents:research.verifiedEvents,
    quotedLegs:0,missingQuotes:count,eventsFound:research.verifiedEvents,
    conditionalLegs:specialistChecks.filter(x=>x.checklist?.complete!==true).length,
    approvedForBetting:false as const,sourceAudit:initialSources,
    candidateLegs:0,ticketReadyForReview:false,
    discoveredEvents:research.discoveryAudit.discoveredEvents,
    discoveryAudit:research.discoveryAudit,
    specialistChecks,researchedLegs,modelAudit,trackingEvents,researchFixtures,
    decisionAudit:preliminaryDecisionAudit,reviewedBeforeSelection,removedConflicts,conditional:!checklistComplete,
    dossierComplete:checklistComplete,
    multisportSatisfied:research.multisportSatisfied,approvedLegs:0,
    explanation:'Preselección ESPN, cuotas todavía NO verificadas: '+quoteAccess+
      '. Los archivos históricos no ofrecen precios para apostar hoy.' }
  // If historical evidence rejects every candidate, still probe a bounded
  // list of verified *fixtures* by their official ESPN IDs. These are market
  // observations, not selections or specialist-backed recommendations.
  if(!research.events.length){
    const fixtures=!quotesProvider&&env.PHOENIX_SPORTS_ESPN_DISABLED!=='1'&&
      removedConflicts===0&&!identityConflict?
      research.discoveryAudit.fixtureSample.slice(0,6):[]
    const scanned=await Promise.allSettled(fixtures.map(async (item)=>{
      const sportKey=ticketLeagueOddsKey(item,'dynamic')
      if(!sportKey)return{ item,attempted:false,options:[] as Array<{
        bookmaker:string
        selection:string
        market:string
        price:number
        observedAt:string|null
        updatedAt:string|null }>,notes:['Sin adaptador ESPN conocido'] }
      const report=await boundedPriced(lookupExactEspnWinner({
        sportKey,eventId:item.eventId,date:day,
        home:item.home,away:item.away,kickoff:item.kickoff,
        ...(sportKey==='soccer_espn_dynamic'?{ espnLeague:item.league }:{}),
      },<T>(url:string)=>getFeed<T>(url,fetcher),now),7_000)
      return{ item,attempted:report.attempted,
        options:report.quotes.slice(0,6).map(q=>({
          bookmaker:q.bookmaker,selection:q.selection,market:q.market,
          price:q.price,observedAt:q.observedAt??null,updatedAt:q.updatedAt??null,
        })),notes:report.notes.slice(0,3) }
    }))
    const pricePreview=scanned.flatMap((row,index)=>{
      if(row.status==='fulfilled')return [{
        ...row.value.item,attempted:row.value.attempted,
        options:row.value.options,notes:row.value.notes,
      }]
      const item=fixtures[index]
      return item?[{ ...item,attempted:true,
        options:[] as Array<unknown>,
        notes:[String(row.reason).slice(0,180)] }]:[]
    })
    const pricePreviewOffers=pricePreview.reduce((n,row)=>n+row.options.length,0)
    const priceAttempts=pricePreview.filter(row=>row.attempted).length
    const auditSources=initialSources.map((row)=>{
      if(row.source==='ESPN Site/Core'&&priceAttempts){
        return audited(row.source,pricePreviewOffers?'observed':'empty',
          pricePreviewOffers,'Consulta exacta por ID para ' + String(priceAttempts) +
          ' partidos reales; ' + String(pricePreviewOffers) +
          ' opciones de ESPN observadas, no son picks recomendados.')
      }
      return { ...row,
        status:row.status==='attempted'?'not-applicable' as const:row.status,
        note:row.note+' No se consultaron cuotas de esta fuente.' }
    })
    const reportCard:ChatBlock={ ...researchCard,props:{ ...researchCard.props,
      pricePreview,pricePreviewOffers,pricePreviewEvents:priceAttempts,
      note:('Partidos verificados: ' + String(research.discoveryAudit.discoveredEvents) +
        '. ESPN cotejó ' + String(priceAttempts) + ' encuentros por ID con '+
        String(pricePreviewOffers) + ' opciones de cuotas. No hay pronósticos '+
        'respaldados por el historial disponible. '+
        String(researchCard.props.note??'')).slice(0,1000),
    } }
    return{ ...base,card:reportCard,sourceAudit:auditSources,conditional:true,
      explanation:removedConflicts>0||identityConflict?
        'Borrador CONFLICTIVO: ' + String(removedConflicts) +
        ' identidades contradichas por especialistas; no se atribuyeron cuotas.':
        'ESPN descubrió ' + String(research.discoveryAudit.discoveredEvents) +
        ' partidos; el filtro histórico no aprobó ninguna selección. '+
        (priceAttempts?'Se consultaron ' + String(priceAttempts) +
          ' eventos reales por ID y se observaron '+pricePreviewOffers+
          ' opciones de mercado. No equivalen a una selección investigada. ':
          'No se consultaron casas ni cuotas: verificar discoveryAudit primero. ')+
        'No se inventó ninguna pata.' }
  }
  // The former 72-s cutoff discarded real ESPN prices even when concurrent
  // reads had succeeded. Preserve selected evidence and finish price matching.
  // Even an incomplete 4/5 slate must audit the four real events for quotes;
  // otherwise 'no prices available' falsely implies the sources were checked.
  // ESPN is queried before any optional bookmaker adapter. Do not launch
  // OddsHarvester or consume API quotas when the five ESPN legs are priced.
  const sources:PromiseSettledResult<{ category:string;quotes:KeylessQuote[] }>[]=[]
  const keyless:KeylessQuote[]=[]
  // Use the existing public ESPN and optional authenticated Odds API adapters
  // as a real second LIVE source, never the two historical GitHub archives.
  // Explicit double-chance selections are only supplied by a verified 1X/X2
  // market; do not relabel a winner moneyline as double chance.
  const additional=await firstPassOdds
  const discovered=[...research.preselectedQuotes,...keyless,
    ...additional.flatMap(s=>s.status==='fulfilled'?s.value:[])]
  // A league-level ESPN scan has an eight-game cap. On short nightly slates
  // that cap can miss the requested event entirely, especially when games are
  // grouped under the following UTC day. Retry only exact still-unpriced ESPN
  // event IDs, with source timestamps and provider names independently checked.
  const exactTargets=quotesProvider||env.PHOENIX_SPORTS_ESPN_DISABLED==='1'?[]:
    research.events.filter((event)=>{
      const kickoff=Date.parse(event.kickoff)
      return Number.isFinite(kickoff)&&kickoff>now&&!discovered.some(q=>
        sameTeam(q.home,event.home,event.sport)&&
        sameTeam(q.away,event.away,event.sport)&&
        (q.source?.startsWith('ESPN ')!==true||q.eventId===event.eventId)&&
        Math.abs(Date.parse(q.time)-kickoff)<=3_600_000&&
        q.market===(event.sport==='soccer'?'1x2':'h2h'))
    }).slice(0,6)
  const exactReports=await Promise.allSettled(exactTargets.map(async (event)=>{
    // The exact fixture's league is already verified by ESPN; unlike
    // generic league-wide discovery this does not guess an unsupported slug.
    const sportKey=ticketLeagueOddsKey(event,'dynamic')
    if(!sportKey)return null
    const deadline=AbortSignal.timeout(9_000)
    const bounded:typeof fetch=(input,init)=>{
      const signal=init?.signal?AbortSignal.any([init.signal,deadline]):deadline
      return fetcher(input,{ ...init,signal })
    }
    return boundedPriced(lookupExactEspnWinner({
      sportKey,eventId:event.eventId,date:day,
      home:event.home,away:event.away,kickoff:event.kickoff,
      ...(sportKey==='soccer_espn_dynamic'?{ espnLeague:event.league }:{}),
    },<T>(url:string)=>getFeed<T>(url,bounded),now),8_000)
  }))
  const specific=exactReports.flatMap(row=>row.status==='fulfilled'&&row.value?
    row.value.quotes:[])
  // Exact event-ID matches also supply ESPN observed quotes without updatedAt.
  // Their status is observed on ESPN, never acceptance at the bookmaker.
  for(const row of exactReports){
    if(row.status!=='fulfilled'||!row.value)continue
    espnReferenceOdds.push(...row.value.referenceOdds.map(q=>({
      ...q,sportKey:'soccer_espn_dynamic',
      source:'ESPN '+(q.endpointSource??'public')+' · referencia oficial observada',
      nonCotizable:true as const,
    })))
  }
  const rawExactReferences=exactReports.reduce((total,row)=>
    total+(row.status==='fulfilled'?row.value?.referenceCount??0:0),0)
  const rawExactCount=specific.length
  if(exactTargets.length){
    fallbackSources.push({ provider:'ESPN Site/Core',
      status:rawExactCount?'observed':'empty',count:rawExactCount,
      detail:'Consulta por ID real de ' + String(exactTargets.length) +
        ' partidos, incluyendo el siguiente día UTC; '+
        String(rawExactCount) + ' moneylines observadas y ' + String(rawExactReferences) +
        ' referencias sin nombre de casa o con inconsistencias; ESPN no exige updatedAt.',
    })
  }
  const espnQuoted=[...discovered,...specific]
  const matchesSelection=(event:(typeof research.events)[number],q:KeylessQuote):boolean=>{
    const kickoff=Date.parse(event.kickoff),quotedKickoff=Date.parse(q.time)
    return Number.isFinite(kickoff)&&Number.isFinite(quotedKickoff)&&kickoff>now&&
      Math.abs(kickoff-quotedKickoff)<=3_600_000&&
      sameTeam(q.home,event.home,event.sport)&&
      sameTeam(q.away,event.away,event.sport)&&
      (q.source?.startsWith('ESPN ')!==true||q.eventId===event.eventId)&&
      q.market===(event.sport==='soccer'?'1x2':'h2h')&&
      sameTeam(q.selection,event.pick==='home'?event.home:event.away,event.sport)&&
      Number.isFinite(q.price)&&q.price>1
  }
  // Only investigate optional bookmaker sources for an event ESPN did not quote.
  // The injectable provider is an explicit caller choice and takes precedence.
  const missingAfterEspn=research.events.filter(event=>
    !espnQuoted.some(q=>matchesSelection(event,q)))
  const optionalAllowed=env.PHOENIX_SPORTS_OPTIONAL_ODDS_FALLBACK!=='0'
  if(missingAfterEspn.length&&(optionalAllowed||quotesProvider)){
    const fallbackCategories=[...new Set(missingAfterEspn.map(e=>e.sport))]
    const attempts=await Promise.allSettled(fallbackCategories.map(async (category)=>{
      const route=routing[category]
      if(!route)return{ category,quotes:[] as KeylessQuote[] }
      const market=category==='soccer'&&marketPreference==='double_chance'?
        'double_chance':route.market
      const quotes=quotesProvider?
        await quotesProvider(route.sport,market,day,env,now):
        keylessEnabled(env)?await boundedPriced(
          keylessOdds(route.sport,market,day,env,now),6_000):[]
      return{ category,quotes }
    }))
    sources.push(...attempts)
    keyless.push(...attempts.flatMap(item=>item.status==='fulfilled'?
      item.value.quotes.map(q=>({ ...q,
        observedAt:q.observedAt??new Date(now).toISOString() })):[]))
  }
  const pricedBeforeOptional=[...espnQuoted,...keyless]
  const stillMissing=research.events.filter(event=>
    !pricedBeforeOptional.some(q=>matchesSelection(event,q)))
  const optionalConfigured=Boolean(env.THE_ODDS_API_KEY?.trim()||
    env.THEODDSAPI_API_KEY?.trim()||env.THERUNDOWN_API_KEY?.trim()||
    env.SPORTSGAMEODDS_API_KEY?.trim())
  const optionalReports=!quotesProvider&&optionalAllowed&&optionalConfigured?
    await Promise.allSettled([...new Map(stillMissing.map(e=>[e.league,e])).values()]
      .map(async (event)=>{
        const sportKey=ticketLeagueOddsKey(event)
        if(!sportKey)return[] as KeylessQuote[]
        const externalOnlyEnv={ ...env,PHOENIX_SPORTS_ESPN_DISABLED:'1',
          PHOENIX_SPORTS_KEYLESS_ODDS_ENABLED:'0' }
        const report=await boundedPriced(marketOddsDetailed(
          sportKey,'h2h',externalOnlyEnv,fetcher,now),7_000)
        fallbackSources.push(...report.sources)
        const candidates=report.quotes
        return candidates.flatMap((q)=>{
          const time=q.timeIso??''
          if(!Number.isFinite(Date.parse(time)))return[]
          if(event.sport==='soccer'&&!candidates.some(draw=>
            draw.eventId===q.eventId&&draw.bookmaker===q.bookmaker&&
            draw.market===q.market&&/^(?:draw|empate|tie)$/iu.test(draw.selection)))
            return[]
          return[{
            eventId:q.eventId,bookmaker:q.bookmaker,
            market:event.sport==='soccer'?'1x2':'h2h',
            selection:q.selection,point:q.point??null,price:q.price,
            home:q.home,away:q.away,time,updatedAt:q.updatedAt,
            observedAt:q.observedAt??new Date(now).toISOString(),
            source:q.source??'Proveedor alternativo',sportKey,
          }] satisfies KeylessQuote[]
        })
      })):[]
  const optionalQuotes=optionalReports.flatMap(item=>
    item.status==='fulfilled'?item.value:[])
  const all=[...pricedBeforeOptional,...optionalQuotes]
  const groups:KeylessQuote[][]=research.events.map((event)=>{
    const kickoff=Date.parse(event.kickoff)
    const doubleChance=event.sport==='soccer'&&marketPreference==='double_chance'
    const expectedMarket=doubleChance?'double_chance':event.sport==='soccer'?'1x2':'h2h'
    return all.filter((q)=>{
      const updated=Date.parse(q.updatedAt),quoteKickoff=Date.parse(q.time)
      const espnObserved=q.source?.startsWith('ESPN ')===true
      const observedAt=Date.parse(q.observedAt??'')
      const snapshotValid=Number.isFinite(observedAt)&&observedAt<=now&&
        now-observedAt<=15*60_000
      const quoteAge=now-updated
      const acceptableAge=snapshotValid||(!espnObserved&&
        Number.isFinite(updated)&&quoteAge>=0&&quoteAge<=3_600_000)
      return Number.isFinite(kickoff)&&Number.isFinite(quoteKickoff)
        &&(q.source?.startsWith('ESPN ')!==true||q.eventId===event.eventId)
        &&Math.abs(kickoff-quoteKickoff)<=3_600_000
        &&acceptableAge
        &&typeof q.bookmaker==='string'&&q.bookmaker.trim().length>0
        &&typeof q.eventId==='string'&&q.eventId.length>0
        &&Number.isFinite(q.price)&&q.price>1&&q.price<1000
        &&sameTeam(q.home,event.home,event.sport)
        &&sameTeam(q.away,event.away,event.sport)
        &&q.market===expectedMarket
        &&(doubleChance?q.selection===(event.pick==='home'?'1X':'X2'):
          sameTeam(q.selection,event.pick==='home'?event.home:event.away,event.sport))
    })
  })
  // Post-quote reassessment: the dossier runs before prices arrive. A matching
  // market observation closes ONLY its market step, not missing lineups or form.
  for(const [index,rows] of groups.entries()){
    const current=specialistChecks[index]
    if(!rows.length||!current?.checklist)continue
    const prior=current.checklist
    if(!prior.steps.some(step=>step.key==='market'))continue
    const quote=rows[0]
    if(!quote)continue
    const validSoccerDraw=research.events[index]?.sport==='soccer'&&
      quote.market==='1x2'&&quoteSideNoVig(quote,all,now)!==null
    const steps=prior.steps.map(step=>step.key==='market'?{
      ...step,state:'verified' as const,
      detail:'Precio publicado observado en '+quote.source+' · '+quote.bookmaker+
        ' · '+quote.market+' · '+quote.selection+' · ' + String(quote.price) +
        '. Evento, rivales, inicio y selección cotejados; confirmar aceptación en la casa.'+
        (validSoccerDraw?' Las tres caras del 1X2 existen; el paso estadístico de empate se evalúa por separado.':''),
    }:step)
    const criticalPending=steps.filter(step=>step.critical&&step.state!=='verified')
      .map(step=>step.title)
    const pendingSteps=current.pendingSteps.filter(step=>
      !step.startsWith('Pasos obligatorios sin cerrar ('))
    specialistChecks[index]={ ...current,checklist:{ ...prior,steps,
      verified:steps.filter(step=>step.state==='verified').length,
      partial:steps.filter(step=>step.state==='partial').length,
      missing:steps.filter(step=>step.state==='missing').length,
      criticalPending,complete:criticalPending.length===0 },
    pendingSteps:criticalPending.length?[
      ...pendingSteps,'Pasos obligatorios sin cerrar (' + String(criticalPending.length) +
        '): '+criticalPending.slice(0,3).join('; ')]:pendingSteps }
  }
  checklistComplete=specialistComplete&&specialistChecks.every(x=>x.checklist?.complete===true)
  const quotedLegs=groups.filter(g=>g.length>0).length
  // The first critic runs before quotation. Re-run it even when only 4/5
  // events have prices or no bookmaker is shared by all legs. Never expose
  // pre-quote "no price" findings as the final state after finding quotes.
  const postQuoteAudit=auditTicketDecisions(research.events.map((event,index)=>{
    const selected=groups[index]?.slice().sort((a,b)=>b.price-a.price)[0]
    return{
      eventId:event.eventId,sport:event.sport,
      selection:event.pick==='home'?event.home:event.away,
      quotedPrice:selected?.price??null,
      noVigShare:selected?quoteSideNoVig(selected,all,now):null,
      specialistStatus:specialistChecks[index]?.status??'unavailable',
      checklistComplete:specialistChecks[index]?.checklist?.complete===true,
      criticalPending:specialistChecks[index]?.checklist?.criticalPending??
        ['Expediente especializado no disponible'],
      modelStatus:modelAudit[index]?.status??'unavailable',
      pregameConcerns:modelReviewAt(index)?.criticalUnknowns??[],
      pregameReviewRequired:modelReviewAt(index)?.needsRecheck??false,
    }
  }),decisionPolicy)
  const conditionalLegs=postQuoteAudit.legs.filter(leg=>
    leg.verdict==='hold'||leg.verdict==='caution').length
  const attributed=(source:string)=>source.toLowerCase().includes('oddsharvester')?'OddsHarvester':
    source==='The Odds API'?'The Odds API v4':
      source==='TheOddsAPI'?'TheOddsAPI':
        source.toLowerCase().includes('espn')?'ESPN Site/Core':source
  const observed=new Map<string,number>(),matched=new Map<string,number>()
  for(const q of all)observed.set(attributed(q.source),(observed.get(attributed(q.source))??0)+1)
  for(const group of groups)for(const q of group)
    matched.set(attributed(q.source),(matched.get(attributed(q.source))??0)+1)
  const actualKeyless=sources.length>0&&keylessEnabled(env)&&!quotesProvider
  const keylessFailures=sources.filter(s=>s.status==='rejected').length
  const fallbackEligible=!quotesProvider&&fallbackSources.some(x=>
    x.provider!=='ESPN Site/Core'&&x.status!=='unconfigured')
  const fallbackFailures=fallbackSources.filter(x=>x.status==='error').length
  const sourceAudit:OddsAuditRow[]=initialSources.map((row)=>{
    const offers=observed.get(row.source)??0
    const evidence=matched.get(row.source)??0
    if(offers)return{ ...row,status:'observed',offers,
      note:'Se observaron ' + String(offers) + ' precios publicados; ' + String(evidence) +
        ' coinciden con selecciones investigadas (no son garantías).' }
    const providerAttempts=fallbackSources.filter(x=>x.provider===row.source&&
      x.status!=='unconfigured')
    if(providerAttempts.length&&row.source!=='OddsHarvester'){
      const failure=providerAttempts.find(x=>x.status==='error')
      const attempted=providerAttempts.some(x=>x.status==='empty'||x.status==='observed')
      return{ ...row,status:failure?'error':attempted?'empty':'not-configured',offers:0,
        note:failure?'Error de proveedor: '+failure.detail.slice(0,190):
          attempted?'Consultado, sin precio válido y coincidente.':
            row.note+' Liga no cubierta o clave ausente.' }
    }
    if(row.source==='OddsHarvester'&&actualKeyless)return{ ...row,
      status:keylessFailures?'error':'empty',offers:0,
      note:keylessFailures?'El scraper no pudo consultar los mercados; revisar CLI y acceso.':
        'Consulta realizada sin precios válidos disponibles.' }
    if(fallbackEligible&&row.source==='The Odds API v4'&&env.THE_ODDS_API_KEY?.trim())
      return{ ...row,status:fallbackFailures?'error':'empty',note:
        'Ruta de cuotas v4 seleccionada; no se obtuvo precio coincidente y reciente.' }
    if(fallbackEligible&&row.source==='TheOddsAPI'&&!env.THE_ODDS_API_KEY?.trim()
      &&env.THEODDSAPI_API_KEY?.trim())return{ ...row,
      status:fallbackFailures?'error':'empty',note:'Proveedor secundario sin precios válidos cotejables.' }
    if(fallbackEligible&&row.source==='ESPN Site/Core'&&!env.THE_ODDS_API_KEY?.trim()
      &&!env.THEODDSAPI_API_KEY?.trim()&&!keylessEnabled(env))return{ ...row,
      status:fallbackFailures?'error':'empty',note:'ESPN consultado para precios; ninguno verificable.' }
    return{ ...row,status:row.status==='attempted'?'not-applicable':row.status,
      note:row.note+' Sin cotizaciones confirmadas en este flujo.' }
  })
  const referenceRows=research.events.map((event,index)=>{
    const expected=event.pick==='home'?event.home:event.away
    const candidates=espnReferenceOdds.filter(q=>
      q.eventId===event.eventId&&
      sameTeam(q.home,event.home,event.sport)&&sameTeam(q.away,event.away,event.sport)&&
      sameTeam(q.selection,expected,event.sport)&&
      q.market==='h2h'&&q.nonCotizable&&
      Number.isFinite(Date.parse(q.timeIso??''))&&
      Math.abs(Date.parse(q.timeIso??'')-Date.parse(event.kickoff))<=3_600_000 &&
      q.bookmaker.length>0&&!q.bookmaker.startsWith('ESPN proveedor #'))
    return { index,quote:candidates[0]??null }
  }).filter(x=>x.quote!==null)
  const reportedReferences=referenceRows.length
  const referenceMap=new Map<number,NonNullable<(typeof referenceRows)[number]['quote']>>()
  for(const row of referenceRows)if(row.quote!==null)
    referenceMap.set(row.index,row.quote)
  const researchLegs=Array.isArray(researchCard.props.legs)?researchCard.props.legs:[]
  const referenceLegs=researchLegs.map((value,index)=>{
    const original=value&&typeof value==='object'&&!Array.isArray(value)
      ?value as Record<string,unknown>:{}
    const reference=referenceMap.get(index)
    if(!reference)return original
    const label='Cuota observada en ESPN '+reference.price.toFixed(2)+' ('+
      reference.bookmaker+', '+reference.reason+
      '); referencia excluida por identidad o datos inconsistentes, no por ausencia de updatedAt.'
    return { ...original,referenceOdds:{
      bookmaker:reference.bookmaker,price:reference.price,
      reason:reference.reason,source:reference.endpointSource,
      observedAt:new Date(now).toISOString(),origin:'ESPN Site/Core',
      providerUpdatedAt:Number.isFinite(Date.parse(reference.updatedAt))?
        reference.updatedAt:null,
      sourceVerified:true,bookmakerLiveVerified:false,
      nonCotizable:true },
    rationale:(String(original.rationale??'').slice(0,300)+' · '+label).slice(0,480) }
  })
  // Last, bounded public-web reconnaissance for legs still without a *current*
  // bookmaker quote. Unlike ESPN Core, an odds-comparator HTML price has no
  // independently verified bookmaker updatedAt or event identity. Expose it
  // as an attributed REFERENCE with its exact URL, never as a priced leg.
  const unresolved=research.events.flatMap((event,index)=>
    groups[index]?.length?[]:[{ event,index }]).slice(0,6)
  const siteResearch=quotedLegs===count||quotesProvider?[]:
    await Promise.allSettled(unresolved.map(async({ event,index })=>{
      // For unknown soccer league pages, use league-independent comparison
      // portals without turning any observed HTML into a dated sportsbook quote.
      const sportKey=ticketLeagueOddsKey(event,'worldwide')
      if(!sportKey)return null
      return{ index,report:await boundedPriced(researchPublicOddsWebsites({
        sportKey,date:day,home:event.home,away:event.away,
      },fetcher,now),6_000) }
    }))
  const websiteByIndex=new Map(siteResearch.flatMap(item=>
    item.status==='fulfilled'&&item.value?
      [[item.value.index,item.value.report] as const]:[]))
  const hintedLegs=referenceLegs.map((row,index)=>{
    const report=websiteByIndex.get(index)
    if(!report||!row||typeof row!=='object'||Array.isArray(row))return row
    const leg=row as Record<string,unknown>
    const observations=report.pages.map(page=>({
      provider:page.provider,url:page.url,status:page.status,
      pageObservedAt:page.pageObservedAt,
      quoteUpdatedAt:null,bookmakerVerified:false,
      referenceMoneylines:page.referenceMoneylines,
    }))
    const chosen=research.events[index]?.pick==='home'?
      research.events[index]?.home:research.events[index]?.away
    const visible=report.pages.flatMap(page=>page.referenceMoneylines)
      .find(ref=>normalize(ref.selection)===normalize(chosen??''))
    const reference=visible?'Moneyline visible de comparador ' + String(visible.american) +
      ' (decimal ' + String(visible.decimal) + '), SIN casa ni fecha de actualización, '+
      'NO cotizable. ':''
    // Show the result in the existing rationale field as well: older clients
    // may not render the new typed webOddsResearch array yet.
    return{ ...leg,webOddsResearch:observations,
      rationale:(reference+String(leg.rationale??'')).slice(0,480),
      oddsReferenceNote:'Investigadas ' + String(observations.length) +
        ' páginas públicas. Precios de comparador solo referenciales '+
        '(sin casa, actualización ni aceptación verificadas).' }
  })
  const webObserved=siteResearch.filter(x=>x.status==='fulfilled'&&
    x.value?.report.pages.some(p=>p.status==='observed-team-mentions')).length
  if(siteResearch.length)sourceAudit.push(audited('ESPN/CuotasAhora/Yahoo/Oddspedia/Oddschecker/ScoresAndOdds WEB',
    webObserved?'observed':'empty',0,
    'Se inspeccionaron ' + String(siteResearch.length) + ' partidos con ' + String(webObserved) +
    ' menciones próximas de equipos; las cifras HTML son referencia sin '+
    'bookmaker ni hora de actualización, NO cuotas elegibles.'))
  // Every price found belongs to a leg, even when no single bookmaker covers
  // the whole ticket. The existing original card kept all prices as pending.
  const quotedDisplayLegs=presentObservedTicketLegs(hintedLegs,groups)
  sourceAudit.push(audited('ESPN escrutinio de candidatos',
    quoteSearch.exactAttempted?'attempted':'empty',0,
    'Con historial ' + String(quoteSearch.candidates) +
    ', cotizados en calendario ' + String(quoteSearch.alreadyQuoted) +
    ', consultas exactas ' + String(quoteSearch.exactAttempted) + '/' + String(quoteSearch.exactTotal) +
    ', pendientes no consultados ' + String(quoteSearch.unattempted) +
    (quoteSearch.stoppedForBudget?'; límite de proveedor alcanzado':'')+
    '. Los pendientes no implican mercados cerrados.'))
  const auditSummary=' Cartelera completa: ' + String(research.discoveryAudit.discoveredEvents) +
    ' partidos; ' + String(research.quoteScreenedCandidates) + ' candidatos con historial; '+
    String(research.quoteObservedCandidates) + ' con cuota ESPN preseleccionada. '+
    'Cuotas cotejadas: ' + String(quotedLegs) + '/' + String(count) +
    ' selecciones; proveedores: '+sourceAudit.map(x=>x.source+' '+x.status+
    ' ('+x.offers+' observaciones)').join('; ')+'.'
  const auditCard:ChatBlock={ ...researchCard,props:{ ...researchCard.props,
    legs:quotedDisplayLegs,
    // Unlike a proposed parlay, each row below is independently observed.
    // Kira/UI must show its source and house even when only 1/5 match.
    individualQuotes:quotedDisplayLegs.map((leg,index)=>({
      eventId:research.events[index]?.eventId??null,
      selection:research.events[index]?.pick==='home'?
        research.events[index]?.home:research.events[index]?.away,
      price:leg.quoteStatus==='unpriced'?null:leg.price,
      bookmaker:leg.quoteStatus==='unpriced'?null:leg.bookmaker,
      source:leg.quoteSource??null,observedAt:leg.quoteObservedAt??null,
      status:leg.quoteStatus,
    })),
    decisionAudit:postQuoteAudit,
    dataCounts:{ eventsFound:research.verifiedEvents,quotedLegs,
      researchedLegs,candidateLegs:quotedLegs,conditionalLegs,approvedForBetting:0 },
    subtitle:quotedLegs!==count?'TICKET DE INVESTIGACIÓN · ' + String(quotedLegs) + '/' + String(count) +
      ' cuotas verificadas · ' + String(reportedReferences) + ' precios ESPN de referencia':
      researchCard.props.subtitle,
    note:(auditSummary+' ESPN aportó ' + String(reportedReferences) +
      ' referencias adicionales no incorporadas por identidad o consistencia; falta de updatedAt no bloquea cuotas válidas. '+
      String(researchCard.props.note??'')).slice(0,1000),
  } }
  onProgress?.({ stage:'quoted',card:auditCard,
    verifiedEvents:research.verifiedEvents,quotedLegs,researchFixtures,
    checkedAt:new Date(now).toISOString() })
  const checked={ ...base,card:auditCard,sourceAudit,quotedLegs,
    decisionAudit:postQuoteAudit,conditionalLegs,
    specialistChecks,conditional:!checklistComplete,dossierComplete:checklistComplete,
    missingQuotes:count-quotedLegs,candidateLegs:quotedLegs }
  if(identityConflict)return{ ...checked,complete:false,
    explanation:'Borrador CONFLICTIVO: los equipos o la localía no coinciden con el '+
      'partido verificado. No se adjudican cuotas a encuentros ambiguos.' }
  if(!research.complete)return{ ...checked,
    explanation:(removedConflicts>0?
      'Borrador CONFLICTIVO: ' + String(removedConflicts) +
      ' identidades contradictorias excluidas antes de elegir. ':'')+
      'Borrador INCOMPLETO: ' + String(research.verifiedEvents) + '/' + String(count) +
      ' partidos con tendencia histórica documentada, '+
      String(quotedLegs) + ' con precio cotejado. '+
      (research.multisportSatisfied?'':'No cumple diversidad de deportes. ')+
      'No se cotiza una combinada incompleta.' }
  if(quotedLegs!==count)return{ ...checked,
    explanation:'Fuentes auditadas: ' + String(quotedLegs) + '/' + String(count) +
      ' selecciones tienen precios verificables; ' + String(reportedReferences) +
      ' referencias ESPN no se incorporaron por identidad o consistencia, no por falta de updatedAt. '+
      'Se muestra la preselección investigada, NO una combinada cotizada ni apostada.' }
  // A realistic combined price requires the SAME bookmaker to offer all legs.
  const common=groups.reduce<Set<string>>((set,rows,index)=>{
    const names=new Set(rows.map(q=>q.bookmaker))
    return index===0?names:new Set([...set].filter(book=>names.has(book)))
  },new Set())
  if(!common.size)return{ ...checked,quotedLegs,missingQuotes:0,
    explanation:'Los precios corresponden a distintas casas sin un operador común; no se multiplican como si existiera una combinada disponible.' }
  const best=[...common].map((book)=>{
    const choices=groups.map(rows=>rows.filter(q=>q.bookmaker===book)
      .sort((a,b)=>b.price-a.price)[0]).filter((q):q is KeylessQuote=>q!==undefined)
    return{ book,choices,combined:choices.reduce((acc,q)=>acc*q.price,1) }
  }).filter(x=>x.choices.length===count).sort((a,b)=>b.combined-a.combined)[0]
  if(!best)return checked
  // Compare the winning-side price ONLY against the complete, matching
  // opposite-side bookmaker prices. Single-sided quotes yield null.
  const marketRisk=auditTicketMarketRisk(best.choices.map((q,index)=>({
    eventId:research.events[index]?.eventId??q.eventId,selection:q.selection,
    market:q.market,noVigShare:quoteSideNoVig(q,all,now),
  })))
  // Second-pass critic: a fragile market favorite is not a justified leg.
  // A non-vig market share cannot be substituted for a calibrated model.
  const exploratoryForIndex=(index:number):number|null=>{
    const previous=preliminaryLegs[index]
    if(!previous||typeof previous!=='object'||Array.isArray(previous))return null
    const leg=previous as Record<string,unknown>
    const value=leg.legWinProbabilityPercent
    return leg.legProbabilitySource==='exploratory-recent-form'&&
      typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=100?
      value:null
  }
  const decisionAudit=auditTicketDecisions(best.choices.map((quote,index)=>({
    eventId:research.events[index]?.eventId??quote.eventId,
    sport:research.events[index]?.sport??'unknown',
    selection:quote.selection,quotedPrice:quote.price,
    noVigShare:marketRisk.legs[index]?.noVigPercent===null||
      marketRisk.legs[index]?.noVigPercent===undefined?null:
      (marketRisk.legs[index]?.noVigPercent??0)/100,
    specialistStatus:specialistChecks[index]?.status??'unavailable',
    checklistComplete:specialistChecks[index]?.checklist?.complete===true,
    criticalPending:specialistChecks[index]?.checklist?.criticalPending??
      ['Expediente especializado no disponible'],
    modelStatus:modelAudit[index]?.status??'unavailable',
    pregameConcerns:modelReviewAt(index)?.criticalUnknowns??[],
    pregameReviewRequired:modelReviewAt(index)?.needsRecheck??false,
    exploratoryProbabilityPercent:exploratoryForIndex(index),
  })),decisionPolicy)
  const elevatedMarketRisk=marketRisk.missingQuotes>0||
    marketRisk.legs.some(x=>x.relativeRisk==='elevated')||
    decisionAudit.legs.some(x=>x.verdict==='hold'||x.verdict==='exclude')
  const marketQuotes:MarketOutcome[]=best.choices.map((q,index)=>({
    eventId:q.eventId,bookmaker:q.bookmaker,market:q.market,selection:q.selection,point:q.point,
    price:q.price,home:q.home,away:q.away,time:q.time,updatedAt:q.updatedAt,
    ...(q.observedAt?{ observedAt:q.observedAt }:{}),source:q.source,sportKey:leagueSportKey[research.events[index]?.league??'']??routing[research.events[index]?.sport??'']?.oddsSportKey??'sports_keyless',
  }))
  const selections:MarketSelection[]=marketQuotes.map(q=>({
    eventId:q.eventId,bookmaker:q.bookmaker,market:q.market,selection:q.selection,point:q.point??null,
  }))
  const priced=pricedTicket(selections,marketQuotes,stake)
  // Do not discard verified fixture branding, league, or the reasoning in the
  // unpriced evidence ticket when attaching bookmaker prices.
  const original=Array.isArray(research.card.props.legs)?research.card.props.legs:[]
  const pricedRows=Array.isArray(priced.card.props.legs)?priced.card.props.legs:[]
  const legs=pricedRows.map((row,index)=>{
    const estimate=original[index],quote=best.choices[index]
    const fixture=researchFixtures[index]
    const noVigPercent=marketRisk.legs[index]?.noVigPercent
    const prior=estimate&&typeof estimate==='object'&&!Array.isArray(estimate)
      ?estimate as Record<string,unknown>:{}
    const rationale=String(prior.rationale??'')
      .replace(/^Probabilidad individual exploratoria \d+(?:[.,]\d+)?% \(NO calibrada; no garantiza acierto\)\.\s*/u,'')
      .replace(/^Probabilidad de esta pata: no estimable con los datos disponibles\.\s*/u,'')
    const pricedRow=row&&typeof row==='object'&&!Array.isArray(row)
      ?row as Record<string,unknown>:{}
    const [observedRow]=presentObservedTicketLegs([pricedRow],[quote?[quote]:[]])
    return { ...observedRow,
      ...(fixture?{
        eventId:fixture.eventId,eventDate:fixture.date,providerLeague:fixture.league,
      }:{}),
      narrative:enrichSpecialistNarrative(
        prior.narrative as TicketNarrative|null|undefined,specialistChecks[index],
        marketRisk.legs[index]?.noVigPercent,modelAudit[index]),
      marketNoVigPercent:marketRisk.legs[index]?.noVigPercent??null,
      exploratoryPriceGapPct:decisionAudit.legs[index]?.exploratoryVsBreakEvenGapPct??null,
      alternativeReviewRequired:decisionAudit.legs[index]?.alternativeReviewRequired??false,
      alternativeReviewReasons:decisionAudit.legs[index]?.reasons.filter(x=>
        /ALERTA DE PRECIO|FAVORITO DE CUOTA EXIGENTE|porteros titulares/iu.test(x))??[],
      // One chance per leg. Prefer a two-sided, same-bookmaker no-vig
      // estimate; otherwise preserve the disclosed exploratory forecast.
      legWinProbabilityPercent:marketRisk.legs[index]?.noVigPercent??
        (quote?.market==='double_chance'?null:
          typeof prior.legWinProbabilityPercent==='number'?
            prior.legWinProbabilityPercent:null),
      legProbabilitySource:marketRisk.legs[index]?.noVigPercent!==null&&
        marketRisk.legs[index]?.noVigPercent!==undefined?
        'bookmaker-market-no-vig':quote?.market==='double_chance'?
          'unavailable':typeof prior.legWinProbabilityPercent==='number'?
            'exploratory-recent-form':'unavailable',
      marketRiskTier:marketRisk.legs[index]?.relativeRisk??'unknown',
      decisionReview:decisionAudit.legs[index]??null,
      specialistResearch:specialistChecks[index]??null,
      researchEvidenceState:summarizeTicketSpecialist(
        specialistChecks[index],research.events[index]?.sport??'').state,
      researchDetail:summarizeTicketSpecialist(
        specialistChecks[index],research.events[index]?.sport??'').detail,
      researchStatus:specialistChecks[index]?.status==='researched'
        &&specialistChecks[index]?.checklist?.complete===true?'documented':'conditional',
      displayStatus:'research-selection',
      riskNotes:specialistChecks[index]?.checklist?.criticalPending.slice(0,5)??[],
      pendingEvidence:[...new Set([
        ...summarizeTicketSpecialist(specialistChecks[index],
          research.events[index]?.sport??'').pendingEvidence,
        ...(specialistChecks[index]?.pendingSteps??[]),
      ])].slice(0,8),
      ...Object.fromEntries(['homeTeam','awayTeam','homeLogo','awayLogo','sport',
        'league','country','rationale','when'].filter(k=>typeof prior[k]==='string')
        .map(k=>[k,prior[k]])),
      rationale:marketRisk.legs[index]?.noVigPercent!==null&&
        marketRisk.legs[index]?.noVigPercent!==undefined?
        ('Probabilidad individual implícita del mercado sin margen: '+
          String(noVigPercent) + '% (NO pronóstico calibrado). '+
          rationale).slice(0,480):
        String(prior.rationale??'').slice(0,480),
      ...(quote?{ price:String(quote.price),bookmaker:quote.bookmaker,
        ...(quote.market==='double_chance'?{ selection:quote.selection==='1X'
          ?'1X · Local o empate':'X2 · Visita o empate',
        market:'Doble oportunidad (1X/X2)',
        rationale:((marketRisk.legs[index]?.noVigPercent!==null&&
            marketRisk.legs[index]?.noVigPercent!==undefined?
          'Probabilidad implícita específica del mercado 1X/X2: '+
              String(noVigPercent) + '% (NO calibrada). ':
          'Probabilidad específica de doble oportunidad: no estimable. ')+
            rationale.slice(0,340)+
            ' · Cubre empate; verificar precio, riesgo vigente.').slice(0,480) }:{}) }:{}) }
  })
  const espnOnlyObserved=best.choices.some(q=>q.source?.startsWith('ESPN Site/Core'))
  const observationDisclaimer=espnOnlyObserved?
    ' ESPN: cuotas comerciales consultadas y utilizables en el ticket sin exigir updatedAt. '+
    'El precio definitivo se comprueba al presentar la apuesta en la casa. ':''
  const card:ChatBlock={ ...priced.card,props:{
    ...priced.card.props,legs,requestedLegs:count,modelAudit,marketRisk,decisionAudit,
    modelComparisonBriefs,modelSelectionRequired:true,
    selectedBilateralDossiers:research.events.map((event,index)=>({
      eventId:event.eventId,sport:event.sport,league:event.league,
      selectedSide:event.pick,home:event.home,away:event.away,
      teamComparison:specialistChecks[index]?.teamComparison??null,
      newsFindings:specialistChecks[index]?.newsFindings??[],
      qualitativeAvailability:modelReviewAt(index),
      verifiedFacts:specialistChecks[index]?.verifiedSteps??[],
      unresolvedFacts:specialistChecks[index]?.pendingSteps??[],
    })),
    // Retain the five/six verified research fixtures when a quoted ticket
    // replaces the preliminary card; unpriced alternatives are NOT bets.
    dailyResearchBoard:research.card.props.dailyResearchBoard,
    dataCounts:{ eventsFound:research.verifiedEvents,quotedLegs:count,
      researchedLegs,candidateLegs:count,
      conditionalLegs:decisionAudit.legs.filter(x=>
        x.verdict==='hold'||x.verdict==='caution').length,approvedForBetting:0 },
    chatNarrative:legs.map(x=>x.narrative).filter(Boolean),
    narrativeInstruction:'Kira debe explicar cada selección DEBAJO del ticket con datos favorables, datos contrarios, fecha y enlaces de noticias, sede, clima, árbitro verificado o no y porcentaje con origen; jamás resumir cinco patas en una sola frase.',
    // The research ticket is displayable even with genuine warnings. Its
    // visible title must not imply bookmaker acceptance or betting approval.
    presentationStatus:'research-selection',
    subtitle:'BORRADOR COTIZADO · REQUIERE ELECCIÓN RAZONADA DE KIRA · '+
      String(count) + '/' + String(count) + ' selecciones · '+
      (espnOnlyObserved?'precios observados en ESPN':'cuotas cotejadas')+
      ' · '+best.book+' · '+(checklistComplete&&!elevatedMarketRisk?
      'expediente documentado':'advertencias pendientes'),
    note:'BOLETO DE ESTUDIO CON PRECIOS PUBLICADOS. '+
      (checklistComplete&&!elevatedMarketRisk?'Investigación especializada documentada. ':
        'ADVERTENCIAS: hay datos especializados o riesgos de mercado pendientes. ')+
      'NO ES APUESTA APROBADA NI GANADORA. '+observationDisclaimer+
      (marketPreference==='double_chance'
        ?'Fútbol: la doble oportunidad cubre empate (1X/X2), NO asegura ganar. ':'')+
      'Las cuotas consultadas pueden cambiar antes de que la casa acepte la apuesta. '+
      'Riesgos y datos no confirmados detallados individualmente en cada pata. '+
      'Revisión por cuota frente a la estimación: '+
      decisionAudit.alternativesToReview+' pata(s). '+
      'Contradicciones de Bet Better: '+modelDisagreements+
      ' (predicción independiente, no cuota). '+
      (marketRisk.weakest?'Pata mas ajustada: '+marketRisk.weakest.selection+
        ' (' + String(marketRisk.weakest.noVigPercent) + '% sin margen). ':'')+
      'Cada porcentaje pertenece únicamente a su pata y su mercado; '+
      'no presentar una probabilidad conjunta del boleto. '+
      'Formas y descanso históricos NO son probabilidades calibradas. El expediente deportivo puede señalar titulares, bajas y estadísticas PENDIENTES; confirmar la casa antes de apostar. '+priced.warning,
    askPrompt:'Kira, NO aceptes automáticamente estas patas. Compara por ti misma el roster, roles, minutos, lesiones, métricas de ambos equipos, descanso y rivales de modelComparisonBriefs. Busca noticias y estadísticas verificables adicionales, razona contradicciones, sustituye favoritos débiles y explica el dictamen. Ningún factor recibe puntos o pesos numéricos arbitrarios; las cuotas son precios, no tu conclusión. Después del análisis debes construir TU ticket mediante sports_chat_ticket_research utilizando IDs verificados, incluso cuando coincidas con las patas provisionales.',
  } }
  return{ card,priced:true,placed:false,complete:true,
    discoveredEvents:research.discoveryAudit.discoveredEvents,
    discoveryAudit:research.discoveryAudit,
    conditional:!checklistComplete||elevatedMarketRisk,dossierComplete:checklistComplete,
    marketRisk,decisionAudit,reviewedBeforeSelection,removedConflicts,
    verifiedEvents:research.verifiedEvents,eventsFound:research.verifiedEvents,
    quotedLegs:count,missingQuotes:0,sourceAudit,approvedLegs:0,
    // Candidate = priced review opportunity; approvedLegs remains 0 because
    // this is not a calibrated betting recommendation or actual placement.
    candidateLegs:count,ticketReadyForReview:ticketIsReadyForReview(decisionAudit),
    conditionalLegs:decisionAudit.legs.filter(x=>
      x.verdict==='hold'||x.verdict==='caution').length,
    approvedForBetting:false,
    specialistChecks,researchedLegs,modelAudit,trackingEvents,researchFixtures,
    multisportSatisfied:research.multisportSatisfied,
    explanation:'Las ' + String(count) + ' selecciones tienen '+
      (espnOnlyObserved?'precio observado en ESPN, pendiente de confirmación en la casa':
        'cuota cotejada')+' y la misma casa '+best.book+
      '. Evaluación de riesgos individual disponible en decisionAudit. '+
      (elevatedMarketRisk?'. AVISO: pata con participacion de mercado inferior a 60%; considerar reducir el boleto.':'')+
      (checklistComplete?'. Todos los pasos especializados verificados.':
        '. ADVERTENCIA DE INVESTIGACIÓN: ' + String(count-researchedLegs) + ' expedientes parciales o no disponibles; verificar datos pendientes.')+
      ' Es un ticket de investigación cotizado, NO apuesta aprobada ni predicción calibrada.' }
}
