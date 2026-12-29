import { describe, expect, it } from 'vitest'
import { verifyGameRuntime } from '../game-runtime-qa.ts'

const fixture = `<!doctype html><html lang="es"><head><style>
html,body { width:100%; height:100%; overflow:hidden; background:#10202b; color:#fff }
main {display:grid; gap:8px; justify-content:center; text-align:center; padding:4px}
button { min-width:100px; min-height:44px } .active {background:#39733c} #player { height:40px; border:3px solid #70dca1 }
</style></head><body class="authored" onload="document.getElementById('status').textContent='Listo'">
<main><div data-phoenix-game-state data-phoenix-phase="title" id="status"></div>
<div id="player">Orbit</div><button data-phoenix-game-start id="start">Comenzar</button>
<button data-phoenix-game-action id="action">Mover</button><button data-phoenix-game-restart id="restart">Reiniciar</button></main>
<script id="phoenix-game-manifest" type="application/json">{"schemaVersion":1,"title":"Orbit","genre":"puzzle","runtimeQA":{"keyboard":"ArrowRight"}}</script>
<script>
let phase='title',pos=0;const state=document.getElementById('status'),player=document.getElementById('player');
function draw(){ state.dataset.phoenixPhase=phase;state.textContent=phase==='title'?'Listo':'Posición '+pos;player.style.transform='translateX('+pos*5+'px)';player.className=phase==='playing'?'active':''; }
function start(){phase='playing';pos=0;draw()}
function move(){if(phase==='playing'){pos++;draw()}}
document.getElementById('start').addEventListener('click',start);
document.getElementById('action').addEventListener('click',move);
document.getElementById('restart').addEventListener('click',()=>{phase='title';pos=0;draw()});
window.addEventListener('keydown',e=>{if(e.key==='ArrowRight')move()});
</script></body></html>`

describe('Independent Game Studio runtime qualification', () => {
  it('proves native desktop keyboard, mobile touch and external viewer through actual isolated browser input', async () => {
    const receipt = await verifyGameRuntime(fixture)
    expect(receipt.browserPlaybackVerified, JSON.stringify(receipt.probes)).toBe(true)
    expect(receipt.probes.map(probe => probe.surface)).toEqual(['desktop', 'mobile', 'external'])
    expect(receipt.probes.every(probe => probe.evidence.length === 3)).toBe(true)
    expect(receipt.sourceSha256).toMatch(/^[a-f0-9]{64}$/u)
    expect(receipt.visualQualityVerified).toBe(false)
    expect(receipt.releaseCertified).toBe(false)
  }, 25000)

  it('fails closed for a title screen that can only start on Enter, not click/touch', async () => {
    const broken = fixture.replace("document.getElementById('start').addEventListener('click',start);", "window.addEventListener('keydown',e=>{if(e.key==='Enter')start()});")
    const receipt = await verifyGameRuntime(broken)
    expect(receipt.browserPlaybackVerified).toBe(false)
    expect(receipt.probes.every(probe => !probe.passed)).toBe(true)
  }, 25000)

  it('does not certify a game with a runtime boot error or clipped mobile controls', async () => {
    const broken = fixture.replace('</head>', '<script>throw new Error("boot failed")</script></head>')
    const result = await verifyGameRuntime(broken)
    expect(result.browserPlaybackVerified).toBe(false)
    expect(result.probes.every(probe => !probe.passed && probe.failure?.includes('Browser runtime error'))).toBe(true)
    const clipped = fixture.replace('main {', 'main { min-width: 900px;')
    const layout = await verifyGameRuntime(clipped)
    expect(layout.browserPlaybackVerified).toBe(false)
    expect(layout.probes.find(probe => probe.surface === 'mobile')?.passed).toBe(false)
  }, 30000)

  it('never marks an authored game without runtime contract verified', async () => {
    const receipt = await verifyGameRuntime(fixture.replace('"keyboard":"ArrowRight"', '"keyboard":"Control+L"'))
    expect(receipt.browserPlaybackVerified).toBe(false)
    expect(receipt.probes).toEqual([])
    expect(receipt.releaseCertified).toBe(false)
  })
})
