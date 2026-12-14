param(
    [string]$PythonExecutable = 'python',
    [string]$SupabaseIssuer = '',
    [string]$IndiaObservationCache,
    [string]$IndiaEventCache,
    [string]$EasternIndiaSnapshot,
    [string]$ModelDataDirectory,
    [string]$ModelManifest,
    [string]$RuntimeParent,
    [switch]$Start
)

$ErrorActionPreference = 'Stop'
$backendSource = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../backend')).Path
$python = (Get-Command $PythonExecutable -CommandType Application | Select-Object -First 1).Source

function Get-RegularFile([string]$Path) {
    $file = Get-Item -LiteralPath $Path -Force
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'An optional runtime input is not a regular file.'
    }
    return $file
}

if ([bool]$IndiaObservationCache -ne [bool]$IndiaEventCache) {
    throw 'Supply the reviewed India observation and event caches together.'
}
if ([bool]$ModelDataDirectory -ne [bool]$ModelManifest) {
    throw 'Supply the locally authorized model data directory and its trusted SHA-256 manifest together.'
}

$reviewedInputs = [ordered]@{}
if ($IndiaObservationCache) {
    $observations = (Get-RegularFile $IndiaObservationCache).FullName
    $reviewedInputs['backend/data/india/firms_india_observations.json'] = $observations
    $reviewedInputs['persistent_data/firms_india_observations.json'] = $observations
    $reviewedInputs['persistent_data/firms_india_events.json'] = (Get-RegularFile $IndiaEventCache).FullName
}
if ($EasternIndiaSnapshot) {
    $reviewedInputs['backend/data/existing/firms_eastern_india_918.json'] = (Get-RegularFile $EasternIndiaSnapshot).FullName
}

$artifactHashes = @{}
if ($ModelDataDirectory) {
    $manifest = Get-Content -LiteralPath (Get-RegularFile $ModelManifest).FullName -Raw | ConvertFrom-Json -AsHashtable
    foreach ($relative in @(
        'ml_context_registry.joblib',
        'models/Candidate_B_28Features_BalancedSubsample.joblib',
        'models/Candidate_V3_6Classes_28Features.joblib'
    )) {
        $digest = $manifest[$relative]
        $file = Get-RegularFile (Join-Path $ModelDataDirectory $relative)
        if ($digest -notmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne $digest) {
            throw "Private model artifact failed SHA-256 verification: $relative."
        }
        $destination = "backend/data/$relative"
        $reviewedInputs[$destination] = $file.FullName
        $artifactHashes[$destination] = $digest
    }
}

$modules = @(
    'main.py', 'anomaly_analysis.py', 'auth_dependencies.py', 'classification_engine.py',
    'event_assessment.py', 'event_engine.py', 'evidence_fusion.py', 'geo_validation.py',
    'historical_baseline.py', 'india_firms.py', 'ml_context.py', 'ml_model.py',
    'supabase_auth.py', 'verification_storage.py', 'weather_service.py',
    'data/firms/__init__.py', 'data/firms/client.py', 'data/firms/clustering.py',
    'data/firms/ingestion.py', 'data/firms/models.py', 'data/firms/normalizer.py',
    'data/firms/scheduler.py'
)
$gis = @(@('data/india_states.geojson', 'data/regional_lakes.geojson', 'data/india_globe_mask.npz') |
    Where-Object { Test-Path -LiteralPath (Join-Path $backendSource $_) })
