param([Parameter(Mandatory)][string]$OutputDir,[Parameter(Mandatory)][string]$GoRoot)
$ErrorActionPreference='Stop'
$dir=(Resolve-Path -LiteralPath $OutputDir).Path
$go=Join-Path $GoRoot 'bin/go.exe'
$exe=Join-Path $dir 'phoenix-private-link.exe'
$aar=Join-Path $dir 'phoenix-tailnet.aar'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$entries=@('jni/arm64-v8a/libgojni.so','jni/x86_64/libgojni.so')
$files=@($exe)
$zip=[IO.Compression.ZipFile]::OpenRead($aar)
try{
 foreach($name in $entries){
  $entry=$zip.GetEntry($name)
  if(!$entry -or $entry.Length -le 0 -or $entry.Length -gt 32MB){throw 'Invalid native library'}
  $temp=Join-Path $dir ('license-audit-'+[guid]::NewGuid().ToString()+'.so')
  [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$temp,$false)
  $files+= $temp
 }
}finally{$zip.Dispose()}
try{
 $deps=@()
 foreach($file in $files){
  $lines=& $go version -m $file
  if($LASTEXITCODE -ne 0){throw 'Cannot read native dependency receipt'}
  $count=0
  foreach($line in $lines){
   if($line -match '^\s+dep\s+(\S+)\s+(\S+)\s+(h1:\S+)'){
    $deps+=[pscustomobject]@{module=$matches[1];version=$matches[2];sum=$matches[3]};$count++
   }
  }
  if($count -lt 20){throw 'Incomplete native dependency receipt'}
 }
 $unique=@($deps|Sort-Object module,version -Unique)
 $builder=[Text.StringBuilder]::new()
 [void]$builder.AppendLine('PHOENIX private link - third-party software notices (embedded Go/Tailscale runtime).')
 [void]$builder.AppendLine('Native dependencies are pinned and verified by Go module checksums. This distribution contains the following upstream license texts.')
 foreach($dep in $unique){
  $m=& $go mod download -json ($dep.module+'@'+$dep.version)|ConvertFrom-Json
  if($LASTEXITCODE -ne 0 -or !$m.Dir -or $m.Sum -ne $dep.sum){throw ('Module receipt mismatch '+$dep.module)}
  $licenses=@(Get-ChildItem -LiteralPath $m.Dir -File|Where-Object Name -Match '^(LICENSE|COPYING|NOTICE|PATENTS|COPYRIGHT)([._-].*)?$'|Sort-Object Name)
  if(!$licenses){throw ('Missing license '+$dep.module)}
  [void]$builder.AppendLine()
  [void]$builder.AppendLine('='*72)
  [void]$builder.AppendLine($dep.module+' '+$dep.version)
  [void]$builder.AppendLine($dep.sum)
  foreach($license in $licenses){
   [void]$builder.AppendLine($license.Name)
   [void]$builder.AppendLine([IO.File]::ReadAllText($license.FullName))
  }
 }
 [void]$builder.AppendLine()
 [void]$builder.AppendLine('='*72)
 [void]$builder.AppendLine('Go standard library go1.27.5')
 foreach($name in @('LICENSE','PATENTS')){
  [void]$builder.AppendLine($name)
  [void]$builder.AppendLine([IO.File]::ReadAllText((Join-Path $GoRoot $name)))
 }
 $notice=Join-Path $dir 'THIRD-PARTY-NOTICES.txt'
 [IO.File]::WriteAllText($notice,($builder.ToString().Replace([string][char]13+[char]10,[string][char]10).TrimEnd([char]13,[char]10)+[char]10),[Text.UTF8Encoding]::new($false))
 return (Get-FileHash -LiteralPath $notice -Algorithm SHA256).Hash.ToLowerInvariant()
}finally{
 foreach($temp in $files|Where-Object {$_ -ne $exe}){
  if((Split-Path -Parent $temp)-eq $dir -and (Split-Path -Leaf $temp)-like 'license-audit-*.so'){Remove-Item -LiteralPath $temp -Force}
 }
}