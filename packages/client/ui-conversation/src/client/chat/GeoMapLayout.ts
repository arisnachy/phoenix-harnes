import type { GeoFeature, GeoLayer } from './GeoMap.tsx'

/** Geographic viewport fitting in projected Web Mercator space with 14% breathing room. */
export function fitGeoView(layers: readonly GeoLayer[], size: { readonly w:number; readonly h:number }):
  { lng:number; lat:number; zoom:number } {
  const points = layers.flatMap(layer => layer.features.flatMap(feature => feature.coordinates))
  if (points.length === 0) return {lng:0,lat:0,zoom:2}
  let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity
  for (const [lng,lat] of points) {
    minX=Math.min(minX,lng);maxX=Math.max(maxX,lng)
    minY=Math.min(minY,lat);maxY=Math.max(maxY,lat)
  }
  const latToY=(lat:number):number => {
    const rad=Math.max(-85,Math.min(85,lat))*Math.PI/180
    return (1-Math.log(Math.tan(Math.PI/4+rad/2))/Math.PI)/2
  }
  const mercatorYMin=latToY(maxY),mercatorYMax=latToY(minY)
  const padding=.72
  const xSpan=Math.max((maxX-minX)/360,1/(256*Math.pow(2,15)))
  const ySpan=Math.max(mercatorYMax-mercatorYMin,1/(256*Math.pow(2,15)))
  const xZoom=Math.log2(Math.max(180,size.w*padding)/(256*xSpan))
  const yZoom=Math.log2(Math.max(190,size.h*padding)/(256*ySpan))
  const zoom=Math.max(2,Math.min(16,Math.floor(Math.min(xZoom,yZoom))))
  const mercatorY=(mercatorYMin+mercatorYMax)/2
  const lat=Math.atan(Math.sinh(Math.PI*(1-2*mercatorY)))*180/Math.PI
  return {lng:(minX+maxX)/2,lat,zoom}
}

export interface GeoLegendEntry { readonly key:string; readonly label:string; readonly color:string }
/** Distinct swatches must match actual feature colors, not invented threshold labels. */
export function buildGeoLegend(layers: readonly GeoLayer[]): readonly GeoLegendEntry[] {
  const list: GeoLegendEntry[]=[]
  for (const layer of layers) {
    const distinct = new Map<string,GeoFeature[]>()
    for (const feature of layer.features) {
      const c=feature.color??(layer.kind==='heat'?'#dc6531':layer.kind==='line'?'#ea6927':'#d96a28')
      if (!distinct.has(c)) distinct.set(c,[])
      distinct.get(c)!.push(feature)
    }
    if (distinct.size <= 1) {
      const color=[...distinct.keys()][0]
      if (color) list.push({key:layer.id+':'+color,label:layer.name,color})
    } else {
      for (const [color,items] of distinct) {
        // No assumed clinical/commercial semantics: label actual sample name and count.
        list.push({key:layer.id+':'+color,label:layer.name+' · '+items.length+' ('+items[0]!.label+')',color})
      }
    }
  }
  return list.slice(0,8)
}
