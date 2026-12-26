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

/** Physical actions between/while native vocal events, in exact playback order. */
export function parseSingle15DialogueBeats(raw:unknown,turns:readonly Single15DialogueTurn[]):string[]{
  if(!Array.isArray(raw)||raw.length!==turns.length*2+1||raw.some(v=>typeof v!=='string'||!v.trim()||v.length>800
    ||/[<>@\[\]\r\n]/u.test(v)||turns.some(t=>v.includes(t.text))))throw Error('Escribe dialogueBeats en orden: apertura, acción durante frase, pausa/reacción, acción durante la siguiente frase y cierre, sin diálogo ni marcas internas.')
  return raw.map(v=>v.trim())
}
