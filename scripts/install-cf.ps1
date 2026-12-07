#!/usr/bin/env pwsh
<#
.SYNOPSIS
  SubFlow CF Automated Windows Installer Bootstrapper
  Downloads/updates gm0682020-hue/subflow-cf, ensures Node.js >= 22 + Git, and runs @subflow/installer.
#>
$ErrorActionPreference = 'Stop'

$RepoUrl = if ($env:SUBFLOW_REPO_URL) { $env:SUBFLOW_REPO_URL } else { 'https://github.com/gm0682020-hue/subflow-cf.git' }
$Branch = if ($env:SUBFLOW_BRANCH) { $env:SUBFLOW_BRANCH } else { 'main' }
$TargetDir = if ($env:SUBFLOW_DIR) { $env:SUBFLOW_DIR } else { Join-Path (Get-Location) 'subflow-cf' }

function Refresh-SessionPath {
  $machinePath = [System.Environment]::GetEnvironmentVariable('Path', 'Machine')
  $userPath = [System.Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = @($machinePath, $userPath) -join ';'
}

function Ensure-Command([string]$Cmd, [string]$WingetId) {
  if (Get-Command $Cmd -ErrorAction SilentlyContinue) {
    return $true
  }
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if (-not $winget) {
    return $false
  }
  Write-Host "Installing $Cmd via winget ($WingetId)..."
  & winget install -e --id $WingetId --accept-package-agreements --accept-source-agreements
  Refresh-SessionPath
  return [bool](Get-Command $Cmd -ErrorAction SilentlyContinue)
}

if (-not (Ensure-Command 'git' 'Git.Git')) {
  Write-Error 'Git is required. Install Git from https://git-scm.com/downloads and re-run.'
  exit 1
}

$nodeOk = $false
if (Get-Command node -ErrorAction SilentlyContinue) {
  $ver = (& node -p "Number(process.versions.node.split('.')[0])")
  if ([int]$ver -ge 22) { $nodeOk = $true }
}
if (-not $nodeOk) {
  if (-not (Ensure-Command 'node' 'OpenJS.NodeJS.LTS')) {
    Write-Error 'Node.js >= 22 is required. Install from https://nodejs.org/ and re-run.'
    exit 1
  }
}

$InsideRepo = (Test-Path (Join-Path (Get-Location) 'packages\worker\wrangler.jsonc')) -and (Test-Path (Join-Path (Get-Location) 'package.json'))
$WorkDir = if ($InsideRepo) { (Get-Location).Path } else { $TargetDir }

if (-not $InsideRepo) {
  if (-not (Test-Path $WorkDir)) {
    Write-Host "Cloning $RepoUrl -> $WorkDir..."
    & git clone --branch $Branch --depth 1 $RepoUrl $WorkDir
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }
}

Push-Location $WorkDir
try {
  if (-not (Test-Path 'node_modules\wrangler\bin\wrangler.js')) {
    Write-Host 'Installing workspace dependencies...'
    & npm ci
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }
  & npm run build --workspace=@subflow/installer
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  & node packages\installer\dist\cli.js --dir $WorkDir @args
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
