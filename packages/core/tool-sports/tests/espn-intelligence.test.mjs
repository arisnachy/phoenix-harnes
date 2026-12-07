import {test} from 'node:test'
import assert from 'node:assert/strict'
import {exploreEspn} from '../src/espn-intelligence.ts'

const mock=(handler)=>{
  const urls=[]
  return {urls,fetcher:async url=>{
    const u=String(url);urls.push(u)
    const response=handler(u)
    return new Response(JSON.stringify(response??{}),{status:200})
  }}
}
test('team explorer produces responsive cards with only actual roster, news, logo and schedule',async()=>{
  const {urls,fetcher}=mock(u=>{
    if(u.includes('/teams/456/roster'))return{athletes:[
      {items:[{id:'991',displayName:'Verified Player A',position:{displayName:'Guard'},
        headshot:{href:'https://a.espncdn.com/i/headshots/nba/players/full/1.png'},injuries:[{status:'Day-to-day',date:'2026-10-29'}]}]},
    ]}
    if(u.includes('/teams/456/schedule'))return{events:[{name:'City A vs City B',date:'2026-11-02'}]}
    if(u.includes('/teams/456/news'))return{articles:[{headline:'City A injury update',
      published:'2026-10-29',description:'Roster update',links:{web:{href:'https://www.espn.com/nhl/story/_/id/123/team-news'}}}]}
    if(u.endsWith('/teams/456'))return{team:{displayName:'City A',abbreviation:'A',
      logos:[{href:'https://a.espncdn.com/i/teamlogos/nba/500/a.png'}]}}
    return{}
  })
  const data=await exploreEspn({sport:'basketball',league:'nba',view:'team',teamId:'456'},fetcher,{},Date.parse('2026-10-29'))
  assert.equal(data.title,'City A')
  assert.ok(data.uiBlock.props.image?.includes('espncdn'))
  assert.ok(data.sections.some(s=>s.heading==='Plantilla verificada'&&s.items[0].action===undefined))
  assert.ok(data.sections.some(s=>s.heading==='Estadísticas individuales consultadas'&&s.items.some(a=>a.label==='Verified Player A')))
  assert.equal(data.uiBlock.component,'sports_espn_dashboard')
  assert.ok(data.sections.some(s=>s.heading==='Plantilla verificada'&&s.items[0].label==='Verified Player A'))
  assert.ok(data.sections.some(s=>s.heading==='Plantilla verificada'&&s.items[0].image===
    'https://a.espncdn.com/i/headshots/nba/players/full/1.png'))
  assert.ok(data.sections.some(s=>s.heading==='Noticias del equipo'&&s.items[0].label==='City A injury update'))
  assert.ok(data.sections.some(s=>s.heading==='Noticias del equipo'&&s.items[0].href?.startsWith('https://www.espn.com/')))
  assert.ok(urls.some(u=>u.includes('/athletes/991/stats')))
  assert.ok(urls.some(u=>u.includes('/athletes/991/gamelog')))
  // A blank season-stats response does not justify extra empty split queries.
  assert.ok(!urls.some(u=>u.includes('/athletes/991/splits')))
  assert.equal(data.sources.filter(s=>s.status==='available').length,4)
  assert.ok(data.sections.some(s=>s.heading.includes('Disponibilidad')&&s.items[0].value==='Day-to-day'))
})
test('team explorer with verified season stats also requests situational splits',async()=>{
  const {urls,fetcher}=mock(u=>{
    if(u.includes('/teams/457/roster'))return{athletes:[
      {items:[{id:'992',displayName:'Verified Player A',position:{displayName:'Guard'},
        headshot:{href:'https://a.espncdn.com/i/headshots/nba/players/full/1.png'},injuries:[{status:'Day-to-day',date:'2026-10-29'}]}]},
    ]}
    if(u.includes('/athletes/992/stats'))return{categories:[{stats:[
      {name:'pointsPerGame',displayName:'Points per game',displayValue:'12.0'},
    ]}]}
    if(u.includes('/teams/457/schedule'))return{events:[{name:'City A vs City B',date:'2026-11-02'}]}
    if(u.includes('/teams/457/news'))return{articles:[{headline:'City A injury update',
      published:'2026-10-29',description:'Roster update',links:{web:{href:'https://www.espn.com/nhl/story/_/id/123/team-news'}}}]}
    if(u.endsWith('/teams/457'))return{team:{displayName:'City A',abbreviation:'A',
      logos:[{href:'https://a.espncdn.com/i/teamlogos/nba/500/a.png'}]}}
    return{}
  })
  const data=await exploreEspn({sport:'basketball',league:'nba',view:'team',teamId:'457'},fetcher,{},Date.parse('2026-10-29'))
  assert.equal(data.title,'City A')
  assert.ok(data.uiBlock.props.image?.includes('espncdn'))
  assert.ok(data.sections.some(s=>s.heading==='Plantilla verificada'&&s.items[0].action===undefined))
  assert.ok(data.sections.some(s=>s.heading==='Estadísticas individuales consultadas'&&s.items.some(a=>a.label==='Verified Player A')))
  assert.equal(data.uiBlock.component,'sports_espn_dashboard')
  assert.ok(data.sections.some(s=>s.heading==='Plantilla verificada'&&s.items[0].label==='Verified Player A'))
  assert.ok(data.sections.some(s=>s.heading==='Plantilla verificada'&&s.items[0].image===
    'https://a.espncdn.com/i/headshots/nba/players/full/1.png'))
  assert.ok(data.sections.some(s=>s.heading==='Noticias del equipo'&&s.items[0].label==='City A injury update'))
  assert.ok(data.sections.some(s=>s.heading==='Noticias del equipo'&&s.items[0].href?.startsWith('https://www.espn.com/')))
  assert.ok(urls.some(u=>u.includes('/athletes/992/stats')))
  assert.ok(urls.some(u=>u.includes('/athletes/992/gamelog')))
  assert.ok(urls.some(u=>u.includes('/athletes/992/splits')))
  assert.equal(data.sources.filter(s=>s.status==='available').length,5)
  assert.ok(data.sections.some(s=>s.heading.includes('Disponibilidad')&&s.items[0].value==='Day-to-day'))
})
test('player explorer handles statistics, gamelog and splits as distinct sections',async()=>{
  const {fetcher}=mock(u=>{
    if(u.endsWith('/athletes/990'))return{displayName:'Athlete Real',age:31,
      headshot:{href:'https://a.espncdn.com/i/headshots/nba/players/full/990.png'}}
    if(u.includes('/athletes/990/stats'))return{categories:[{stats:[
      {name:'pointsPerGame',displayName:'Puntos/partido',displayValue:'28.2'},
    ]}]}
    if(u.includes('/athletes/990/gamelog'))return{
      events:{'150':{name:'A at B',date:'2026-10-27'}},
      seasonTypes:[{categories:[{labels:['PTS','REB'],events:[{eventId:'150',stats:['32','7']}]}]}],
    }
    if(u.includes('/athletes/990/splits'))return{categories:[{stats:[
      {name:'home',displayName:'Local',displayValue:'31.5'},
    ]}]}
    return{athlete:{displayName:'Athlete Real'}}
  })
  const x=await exploreEspn({sport:'basketball',league:'nba',view:'player',athleteId:'990'},fetcher)
  assert.equal(x.title,'Athlete Real')
  assert.ok(x.sections.some(s=>s.heading==='Estadísticas de temporada'&&
    s.items.some(i=>i.label==='Puntos/partido'&&i.value==='28.2')))
  assert.ok(x.sections.some(s=>s.heading==='Registro partido por partido'&&
    s.items.some(i=>i.value?.includes('PTS: 32'))))
  assert.ok(x.sections.some(s=>s.heading.includes('Splits')&&s.items.some(i=>i.value==='31.5')))
})
test('standings nested conferences do not lose team images or records',async()=>{
  const {fetcher}=mock(()=>({children:[{standings:{entries:[
    {team:{displayName:'Team X',logos:[{href:'https://a.espncdn.com/i/team.png'}]},
      stats:[{name:'overall',displayValue:'8-2'},{name:'wins',displayValue:'8'}]},
  ]}}]}))
  const d=await exploreEspn({sport:'hockey',league:'nhl',view:'standings'},fetcher)
  assert.equal(d.sections[0].items[0].value,'8-2')
  assert.ok(d.sections[0].items[0].image?.includes('espncdn'))
})
test('odds references and empty 200 are not published as prices or facts',async()=>{
  const {fetcher}=mock(u=>u.includes('/odds')?{items:[{$ref:'https://some.provider/offer'}]}:{})
  const d=await exploreEspn({sport:'hockey',league:'nhl',view:'event',eventId:'123'},fetcher)
  assert.equal(d.sources.filter(x=>x.status==='available').length,0)
  assert.ok(!d.sections.some(s=>s.heading.includes('Cuotas publicadas')))
  assert.ok(d.sections.some(s=>s.heading==='Disponibilidad'))
})
test('event view uses the same request instant to label a fresh ESPN Core price eligible',async()=>{
  const now=Date.now(),kickoff=new Date(now+2*60*60_000).toISOString()
  const eventId='99887766',urls=[]
  const fetcher=async url=>{
    const u=String(url);urls.push(u)
    if(u.includes('/summary?event='))return new Response(JSON.stringify({
      header:{shortName:'Boston Celtics at Miami Heat',competitions:[{
        id:eventId,date:kickoff,competitors:[
          {homeAway:'home',team:{displayName:'Miami Heat'}},
          {homeAway:'away',team:{displayName:'Boston Celtics'}},
        ]},]},
    }),{status:200})
    if(u.includes('/odds?'))return new Response(JSON.stringify({items:[{
      provider:{id:'41',name:'DraftKings'},
      homeTeamOdds:{moneyLine:-120},awayTeamOdds:{moneyLine:105},
    }]}),{status:200})
    return new Response(JSON.stringify({count:0,items:[]}),{status:200})
  }
  const result=await exploreEspn({sport:'basketball',league:'nba',view:'event',eventId},
    fetcher,{},now)
  const odds=result.sections.find(section=>section.heading==='Cuotas y mercados')
  assert.ok(odds)
  assert.ok(odds.items.some(row=>/aceptación\/vigencia en la casa no confirmada/u.test(row.detail)))
  assert.ok(urls.some(url=>url.includes('/events/'+eventId+'/competitions/'+eventId+'/odds')))
})
test('validation rejects injected segments and disables transport before HTTP',async()=>{
  let calls=0
  const fetcher=async()=>{calls++;return new Response('{}')}
  for(const input of [
    {sport:'hockey',league:'nhl',view:'team',teamId:'12/odds'},
    {sport:'hockey',league:'nhl',view:'player',athleteId:'12?admin=1'},
    {sport:'hockey',league:'nhl',view:'event',eventId:'../../test'},
    {sport:'basketball',league:'nba',view:'search',query:'a'},
    {sport:'basketball',league:'../../x',view:'news'},
  ])await assert.rejects(()=>exploreEspn(input,fetcher))
  await assert.rejects(()=>exploreEspn(
    {sport:'hockey',league:'nhl',view:'news'},fetcher,{PHOENIX_SPORTS_ESPN_DISABLED:'1'}))
  assert.equal(calls,0)
})


