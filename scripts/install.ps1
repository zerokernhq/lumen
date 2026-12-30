param([Alias('Archive')][string]$LumenInstallerArchive)

# Keep installer variables and preferences local when piped into PowerShell.
& {
    $ErrorActionPreference = 'Stop'
    if ($env:OS -ne 'Windows_NT' -or ![Environment]::Is64BitOperatingSystem) {
        throw 'This installer requires 64-bit Windows.'
    }

    $bin = Join-Path $env:LOCALAPPDATA 'Programs\Lumen'
    $exe = Join-Path $bin 'lumen.exe'
    $other = Get-Command lumen -ErrorAction SilentlyContinue
    if ($other -and $other.Source -ne $exe) { throw "Another lumen command exists at $($other.Source)." }
    if ($bin.Contains(';')) { throw 'The installation path cannot contain a semicolon.' }

    $temp = Join-Path ([IO.Path]::GetTempPath()) "lumen-$([guid]::NewGuid())"
    [IO.Directory]::CreateDirectory($temp) | Out-Null
    try {
        $zip = Join-Path $temp 'lumen.zip'
        if ($LumenInstallerArchive) {
            Copy-Item -LiteralPath $LumenInstallerArchive -Destination $zip
        } else {
            $url = 'https://github.com/zerokernhq/lumen/releases/download/v0.1.3/lumen-windows-x86_64.zip'
            try {
                Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip
            } catch {
                # GitHub responds with 404 for an unauthenticated private release.
                if ($_.Exception.Response.StatusCode -ne 404 -or !(Get-Command gh -ErrorAction SilentlyContinue)) { throw }
                gh release download v0.1.3 -R zerokernhq/lumen -p lumen-windows-x86_64.zip -O $zip --clobber
                if ($LASTEXITCODE -ne 0) { throw 'Download failed. Check gh auth status and repository access.' }
            }
        }

        # Pinned from the signed v0.1.3 SHA256SUMS.
        if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne '9b5ae028c5a91dff2129262a945e467ddfbde2c0037d810711b027c40569123b') {
            throw 'Lumen ZIP checksum mismatch. Installation stopped.'
        }
        $bundle = Join-Path $temp 'bundle'
        Expand-Archive -LiteralPath $zip -DestinationPath $bundle
        if ((& "$bundle\lumen.exe" --version) -ne 'lumen 0.1.3' -or $LASTEXITCODE -ne 0) {
            throw 'The downloaded Lumen executable could not be verified.'
        }
        if (Test-Path -LiteralPath $bin) {
            if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw "Unexpected directory at $bin." }
            $installed = (Get-FileHash -LiteralPath $exe).Hash
            if ($installed -ne (Get-FileHash -LiteralPath "$bundle\lumen.exe").Hash) {
                # Only replace a known Lumen release, never an unrelated executable.
                if ($installed -notin @(
                    'ed54bdd29c61fcfe93554746bd341310963c0fd190d832e281ee8846533f72af',
                    '21fe038b0f2be1588d2a8bbf44ba4e254e9b7fa90e1692321989387dc17e565a',
                    '03147afda50dc0679fdfd854bc24a69d3c98c0b18cd0dd7a48482c8bef661a2f'
                )) {
                    throw "An existing installation at $bin differs. Move it aside before installing."
                }
                Copy-Item -LiteralPath "$bundle\LICENSE" -Destination $bin -Force
                [IO.Directory]::CreateDirectory("$bin\licenses") | Out-Null
                Get-ChildItem -LiteralPath "$bundle\licenses" | Copy-Item -Destination "$bin\licenses" -Recurse -Force
                [IO.File]::Replace("$bundle\lumen.exe", $exe, "$temp\previous.exe")
            }
        } else {
            [IO.Directory]::CreateDirectory((Split-Path -Parent $bin)) | Out-Null
            Move-Item -LiteralPath $bundle -Destination $bin
        }
    } finally {
        Remove-Item -LiteralPath $temp -Recurse -Force
    }

    # Preserve the original registry value kind and unexpanded %VARIABLE% tokens.
    $user = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
    try {
        $old = $user.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        if (($user.GetValue('Path', '') -split ';') -notcontains $bin) {
            $kind = if ($null -eq $old) { [Microsoft.Win32.RegistryValueKind]::ExpandString } else { $user.GetValueKind('Path') }
            $new = if ($old) { "$old;$bin" } else { $bin }
            $user.SetValue('Path', $new, $kind)

            # Notify Explorer so new terminals inherit the change without signing out.
            if (-not ('Lumen.EnvironmentNotice' -as [type])) {
                Add-Type -Namespace Lumen -Name EnvironmentNotice -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
public static extern System.IntPtr SendMessageTimeout(System.IntPtr window, uint msg,
    System.UIntPtr wParam, string value, uint flags, uint timeout, System.IntPtr result);
'@
            }
            [void][Lumen.EnvironmentNotice]::SendMessageTimeout([IntPtr]65535, 26, [UIntPtr]::Zero, 'Environment', 2, 1000, [IntPtr]::Zero)
        }
    } finally {
        $user.Dispose()
    }
    if (($env:Path -split ';') -notcontains $bin) { $env:Path = "$env:Path;$bin" }
    Write-Host "Installed Lumen at $exe. Run lumen . from a project folder."
}
