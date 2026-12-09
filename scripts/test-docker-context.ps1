$ErrorActionPreference = 'Stop'
$repository = Split-Path -Parent $PSScriptRoot
$endpoint = 'npipe:////./pipe/dockerDesktopLinuxEngine'
$engine = & docker --host $endpoint version --format '{{.Server.Os}}'
if ($LASTEXITCODE -ne 0 -or $engine -ne 'linux') {
    throw 'Docker context inspection requires a running local Docker Desktop Linux engine.'
}

$root = Join-Path ([IO.Path]::GetTempPath()) ('agnivision-docker-context-' + [guid]::NewGuid())
$context = Join-Path $root 'context'
$export = Join-Path $root 'export'
[IO.Directory]::CreateDirectory((Join-Path $context 'backend/data/historical_firms')) | Out-Null
[IO.Directory]::CreateDirectory((Join-Path $context 'data')) | Out-Null

Copy-Item -LiteralPath (Join-Path $repository '.dockerignore') -Destination $context
$backendIgnore = Join-Path $repository 'Dockerfile.backend.dockerignore'
if (Test-Path -LiteralPath $backendIgnore) {
    Copy-Item -LiteralPath $backendIgnore -Destination (Join-Path $context 'Dockerfile.dockerignore')
}

$markers = [ordered]@{
    'backend/main.py' = '# Synthetic application source'
    'backend/verification_storage.py' = '# Synthetic verification source'
    'backend/requirements.txt' = '# Synthetic runtime requirements'
    'backend/data/historical_firms/synthetic_baseline.json' = '{}'
    'data/keep.txt' = 'Synthetic control file next to the database markers'
}
foreach ($relativePath in $markers.Keys) {
    Set-Content -LiteralPath (Join-Path $context $relativePath) -Value $markers[$relativePath]
}
$excluded = @(
    'backend/verified_events.json',
    'data/hotspots.db',
    'data/hotspots.db-wal',
    'data/hotspots.db-shm',
    'data/hotspots.db-journal'
)
foreach ($relativePath in $excluded) {
    Set-Content -LiteralPath (Join-Path $context $relativePath) -Value 'Synthetic exclusion marker'
}
Set-Content -LiteralPath (Join-Path $context 'Dockerfile') -Value @('FROM scratch', 'COPY backend/ /backend/', 'COPY data/ /data/')

& docker --host $endpoint buildx build --builder default --network none --pull=false `
    --output "type=local,dest=$export" --file (Join-Path $context 'Dockerfile') $context
if ($LASTEXITCODE -ne 0) { throw 'Docker could not export the filtered synthetic context.' }

foreach ($relativePath in $excluded) {
    if (Test-Path -LiteralPath (Join-Path $export $relativePath)) {
        throw "Docker included the synthetic exclusion marker at $relativePath."
    }
}
foreach ($relativePath in $markers.Keys) {
    if ((Get-Content -LiteralPath (Join-Path $export $relativePath) -Raw).Trim() -ne $markers[$relativePath]) {
        throw "Docker did not retain the expected fixture file $relativePath."
    }
}
Write-Output 'Docker excluded all five sensitive-path markers and retained all five control files.'
