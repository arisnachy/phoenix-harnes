/**
 * Provider-specific PUBLIC website reconnaissance, not bookmaker quote ingestion.
 * Read-only, fixed URL allowlist; no browser stealth, login, CAPTCHA bypass,
 * dynamic client scripts, region spoofing or arbitrary user-provided URLs.
 * ESPN may challenge automated clients; that is reported as blocked.
 */
export type PublicOddsProvider='ESPN'|'Oddschecker'|'ScoresAndOdds'|'CuotasAhora'|'YahooSports'|'Oddspedia'|'Covers'|'VegasInsider'|'SportsbookReview'
export type PageStatus='observed-team-mentions'|'page-accessible'|'not-found'|'blocked'|'unavailable'
export type PublicMoneylineHint={
  selection:string
  american:string
  decimal:number
  market:'moneyline'
  status:'reference-only'
  bookmaker:null
  quoteUpdatedAt:null
  detail:string
}
/** Recognize only explicit single-number moneyline links in ScoresAndOdds.
 * Prices near a team are hints from a comparison portal, NOT a bookmaker quote:
 * this page does not supply a verified bookmaker, game timestamp or source age.
 * Never use these as offers in a priced ticket.
 */
export function scoresAndOddsMoneylineHints(
  html:string,home:string,away:string,
):PublicMoneylineHint[]{
  if(!/moneyline/iu.test(html)||html.length>1_500_000)return []
  const candidates=[home,away].filter(x=>x.trim().length>=5)
  if(candidates.length!==2)return []
  const found=new Map<string,PublicMoneylineHint>()
  // An anchor with only a moneyline price, not a combined handicap/total.
  const links=/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]{0,140}?)<\/a>/giu
  for(const match of html.matchAll(links)){
    const target=decode(match[1]??'')
    if(!/^https:\/\/switchboard\.scoresandodds\.com\//iu.test(target))continue
    const raw=clean(match[2]??'')
    if(!/^[+-]\d{3,5}$/u.test(raw))continue
    const price=Number(raw)
    if(!Number.isFinite(price)||Math.abs(price)<100||Math.abs(price)>10000)continue
    const at=match.index
    const team=candidates.map(name=>({
      name,index:html.toLowerCase().lastIndexOf(name.toLowerCase(),at),
    })).filter(x=>x.index>=0&&at-x.index<=850)
      .sort((a,b)=>b.index-a.index)[0]
    if(!team||found.has(team.name))continue
    const decimal=Number((price>0?1+price/100:1+100/Math.abs(price)).toFixed(4))
    found.set(team.name,{
      selection:team.name,american:raw,decimal,market:'moneyline',
      status:'reference-only',bookmaker:null,quoteUpdatedAt:null,
      detail:'Precio visible en enlace del comparador. No se confirmó fecha, '+
        'casa, período ni aceptación; NO es una cotización para ticket',
    })
  }
  // Some public scoreboard views render moneylines as ordinary table cells,
  // not price-only links. Parse ONLY an explicitly named Moneyline column,
  // never spreads, totals or anonymous numbers elsewhere on the page.
  for(const hint of scoresAndOddsTableMoneylines(html,home,away)){
    if(!found.has(hint.selection))found.set(hint.selection,hint)
  }
  return [...found.values()]
}
function scoresAndOddsTableMoneylines(html:string,home:string,away:string):PublicMoneylineHint[]{
  const hints:PublicMoneylineHint[]=[]
  if(html.length>1_500_000)return hints
  const escaped=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/gu,'')
    .toLowerCase().replace(/[^a-z0-9 ]/gu,' ').replace(/\s+/gu,' ').trim()
  const choices=[home,away].filter(name=>name.trim().length>=5)
  if(choices.length!==2)return hints
  const detected=new Set<string>()
  for(const table of html.matchAll(/<table\b[^>]*>([\s\S]{0,150000}?)<\/table>/giu)){
    const header=table[1]?.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/iu)?.[0]??''
    const columnNames=[...header.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/giu)]
      .map(match=>escaped(clean(match[1]??'')))
    const column=columnNames.findIndex(name=>name==='moneyline'||name==='money line')
    if(column<0)continue
    for(const row of (table[1]??'').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)){
      const cells=[...(row[1]??'').matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/giu)]
        .map(m=>clean(m[1]??''))
      if(cells.length<=column)continue
      const teamCell=escaped(cells.slice(0,2).join(' '))
      const team=choices.find((name)=>{
        const whole=escaped(name),nickname=whole.split(' ').at(-1)??''
        return (whole.length>=5&&teamCell.includes(whole))||
          (nickname.length>=5&&new RegExp('(?:^| )'+nickname+'(?: |$)','u').test(teamCell))
      })
      if(!team||detected.has(team))continue
      const american=cells[column]?.trim().replace(/^even$/iu,'+100')??''
      if(!/^[+-]\d{3,5}$/u.test(american))continue
      const price=Number(american)
      if(Math.abs(price)<100||Math.abs(price)>10000)continue
      detected.add(team)
      hints.push({ selection:team,american,
        decimal:Number((price>0?1+price/100:1+100/Math.abs(price)).toFixed(4)),
        market:'moneyline',status:'reference-only',bookmaker:null,quoteUpdatedAt:null,
        detail:'Precio en columna Moneyline del comparador, no oferta del bookmaker. '+
          'Fecha, casa, hora del partido y aceptación sin verificar' })
    }
  }
  // An individual team alone is not evidence of the proposed MATCHUP.
  return detected.size===2?hints:[]
}

