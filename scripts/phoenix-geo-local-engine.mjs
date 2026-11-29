/** Explicit, on-demand OSRM provisioning for PHOENIX. No external route service.
 * Requires an existing Docker installation and a user-provided licensed OSM PBF extract.
 * Does not install Docker or delete/rewrite an existing dataset. */
import { spawnSync } from 'node:child_process'
import { mkdirSync, copyFileSync, existsSync, constants, statSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { homedir } from 'node:os'
const IMAGE = 'ghcr.io/project-osrm/osrm-backend:v5.27.1'
const NAME = 'phoenix-geo-osrm'
const PORT = 17891
const command = process.argv[2] || 'doctor'
const args = process.argv.slice(3)
function option(name, fallback) {
  const index = args.indexOf(name)
  if (index < 0) return fallback
  if (!args[index+1] || args[index+1].startsWith('--')) throw new Error(name + ' requiere un valor.')
  return args[index+1]
}
const dir = resolve(option('--data-dir', join(homedir(), '.phoenix', 'geo', 'osrm')))
const mount = 'type=bind,source=' + dir + ',target=/data'
function docker(argv, timeout = 120000) {
  const r = spawnSync('docker', argv, {shell:false,stdio:'inherit',timeout,windowsHide:true})
  if (r.error || r.status !== 0) throw new Error('Docker no completó ' + argv[0] + ': ' + (r.error?.message ?? r.status))
}
async function doctor() {
  const dockerVersion = spawnSync('docker',['version','--format','{{.Server.Version}}'],{encoding:'utf8',timeout:10000,windowsHide:true})
  let routeReady = false
  let responseCode = null
  try {
    const r = await fetch('http://127.0.0.1:'+PORT+'/nearest/v1/driving/-70.704,19.45?number=1',{signal:AbortSignal.timeout(4000),redirect:'error'})
    const d = await r.json()
    responseCode = typeof d.code === 'string' ? d.code : null
    routeReady = r.ok && d.code === 'Ok' && Array.isArray(d.waypoints) && d.waypoints.length > 0
  } catch { /* no verified service */ }
  console.log(JSON.stringify({schema:'phoenix.geo.local-engine.v1', engine:'OSRM', image:IMAGE,
    dockerReady:dockerVersion.status===0, graphPresent:existsSync(join(dir,'region.osrm.partition')),
    endpoint:'http://127.0.0.1:'+PORT, sample:'Santiago de los Caballeros nearest-road query',
    sampleRoadAvailable:routeReady, responseCode, coverageCertified:false, trafficLive:false},null,2))
  process.exitCode = routeReady ? 0 : 1
}
async function main(){
  if (dir.includes(',')) throw new Error('El directorio no puede contener comas.')
  if (command === 'doctor') return doctor()
  if (command === 'prepare') {
    const pbf = option('--pbf', '')
    if (!pbf || !pbf.toLowerCase().endsWith('.osm.pbf') || !statSync(resolve(pbf)).isFile()) throw new Error('prepare requiere --pbf con un extracto regional .osm.pbf.')
    mkdirSync(dir,{recursive:true})
    const input = join(dir,'region.osm.pbf')
    if (existsSync(input) || existsSync(join(dir,'region.osrm.partition'))) throw new Error('Ya existe un dataset. Usa otro --data-dir; no se sobrescribe el anterior.')
    copyFileSync(resolve(pbf),input,constants.COPYFILE_EXCL)
    for(const step of [['osrm-extract','-p','/opt/car.lua','/data/region.osm.pbf'],['osrm-partition','/data/region.osrm'],['osrm-customize','/data/region.osrm']]) {
      docker(['run','--rm','--mount',mount,IMAGE,...step],3600000)
    }
    console.log('Grafo preparado. Ejecuta start y luego doctor para verificar la consulta real.')
  } else if (command === 'start') {
    if (!existsSync(join(dir,'region.osrm.partition'))) throw new Error('Grafo no preparado; ejecuta prepare primero.')
    docker(['run','-d','--name',NAME,'--restart','unless-stopped','-p','127.0.0.1:'+PORT+':5000','--mount',mount+',readonly',IMAGE,'osrm-routed','--algorithm','mld','/data/region.osrm'])
    console.log('Contenedor solicitado; doctor comprueba disponibilidad real.')
  } else if (command === 'stop') docker(['stop',NAME])
  else if (command === 'resume') docker(['start',NAME])
  else throw new Error('Uso: doctor | prepare --pbf ARCHIVO [--data-dir DIR] | start [--data-dir DIR] | stop | resume')
}
main().catch(error=>{console.error(error instanceof Error ? error.message : String(error));process.exitCode=2})
