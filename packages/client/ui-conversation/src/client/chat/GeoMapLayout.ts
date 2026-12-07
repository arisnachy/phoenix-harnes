import type { GeoFeature, GeoLayer } from './GeoMap.tsx'

/**
 * Fits the visible feature coordinates in Web Mercator with padding around the bounds.
 * @param layers - Layers whose visible feature coordinates contribute to the bounds.
 * @param size - Available viewport width and height in CSS pixels.
 * @returns Center longitude and latitude plus the fitted integer zoom.
 */
export function fitGeoView(layers: readonly GeoLayer[], size: { readonly w:number; readonly h:number }):
{ lng:number; lat:number; zoom:number } {
  const points = layers.flatMap(layer => layer.features.flatMap(feature => feature.coordinates))
  if (points.length === 0) return { lng:0,lat:0,zoom:2 }
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1])
  const minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys)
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
  return { lng:(minX+maxX)/2,lat,zoom }
}

/** One legend swatch with a stable key, display label and feature color. */
export interface GeoLegendEntry { readonly key:string; readonly label:string; readonly color:string }
/**
 * Builds swatches from actual feature colors without inferring threshold semantics.
 * @param layers - Layers and features shown in the map.
 * @returns Up to eight labeled swatches in the displayed layer order.
 */
export function buildGeoLegend(layers: readonly GeoLayer[]): readonly GeoLegendEntry[] {
  const list: GeoLegendEntry[]=[]
  for (const layer of layers) {
    const distinct = new Map<string,GeoFeature[]>()
    for (const feature of layer.features) {
      const c=feature.color??(layer.kind==='heat'?'#dc6531':layer.kind==='line'?'#ea6927':'#d96a28')
      const swatch = distinct.get(c)
      if (swatch === undefined) distinct.set(c, [feature])
      else swatch.push(feature)
    }
    if (distinct.size <= 1) {
      const color=[...distinct.keys()][0]
      if (color) list.push({ key:layer.id+':'+color,label:layer.name,color })
    } else {
      for (const [color,items] of distinct) {
        // No assumed clinical/commercial semantics: label actual sample name and count.
        const sample = items[0]
        if (sample !== undefined) list.push({ key:layer.id+':'+color,label:layer.name+' · '+items.length+' ('+sample.label+')',color })
      }
    }
  }
  return list.slice(0,8)
}
