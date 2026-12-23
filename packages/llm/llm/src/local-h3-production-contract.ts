/** Shared Tool schema, local planner and Host bounds for production directions.
 * Keep rich creative descriptions intact; only canonicalize harmless whitespace. */
export const H3_PRODUCTION_LIMITS={ visualStyle:800,speaker:80,voice:480,state:1000,scene:2000 } as const
type H3ProductionTextField='visualStyle'|'speaker'|'voice'
const fieldNames:Record<H3ProductionTextField,string>={
  visualStyle:'visualStyle (estilo)',speaker:'speaker (identidad)',voice:'voice (ficha de voz)',
}
export function normalizeH3ProductionText(value:unknown,field:H3ProductionTextField):string {
  const label=fieldNames[field],limit=H3_PRODUCTION_LIMITS[field]
  if(typeof value!=='string'||!value.trim())throw Error(label+': requiere texto no vacio.')
  const text=field==='speaker'?value.trim():value.replace(/[\r\n\t]+/gu,' ').trim()
  if(text.length>limit)throw Error(label+': '+text.length+' caracteres; maximo '+limit+'. Conserva la informacion esencial sin cambiarla.')
  if(/[<>\[\]\u0000-\u001f\u007f]/u.test(text))throw Error(label+': usa texto descriptivo sin etiquetas ni caracteres de control.')
  return text
}
