/** Evidence-bound, per-leg explanation for Kira and the native ticket UI.
 * Pure mapping: never fetches, invents a referee edge, copies a tipster pick,
 * or promotes an exploratory/model-free percentage into betting confidence.
 */
import type { DeepSportsContext } from './sports-deep-context.ts'
import type { SpecialistGate } from './ticket-specialist-gate.ts'

export type TicketNarrativeEvent={
  eventId:string;sport:string;league:string;home:string;away:string
  kickoff:string;pick:'home'|'away'|'draw'
}
export type TicketEvidenceState='verified'|'partial'|'missing'
export type TicketNewsItem={
  headline:string;publishedAt:string|null;publisher:string
  articleUrl:string|null;imageUrl:string|null
}
export type TicketNarrative={
  eventId:string;selected:string;title:string;status:'documented'|'conditional'
  selectionWhy:string;favorable:string[];contradictions:string[]
  specialistEvidence:string[];criticalPending:string[]
  /** Verifiable per-sport steps for the user-facing research checklist. */
  researchSteps?:Array<{ key:string;title:string;critical:boolean
    state:'verified'|'partial'|'missing'|'conflict'|'stale';detail:string;sources?:string[]
    group?:'universal'|'specialist' }>
  news:TicketNewsItem[]
  externalOpinions:Array<{ publisher:string;headline:string;publishedAt:string|null
    discoveryUrl:string;status:'indexed-headline-only' }>
  globalNews:Array<{ publisher:string;headline:string;indexedAt:string|null
    articleUrl:string;status:'indexed-only' }>
  externalModel:{ provider:string;status:'support'|'contradiction'|'unavailable'
    selection:string|null;modelProbabilityPercent:number|null;updatedAt:string|null
    sourceUrl:string|null }
  venue:{ name:string|null;city:string|null;venueSplit:'verified'|'not-verified'
    games:number;wins:number;losses:number }
  directOpponentHistory:{ status:'verified'|'not-verified';note:string
    games:number;wins:number;losses:number }
  referee:{ names:string[];bias:'not-assessed';note:string }
  weather:{ status:'verified'|'unavailable'|'not-applicable';description:string;source:string|null }
  imagery:{ imageUrl:string|null;attribution:string|null;articleUrl:string|null }
  percentage:{ value:number|null;kind:'exploratory-recent-form'|'market-no-vig'|'unavailable';warning:string }
  sources:Array<{ name:string;status:TicketEvidenceState;url:string|null }>
  explanationForChat:string
}
const clean=(x:unknown,max=300):string=>typeof x==='string'
  ?x.replace(/[\u0000-\u001f]/gu,' ').trim().slice(0,max):''
