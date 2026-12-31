$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Use an isolated GitHub-hosted runner for this test.' }
$installer = (Resolve-Path "$PSScriptRoot\..\..\scripts\install.ps1").Path
$root = Join-Path $env:TEMP "Lumen test $([guid]::NewGuid())"
$oldAppData = $env:LOCALAPPDATA
$oldPath = $env:Path
$user = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
$raw = [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames
$oldUserPath = $user.GetValue('Path', $null, $raw)
if ($null -ne $oldUserPath) { $oldKind = $user.GetValueKind('Path') }
try {
    $env:LOCALAPPDATA = Join-Path $root 'Local AppData'
    $bin = Join-Path $env:LOCALAPPDATA 'Programs\Lumen'
    $project = Join-Path $root 'sample project'
    [IO.Directory]::CreateDirectory($project) | Out-Null
    Set-Content -LiteralPath "$project\sample.txt" -Value 'Hello from Lumen' -Encoding Ascii
    $existing = '%USERPROFILE%\test'
    $user.SetValue('Path', $existing, [Microsoft.Win32.RegistryValueKind]::ExpandString)

    $wrong = Join-Path $root 'bad.zip'
    Set-Content -LiteralPath $wrong -Value 'invalid'
    try {
        & $installer -Archive $wrong
        throw 'Accepted an invalid ZIP'
    } catch {
        if ($_.Exception.Message -notmatch 'checksum') { throw }
    }
    if ((Test-Path $bin) -or $oldPath -ne $env:Path -or $user.GetValue('Path', $null, $raw) -ne $existing) {
        throw 'Invalid ZIP changed the system'
    }

    $archive = Join-Path $root 'download.zip'
    $downloads = 'https://github.com/zerokernhq/lumen/releases/download'
    Invoke-WebRequest -UseBasicParsing -Uri "$downloads/v0.1.4/lumen-windows-x86_64.zip" -OutFile $archive
    # Exercise the public download without GitHub CLI.
    & {
        function gh { throw 'Public installation used the GitHub CLI' }
        function Invoke-WebRequest {
            param([string]$Uri, [string]$OutFile, [switch]$UseBasicParsing)
            if (!$UseBasicParsing -or $Uri -cne "$downloads/v0.1.4/lumen-windows-x86_64.zip") {
                throw "Unexpected public download request for $Uri"
            }
            Copy-Item -LiteralPath $archive -Destination $OutFile
        }
        Get-Content -LiteralPath $installer -Raw | Invoke-Expression
    }
    if ((Get-Command lumen).Source -ne "$bin\lumen.exe") { throw 'Lumen missing from current Path' }
    if ((lumen --version) -ne 'lumen 0.1.4') { throw 'Unexpected version' }
    $current = $env:Path
    $script = Get-Content -LiteralPath $installer -Raw
    if ($env:GITHUB_EVENT_NAME -eq 'push' -and $env:GITHUB_REPOSITORY -eq 'zerokernhq/lumen') {
        # Test PowerShell's handling of the public response at this exact revision.
        $remote = Invoke-RestMethod "https://raw.githubusercontent.com/zerokernhq/lumen/$env:GITHUB_SHA/scripts/install.ps1"
        if ($remote -isnot [string] -or !$remote.Replace("`r`n", "`n").Equals($script.Replace("`r`n", "`n"))) {
            throw 'Public installer differs from the checked-out script'
        }
        $script = $remote
    }
    $script | Invoke-Expression
    & $installer -Archive $archive

    # Simulate an existing install from the previous signed release.
    Invoke-WebRequest -UseBasicParsing -Uri "$downloads/v0.1.3/lumen-windows-x86_64.zip" -OutFile "$root\previous.zip"
    if ((Get-FileHash -LiteralPath "$root\previous.zip" -Algorithm SHA256).Hash -ne '9b5ae028c5a91dff2129262a945e467ddfbde2c0037d810711b027c40569123b') {
        throw 'Previous Windows release checksum mismatch'
    }
    Expand-Archive -LiteralPath "$root\previous.zip" -DestinationPath "$root\previous"
    Move-Item -LiteralPath $bin -Destination "$root\current"
    Move-Item -LiteralPath "$root\previous" -Destination $bin
    & $installer -Archive $archive
    if ((lumen --version) -ne 'lumen 0.1.4') { throw 'Upgrade failed' }
    foreach ($notice in 'LICENSE', 'licenses\Pele.txt', 'licenses\Phosphor.txt', 'licenses\Blood\LICENSE',
             'licenses\Blood\THIRD-PARTY-NOTICES.md', 'licenses\Blood\UNICODE-LICENSE.txt') {
        if ((Get-FileHash -LiteralPath "$root\current\$notice").Hash -ne (Get-FileHash -LiteralPath "$bin\$notice").Hash) {
            throw "Upgrade changed $notice"
        }
    }
    $persistent = $user.GetValue('Path', $null, $raw)
    if ($env:Path -ne $current -or $persistent -ne "$existing;$bin" -or $user.GetValueKind('Path') -ne 'ExpandString') {
        throw 'Reinstall duplicated or rewrote existing Path entries'
    }

    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    $log = Join-Path $root 'url.txt'
    $server = Start-Process -FilePath (Get-Command lumen).Source -ArgumentList '.', '--no-open', '--port=0' -WorkingDirectory $project -RedirectStandardOutput $log -PassThru
    try {
        for ($n = 0; $n -lt 100; $n++) {
            $url = Get-Content -LiteralPath $log -TotalCount 1
            if ($url -or $server.HasExited) { break }
            Start-Sleep -Milliseconds 100
        }
        if ($url -notmatch '^http://127\.0\.0\.1:[0-9]+/$') { throw 'No local URL' }
        $text = Invoke-RestMethod -Uri ($url + 'api/file?path=sample.txt') -TimeoutSec 5
        if ($text.Trim() -ne 'Hello from Lumen') { throw 'Opened the wrong project' }
    } finally {
        if (!$server.HasExited) { $server.Kill(); $server.WaitForExit() }
    }
} finally {
    if ($null -eq $oldUserPath) { $user.DeleteValue('Path', $false) }
    else { $user.SetValue('Path', $oldUserPath, $oldKind) }
    $user.Dispose()
    $env:Path = $oldPath
    $env:LOCALAPPDATA = $oldAppData
    Remove-Item -LiteralPath $root -Recurse -Force
}
