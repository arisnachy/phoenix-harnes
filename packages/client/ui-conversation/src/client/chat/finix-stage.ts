import { AmbientLight, Color, DirectionalLight, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  OrthographicCamera, Scene, SphereGeometry, WebGLRenderer } from 'three'
import type { AmbientSeason } from '../skeleton/AmbientLiving.tsx'
import type { MascotPose } from './LivingMascot.tsx'

type State = { pose: MascotPose; motion: string; ritual?: string | undefined }
const tau = Math.PI * 2
let active = 0

/** Mount a local 3D character in the existing 120 by 108 prop coordinate system.
 * @param canvas - Transparent surface behind the activity accessories.
 * @param season - Local calendar accessory.
 * @param current - Read the most recent observed activity.
 * @param ready - Reveal the stage only after a frame has rendered.
 * @returns Cleanup for the animation, observers and graphics resources.
 */
export function mountFinix(canvas: HTMLCanvasElement, season: AmbientSeason, current: () => State,
  ready: (visible: boolean) => void): () => void {
  if (active >= 2) return () => {}
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' })
  active++
  renderer.setSize(canvas.width, canvas.height, false)
  const scene = new Scene()
  const camera = new OrthographicCamera(-60,60,54,-54,1,400)
  camera.position.z = 180
  const sphere = new SphereGeometry(1,28,18)
  const paints = new Map<string, MeshStandardMaterial | MeshBasicMaterial>()
  function group(parent: Group | Scene, x=0,y=0,z=0): Group {
    const g = new Group()
    g.position.set(x,y,z)
    parent.add(g)
    return g
  }
  function oval(parent: Group, color: string, x:number,y:number,z:number,
    a:number,b:number,c:number,tilt=0,unlit=false): Mesh {
    const key = color + String(unlit)
    let material = paints.get(key)
    if (!material) {
      material = unlit ? new MeshBasicMaterial({ color }) : new MeshStandardMaterial({
        color, roughness: color === '#22152f' ? .19 : .54,
      })
      paints.set(key,material)
    }
    const mesh = new Mesh(sphere,material)
    mesh.position.set(x,y,z)
    mesh.scale.set(a,b,c)
    mesh.rotation.z = tilt
    parent.add(mesh)
    return mesh
  }
  scene.add(new AmbientLight(new Color('#fff1e7'),1.42))
  const key = new DirectionalLight('#fff4dc',2.15)
  key.position.set(-4,7,5)
  const rim = new DirectionalLight('#ffd3a1',3.1)
  rim.position.set(2,4,-5)
  const bounce = new DirectionalLight('#f6beb8',.62)
  bounce.position.set(4,-2,3)
  scene.add(key,rim,bounce)
  const orange = '#ff8020', red = '#e74415', cream = '#fff1cc', gold = '#ffb323'
  const root = group(scene,0,-3,0)
  const body = group(root,0,-15,0)
  const head = group(root,0,12,1)
  const tail = group(body,-9,-4,-12)
  oval(tail,red,-14,1,-4,24,7,7,-.2)
  oval(tail,orange,-25,6,-4,16,6,6,-.62)
  oval(tail,gold,-35,14,-4,10,4,4,-1.12)
  oval(body,orange,0,0,0,24,23,19)
  oval(body,cream,0,-1,7,18,19,14)
  oval(head,orange,0,0,0,36,30,28)
  oval(head,cream,0,-7,11,30,21,18)
  const crest = group(head,0,24,0)
  oval(crest,red,-10,4,0,5,12,5,.85)
  oval(crest,gold,0,6,0,6,11,5,-.32)
  oval(crest,orange,10,3,0,5,10,5,-.98)
  const sides = [-1,1].map((s) => {
    oval(head,orange,s*31,-7,0,9,4,6,-s*.34)
    oval(head,cream,s*14,0,14,15,16,13)
    const eye = group(head,s*15,-1,26)
    eye.rotation.y=s*.3
    oval(eye,'#fffaf1',0,0,0,10.5,12.5,4)
    oval(eye,'#22152f',-s*.7,.1,1.4,9.1,11.2,4.4)
    oval(eye,'#ae5b31',-s*.6,-6.4,4.5,5.2,2.4,.9)
    oval(eye,'#ffffff',-3,4,5.5,3.15,3.15,1,0,true)
    oval(eye,'#ffedd6',3.2,-2,5.7,1.35,1.35,.7,0,true)
    const cheek = oval(head,'#ff9684',s*22,-11,22,5.4,2.7,1.6)
    cheek.rotation.y=s*.63
    const wing = group(body,s*19,6,0)
    oval(wing,red,s*5,-6,0,8,15,9,s*.34)
    oval(wing,orange,s*6,-4,3,7,12,8,s*.34)
    oval(wing,gold,s*6,-7,9,3,6,2,s*.45)
    const foot = oval(body,gold,s*12,-20,5,9,4.6,8,s*.1)
    return { eye,wing,foot,s }
  })
  oval(head,'#a6331a',0,-14,28,5.1,3.4,3)
  oval(head,gold,0,-11,29,6.4,3.7,5)
  if (season !== 'none') {
    crest.visible=false
    const hat=group(head,0,21,0)
    hat.rotation.z=-.09
    const fabric=season==='kings'?gold:season==='new-year'||season==='new-year-eve'?'#33478f':'#dc242c'
    oval(hat,fabric,0,5,0,26,14,20)
    oval(hat,fabric,19,6,0,15,6,9,-.5)
    oval(hat,cream,0,0,0,30,5.5,23)
    oval(hat,cream,32,-1,1,6,6,6)
  }
  const sparks = Array.from({ length:5 },(_,i)=>oval(root,i%2?gold:'#ff822f',0,0,0,1,1,1,0,true))
  let frame=0, previous=-100, elapsed=0, start=0, action='', shown=false, disposed=false
  let gaze=0, target=0, presented=false
  const pointer=(e:PointerEvent):void=>{
    target=Math.max(-1,Math.min(1,e.clientX/window.innerWidth*2-1))
  }
  function draw(now:number):void {
    if (disposed || !shown || document.hidden) return
    frame=requestAnimationFrame(draw)
    if(now-previous<1000/30-1)return
    elapsed+=Math.min(60,now-previous)/1000
    previous=now
    const { pose,motion,ritual }=current()
    if(action!==motion+pose){action=motion+pose;start=elapsed}
    const t=elapsed-start
    const dancing=motion==='dance'&&t<2.4
    const turn=motion==='twirl' ? Math.min(t/1.36,1) : 0
    const jump=Math.sin(Math.PI*turn)
    const beat=dancing?Math.sin(t*tau/.8):0
    const rest=motion==='rest'
    const scan=motion==='scan',work=motion==='craft'
    gaze+=(target-gaze)*.09
    root.rotation.y=tau*turn*turn*(3-2*turn)+.11*Math.sin(elapsed*1.3)
    root.rotation.z=.15*beat
    root.position.y=-3+Math.sin(elapsed*2)*.9+4*jump+3*Math.abs(beat)
    root.position.x=beat*3
    head.rotation.y=scan?.17*Math.sin(t*3):rest?0:.17*gaze+.14*Math.sin(elapsed*1.7)
    head.rotation.x=scan?.21+.05*Math.cos(4*t):work?.14+.1*Math.sin(6*t):.045*Math.sin(2*t)
    head.rotation.z=rest?-.15:.08*Math.sin(t*2)-.08*beat
    if (ritual==='sketch' || ritual==='storybook' || pose==='study' || pose==='hologram') {
      head.rotation.x=.15+.045*Math.sin(t*4)
      head.rotation.y=.12*Math.sin(t*2.5)
    } else if (ritual==='ukulele') {
      head.rotation.z=.12*Math.sin(t*tau/1.6)
      root.rotation.z=.04*Math.sin(t*tau/.8)
    } else if (ritual==='pillow') {
      head.rotation.z=-.14+.04*Math.cos(t*tau/5)
      head.rotation.x=.12
    }
    if (pose === 'coffee') {
      const sip = Math.max(0, -Math.cos(t*tau/6))
      head.rotation.x += .16*sip
      head.rotation.z -= .09*sip
    }
    tail.rotation.z=.18*Math.sin(elapsed*3)
    crest.rotation.z=.12*Math.sin(elapsed*4)
    const blink=pose==='sleep'||(ritual==='pillow' && t%5>3.4)?.065:Math.max(.07,Math.min(1,Math.abs(elapsed%4.7-3.9)*10))
    for(const { s,eye,wing,foot } of sides){
      eye.scale.y=blink
      wing.rotation.z=s*(.14+.12*Math.sin(elapsed*3)+jump*.84+Math.abs(beat)*.94)
      wing.rotation.x=pose==='coffee'&&s===1?1.1:work?.65+s*.36*Math.sin(t*7):scan?.58:.18
      foot.position.y=-20+Math.max(0,s*beat)*5
      foot.rotation.x=s*beat*.6
    }
    sparks.forEach((spark,i)=>{
      const u=(elapsed*.62+i*.2)%1
      spark.visible=!rest && (dancing||jump>.05||i<2)
      spark.position.set((i%2?-1:1)*(39+6*Math.sin(u*5+i)),u*48-20,2)
      spark.scale.setScalar(Math.sin(u*Math.PI)*(dancing?2.1:1.2))
    })
    try {
      renderer.render(scene,camera)
      if(!presented){ presented=true;ready(true) }
    } catch { dispose() }
  }
  const resume=():void=>{
    cancelAnimationFrame(frame)
    if(shown&&!document.hidden&&!disposed)frame=requestAnimationFrame(draw)
  }
  const observer=new IntersectionObserver((entries)=>{shown=!!entries[0]?.isIntersecting;resume()})
  observer.observe(canvas)
  document.addEventListener('visibilitychange',resume)
  window.addEventListener('pointermove',pointer,{ passive:true })
  function dispose():void {
    if(disposed)return
    disposed=true
    active--
    cancelAnimationFrame(frame)
    observer.disconnect()
    window.removeEventListener('pointermove',pointer)
    document.removeEventListener('visibilitychange',resume)
    canvas.removeEventListener('webglcontextlost',dispose)
    sphere.dispose()
    paints.forEach((material)=>{material.dispose()})
    renderer.dispose()
    ready(false)
  }
  canvas.addEventListener('webglcontextlost',dispose)
  return dispose
}