const https=(x:unknown,hosts:readonly string[]):string|null=>{
  if(typeof x!=='string')return null
  try{
    const u=new URL(x)
    if(u.protocol!=='https:'||u.username||u.password)return null
    const host=u.hostname.toLowerCase()
    if(!hosts.some(h=>host===h||host.endsWith('.'+h)))return null
    return u.toString()
  }catch{return null}
}
const articleHosts=['espn.com','espn.com.do']
const imageHosts=['espncdn.com','espn.com','espn.com.do']
const uniq=(items:string[],max=8)=>[...new Set(items.filter(Boolean))].slice(0,max)
export function composeTicketLegNarrative(
  event:TicketNarrativeEvent,
  leg:Readonly<Record<string,unknown>>,
  context?:DeepSportsContext,
  specialist?:SpecialistGate,
):TicketNarrative{
  const deep=context?.eventId===event.eventId&&context.sport===event.sport&&
    context.league===event.league?context:undefined
  const audit=specialist?.eventId===event.eventId&&specialist.sport===event.sport&&
    specialist.league===event.league?specialist:undefined
  const selected=event.pick==='home'?event.home:event.pick==='away'?event.away:'Empate'
  const title=event.away+' vs '+event.home
  const selectionWhy=clean(leg.rationale,650)||
    'Selección provisional: todavía no se verificó un argumento deportivo individual.'
  const criticalPending=uniq((audit?.checklist?.criticalPending??[])
    .map(x=>clean(x,180)),12)
  const specialistEvidence=uniq((audit?.verifiedSteps??[])
    .map(x=>clean(x,180)),12)
  const contradictions=uniq([
    ...criticalPending,
    ...(audit?.sourceChecks??[]).filter(x=>x.status==='conflict')
      .map(x=>'Conflicto entre proveedores: '+clean(x.detail,120)),
    ...(audit?.pendingSteps??[]).slice(0,5).map(x=>clean(x,180)),
  ],12)
  const news=(deep?.headlines??[]).slice(0,5).map(x=>({
    headline:clean(x.headline,180),
    publishedAt:Number.isFinite(Date.parse(x.published))?new Date(x.published).toISOString():null,
    publisher:x.source,
    articleUrl:https(x.articleUrl,articleHosts),
    imageUrl:https(x.imageUrl,imageHosts),
  })).filter(x=>x.headline)
  const storyWithImage=news.find(n=>n.imageUrl&&n.articleUrl)
  const image=storyWithImage?.imageUrl??null
  const historical=leg.historicalContext&&typeof leg.historicalContext==='object'&&
    !Array.isArray(leg.historicalContext)?leg.historicalContext as Record<string,unknown>:{}
  const size=(key:string)=>typeof historical[key]==='number'&&
    Number.isInteger(historical[key])&&Number(historical[key])>=0&&
    Number(historical[key])<=10?Number(historical[key]):0
  const opponentGames=size('opponentGames'),opponentWins=size('opponentWins'),
    opponentLosses=size('opponentLosses')
  const venueGames=size('venueGames'),venueWins=size('venueWins'),
    venueLosses=size('venueLosses')
  const venueName=clean(deep?.venue?.name,120)||clean(historical.venueName,120)||null
  const venueCity=clean(deep?.venue?.city,110)||null
  const officials=(deep?.officials??[]).map(x=>clean(x.name,100))
  const climate=deep?.weather
  const weatherStatus=climate?.status==='verified'?'verified' as const:
    climate?.status==='not-applicable'?'not-applicable' as const:'unavailable' as const
  const weatherDescription=weatherStatus==='verified'?
    clean(climate?.description,230):
    weatherStatus==='not-applicable'?'Partido bajo techo o meteorología sin efecto directo verificado.':
      'Sin pronóstico meteorológico vinculado a coordenadas comprobadas del recinto.'
  const rawPercent=leg.legWinProbabilityPercent
  const percent=typeof rawPercent==='number'&&Number.isFinite(rawPercent)&&
    rawPercent>=0&&rawPercent<=100?rawPercent:null
  const stated=leg.legProbabilitySource
  const kind=percent!==null&&stated==='bookmaker-market-no-vig'?'market-no-vig':
    percent!==null&&stated==='exploratory-recent-form'?'exploratory-recent-form':'unavailable'
  const percentage: TicketNarrative['percentage'] = {
    value:kind==='unavailable'?null:percent,
    kind,
    warning:kind==='market-no-vig'?'Probabilidad implícita sin margen de la casa; no es pronóstico calibrado.':
      kind==='exploratory-recent-form'?'Estimación exploratoria basada en resultados previos; no calibrada ni validada contra mercado.':
        'Sin porcentaje individual verificable; no inferirlo de la cuota o de un consenso.',
  }
  const favorable=uniq([
    ...(clean(leg.rationale,650)?['Hipótesis deportiva: '+clean(leg.rationale,320)]:[]),
    ...specialistEvidence.slice(0,3).map(x=>'Dato investigado: '+x),
  ],5)
  const sources:TicketNarrative['sources']=[
    { name:'ESPN Site/Core: resumen de evento',
      status:deep?.sources.some(x=>x.name==='ESPN match summary'&&x.status==='verified')
        ?'verified':'missing',
      url:'https://site.api.espn.com/apis/site/v2/sports/'+event.sport+'/'+event.league+
        '/summary?event='+encodeURIComponent(event.eventId) },
    ...news.filter(x=>x.articleUrl).slice(0,3).map(x=>({
      name:clean(x.publisher,60)+': '+x.headline.slice(0,65),
      status:'partial' as const,url:x.articleUrl,
    })),
    ...((audit?.sourceChecks??[]).slice(0,5).map(x=>({
      name:clean(x.provider,60),
      status:x.status==='verified'?'verified' as const:
        x.status==='partial'?'partial' as const:'missing' as const,
      url:https(x.url,[ 'espn.com','nhl.com','mlb.com','thesportsdb.com',
        'openligadb.de','football-data.org','api-sports.io','github.com',
        'statsapi.mlb.com','nhle.com'])??null,
    }))),
  ]
  const documented=audit?.checklist?.complete===true&&audit.status==='researched'&&
    contradictions.length===0
  const chat=[
    'Pata '+title+': '+selected+'.',
    'Por qué se eligió: '+selectionWhy,
    favorable.length?'Evidencia favorable: '+favorable.slice(1).join('; ')+'.':'',
    news.length?'Noticias relacionadas: '+news.slice(0,3).map(x=>
      x.headline+(x.publishedAt?' · '+x.publishedAt.slice(0,16)+' UTC':' · sin fecha comprobable')+
      (x.articleUrl?' · '+x.articleUrl:' · enlace no verificable')).join('; ')+
      '. Estos titulares NO confirman lesiones ni picks.':'Noticias relevantes: sin artículos individualizados comprobados.',
    venueName?'Sede identificada: '+venueName+(venueCity?' ('+venueCity+')':'')+'.':
      'Sede sin nombre comprobado.',
    venueGames>0?'En ese estadio, '+venueGames+' partido(s) previos observados en la muestra: '+
      venueWins+' victorias y '+venueLosses+' derrotas; historial parcial, no ventaja calculada.':
      'Rendimiento en estadio exacto: no verificado.',
    'Árbitro: '+(officials.length?officials.join(', '):'asignación sin verificar')+
      '. Ningún sesgo hacia un equipo queda demostrado por el nombre del oficial.',
    'Clima: '+weatherDescription,
    opponentGames>0?'Historial ante este oponente en la muestra reciente: '+
      opponentGames+' enfrentamiento(s), '+opponentWins+' victoria(s), '+
      opponentLosses+' derrota(s); muestra pequeña, no predicción.':
      'H2H reciente contra el oponente: sin enfrentamientos verificables en la muestra disponible.',
    'Cruce individual jugador/portero/pitcher: pendiente de evidencia identificada por nombre e ID.',
    'Porcentaje: '+(percentage.value===null?'no disponible':percentage.value.toFixed(1)+'%')+
      '. '+percentage.warning,
    contradictions.length?'Advertencias: '+contradictions.slice(0,4).join('; ')+'.':
      'No se detectaron conflictos en el expediente consultado; no equivale a una apuesta segura.',
    'Estado: '+(documented?'expediente especializado documentado.':
      'condicional; confirmar indicadores pendientes.'),
  ].filter(Boolean).join('\n')
  return{
    eventId:event.eventId,selected,title,status:documented?'documented':'conditional',
    selectionWhy,favorable,contradictions,specialistEvidence,criticalPending,
    researchSteps:audit?.checklist?.fullSteps??audit?.checklist?.steps??[],news,
    externalOpinions:[],globalNews:[],externalModel:{ provider:'Bet Better',status:'unavailable',
      selection:null,modelProbabilityPercent:null,updatedAt:null,sourceUrl:null },
    venue:{ name:venueName,city:venueCity,venueSplit:venueGames>0?'verified':'not-verified',
      games:venueGames,wins:venueWins,losses:venueLosses },
    directOpponentHistory:{ status:opponentGames>0?'verified':'not-verified',
      games:opponentGames,wins:opponentWins,losses:opponentLosses,
      note:opponentGames>0?'Registros ESPN observados entre los últimos encuentros; no extrapolar al duelo individual.':
        'No se debe extrapolar el H2H histórico a jugadores o porteros actuales sin IDs, fecha y muestra.' },
    referee:{ names:uniq(officials,6),bias:'not-assessed',
      note:'Penalizaciones, tarjetas y faltas requieren tasas ajustadas y datos anteriores al encuentro; jamás inferir favoritismo de un registro bruto.' },
    weather:{ status:weatherStatus,description:weatherDescription,
      source:weatherStatus==='verified'?'Open-Meteo Forecast API':null },
    imagery:{ imageUrl:image,attribution:image?'ESPN News':null,
      articleUrl:storyWithImage?.articleUrl??null },
    percentage,sources,explanationForChat:chat,
  }
}

