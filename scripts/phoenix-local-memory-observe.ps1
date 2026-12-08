[CmdletBinding()]
param(
    [ValidateRange(1, 300)][int]$Samples = 1,
    [ValidateRange(1, 120)][int]$IntervalSeconds = 5
)

$ErrorActionPreference = 'Stop'
$computer = Get-CimInstance Win32_ComputerSystem
$settings = Get-CimInstance Win32_PageFileSetting | Select-Object Name, InitialSize, MaximumSize
$configuredFiles = Get-ItemPropertyValue -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management' -Name PagingFiles
$drives = @(Get-PhysicalDisk -ErrorAction SilentlyContinue | Select-Object MediaType, Size, HealthStatus)
$adapters = @(Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM)
$nvidia = Get-Command nvidia-smi -ErrorAction SilentlyContinue
$observations = [Collections.Generic.List[object]]::new()

for ($sample = 0; $sample -lt $Samples; $sample++) {
    $mem = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
    $disks = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'"
    $paging = @(Get-CimInstance Win32_PageFileUsage | Select-Object Name, AllocatedBaseSize, CurrentUsage, PeakUsage)
    $gpu = @()
    if ($null -ne $nvidia) {
        $gpu = @(& $nvidia.Source --query-gpu=index,memory.total,memory.used,memory.free --format=csv,noheader,nounits | ForEach-Object {
            if ($_ -match '^([0-9]+),\s*([0-9]+),\s*([0-9]+),\s*([0-9]+)$') {
                @{ index = [int]$Matches[1]; totalMiB = [int]$Matches[2]; usedMiB = [int]$Matches[3]; freeMiB = [int]$Matches[4] }
            }
        })
    }
    $observations.Add([ordered]@{
        timeUtc = [DateTime]::UtcNow.ToString('o')
        ramAvailableBytes = $mem.AvailableBytes
        commitBytes = $mem.CommittedBytes
        commitLimitBytes = $mem.CommitLimit
        commitAvailableBytes = [Math]::Max([double]0, [double]$mem.CommitLimit - [double]$mem.CommittedBytes)
        pageFaultsPerSecond = $mem.PageFaultsPersec
        hardPageReadsPerSecond = $mem.PageReadsPersec
        pagesReadPerSecond = $mem.PagesInputPersec
        pageFilesMiB = $paging
        diskReadBytesPerSecond = $disks.DiskReadBytesPersec
        diskWriteBytesPerSecond = $disks.DiskWriteBytesPersec
        diskQueueLength = $disks.CurrentDiskQueueLength
        nvidiaVramMiB = $gpu
        processes = @(Get-Process -Name node, ollama, llama-server -ErrorAction SilentlyContinue |
            Select-Object ProcessName, Id, WorkingSet64, PrivateMemorySize64, CPU)
    })
    if ($sample + 1 -lt $Samples) { Start-Sleep -Seconds $IntervalSeconds }
}

[ordered]@{
    totalPhysicalRamBytes = $computer.TotalPhysicalMemory
    automaticPageFile = $computer.AutomaticManagedPagefile
    configuredPageFiles = @($configuredFiles)
    pageFileSettingsMiB = @($settings)
    physicalDisks = $drives
    windowsAdvertisedAdapterRam = $adapters
    observations = $observations.ToArray()
} | ConvertTo-Json -Depth 7
