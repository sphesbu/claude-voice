# Installs Claude Voice:
#   1. the /voice command for Claude Code (~/.claude/commands/voice.md), pointing at this folder
#   2. the VS Code extension, packaged from .\extension into a .vsix
# Uses only what ships with Windows: no Node.js, npm or vsce needed.
$ErrorActionPreference = 'Stop'

$root = $PSScriptRoot

# --- 1. /voice command for Claude Code
$commandsDir = Join-Path $env:USERPROFILE '.claude\commands'
$commandFile = Join-Path $commandsDir 'voice.md'
$command = (Get-Content -LiteralPath (Join-Path $root 'claude-command\voice.md') -Raw).Replace('{{VOICE_PS1}}', (Join-Path $root 'voice.ps1'))
if ((Test-Path -LiteralPath $commandFile) -and -not ((Get-Content -LiteralPath $commandFile -Raw) -match 'voice\.ps1')) {
    Write-Warning "$commandFile already exists and isn't Claude Voice's; left it alone. /voice won't be available."
}
else {
    New-Item -ItemType Directory -Force -Path $commandsDir | Out-Null
    [IO.File]::WriteAllText($commandFile, $command, (New-Object System.Text.UTF8Encoding $false))
    Write-Output "Installed the /voice command: $commandFile"
}

# --- 2. VS Code extension
$src = Join-Path $root 'extension'
$pkg = Get-Content -LiteralPath (Join-Path $src 'package.json') -Raw | ConvertFrom-Json
$vsix = Join-Path $root "$($pkg.name)-$($pkg.version).vsix"

$contentTypes = @'
<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".vsixmanifest" ContentType="text/xml"/><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".ps1" ContentType="text/plain"/><Default Extension=".md" ContentType="text/markdown"/><Default Extension=".svg" ContentType="image/svg+xml"/></Types>
'@

$manifest = @"
<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="$($pkg.name)" Version="$($pkg.version)" Publisher="$($pkg.publisher)" />
    <DisplayName>$($pkg.displayName)</DisplayName>
    <Description xml:space="preserve">$([Security.SecurityElement]::Escape($pkg.description))</Description>
    <Categories>Other</Categories>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="$($pkg.engines.vscode)" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
  </Assets>
</PackageManifest>
"@

Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
Get-ChildItem -LiteralPath $root -Filter '*.vsix' | Remove-Item -Force   # drop older packages
$zip = [System.IO.Compression.ZipFile]::Open($vsix, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($entry in @(@('[Content_Types].xml', $contentTypes), @('extension.vsixmanifest', $manifest))) {
        $writer = New-Object System.IO.StreamWriter($zip.CreateEntry($entry[0]).Open(), (New-Object System.Text.UTF8Encoding $false))
        $writer.Write($entry[1])
        $writer.Dispose()
    }
    # Zip entry names must use forward slashes.
    Get-ChildItem -LiteralPath $src -File | ForEach-Object {
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, "extension/$($_.Name)") | Out-Null
    }
}
finally {
    $zip.Dispose()
}
Write-Output "Packaged $vsix"

$code = Get-Command code.cmd -ErrorAction SilentlyContinue
$codePath = if ($code) { $code.Source } else { Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code\bin\code.cmd' }
if (-not (Test-Path -LiteralPath $codePath)) { throw "VS Code's 'code' command was not found. Install the .vsix from VS Code: Extensions view > ... > Install from VSIX." }
& $codePath --install-extension $vsix --force
if ($LASTEXITCODE -ne 0) { throw "VS Code could not install $vsix (exit code $LASTEXITCODE)." }
Write-Output 'Installed. If the Voice button is not in the status bar yet, run "Developer: Reload Window" in VS Code.'
