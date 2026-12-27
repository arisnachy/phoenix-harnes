import { HarnessError } from '@phoenix-ai/dsh-llm'
import { validateNgStateContract } from './local-h3-ng-continuity.js'

/**
 * Contrato común de continuidad para TODAS las rutas de producción MiniMax H3
 * (standalone, legacy, Niko, NG, series, episodios, continuaciones y reanudaciones).
 * La calificación del perfil sólo elige el motor de render; estas garantías aplican
 * sin depender de la duración ni de la calificación. Un cambio de cámara puede pedir
 * una referencia y un ángulo distintos, pero nunca autoriza un cambio físico injustificado;
 * un cambio narrativo exige una transición explícita.
 */

/** Superconjunto canónico de marcas de corte/cambio narrativo compartido por todas las
 * rutas. Legacy y Niko duplicaban antes esta heurística con expresiones regulares divergentes. */
export const CANONICAL_CUT_MARKER=new RegExp(
  String.raw`^\s*(?:\[(?:cut|scene change)\]\s*|`
  +String.raw`(?:hard\s+)?(?:cut\s+to|corte\s+a|cambio\s+de\s+escena)\b\s*[:–—-]?\s*)`,
  'iu')

const ELLIPSIS=new RegExp(
  String.raw`\b(?:elipsis|ellipsis|time[-\s]?skip|salto\s+de\s+tiempo|m[aá]s\s+tarde|later\s+on|afterwards|the\s+following|`
  +String.raw`(?:horas?|d[ií]as?|semanas?|meses?|a[nñ]os?)\s+(?:despu[eé]s|`
  +String.raw`m[aá]s|later)|(?:hours?|days?|weeks?|months?|years?)\s+later)\b`,
  'u')
const FLASHBACK=new RegExp(
  String.raw`\b(?:flashbacks?|remezcla|recuerdos?|recall|a[nñ]os?\s+(?:atr[aá]s|antes)|`
  +String.raw`tiempos\s+atr[aá]s|cuando\s+era|en\s+el\s+pasado|years?\s+(?:before|earlier))\b`,
  'u')

const tagValue=(scene:string,tag:string)=>[...scene.matchAll(new RegExp('\\['+tag+':\\s*([^\\]\\r\\n]+)\\]','giu'))][0]?.[1]?.trim()

export interface SceneContinuityMarkers {
  cut:boolean
  sceneChange:boolean
  transition?:string
  stateIn?:string
  stateOut?:string
}

export function parseContinuityMarkers(scene:string):SceneContinuityMarkers{
  const transition=tagValue(scene,'transition'),stateIn=tagValue(scene,'state-in'),stateOut=tagValue(scene,'state-out')
  return {
    cut:CANONICAL_CUT_MARKER.test(scene),
    sceneChange:/\[scene change\]/iu.test(scene),
    ...(transition!==undefined?{ transition }:{}),
    ...(stateIn!==undefined?{ stateIn }:{}),
    ...(stateOut!==undefined?{ stateOut }:{}),
  }
}

/** Clasificación de continuidad de seis vías por frontera. 'camera-cut' conserva la
 * libertad de referencia y ángulo; nunca autoriza cambiar el estado físico del mundo. */
export type ContinuityBoundaryKind='first-shot'|'continuous'|'camera-cut'|'scene-change'|'ellipsis'|'flashback'

export interface ContinuityBoundary {
  from:number
  to:number
  ordinal:number
  kind:ContinuityBoundaryKind
  continuation:boolean
}

export interface ContinuityContractReceipt {
  verification:'authored-state-contract'|'deterministic-guard'
  boundaries:ContinuityBoundary[]
}

export function classifyContinuity(scenes:readonly string[]):ContinuityBoundary[]{
  return scenes.map((scene,index)=>{
    if(index===0)return { from:0,to:0,ordinal:1,kind:'first-shot' as const,continuation:false }
    const markers=parseContinuityMarkers(scene)
    const transition=markers.transition??''
    const kind:ContinuityBoundaryKind=markers.sceneChange
      ?FLASHBACK.test(transition)?'flashback'
        :ELLIPSIS.test(transition)?'ellipsis'
          :'scene-change'
      :markers.cut?'camera-cut':'continuous'
    return { from:index-1,to:index,ordinal:index+1,kind,continuation:kind==='continuous' }
  })
}

const publicError=(detail:string)=>new HarnessError('Area de mejora antes de generar: '+detail+' Corrige el plan de las tomas sin cambiar la historia, referencias ni dialogo literal; vuelve a llamar a la herramienta, sin preguntarle al usuario.', 'PHOENIX_H3_PREFLIGHT_SEMANTIC')

/** Contrato común de toda ruta. Las comprobaciones estructurales siempre corren; cuando
 * existen marcas de estado authored corre el validador NG estricto (implementación única,
 * sin duplicar). `stateEquality:false` queda reservado para las rutas NG cuyo split editorial
 * 24/60 delega la igualdad de endpoints en el revisor local del Host. */
export function assertSharedContinuityGuards(scenes:readonly string[],options?:{ stateEquality?:boolean }):ContinuityContractReceipt{
  if(!scenes.length)throw publicError('El plan no tiene tomas.')
  const markers=scenes.map(scene=>parseContinuityMarkers(scene))
  markers.forEach((marker,index)=>{
    if(index>0&&!marker.cut&&/\[(?:cut|scene change)\]/iu.test(scenes[index]??''))
      throw publicError('Toma '+String(index+1)+': coloca [cut] o [scene change] al inicio, antes de [cast] y [anchor]; no se admite como continuacion latente.')
    if(marker.sceneChange&&!marker.transition)throw publicError('Toma '+(index+1)+': un cambio narrativo necesita [transition: elipsis o traslado motivado]. La continuidad no depende de la calificacion del perfil ni de la duracion.')
  })
  const authored=markers.some(marker=>marker.stateIn||marker.stateOut)
  if(authored)validateNgStateContract(scenes,options?.stateEquality!==false)
  return { verification:authored?'authored-state-contract':'deterministic-guard',boundaries:classifyContinuity(scenes) }
}
