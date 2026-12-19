param(
    [string]$Destination
)

$ErrorActionPreference = 'Stop'
$toolRoot = Split-Path -Parent $PSScriptRoot
$env:NUGET_PACKAGES = Join-Path $toolRoot '.cache/nuget'
if (-not $Destination) {
    $Destination = Join-Path $toolRoot 'artifacts/runtime'
}

$licenseSources = [ordered]@{
    'BlackPy.LICENSE.md' = Join-Path $toolRoot 'LICENSE.md'
    'UniEngine.LICENSE.md' = Join-Path $toolRoot 'packages/UniEngine.LICENSE.md'
    'BlackboxSystem.LICENSE.md' = Join-Path $toolRoot 'packages/BlackboxSystem.LICENSE.md'
    'Box2D.NET.LICENSE.md' = Join-Path $toolRoot 'packages/Box2D.NET.LICENSE.md'
}
foreach ($licenseSource in $licenseSources.Values) {
    if (-not (Test-Path -LiteralPath $licenseSource -PathType Leaf)) {
        throw "Required license notice is missing: $licenseSource"
    }
}

$runtimePath = [IO.Path]::GetFullPath($Destination)
$project = Join-Path $toolRoot 'src\BlackThunder.BlackPy\BlackThunder.BlackPy.csproj'
$publishArguments = @('publish', $project, '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true',
    '-p:PublishTrimmed=false', '-p:PublishSingleFile=false', '-o', $runtimePath)

# Resolve the SDK from the repository's global.json regardless of the caller's directory.
Push-Location -LiteralPath $toolRoot
try {
    & dotnet @publishArguments
    if ($LASTEXITCODE -ne 0) { throw 'Runtime publishing failed.' }
} finally {
    Pop-Location
}

$licenses = Join-Path $runtimePath 'licenses'
New-Item -ItemType Directory -Path $licenses -Force | Out-Null
foreach ($licenseName in $licenseSources.Keys) {
    Copy-Item -LiteralPath $licenseSources[$licenseName] -Destination (Join-Path $licenses $licenseName) -Force
}

$dependencyManifest = Join-Path $runtimePath 'BlackThunder.BlackPy.deps.json'
$dependencies = Get-Content -LiteralPath $dependencyManifest -Raw | ConvertFrom-Json
$runtimePacks = @($dependencies.libraries.PSObject.Properties | Where-Object { $_.Value.type -eq 'runtimepack' })
if ($runtimePacks.Count -eq 0) {
    throw "No runtime packs were recorded in the self-contained deployment: $dependencyManifest"
}

$dotnetRoot = Split-Path -Parent (Get-Command dotnet -CommandType Application).Source
foreach ($runtimePack in $runtimePacks) {
    if ($runtimePack.Name -notmatch '^runtimepack\.([^/]+)/([^/]+)$') {
        throw "Unrecognized runtime pack in the deployment: $($runtimePack.Name)"
    }

    $packageId = $Matches[1]
    $packageVersion = $Matches[2]
    $packageLocations = @(
        (Join-Path $env:NUGET_PACKAGES ($packageId.ToLowerInvariant() + '/' + $packageVersion)),
        (Join-Path $dotnetRoot ('packs/' + $packageId + '/' + $packageVersion))
    )
    $packageDirectory = $packageLocations | Where-Object {
        (Test-Path -LiteralPath (Join-Path $_ 'LICENSE.txt') -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $_ 'THIRD-PARTY-NOTICES.txt') -PathType Leaf)
    } | Select-Object -First 1
    if (-not $packageDirectory) {
        throw "Required runtime notices for $packageId/$packageVersion were not found in: $($packageLocations -join ', ')"
    }

    $noticeDirectory = Join-Path $licenses ($packageId + '/' + $packageVersion)
    New-Item -ItemType Directory -Path $noticeDirectory -Force | Out-Null
    foreach ($noticeName in @('LICENSE.txt', 'THIRD-PARTY-NOTICES.txt')) {
        Copy-Item -LiteralPath (Join-Path $packageDirectory $noticeName) `
            -Destination (Join-Path $noticeDirectory $noticeName) -Force
    }
}

Write-Output "BLACKPY_RUNTIME=$runtimePath"
