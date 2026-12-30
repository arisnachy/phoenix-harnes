/** Produce an isolated preview document shared with the independent browser playtest. */
export function sandboxDocument(
  html: string, executable: boolean, gameDiagnostics = false, allowExternalImages = false, website = false,
): string {
  // Static HTML previews cannot execute script, so allowing image fetches gives
  // them the same visual fidelity as opening the document directly without
  // granting the document any parent/app authority. Executable mini-apps keep
  // outbound image requests blocked because script-created <img> requests could
  // otherwise become a network exfiltration channel around connect-src 'none'.
  const imageSources = website || gameDiagnostics || executable && !allowExternalImages
    ? 'img-src data: blob:'
    : 'img-src data: blob: https: http:'
  const csp = [
    "default-src 'none'",
    imageSources,
    'media-src data: blob:',
    'font-src data:',
    "style-src 'unsafe-inline'",
    "script-src 'unsafe-inline'",
    "connect-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ') + ';'
  // External scripts intentionally cannot load inside the isolated srcDoc.
  // Explain this *in the visible artifact* when a chart depends on such a
  // resource; a blank canvas otherwise looks like an apparently successful job.
  const remoteChartDependency = /<script\b[^>]*\bsrc\s*=/iu.test(html)
    && /<canvas\b|chart(?:\.js)?|plotly|echarts|apexcharts|gr[aá]fica/iu.test(html)
  const dependencyNotice = remoteChartDependency
    ? '<p role="alert" style="margin:0 0 12px;padding:12px 14px;border:1px solid #dfba7e;'
      + 'border-radius:10px;background:#fff8eb;color:#533e22;line-height:1.45">'
      + 'Esta gráfica HTML utiliza una biblioteca externa bloqueada por seguridad. '
      + 'Para verla en Phoenix, genera una gráfica nativa con phoenix_visualize, '
      + 'o crea una versión HTML completamente autónoma, sin CDN.</p>'
    : ''
  const head = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html)?.[1] ?? ''
  const gameHtmlAttrs = gameDiagnostics || website ? /<html\b([^>]*)>/i.exec(html)?.[1] ?? '' : ''
  const gameBodyAttrs = gameDiagnostics || website ? /<body\b([^>]*)>/i.exec(html)?.[1] ?? '' : ''
  const body = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html)?.[1] ?? html
  // Isolated iframe documents cannot inherit Phoenix theme CSS custom properties.
  // Reconcile genuine forms with the Host palette, without touching games or art.
  const themedForm = !gameDiagnostics && !website && /<(?:form|input|select|textarea|fieldset)\b/i.test(html)
  // Low-specificity defaults for generated documents and widgets; authored CSS wins.
  const documentStyle = !gameDiagnostics
    ? '<style data-phoenix-document-defaults="true">'
      + ':root{color-scheme:light dark;font-family:system-ui,sans-serif;overflow:auto;scrollbar-width:thin}'
      + ':where(body){line-height:1.55;overflow-wrap:anywhere}'
      + ':where(main,article,section){min-width:0;max-width:100%;box-sizing:border-box}'
      + ':where(h1,h2,h3){line-height:1.25;letter-spacing:-.02em}'
      + ':where(h1){font-size:1.5rem}:where(h2){font-size:1.2rem}'
      + ':where(img,svg,video,canvas){max-width:100%;height:auto}'
      + ':where(table){width:100%;border-collapse:collapse;font-size:.9rem}'
      + ':where(th,td){text-align:start;padding:.6rem;border-bottom:1px solid light-dark(#e4e4e7,#414145)}'
      + ':where(button,input,select,textarea){font:inherit;max-width:100%;box-sizing:border-box}'
      + ':where(button){cursor:pointer}:where(pre){overflow:auto;white-space:pre-wrap}'
      + ':where(details){padding-block:.4rem}:where(summary){cursor:pointer}'
      + '</style>'
    : ''
  const themeStyle = themedForm
    ? '<style data-phoenix-form-theme="true">'
      + ':root{--phoenix-ui-bg:#faf8f5;--phoenix-ui-surface:#fcfaf7;--phoenix-ui-muted:#f2ede7;'
      + '--phoenix-ui-text:#292420;--phoenix-ui-secondary:#746961;--phoenix-ui-border:#dfd6ce;'
      + '--phoenix-ui-accent:#ea5b22;--phoenix-ui-scheme:light;color-scheme:var(--phoenix-ui-scheme)}'
      + '@media(prefers-color-scheme:dark){:root{--phoenix-ui-bg:#1d1b1a;'
      + '--phoenix-ui-surface:#282523;--phoenix-ui-muted:#332e2b;--phoenix-ui-text:#f4eee8;'
      + '--phoenix-ui-secondary:#c5b7a9;--phoenix-ui-border:#514840;--phoenix-ui-accent:#f39a5c;--phoenix-ui-scheme:dark;color-scheme:var(--phoenix-ui-scheme)}}'
      + 'html,body{background:var(--phoenix-ui-bg)!important;color:var(--phoenix-ui-text)!important}'
      + 'body{padding:clamp(12px,2.2vw,22px)!important;line-height:1.5}'
      + 'body :where(main,article,section,form,header,footer,[class*="card"],[class*="panel"],'
      + '[class*="hero"],[class*="intro"],[class*="container"]){'
      + 'background-color:var(--phoenix-ui-surface)!important;color:var(--phoenix-ui-text)!important;'
      + 'border-color:var(--phoenix-ui-border)!important;box-shadow:none!important}'
      + 'body :where([class*="notice"],[class*="info"],[class*="hint"]){'
      + 'background-color:var(--phoenix-ui-muted)!important;border-color:var(--phoenix-ui-border)!important}'
      + 'body :where(h1,h2,h3,h4,label,legend){color:var(--phoenix-ui-text)!important}'
      + 'body :where(p,small){color:var(--phoenix-ui-secondary)!important}'
      + 'body :where(input:not([type=checkbox]):not([type=radio]):not([type=range]),textarea,select){'
      + 'box-sizing:border-box;max-width:100%;min-height:40px;border-radius:11px!important;'
      + 'border:1px solid var(--phoenix-ui-border)!important;background:var(--phoenix-ui-surface)!important;'
      + 'color:var(--phoenix-ui-text)!important;padding:9px 12px;font:inherit!important}'
      + 'body :where(input[type=checkbox],input[type=radio],input[type=range]){'
      + 'accent-color:var(--phoenix-ui-accent)!important}'
      + 'body :where(button,[role=button]){border-radius:11px!important;'
      + 'border:1px solid var(--phoenix-ui-border)!important;'
      + 'background:var(--phoenix-ui-muted)!important;color:var(--phoenix-ui-text)!important;'
      + 'font:inherit!important;min-height:38px;cursor:pointer}'
      + 'body :where(button,[role=button]):hover{border-color:var(--phoenix-ui-accent)!important}'
      + 'body :where(button,input,select,textarea,[role=button]):focus-visible{'
      + 'outline:2px solid var(--phoenix-ui-accent)!important;outline-offset:2px!important}'
      + 'body :where(table){width:100%;border-collapse:collapse;color:var(--phoenix-ui-text)}'
      + 'body :where(th,td){border-bottom:1px solid var(--phoenix-ui-border)!important;padding:8px}'
      + 'body :where(th){background:var(--phoenix-ui-muted)!important}'
      + '@media(max-width:600px){body{padding:10px!important}body :where(main,article,section){max-width:100%}}'
      + '</style>'
    : ''
  // Theme updates carry palette values only. The opaque-origin iframe does not
  // acquire access to parent DOM, accounts, tools, cookies or credentials.
  const themeBridge = themedForm
    ? '<script>(function(){var names={bg:1,surface:1,muted:1,text:1,secondary:1,border:1,accent:1,scheme:1};'
      + 'window.addEventListener("message",function(event){if(event.source!==parent)return;'
      + 'var packet=event.data;if(!packet||packet.type!=="phoenix-artifact-theme"||!packet.colors)return;'
      + 'Object.keys(names).forEach(function(name){var color=packet.colors[name];'
      + 'if(typeof color==="string"&&color.length<160&&color.length>0)'
      + 'document.documentElement.style.setProperty("--phoenix-ui-"+name,color)})})})()<\/script>'
    : ''
  const runtimeErrors = gameDiagnostics
    ? '<script>(function(){function alertGame(reason){function display(){if(!document.body)return;var p=document.createElement("p");p.setAttribute("role","alert");p.setAttribute("data-phoenix-game-error","true");p.style.cssText="padding:12px;background:#461e26;color:#fff;border:2px solid #eb7688;border-radius:8px";p.textContent="Game Studio: error al ejecutar el juego ("+String(reason).slice(0,180)+"). Revisa el script, los recursos y la consola. El manifiesto JSON no causa por sí solo este error.";document.body.insertBefore(p,document.body.firstChild)}if(document.body)display();else document.addEventListener("DOMContentLoaded",display,{once:true})}window.addEventListener("error",function(e){alertGame(e.message||"JavaScript error")});window.addEventListener("unhandledrejection",function(e){alertGame(e.reason&&e.reason.message||"unhandled rejection")})})()<\/script>'
    : ''
  // Failed calculation handlers must not silently masquerade as a working app.
  // Run this only inside script-capable, isolated HTML forms (not static docs).
  const formRuntimeErrors = themedForm && executable
    ? '<script>(function(){var shown=0;function report(reason){if(shown++>2)return;'
      + 'function display(){if(!document.body)return;var notice=document.createElement("p");'
      + 'notice.setAttribute("role","alert");notice.setAttribute("data-phoenix-form-error","true");'
      + 'notice.style.cssText="padding:10px;border:1px solid #bd6439;border-radius:10px";'
      + 'notice.textContent="No se pudo ejecutar el cálculo: "+String(reason).slice(0,180);'
      + 'document.body.prepend(notice)}'
      + 'if(document.body)display();else document.addEventListener("DOMContentLoaded",display,{once:true})}'
      + 'window.addEventListener("error",function(e){report(e.message||"JavaScript error")});'
      + 'window.addEventListener("unhandledrejection",function(e){'
      + 'report(e.reason&&e.reason.message||"unhandled rejection")})})()<\/script>'
    : ''
  const heightReporter = '<script>(function(){function height(){var root=document.documentElement,body=document.body;return Math.max(root?root.scrollHeight:0,root?root.offsetHeight:0,body?body.scrollHeight:0,body?body.offsetHeight:0,1)}function report(){parent.postMessage({type:\'phoenix-artifact-height\',height:height()},\'*\')}if(window.ResizeObserver){var ro=new ResizeObserver(report);ro.observe(document.documentElement);if(document.body)ro.observe(document.body)}new MutationObserver(report).observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});window.addEventListener(\'load\',report);window.addEventListener(\'resize\',report);report()})()<\/script>'
  const layoutStyle = '<style>html,body{margin:0;padding:0;min-height:0;height:auto;font-family:system-ui,sans-serif}body{padding:16px;box-sizing:border-box}</style>'
  const gameStyle = '<style>html,body{margin:0;padding:0;box-sizing:border-box}</style>'
  const headPrefix = '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta http-equiv="Content-Security-Policy" content="' + csp + '">'
  if (website) {
    // Site previews retain authored branding, layout, semantic attributes and
    // styles; unlike clinical mini-apps, the Host palette must not replace them.
    return '<!doctype html><html' + gameHtmlAttrs + '><head>' + headPrefix + head + '</head><body'
      + gameBodyAttrs + '>' + body + heightReporter + '</body></html>'
  }
  if (gameDiagnostics) {
    return `<!doctype html><html${gameHtmlAttrs}><head>${headPrefix}${runtimeErrors}${gameStyle}${head}</head><body${gameBodyAttrs}>${dependencyNotice}${body}${heightReporter}</body></html>`
  }
  return `<!doctype html><html><head>${headPrefix}${formRuntimeErrors}${documentStyle}${head}${layoutStyle}${themeStyle}</head><body>${dependencyNotice}${body}${themeBridge}${heightReporter}</body></html>`
}