export type OddsPageObservation={
  provider:PublicOddsProvider
  url:string
  status:PageStatus
  checkedAt:string
  pageObservedAt:string
  quoteUpdatedAt:null
  bookmakerVerified:false
  eventVerified:false
  priced:false
  htmlTitle:string|null
  snippet:string|null
  markets:string[]
  referenceMoneylines:PublicMoneylineHint[]
  detail:string
}
export type PublicOddsWebsiteReport={
  sportKey:string
  requestedDate:string
  home:string|null
  away:string|null
  pages:OddsPageObservation[]
  bookmakerQuotes:number
  bookmakerVerified:false
  warning:string
}
type Page={ provider:PublicOddsProvider;url:string }
const sportsPages:Readonly<Record<string,string>>={
  basketball_nba:'nba',basketball_wnba:'wnba',
  americanfootball_nfl:'nfl',baseball_mlb:'mlb',icehockey_nhl:'nhl',
}
const soccerPages:Readonly<Record<string,string>>={
  soccer_epl:'premier-league',soccer_spain_la_liga:'la-liga-primera',
  soccer_mexico_ligamx:'mexican-primera-division',soccer_usa_mls:'mls',
  soccer_uefa_champs_league:'uefa-champions-league',
  soccer_italy_serie_a:'serie-a',soccer_germany_bundesliga:'bundesliga',
}
const validDay=(day:string)=>/^\d{4}-\d{2}-\d{2}$/u.test(day)
  &&Number.isFinite(Date.parse(day+'T00:00:00Z'))
  &&new Date(day+'T00:00:00Z').toISOString().slice(0,10)===day
