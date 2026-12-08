/** Read-only inventory of the machine running the PHOENIX Host. */
export interface HardwareInventorySnapshot {
  readonly observedAt: string
  readonly platform: string
  readonly architecture: string
  readonly cpuModel: string | null
  readonly logicalCores: number
  readonly availableParallelism: number
  readonly totalRamBytes: number
  readonly freeRamBytes: number
  readonly gpuNames: readonly string[] | null
  readonly fixedDiskBytes: number | null
  readonly freeDiskBytes: number | null
}
