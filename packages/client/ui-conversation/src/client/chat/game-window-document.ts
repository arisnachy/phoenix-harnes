function escapeHtmlAttribute(value: string): string {
  return value.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;').replace(/</gu, '&lt;')
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
}

/** Construct exactly the unprivileged external game viewer document. */
export function gameWindowDocument(title: string, sandboxedHtml: string): string {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtmlText(title)}</title><style>html,body{margin:0;width:100%;height:100%;background:#101018}iframe{display:block;width:100%;height:100%;border:0}</style></head><body><iframe title="${escapeHtmlAttribute(title)}" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escapeHtmlAttribute(sandboxedHtml)}"></iframe></body></html>`
}
