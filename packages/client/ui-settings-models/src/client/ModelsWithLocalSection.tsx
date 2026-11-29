import type { ReactNode } from 'react'
import type { InjectFace } from '@phoenix-ai/dsh-client-ui-slots'
import { PhoenixLocalPanel } from './PhoenixLocalPanel.tsx'
import type { PhoenixLocalModelClient } from './PhoenixLocalPanel.tsx'
import type { PhoenixLocalKey } from './phoenix-local-locales.ts'

/** Dedicated local-model page backed by the Host-owned local-runtime façade. */
export interface ModelsWithLocalSectionInjected {
  localModel: PhoenixLocalModelClient
  localT: (key: PhoenixLocalKey) => string
}

export type ModelsWithLocalSectionProps = Partial<InjectFace<ModelsWithLocalSectionInjected>>

/** Mount Phoenix Local independently of the cloud model settings. */
export function ModelsWithLocalSection(props: ModelsWithLocalSectionProps): ReactNode {
  const { localModel, localT } = props
  return (
    <>
      {localModel === undefined || localT === undefined
        ? null
        : <PhoenixLocalPanel client={localModel} t={localT} />}
    </>
  )
}
