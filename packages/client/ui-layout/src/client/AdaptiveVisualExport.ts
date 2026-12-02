import { VISUAL_KINDS, validateVisualBoard, type VisualBoard } from './AdaptiveVisualKit.ts'

/**
 * Export layout metadata only, never executable model content or connected records.
 * @param board validated visual layout to serialize
 * @returns standalone HTML prototype
 */
export function exportVisualPage(board: VisualBoard): string {
  if (!validateVisualBoard(board, board.appId, board.sectionId)) throw new Error('VISUAL_INVALID_BOARD')
  const escape = (value: string): string => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
  const content = board.widgets.map((widget) => {
    const kind = VISUAL_KINDS[widget.kind]
    return '<article class="'+widget.span+'"><span class="type">'+escape(kind.label)+'</span><h2>'+escape(widget.title)+'</h2><p>'+escape(kind.description)+'</p><div class="placeholder">Sin datos conectados</div></article>'
  }).join('\n')
  return '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><title>PHOENIX · '+escape(board.sectionId)+'</title><style>'+
    ':root{color-scheme:light dark;font:16px/1.5 system-ui,sans-serif;--paper:#fff;--ink:#202124;--muted:#62666b;--line:#e4e5e7;--surface:#f7f7f8}@media(prefers-color-scheme:dark){:root{--paper:#18191b;--ink:#f1f1f2;--muted:#a7a9ad;--line:#383a3d;--surface:#222326}}*{box-sizing:border-box}body{margin:0;background:var(--surface);color:var(--ink)}main{max-width:1100px;margin:auto;padding:clamp(16px,4vw,48px)}header{margin-bottom:28px}h1{font-size:clamp(24px,4vw,36px);letter-spacing:-.04em;margin:.25em 0}p{color:var(--muted)}section{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}article{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:20px;min-width:0;overflow-wrap:anywhere}article.full{grid-column:1/-1}h2{font-size:18px;margin:8px 0}.type{font-size:12px;color:var(--muted)}.placeholder{padding:24px 12px;border:1px dashed var(--line);border-radius:10px;text-align:center;color:var(--muted)}@media(max-width:600px){section{grid-template-columns:1fr}}'+
    '</style></head><body><main><header><span class="type">PHOENIX · APP STUDIO</span><h1>'+escape(board.sectionId)+'</h1><p>Maqueta independiente. No contiene datos ni lógica de negocio.</p></header><section aria-label="Componentes de pantalla">'+content+'</section></main></body></html>'
}
