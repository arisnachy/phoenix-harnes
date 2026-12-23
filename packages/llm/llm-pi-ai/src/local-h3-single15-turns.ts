/** Trusted user quotation extraction and strict model-authored dialogue turn shape. */
export interface Single15DialogueTurn {
  readonly speakerId:string
  readonly text:string
  readonly delivery?:string
}
export function extractSingle15RequiredLiterals(humanQuote:string):string[]{
  return [...humanQuote.matchAll(/«([^»]+)»|“([^”]+)”|"([^"\r\n]+)"/gu)].map(m=>m[1]??m[2]??m[3]??'').filter(v=>v.trim())
}
export function parseSingle15DialogueTurns(raw:unknown):Single15DialogueTurn[]{
  if(!Array.isArray(raw)||raw.length<2||raw.length>3)throw Error('Se necesitan dos o tres intervenciones breves.')
  return raw.map((value:unknown)=>{
    if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Intervencion invalida.')
    const t=value as Record<string,unknown>
    if(Object.keys(t).some(k=>!['speakerId','text','delivery'].includes(k))||typeof t.speakerId!=='string'||!t.speakerId.trim()
      ||t.speakerId.length>80||typeof t.text!=='string'||!t.text.trim()||t.text.length>500||/[<>\[\]\r\n]/u.test(t.text)
      ||t.delivery!==undefined&&(typeof t.delivery!=='string'||t.delivery.length>120))throw Error('Intervencion invalida: conserva texto y hablante sin tiempos ni marcas.')
    return { speakerId:t.speakerId,text:t.text,...(typeof t.delivery==='string'?{ delivery:t.delivery }:{}) }
  })
}