// A prior narrative can come from an older persisted card.
type PriorTicketNarrative = Omit<TicketNarrative, 'specialistEvidence'> &
  Partial<Pick<TicketNarrative, 'specialistEvidence'>>

/** Promote only verified specialist findings; a quote never repairs missing data. */
export function enrichSpecialistNarrative(
  prior:PriorTicketNarrative|null|undefined,
  specialist?:SpecialistGate,
  marketNoVigPercent?:number|null,
  externalOpinion?:{ status:'support'|'contradiction'|'unavailable';prediction?:{
    selection:string;modelProbabilityPct:number;updatedAt:string;provider:string
  }|null },
):TicketNarrative|null{
  if(!prior)return null
  const check=specialist?.eventId===prior.eventId?specialist:undefined
  const evidence=uniq([...(prior.specialistEvidence??[]),
    ...(check?.verifiedSteps??[]).map(x=>clean(x,180))],12)
  const pending=uniq([...(check?.checklist?.criticalPending??[]),
    ...(check?.pendingSteps??[])].map(x=>clean(x,180)),12)
  const conflicts=(check?.sourceChecks??[]).filter(x=>x.status==='conflict')
    .map(x=>'Conflicto de fuente: '+clean(x.detail,140))
  // A market favorite can have injured starters. Show each team's reported
  // availability explicitly; never relabel an ESPN feed as a final NBA report.
  const injuries=check?.injuryAudit
  const identity=(name:string)=>name.normalize('NFD').replace(/[\u0300-\u036f]/gu,'')
    .toLowerCase().replace(/[^a-z0-9]/gu,'')
  const selectedSide=injuries&&identity(prior.selected)===identity(injuries.home.name)?
    injuries.home:injuries&&identity(prior.selected)===identity(injuries.away.name)?
      injuries.away:null
  const opponentSide=injuries&&selectedSide===injuries.home?injuries.away:
    injuries&&selectedSide===injuries.away?injuries.home:null
  const availability=(side:typeof selectedSide)=>side?.injuries
    .filter(x=>!/^(?:available|active|healthy)$/iu.test(x.status))
    .slice(0,6).map(x=>clean(x.athlete,90)+' ('+clean(x.status,60)+
      (x.reportedAt?', '+clean(x.reportedAt,40):', fecha no confirmada')+')')??[]
  const ownInjuries=availability(selectedSide),opponentInjuries=availability(opponentSide)
  const availabilityUnknown=!injuries||!selectedSide||!opponentSide||
    injuries.status==='stale'||injuries.status==='unavailable'||
    injuries.status==='unsupported'||!injuries.home.matched||!injuries.away.matched
  const injuryWarnings=ownInjuries.length?[
    'Bajas o dudas del elegido ('+prior.selected+'): '+ownInjuries.slice(0,3).join('; '),
  ]:[]
  const homeName=check?.teamComparison?.home.name??injuries?.home.name
  const awayName=check?.teamComparison?.away.name??injuries?.away.name
  const ownSide=homeName&&identity(prior.selected)===identity(homeName)?'home':
    awayName&&identity(prior.selected)===identity(awayName)?'away':null
  const scratch=check?.nhlScratchAudit
  const starter=check?.nhlStarterAudit
  const scratchWarnings=ownSide&&scratch?.state==='observed'&&scratch[ownSide].length?
    ['Scratches NHL observados en el equipo elegido: '+
      scratch[ownSide].slice(0,5).map(player=>clean(player.name,65)).join(', ')+
      ' · planilla final pendiente.']:[]
  const rest=check?.restHours
  const selectedRest=ownSide?rest?.[ownSide]:null
  const restNotes=rest&&typeof selectedRest==='number'&&selectedRest<26?[
    'Horas entre inicios programados: local '+(rest.home?.toFixed(1)??'sin dato')+
    ' h · visitante '+(rest.away?.toFixed(1)??'sin dato')+' h.',
  ]:[]
  const nhlSources:TicketNarrative['sources']=[
    ...(starter?.state==='confirmed'?[{
      name:'NHL · porteros titulares · '+clean(starter.checkedAt,40),
      status:'verified' as const,url:https(starter.url,['nhl.com','nhle.com']),
    }]:[]),
    ...(scratch?.state==='observed'?[{
      name:'NHL · scratches observados · '+clean(scratch.checkedAt,40),
      status:'partial' as const,url:https(scratch.url,['nhl.com','nhle.com']),
    }]:[]),
  ]
  // Put concrete injury risks ahead of general specialist gaps so the
  // selected team's missing stars cannot disappear behind 12 generic warnings.
  const contradictions=uniq([
    ...injuryWarnings,...scratchWarnings,...restNotes,
    ...(availabilityUnknown?[
      'Disponibilidad bilateral incompleta: fuente parcial o antigua; sin prueba de plantilla sana',
    ]:[]),
    ...prior.contradictions,...pending,...conflicts,
  ],12)
  const hasPrice=typeof marketNoVigPercent==='number'&&
    Number.isFinite(marketNoVigPercent)&&marketNoVigPercent>=0&&marketNoVigPercent<=100
  const percentage:TicketNarrative['percentage']=hasPrice?{
    value:marketNoVigPercent,kind:'market-no-vig' as const,
    warning:'Probabilidad implícita SIN margen de la casa: referencia de mercado, no probabilidad de acierto calibrada.',
  }:prior.percentage
  const documented=check?.status==='researched'&&check.checklist?.complete===true&&
    contradictions.length===0
  const prediction=externalOpinion?.prediction
  const modelStatus=externalOpinion?.status??'unavailable'
  const modelPercent=prediction&&Number.isFinite(prediction.modelProbabilityPct)&&
    prediction.modelProbabilityPct>=0&&prediction.modelProbabilityPct<=100?
    prediction.modelProbabilityPct:null
  const externalModel=prediction?{ provider:'Bet Better',status:modelStatus,
    selection:clean(prediction.selection,100)||null,modelProbabilityPercent:modelPercent,
    updatedAt:Number.isFinite(Date.parse(prediction.updatedAt))?prediction.updatedAt:null,
    sourceUrl:'https://betbetter.world' } as TicketNarrative['externalModel']:
    prior.externalModel
  const baseChat=prior.explanationForChat.split('\n').filter(line=>
    !line.startsWith('Disponibilidad del elegido:')&&
    !line.startsWith('Disponibilidad del rival:')&&
    !line.startsWith('Fuente de disponibilidad:')).join('\n')
  const researchSteps=check?.checklist?.fullSteps??check?.checklist?.steps??
    prior.researchSteps??[]
  const explanationForChat=baseChat
    .replace(/^Porcentaje: .*$/mu,'Porcentaje: '+
      (percentage.value===null?'no disponible':percentage.value.toFixed(1)+'%')+
      '. '+percentage.warning)
    .replace(/^Estado: .*$/mu,'Estado: '+(documented?
      'investigación especializada documentada.':
      'condicional; indicadores críticos pendientes o sin comprobar.'))+
    (evidence.length?'\nEspecialista: '+evidence.slice(0,4).join('; ')+'.':'')+
    (pending.length?'\nPendientes: '+pending.slice(0,5).join('; ')+'.':'')+
    (prediction?'\nModelo externo independiente Bet Better: pronostica '+
      clean(prediction.selection,100)+', '+(modelPercent===null?'porcentaje no verificado':
      modelPercent.toFixed(1)+'%')+', '+modelStatus+
      '. Fuente https://betbetter.world, actualizado '+clean(prediction.updatedAt,45)+
      '. Es segunda opinión con licencia CC BY, no precio de bookmaker ni certeza.':
      '\nModelo externo: sin predicción comprobada para este evento.')+
    '\nChecklist completo PHOENIX (10 universales + 12/13 por deporte), hechos verificados por paso: '+(researchSteps.length?
    researchSteps.map(x=>x.title+' ['+x.state+'] '+clean(x.detail,90)+
        (x.sources?.length?' · Rutas: '+x.sources.slice(0,2).join(' → '):'')).join('; '):
    'sin expediente de pasos individuales todavía.')+
    '\nDisponibilidad del elegido: '+(ownInjuries.length?ownInjuries.join('; '):
    selectedSide?.matched?'sin bajas individualizadas en esta respuesta; NO confirma plantilla sana.':
      'reporte no disponible para verificar ausencias.')+
    '\nDisponibilidad del rival: '+(opponentInjuries.length?opponentInjuries.join('; '):
    opponentSide?.matched?'sin bajas individualizadas en esta respuesta; NO confirma plantilla sana.':
      'reporte no disponible para verificar ausencias.')+
    '\nFuente de disponibilidad: '+(injuries?
    'ESPN '+injuries.status+' · '+(injuries.feedUpdatedAt??'sin hora verificable')+
      ' · '+injuries.source+'. Requiere cotejo con parte oficial y quintetos antes de apostar.':
    'sin parte comprobado; investigación condicional.')
  return { ...prior,status:documented?'documented':'conditional',
    specialistEvidence:evidence,criticalPending:pending,contradictions,percentage,
    researchSteps,
    externalModel,
    favorable:uniq([
      ...(opponentInjuries.length?[
        'Reporte del rival '+opponentSide?.name+' (no asegura victoria): '+
          opponentInjuries.slice(0,3).join('; '),
      ]:[]),
      ...prior.favorable,
      ...(starter?.state==='confirmed'?[
        'Porteros titulares publicados por NHL: local '+clean(starter.homeGoalie,80)+
        ' · visitante '+clean(starter.awayGoalie,80)+'.',
      ]:[]),
      ...evidence.filter(x=>!/lesion|baja|injur/iu.test(x)).slice(0,2)
        .map(x=>'Datos especialistas: '+x),
    ],6),
    sources:[
      ...nhlSources,
      ...(injuries?[
        { name:'ESPN lesiones de ambos equipos · reporte no definitivo',
          status:injuries.status==='verified'?'verified' as const:
            injuries.status==='partial'?'partial' as const:'missing' as const,
          url:https(injuries.source,['espn.com']) },
      ]:[]),
      ...prior.sources,
    ].slice(0,16),
    explanationForChat }
}
