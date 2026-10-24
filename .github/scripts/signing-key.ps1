# Optional update signing. If the UPDATE_SIGNING_KEY secret (Ed25519 private key, PEM text) is set,
# write it to a temp file and point JIV_SIGNING_KEY at it so build-installer.js writes *.sig.json.
# Otherwise do nothing: the build still succeeds, just without .sig.json files.
$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($env:UPDATE_SIGNING_KEY)) {
  Write-Host '::notice::UPDATE_SIGNING_KEY secret not set; update files will not be signed (.sig.json skipped).'
  exit 0
}
$path = Join-Path $env:RUNNER_TEMP 'update_signing_ed25519.pem'
[System.IO.File]::WriteAllText($path, ($env:UPDATE_SIGNING_KEY -replace "`r`n", "`n").Trim() + "`n")
"JIV_SIGNING_KEY=$path" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8
Write-Host 'Update signing key configured (contents not shown).'