test('winner is only labelled after ESPN confirms finished state and winner flag',async()=>{
  const {fetcher}=mock(u=>u.includes('/summary?')?{
    header:{shortName:'A at B',status:{type:{state:'post',description:'Final'}},
      competitions:[{competitors:[
        {score:'3',winner:true,team:{displayName:'A'}},
        {score:'1',winner:false,team:{displayName:'B'}},
      ]}]},
  }:{})
  const d=await exploreEspn({sport:'hockey',league:'nhl',view:'event',eventId:'987'},fetcher)
  const names=d.sections[0].items
  assert.ok(names.some(x=>x.label==='A'&&x.value?.includes('Ganador')))
  assert.ok(names.some(x=>x.label==='B'&&!x.value?.includes('Ganador')))
})

test('search discovers an ESPN player by name without inventing a numeric ID',async()=>{
  const {fetcher,urls}=mock(()=>({results:[{type:'athlete',items:[
    {id:'3945274',displayName:'Confirmed Athlete',subtitle:'NBA',
      image:{href:'https://a.espncdn.com/i/headshot.png'}},
  ]}]}))
  const r=await exploreEspn({sport:'basketball',league:'nba',view:'search',query:'Confirmed Athlete'},fetcher)
  assert.equal(urls.length,1)
  assert.ok(urls[0].includes('Confirmed%20Athlete'))
  assert.equal(r.sections[0].items[0].label,'Confirmed Athlete')
  assert.equal(r.sections[0].items[0].action,undefined)
  assert.ok(r.sections[0].items[0].detail?.includes('3945274'))
})