const today=(now:number)=>new Intl.DateTimeFormat('en-CA',{
  timeZone:'America/Santo_Domingo',year:'numeric',month:'2-digit',day:'2-digit',
}).format(new Date(now))
/** Fixed, manually checked public navigation entry points; no string URL interpolation. */
export function publicOddsWebsitePages(sportKey:string):Page[]{
  if(!/^[a-z0-9_]{3,75}$/u.test(sportKey))throw Error('Liga no válida')
  const routes:Page[]=[
    { provider:'ESPN',url:'https://www.espn.com/sports-betting/odds' },
    { provider:'CuotasAhora',url:'https://www.cuotasahora.com/' },
    { provider:'YahooSports',url:'https://sports.yahoo.com/betting/odds/' },
  ]
  if(sportsPages[sportKey])routes.push({
    provider:'ESPN',url:'https://www.espn.com/'+sportsPages[sportKey]+'/odds',
  })
  const northAmerica=sportsPages[sportKey]
  if(northAmerica){
    // The daily scoreboard and the market comparison grid are separate routes.
    // Reuse both without claiming either represents accepted house prices.
    routes.push({ provider:'ScoresAndOdds',url:'https://www.scoresandodds.com/'+northAmerica })
    routes.push({ provider:'ScoresAndOdds',url:'https://www.scoresandodds.com/'+northAmerica+'/odds' })
    const covers:Readonly<Record<string,string>>={
      nba:'basketball/nba',wnba:'basketball/wnba',nfl:'football/nfl',
      mlb:'baseball/mlb',nhl:'hockey/nhl',
    }
    if(covers[northAmerica])routes.push({ provider:'Covers',
      url:'https://www.covers.com/sport/'+covers[northAmerica]+'/odds' })
    routes.push({ provider:'VegasInsider',
      url:'https://www.vegasinsider.com/'+northAmerica+'/odds/las-vegas/' })
    if(northAmerica==='nba')routes.push({ provider:'SportsbookReview',
      url:'https://www.sportsbookreview.com/betting-odds/nba-basketball/' })
  }
  if(sportKey.startsWith('soccer_')){
    const slug=soccerPages[sportKey]
    routes.push({ provider:'Oddschecker',url:'https://www.oddschecker.com/us/soccer'+
      (slug?'/'+slug:'') })
    routes.push({ provider:'Oddspedia',url:'https://oddspedia.com/es/futbol' })
    if(sportKey==='soccer_epl')routes.push({ provider:'Covers',
      url:'https://www.covers.com/sport/soccer/premier-league/odds' })
  }
  return routes
}
const decode=(text:string)=>text.replace(/&#(?:x([0-9a-f]+)|([0-9]+));|&(amp|lt|gt|quot|apos|nbsp);/giu,
  (raw:string,hex:string|undefined,dec:string|undefined,entity:string|undefined)=>{
    if(entity)return ({ amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ' } as Record<string,string>)[entity.toLowerCase()]??raw
    const n=parseInt(hex??dec??'',hex?16:10)
    return Number.isFinite(n)&&n>=32&&n<=0x10ffff?String.fromCodePoint(n):' '
  })
const clean=(html:string):string=>decode(html
  .replace(/<(?:script|style|svg|noscript)\b[^>]*>[\s\S]*?<\/(?:script|style|svg|noscript)>/giu,' ')
  .replace(/<[^>]{0,3000}>/gu,' ').replace(/\s+/gu,' ').trim())
const norm=(v:string)=>v.normalize('NFD').replace(/[\u0300-\u036f]/gu,'')
  .toLowerCase().replace(/[^a-z0-9 ]/gu,' ').replace(/\s+/gu,' ').trim()
const significant=(v:string)=>{
  const all=norm(v).split(' ').filter(Boolean)
  // Full names are preferred; fallback nicknames must be distinctive.
  const last=all.at(-1)??''
  return [...new Set([norm(v),...(last.length>=5?[last]:[])])].filter(x=>x.length>=5)
}
export function websiteTeamExcerpt(visible:string,home:string,away:string):string|null{
  const display=visible.replace(/\s+/gu,' ').trim()
  const lowered=norm(display)
  const candidatesA=significant(home),candidatesB=significant(away)
  if(!candidatesA.length||!candidatesB.length)return null
  // Search within a small window; a generic mention elsewhere on the page
  // MUST NOT become a verified fixture. Text is only a research excerpt.
  for(const a of candidatesA){
    let index=lowered.indexOf(a)
    while(index!==-1){
      for(const b of candidatesB){
        const start=Math.max(0,index-650),end=Math.min(lowered.length,index+900)
        const peer=lowered.slice(start,end).indexOf(b)
        if(peer!==-1){
          return display.slice(Math.max(0,index-120),Math.min(display.length,index+580))
            .slice(0,700)
        }
      }
      index=lowered.indexOf(a,index+Math.max(1,a.length))
    }
  }
  return null
}
const isBlocked=(html:string)=>
  /just a moment|verify that you(?:\s+are|['’]re) not a robot|are you a human|captcha|cloudflare challenge/iu.test(html)
  || /enable javascript and then reload the page/iu.test(html)
  ||(/<title[^>]*>[^<]*access denied/iu.test(html))
const hosts:Readonly<Record<PublicOddsProvider,string>>={
  ESPN:'www.espn.com',Oddschecker:'www.oddschecker.com',
  ScoresAndOdds:'www.scoresandodds.com',CuotasAhora:'www.cuotasahora.com',
  YahooSports:'sports.yahoo.com',Oddspedia:'oddspedia.com',
  Covers:'www.covers.com',VegasInsider:'www.vegasinsider.com',
  SportsbookReview:'www.sportsbookreview.com',
}
// A shared league page can serve multiple fixture checks. Reuse only its raw
// HTML, never the result of a different fixture's identity search.
type PageSnapshot={ html:string;httpStatus:number;observedAt:string }
const documentCache=new Map<string,{ expires:number;work:Promise<PageSnapshot> }>()
async function readPublicDocument(url:string,fetcher:typeof fetch,now:number):Promise<PageSnapshot>{
  const work=async():Promise<PageSnapshot>=>{
    const response=await fetcher(url,{ headers:{ accept:'text/html' },
      redirect:'error',signal:AbortSignal.timeout(4200) })
    const observedAt=new Date(fetcher===fetch?Date.now():now).toISOString()
    if(![401,403,429].includes(response.status)){
      if(!response.ok)throw Error('HTTP '+String(response.status))
      const kind=response.headers.get('content-type')??''
      if(!/text\/html|application\/xhtml\+xml/iu.test(kind))
        throw Error('La página no devolvió HTML público verificable')
      if(Number(response.headers.get('content-length')??0)>1_500_000)
        throw Error('Página demasiado grande')
    }
    const html=[401,403,429].includes(response.status)?'':await response.text()
    if(html.length>1_500_000)throw Error('Página demasiado grande')
    return { html,httpStatus:response.status,observedAt }
  }
  if(fetcher!==fetch)return work()
  const previous=documentCache.get(url)
  if(previous&&previous.expires>Date.now())return previous.work
  if(documentCache.size>24)documentCache.clear()
  const pending=work().catch((error:unknown)=>{
    if(documentCache.get(url)?.work===pending)documentCache.delete(url)
    throw error
  })
  documentCache.set(url,{ expires:Date.now()+90_000,work:pending })
  return pending
}
const cache=new Map<string,{ expires:number;work:Promise<OddsPageObservation> }>()
export async function readPublicOddsWebsitePage(
  page:Page,home:string|null,away:string|null,fetcher:typeof fetch=fetch,now=Date.now(),
):Promise<OddsPageObservation>{
  const uri=new URL(page.url)
  if(uri.protocol!=='https:'||uri.hostname!==hosts[page.provider]||uri.port||
    uri.username||uri.password||uri.search||uri.hash||uri.pathname.length>140)
    throw Error('Página de cuotas no autorizada')
  const checkedAt=new Date(now).toISOString()
  const base={ provider:page.provider,url:uri.toString(),checkedAt,pageObservedAt:checkedAt,
    quoteUpdatedAt:null,bookmakerVerified:false as const,eventVerified:false as const,
    priced:false as const,referenceMoneylines:[] as PublicMoneylineHint[] }
  const work=async():Promise<OddsPageObservation>=>{
    try{
      const snapshot=await readPublicDocument(uri.toString(),fetcher,now)
      base.pageObservedAt=snapshot.observedAt
      if([401,403,429].includes(snapshot.httpStatus))
        return { ...base,status:'blocked',htmlTitle:null,snippet:null,markets:[],
          detail:'Acceso restringido HTTP '+String(snapshot.httpStatus)+'; no intentar eludir protecciones' }
      const html=snapshot.html
      if(isBlocked(html))return { ...base,status:'blocked',htmlTitle:null,snippet:null,
        markets:[],detail:'Verificación humana/JavaScript requerida; usar navegación autorizada' }
      const title=/<title[^>]*>([\s\S]{0,200}?)<\/title>/iu.exec(html)?.[1]
      const htmlTitle=title===undefined?null:clean(title).slice(0,120)
      const visible=clean(html).slice(0,400_000)
      if(visible.length<80)throw Error('HTML sin texto utilizable; quizá renderizado dinámico')
      const excerpt=home&&away?websiteTeamExcerpt(visible,home,away):null
      const terms=['moneyline','spread','total','1x2','draw','handicap','over/under']
        .filter(x=>new RegExp('\\b'+x.replace('/','\\/')+'\\b','iu').test(visible)).slice(0,7)
      const status:PageStatus=excerpt?'observed-team-mentions':home&&away?'not-found':'page-accessible'
      const referenceMoneylines=page.provider==='ScoresAndOdds'&&excerpt&&home&&away?
        scoresAndOddsMoneylineHints(html,home,away):[]
      return { ...base,status,htmlTitle,snippet:excerpt,markets:terms,referenceMoneylines,
        detail:excerpt?'Ambos equipos mencionados cerca en HTML; horario, mercado, precio, casa y vigencia NO confirmados':
          home&&away?'No aparecen ambos equipos cercanos; no prueba que el evento no exista':
            'Sitio accesible; ninguna oferta individual de casa ha sido comprobada' }
    }catch(error){
      return { ...base,status:'unavailable',htmlTitle:null,snippet:null,markets:[],
        detail:'Acceso no confirmado: '+String(error instanceof Error?error.message:error).slice(0,160) }
    }
  }
  if(fetcher!==fetch)return work()
  // The same league page can be queried for different fixtures. Never reuse
  // a previous team's excerpt as evidence for another matchup.
  const cacheKey=[uri.toString(),norm(home??''),norm(away??'')].join('|')
  const cached=cache.get(cacheKey)
  if(cached&&cached.expires>now)return cached.work
  if(cache.size>30)cache.clear()
  const value=work()
  cache.set(cacheKey,{ expires:now+90_000,work:value })
  return value
}
export async function researchPublicOddsWebsites(input:{
  sportKey:string
  date?:string
  home?:string
  away?:string
},fetcher:typeof fetch=fetch,now=Date.now()):Promise<PublicOddsWebsiteReport>{
  const date=input.date??today(now)
  if(!validDay(date))throw Error('Fecha inválida')
  const home=input.home?.trim()??null,away=input.away?.trim()??null
  if(Boolean(home)!==Boolean(away))throw Error('Se necesitan ambos equipos para cotejar')
  if((home&&home.length>85)||(away&&away.length>85))throw Error('Nombre de equipo demasiado largo')
  const pages=publicOddsWebsitePages(input.sportKey)
  const reports=await Promise.all(pages.map(page=>
    readPublicOddsWebsitePage(page,home,away,fetcher,now)))
  return { sportKey:input.sportKey,requestedDate:date,home,away,pages:reports,
    bookmakerQuotes:0,bookmakerVerified:false,
    warning:'ESPN, Covers, VegasInsider, SportsbookReview y otros comparadores se investigan; cada precio requiere mercado, casa, partido y timestamp verificables para ser cotizable. CuotasAhora, Yahoo Sports y Oddspedia se consultan como referencias públicas; un HTML no acredita cuota vigente. Los precios visibles de ScoresAndOdds se etiquetan referencia y NO son cuotas elegibles: falta casa, hora de actualización y cotejo de evento. Las páginas son referencias de investigación, NO cotizaciones elegibles. Ninguna cifra de HTML se transforma en cuota sin identidad de ambos equipos, fecha/hora del evento, casa, mercado, período, precio y marca temporal de la casa. No eludir geobloqueos, CAPTCHA ni paywalls. Ante falta de precios, presentar borrador CONDICIONAL y finalizar la respuesta, sin repetir notas de progreso.' }
}
