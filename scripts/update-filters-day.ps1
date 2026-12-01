# Daily update of bundled filter lists for "Clean Internet" (option B:
# conversion at build time). Downloads fresh lists, rebuilds dist when
# the lists changed, and commits the update. One log line per run:
# scripts\filter-update-log.txt
$ErrorActionPreference = "Stop"
$repo = "D:\Projects\clean-internet"
Set-Location $repo

$sources = @(
  @{ name = "easylist"; url = "https://easylist.to/easylist/easylist.txt"; file = "filters\network\easylist.txt" },
  @{ name = "adguard-russian"; url = "https://filters.adtidy.org/extension/chromium/filters/1.txt"; file = "filters\network\adguard-russian.txt" }
)
$changed = $false
foreach ($s in $sources) {
  $path = Join-Path $repo $s.file
  $old = if (Test-Path $path) { (Get-FileHash $path -Algorithm SHA256).Hash } else { "" }
  $tmp = "$path.tmp"
  Invoke-WebRequest -Uri $s.url -OutFile $tmp -UseBasicParsing -TimeoutSec 60
  $new = (Get-FileHash $tmp -Algorithm SHA256).Hash
  if ($old -ne $new) { Move-Item $tmp $path -Force; $changed = $true }
  else { Remove-Item $tmp -Force }
}

if ($changed) {
  & cmd /c "npm run build >nul 2>&1"
  if ($LASTEXITCODE -eq 0) {
    git add filters/network | Out-Null
    git commit -m "Filters: daily update of source lists (dist rebuilt)" --only filters/network | Out-Null
    $names = ($sources | ForEach-Object { $_.name }) -join ", "
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm') updated+rebuilt: $names"
  } else {
    git checkout -- filters/network
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm') FAILED build, filters rolled back"
  }
} else {
  $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm') no changes"
}
Add-Content -Path (Join-Path $repo "scripts\filter-update-log.txt") -Value $line -Encoding utf8
