export type ExpertId = 'medgemma-fast' | 'medgemma-image' | 'anatomy-segment' | 'ecg-signal' | 'ecg-image' | 'music-original'
export type ExpertModality = 'text' | 'image' | 'document' | 'ct-volume' | 'mr-volume' | 'ecg-signal'
export type ExpertIntent = 'analyze' | 'segment' | 'generate-original' | 'describe'
export type ExpertAsset = { readonly directory: string; readonly file: string; readonly bytes: number; readonly sha256: string; readonly revision: string; readonly provenance: 'publisher-sha256' | 'local-sha256' }
export type ExpertSpec = { readonly id: ExpertId; readonly backend: 'llama-cpp' | 'totalsegmentator' | 'fairseq-signals' | 'acestep-cpp'; readonly assets: readonly ExpertAsset[] }
export type ExpertAssetResult = { file: string; status: 'missing' | 'invalid' | 'verified' }
export type ExpertCapability = { expertId: ExpertId; status: 'missing' | 'downloaded' | 'qualified' | 'disabled'; assets: readonly ExpertAssetResult[] }
/** Attachment refs are opaque IDs from the Host attachment authorization layer, never paths.
 * The adapter must resolve and inspect their real contents.
 */
export type ExpertRequest = { expertId: ExpertId; intent: ExpertIntent; modality: ExpertModality; locale: string; attachments: readonly { ref: string; kind: Exclude<ExpertModality,'text'> }[] }
export type ExpertReceipt = { expertId: ExpertId; revision: string; configHash: string; inputHash: string; outputs: readonly { ref: string; sha256: string }[]; status: 'succeeded' | 'failed' | 'cancelled'; elapsedMs: number; restoration: 'restored' | 'not-required' | 'failed' }
