/** Native WebGL2 solid-shaded depth-tested renderer; Canvas2D remains the fallback.
 * No remotely loaded scripts, shader strings from the model, or unsafe textures.
 */
type Vector = readonly [number,number,number]
interface Face {
  readonly vertices: readonly Vector[]
  readonly color: string
  readonly alpha: number
  readonly smoothNormals?: readonly Vector[]
  readonly material?: {
    readonly roughness?: number
    readonly metallic?: number
    readonly clearcoat?: number
    readonly emissive?: string
  }
}
interface Bounds { readonly center: Vector; readonly radius: number }
interface Pipeline {
  readonly gl: WebGL2RenderingContext
  readonly program: WebGLProgram
  readonly buffer: WebGLBuffer
  readonly position: number
  readonly normal: number
  readonly color: number
  readonly material: number
  readonly emissive: number
  readonly center: WebGLUniformLocation | null
  readonly rotation: WebGLUniformLocation | null
  readonly distance: WebGLUniformLocation | null
  readonly pan: WebGLUniformLocation | null
  readonly projection: WebGLUniformLocation | null
  readonly light: WebGLUniformLocation | null
}
const pipelines = new WeakMap<HTMLCanvasElement,Pipeline>()
const vertexShader = `#version 300 es
precision highp float;
in vec3 aPosition;
in vec3 aNormal;
in vec4 aColor;
in vec3 aMaterial;
in vec3 aEmissive;
uniform vec3 uCenter;
uniform vec2 uRotation;
uniform float uDistance;
uniform vec2 uPan;
uniform mat4 uProjection;
uniform vec3 uLight;
out vec4 vColor;
out vec3 vNormal;
out vec3 vEye;
out vec3 vMaterial;
out vec3 vEmissive;
void main(){
  vec3 p=aPosition-uCenter;
  float cy=cos(uRotation.x),sy=sin(uRotation.x);
  float cp=cos(uRotation.y),sp=sin(uRotation.y);
  float x1=cy*p.x-sy*p.z;
  float z1=sy*p.x+cy*p.z;
  float y2=cp*p.y-sp*z1;
  float z2=sp*p.y+cp*z1;
  vEye=vec3(-x1-uPan.x,-y2-uPan.y,uDistance-z2);
  gl_Position=uProjection*vec4(-vEye,1.0);
  // Rotate the normals with the geometry. Previously the surface rotated
  // while its lighting normals remained fixed in world coordinates.
  vec3 n=aNormal;
  float nx=cy*n.x-sy*n.z;
  float nz=sy*n.x+cy*n.z;
  vNormal=normalize(vec3(nx,cp*n.y-sp*nz,sp*n.y+cp*nz));
  vColor=aColor;
  vMaterial=aMaterial;
  vEmissive=aEmissive;
}`
const fragmentShader = `#version 300 es
precision highp float;
in vec4 vColor;
in vec3 vNormal;
in vec3 vEye;
in vec3 vMaterial;
in vec3 vEmissive;
uniform vec3 uLight;
out vec4 fragColor;
void main(){
  vec3 n=normalize(vNormal);
  vec3 key=normalize(uLight);
  vec3 fill=normalize(vec3(.72,.22,-.51));
  vec3 viewDir=normalize(vEye);
  if(dot(n,viewDir)<0.0)n=-n;
  float roughness=clamp(vMaterial.x,.04,1.0);
  float metallic=clamp(vMaterial.y,0.0,1.0);
  float clearcoat=clamp(vMaterial.z,0.0,1.0);
  float diffuseKey=max(dot(n,key),0.0);
  float diffuseFill=max(dot(n,fill),0.0);
  float exponent=mix(160.0,4.0,roughness);
  float specular=pow(max(dot(n,normalize(key+viewDir)),0.0),exponent);
  float coat=pow(max(dot(n,normalize(fill+viewDir)),0.0),100.0);
  vec3 base=pow(vColor.rgb,vec3(2.2));
  vec3 reflection=mix(vec3(.04),base,metallic);
  // Analytic softboxes keep reflections stable at any resolution, offline.
  vec3 r=reflect(-viewDir,n);
  float edge=pow(1.0-clamp(dot(n,viewDir),0.0,1.0),5.0);
  float spread=roughness*roughness;
  float strip=1.0-smoothstep(.07,.13+.45*spread,abs(r.x+.55*r.y-.38));
  float sky=smoothstep(-.16-spread,.14+spread,r.y);
  vec3 studio=mix(vec3(.085,.075,.07),vec3(.54,.66,.83),sky)
    +vec3(1.28,1.24,1.17)*strip*(1.0-.78*roughness);
  vec3 fresnel=mix(reflection,vec3(1.0),edge*(1.0-.65*roughness));
  vec3 ambient=mix(vec3(.14,.115,.12),vec3(.36,.41,.49),n.y*.5+.5);
  vec3 lit=base*(ambient+vec3(.79,.74,.67)*diffuseKey+vec3(.2,.26,.34)*diffuseFill)
    *(1.0-metallic)*(1.0-fresnel)+fresnel*studio
    +reflection*specular*(1.0-roughness)*1.5
    +vec3(.24*coat+.13*edge)*clearcoat+pow(vEmissive,vec3(2.2));
  // Soft shoulder retains detail in bright metals without lifting shadows.
  vec3 excess=max(lit-.72,vec3(0.0));
  lit=min(lit,vec3(.72))+.28*excess/(excess+.28);
  fragColor=vec4(pow(max(lit,vec3(0.0)),vec3(1.0/2.2)),vColor.a);
}`

