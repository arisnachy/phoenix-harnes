import { useState } from 'react'
import type { ProviderMark } from './presentation.ts'
import { providerInitial } from './presentation.ts'
import css from './ModelSelect.module.css'

/** Only bundled assets are accepted here; no remote icon requests or injected markup. */
export function BrandGlyph({ mark, name }: { mark: ProviderMark | undefined; name: string }) {
  const [failedAsset, setFailedAsset] = useState<string | undefined>(undefined)
  if (mark?.asset !== undefined && failedAsset !== mark.asset) {
    const asset = mark.asset
    return <img className={css.providerLogoMark} data-provider-mark={mark.slug}
      src={asset} alt="" aria-hidden="true" onError={() => setFailedAsset(asset)} />
  }
  if (mark !== undefined && mark.path !== '') {
    return <svg className={css.providerLogoMark} data-provider-mark={mark.slug}
      viewBox="0 0 24 24" aria-hidden="true" style={{ color: '#' + mark.hex }}>
      <path d={mark.path} transform={mark.transform} fill="currentColor" />
    </svg>
  }
  return <span className={css.providerLogoFallback} aria-hidden="true" data-brand-fallback="monogram">{providerInitial(name)}</span>
}