foreach ($directory in $backendSource, (Join-Path $backendSource 'data'), (Join-Path $backendSource 'data/firms')) {
    if ((Get-Item -LiteralPath $directory).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'The backend source and package directories must be regular directories.'
    }
}
foreach ($relative in ($modules + $gis)) {
    $source = Get-Item -LiteralPath (Join-Path $backendSource $relative) -Force
    if ($source.PSIsContainer -or ($source.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Expected a regular runtime file at $relative."
    }
}

if ($RuntimeParent) {
    $parent = Get-Item -LiteralPath $RuntimeParent
    if (-not $parent.PSIsContainer -or ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'The runtime parent must be a regular directory.'
    }
    $runtimeRoot = Join-Path $parent.FullName ('agnivision-local-' + [Guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($runtimeRoot)
} else {
    $runtimeRoot = [IO.Directory]::CreateTempSubdirectory('agnivision-local-').FullName
}
$app = Join-Path $runtimeRoot 'backend'
$data = Join-Path $runtimeRoot 'persistent_data'
foreach ($relative in 'backend/data/firms', 'backend/data/existing', 'backend/data/india', 'backend/data/models', 'persistent_data') {
    [void][IO.Directory]::CreateDirectory((Join-Path $runtimeRoot $relative))
}
foreach ($relative in ($modules + $gis)) {
    Copy-Item -LiteralPath (Join-Path $backendSource $relative) -Destination (Join-Path $app $relative)
}

$emptyObservations = '{"fires":[],"count":0}'
$fixtures = [ordered]@{
    'persistent_data/verified_events.json' = '[]'
    'persistent_data/firms_india_events.json' = '{"events":[]}'
    'persistent_data/firms_india_observations.json' = $emptyObservations
    'backend/data/india/firms_india_observations.json' = $emptyObservations
    'backend/data/existing/firms_eastern_india_918.json' = $emptyObservations
}
foreach ($relative in $fixtures.Keys) {
    if (-not $reviewedInputs.Contains($relative)) {
        [IO.File]::WriteAllText((Join-Path $runtimeRoot $relative), $fixtures[$relative])
    }
}
foreach ($relative in $reviewedInputs.Keys) {
    $destination = Join-Path $runtimeRoot $relative
    Copy-Item -LiteralPath $reviewedInputs[$relative] -Destination $destination
    if ($artifactHashes.ContainsKey($relative) -and (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash -ne $artifactHashes[$relative]) {
        throw "Staged model artifact failed SHA-256 verification: $relative."
    }
}

$child = [Diagnostics.ProcessStartInfo]::new()
$child.FileName = $python
$child.WorkingDirectory = $app
$child.UseShellExecute = $false
foreach ($name in 'FIRMS_MAP_KEY', 'NASA_FIRMS_MAP_KEY', 'RAILWAY_SERVICE_ID', 'RAILWAY_VOLUME_MOUNT_PATH', 'AGNI_SUPABASE_ISSUER', 'PYTHONPATH', 'PYTHONHOME') {
    [void]$child.Environment.Remove($name)
}
$child.Environment['AGNI_DB_PATH'] = Join-Path $data 'agnivision.db'
$child.Environment['AGNI_PERSISTENT_DATA_DIR'] = $data
$child.Environment['AGNI_VERIFIED_EVENTS_PATH'] = Join-Path $data 'verified_events.json'
$child.Environment['AGNI_EVENTS_PATH'] = Join-Path $data 'firms_india_events.json'
$child.Environment['AGNI_OBSERVATIONS_PATH'] = Join-Path $data 'firms_india_observations.json'
if ($SupabaseIssuer) {
    $child.Environment['AGNI_SUPABASE_ISSUER'] = $SupabaseIssuer
}
$child.Environment['FIRMS_AUTO_SYNC_ENABLED'] = 'false'
$child.Environment['WEB_CONCURRENCY'] = '1'

# Inspect source imports and dependency locations without importing the application or native packages.
$preflight = @'
import ast
from importlib.util import find_spec, resolve_name
import json
import os
from pathlib import Path
import sys

source, runtime = (Path(value).resolve() for value in sys.argv[1:3])
app = runtime / 'backend'
data = runtime / 'persistent_data'
paths = {
    'AGNI_DB_PATH': data / 'agnivision.db',
    'AGNI_PERSISTENT_DATA_DIR': data,
    'AGNI_VERIFIED_EVENTS_PATH': data / 'verified_events.json',
    'AGNI_EVENTS_PATH': data / 'firms_india_events.json',
    'AGNI_OBSERVATIONS_PATH': data / 'firms_india_observations.json',
}
for name, expected in paths.items():
    current = Path(os.environ[name])
    if not current.is_absolute() or current.resolve() != expected or not current.resolve().is_relative_to(runtime):
        raise SystemExit(f'Unsafe runtime path for {name}.')

actual_files = {path.relative_to(runtime).as_posix() for path in runtime.rglob('*') if path.is_file()}
if actual_files != set(sys.argv[3:]) or paths['AGNI_DB_PATH'].exists():
    raise SystemExit('Runtime file inventory differs from the allowlist or SQLite already exists.')
if any(not (runtime / relative).resolve().is_relative_to(runtime) for relative in actual_files):
    raise SystemExit('A staged file resolves outside the disposable directory.')
if json.loads(paths['AGNI_VERIFIED_EVENTS_PATH'].read_bytes()) != []:
    raise SystemExit('Expected an empty synthetic verification dataset.')
if any(Path(entry).resolve().is_relative_to(source) or Path(entry).resolve() == source.parent
       for entry in sys.path if entry):
    raise SystemExit('The Python environment includes the original repository on its import path.')

def local_module(base, name):
    path = base.joinpath(*name.removeprefix('backend.').split('.'))
    for candidate in (path.with_suffix('.py'), path / '__init__.py'):
        if candidate.is_file():
            return candidate.relative_to(base)
    return None

imports = {'cryptography', 'httpx'}
for path in app.rglob('*.py'):
    package = '.'.join(('backend', *path.parent.relative_to(app).parts))
    for node in ast.walk(ast.parse(path.read_bytes(), filename=path.name)):
        if isinstance(node, ast.Import):
            names = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            module = resolve_name('.' * node.level + (node.module or ''), package) if node.level else node.module
            names = [module, *(f'{module}.{alias.name}' for alias in node.names)]
        else:
            continue
        for name in names:
            relative = local_module(source, name)
            if relative is not None and not (app / relative).is_file():
                raise SystemExit(f'Required application module is missing from staging: {relative.as_posix()}')
            root = name.split('.')[0]
            if relative is None and root not in {'backend', 'data'} and (isinstance(node, ast.Import) or name == names[0]):
                imports.add(root)

missing = sorted(name for name in imports - sys.stdlib_module_names if find_spec(name) is None)
if missing:
    raise SystemExit('Missing Python dependencies: ' + ', '.join(missing))
print('Application imports, Python dependency availability, and disposable file inventory verified.', flush=True)
'@

$inventory = @((@($modules + $gis | ForEach-Object { "backend/$_" }) + @($fixtures.Keys) + @($reviewedInputs.Keys)) |
    Sort-Object -Unique)
foreach ($argument in (@('-E', '-B', '-c', $preflight, $backendSource, $runtimeRoot) + $inventory)) {
    $child.ArgumentList.Add($argument)
}
Write-Output "Runtime directory: $runtimeRoot"
Write-Output "Backend directory: $app"
Write-Output "Storage directory: $data"
$process = [Diagnostics.Process]::Start($child)
$process.WaitForExit()
if ($process.ExitCode -ne 0) {
    throw 'Backend preflight failed. Uvicorn was not started.'
}

Write-Output 'Configuration: fresh verification storage, automatic FIRMS sync off, one worker, loopback port 8002.'
if ($Start) {
    $child.ArgumentList.Clear()
    foreach ($argument in '-E', '-B', '-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', '8002', '--workers', '1') {
        $child.ArgumentList.Add($argument)
    }
    $process = [Diagnostics.Process]::Start($child)
    $process.WaitForExit()
    exit $process.ExitCode
}
Write-Output 'Preflight completed without starting FastAPI.'