function pipeline(canvas: HTMLCanvasElement): Pipeline | undefined {
  const previous=pipelines.get(canvas)
  if(previous!==undefined)return previous
  const gl=canvas.getContext('webgl2',{ alpha:false,antialias:true })
  if(gl===null || typeof gl.createShader!=='function')return undefined
  const shader=(type:number,source:string):WebGLShader|undefined=>{
    const s=gl.createShader(type)
    if(s===null)return undefined
    gl.shaderSource(s,source)
    gl.compileShader(s)
    if(gl.getShaderParameter(s,gl.COMPILE_STATUS)!==true){gl.deleteShader(s);return undefined}
    return s
  }
  const vs=shader(gl.VERTEX_SHADER,vertexShader),fs=shader(gl.FRAGMENT_SHADER,fragmentShader)
  if(vs===undefined||fs===undefined)return undefined
  const program=gl.createProgram()
  const buffer=gl.createBuffer()
  if(program===null||buffer===null)return undefined
  gl.attachShader(program,vs);gl.attachShader(program,fs);gl.linkProgram(program)
  gl.deleteShader(vs);gl.deleteShader(fs)
  if(gl.getProgramParameter(program,gl.LINK_STATUS)!==true)return undefined
  const item:Pipeline={ gl,program,buffer,
    position:gl.getAttribLocation(program,'aPosition'),
    normal:gl.getAttribLocation(program,'aNormal'),
    color:gl.getAttribLocation(program,'aColor'),
    material:gl.getAttribLocation(program,'aMaterial'),
    emissive:gl.getAttribLocation(program,'aEmissive'),
    center:gl.getUniformLocation(program,'uCenter'),
    rotation:gl.getUniformLocation(program,'uRotation'),
    distance:gl.getUniformLocation(program,'uDistance'),
    pan:gl.getUniformLocation(program,'uPan'),
    projection:gl.getUniformLocation(program,'uProjection'),
    light:gl.getUniformLocation(program,'uLight') }
  pipelines.set(canvas,item)
  return item
}
function surfaceNormal(a:Vector,b:Vector,c:Vector):Vector{
  const u:Vector=[b[0]-a[0],b[1]-a[1],b[2]-a[2]]
  const v:Vector=[c[0]-a[0],c[1]-a[1],c[2]-a[2]]
  const x=u[1]*v[2]-u[2]*v[1],y=u[2]*v[0]-u[0]*v[2],z=u[0]*v[1]-u[1]*v[0]
  const m=Math.hypot(x,y,z)||1
  return [x/m,y/m,z/m]
}
function normalizedHexRgb(hex: string): Vector {
  return [
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255,
  ]
}
function geometry(faces:readonly Face[]):Float32Array{
  const numbers:number[]=[]
  for(const face of faces){
    const a=face.vertices[0]
    if(a===undefined)continue
    const rgb = normalizedHexRgb(face.color)
    const material=face.material
    const pbr=[material?.roughness??.72,material?.metallic??0,material?.clearcoat??0]
    const emissive=material?.emissive??'#000000'
    const emission=/^#[0-9a-f]{6}$/iu.test(emissive)
      ? normalizedHexRgb(emissive) : [0, 0, 0]
    const smooth = face.smoothNormals?.length === face.vertices.length ? face.smoothNormals : undefined
    for(let index=1;index+1<face.vertices.length;index++){
      const b = face.vertices[index], c = face.vertices[index + 1]
      if (b === undefined || c === undefined) continue
      const sa = smooth?.[0], sb = smooth?.[index], sc = smooth?.[index + 1]
      let normals: readonly [Vector, Vector, Vector]
      if (sa !== undefined && sb !== undefined && sc !== undefined) {
        normals = [sa, sb, sc]
      } else {
        const normal = surfaceNormal(a, b, c)
        normals = [normal, normal, normal]
      }
      for (const [vertex, direction] of [[a, normals[0]], [b, normals[1]], [c, normals[2]]] as const) {
        numbers.push(...vertex, ...direction, ...rgb, face.alpha, ...pbr, ...emission)
      }
    }
  }
  return new Float32Array(numbers)
}
/**
 * Draw a preview with the canvas's WebGL pipeline when available.
 * @param canvas - Canvas that receives the rendered frame.
 * @param faces - Scene faces and their render attributes.
 * @param bounds - Scene center and radius used for framing.
 * @param background - Hex RGB color used to clear the canvas.
 * @param yaw - Horizontal camera rotation in radians.
 * @param pitch - Vertical camera rotation in radians.
 * @param zoom - Camera magnification factor.
 * @param pan - Horizontal and vertical viewport displacement in CSS pixels.
 * @returns True after submitting a draw; false lets the caller use Canvas2D.
 */
