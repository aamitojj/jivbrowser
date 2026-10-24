# Locates makensis.exe (NSIS 3.x) on the runner, installing it with Chocolatey if needed,
# and exports MAKENSIS for scripts/build-installer.js.
$ErrorActionPreference = 'Stop'
function Find-Makensis {
  $cmd = Get-Command makensis -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($p in @("${env:ProgramFiles(x86)}\NSIS\makensis.exe", "$env:ProgramFiles\NSIS\makensis.exe")) {
    if (Test-Path $p) { return $p }
  }
  return $null
}
$m = Find-Makensis
if (-not $m) {
  Write-Host 'makensis not found; installing NSIS via Chocolatey'
  choco install nsis -y --no-progress | Out-Host
  $m = Find-Makensis
}
if (-not $m) { throw 'makensis.exe not found after installing NSIS' }
& $m -VERSION
"MAKENSIS=$m" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8
