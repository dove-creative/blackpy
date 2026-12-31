param(
    [string]$SourceRepository = (Join-Path (Split-Path -Parent $PSScriptRoot) 'references/uniengine')
)

$ErrorActionPreference = 'Stop'
$commit = '54c0a557b1f30c64e0596f17d9babfc7c86c7f8d'
$version = '0.1.13'
$toolRoot = Split-Path -Parent $PSScriptRoot
$feed = Join-Path $toolRoot 'packages'
$package = Join-Path $feed "BlackThunder.UniEngine.$version.nupkg"
if (Test-Path -LiteralPath $package) {
    throw 'The pinned package already exists. Verify packages/source-manifest.json instead of replacing it.'
}

$sourcePath = (Resolve-Path -LiteralPath $SourceRepository).Path
$scratch = Join-Path ([IO.Path]::GetTempPath()) ('Elementary-UniEngine-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $scratch, $feed -Force | Out-Null
$archive = Join-Path $scratch 'source.zip'
& git --no-optional-locks -C $sourcePath archive --format=zip "--output=$archive" $commit
if ($LASTEXITCODE -ne 0) { throw 'The pinned source commit could not be exported.' }

$source = Join-Path $scratch 'source'
Expand-Archive -LiteralPath $archive -DestinationPath $source
$project = Join-Path $source 'src\UniEngine.csproj'
& dotnet pack $project -c Release -o $feed "-p:PackageVersion=$version" "-p:RepositoryCommit=$commit" `
    '-p:RepositoryUrl=https://github.com/dove-creative/uniengine'
if ($LASTEXITCODE -ne 0) { throw 'UniEngine packaging failed.' }

# Copies a dependency package pinned by the UniEngine source; an existing copy must be identical.
function Copy-PinnedPackage([string]$FileName) {
    $pinned = Join-Path $source "packages\$FileName"
    $target = Join-Path $feed $FileName
    if (-not (Test-Path -LiteralPath $target)) {
        Copy-Item -LiteralPath $pinned -Destination $target
    }
    if ((Get-FileHash -LiteralPath $pinned).Hash -ne (Get-FileHash -LiteralPath $target).Hash) {
        throw "The existing package does not match the pinned source: $FileName"
    }
    return $target
}

$blackboxTarget = Copy-PinnedPackage 'BlackThunder.BlackboxSystem.0.2.1.nupkg'
$rapierTarget = Copy-PinnedPackage 'BlackThunder.Rapier.Native.0.36.1.nupkg'

Copy-Item -LiteralPath (Join-Path $source 'LICENSE.md') -Destination (Join-Path $feed 'UniEngine.LICENSE.md')
$manifest = [ordered]@{
    repository = 'https://github.com/dove-creative/uniengine'
    branch = 'main'
    commit = $commit
    framework = 'netstandard2.1'
    packages = @(
        [ordered]@{ id = 'BlackThunder.UniEngine'; version = $version;
            file = [IO.Path]::GetFileName($package); sha256 = (Get-FileHash -LiteralPath $package).Hash },
        [ordered]@{ id = 'BlackThunder.BlackboxSystem'; version = '0.2.1';
            repository = 'https://github.com/dove-creative/blackbox-system';
            sourceCommit = '05eeecbd57c7884b86bcf97e073003a9c94e6fb1';
            file = [IO.Path]::GetFileName($blackboxTarget); sha256 = (Get-FileHash -LiteralPath $blackboxTarget).Hash },
        [ordered]@{ id = 'BlackThunder.Rapier.Native'; version = '0.36.1';
            repository = 'https://github.com/dimforge/rapier';
            sourceCommit = '475caa3ff4646fd9a796b67d14116256f4962bc7';
            file = [IO.Path]::GetFileName($rapierTarget); sha256 = (Get-FileHash -LiteralPath $rapierTarget).Hash }
    )
}
$json = ($manifest | ConvertTo-Json -Depth 5).Replace("`r`n", "`n") + "`n"
[IO.File]::WriteAllText((Join-Path $feed 'source-manifest.json'), $json, [Text.UTF8Encoding]::new($false))
Write-Output "UNIENGINE_SOURCE=$scratch"