export function drawWebGLScene(canvas:HTMLCanvasElement,faces:readonly Face[],
  bounds:Bounds,background:string,yaw:number,pitch:number,zoom:number,
  pan:readonly [number,number]):boolean {
  const p=pipeline(canvas)
  if(p===undefined)return false
  const { gl }=p
  const rect=canvas.getBoundingClientRect()
  const width=Math.max(1,rect.width||canvas.clientWidth||640)
  const height=Math.max(1,rect.height||canvas.clientHeight||400)
  const dpr=Math.min(2,window.devicePixelRatio||1)
  const w=Math.round(width*dpr),h=Math.round(height*dpr)
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
  gl.viewport(0,0,w,h)
  gl.clearColor(...normalizedHexRgb(background),1)
  gl.clearDepth(1)
  gl.enable(gl.DEPTH_TEST)
  gl.depthFunc(gl.LEQUAL)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA)
  gl.disable(gl.CULL_FACE)
  gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT)
  const data=geometry(faces)
  gl.useProgram(p.program)
  gl.bindBuffer(gl.ARRAY_BUFFER,p.buffer)
  gl.bufferData(gl.ARRAY_BUFFER,data,gl.DYNAMIC_DRAW)
  const stride=16*4
  const attributes: ReadonlyArray<readonly [number,number,number]> = [
    [p.position,3,0],[p.normal,3,12],[p.color,4,24],[p.material,3,40],[p.emissive,3,52],
  ]
  for(const [slot,size,offset] of attributes){
    if(slot<0)continue
    gl.enableVertexAttribArray(slot)
    gl.vertexAttribPointer(slot,size,gl.FLOAT,false,stride,offset)
  }
  const near=.05,far=Math.max(500,bounds.radius*40),f=1/Math.tan(.85/2)
  const aspect=width/height
  const projection=new Float32Array([f/aspect,0,0,0,0,f,0,0,
    0,0,(far+near)/(near-far),-1,0,0,2*far*near/(near-far),0])
  gl.uniformMatrix4fv(p.projection,false,projection)
  gl.uniform3f(p.center,...bounds.center)
  gl.uniform2f(p.rotation,yaw,pitch)
  gl.uniform1f(p.distance,bounds.radius*2.5/zoom)
  const panScale=bounds.radius*2/height
  gl.uniform2f(p.pan,pan[0]*panScale,-pan[1]*panScale)
  gl.uniform3f(p.light,-.32,.85,.42)
  gl.drawArrays(gl.TRIANGLES,0,data.length/16)
  return true
}
