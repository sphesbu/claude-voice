# Used by the /voice command in Claude Code. Hands the request to the Claude Voice extension
# running in VS Code (through a small file in ~/.claude-voice/requests) and prints its answer.
#
#   voice.ps1                    read Claude's latest response aloud
#   voice.ps1 pause|resume|stop
#   voice.ps1 voices             list installed Windows voices
#   voice.ps1 voice Zira         choose a voice
#   voice.ps1 speed 2            speed from -10 to 10 (or faster, slower, normal)
#   voice.ps1 status
param(
    [Parameter(Position = 0)][string]$Command = 'read',
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest
)
$ErrorActionPreference = 'Stop'

$dir = Join-Path $env:USERPROFILE '.claude-voice\requests'
New-Item -ItemType Directory -Force -Path $dir | Out-Null

$id = [guid]::NewGuid().ToString('N')
$request = @{
    id  = $id
    cmd = $Command.Trim().ToLower()
    arg = (@($Rest) -join ' ').Trim()
    cwd = (Get-Location).ProviderPath
}
$tmp = Join-Path $dir "$id.tmp"
$file = Join-Path $dir "$id.json"
$reply = Join-Path $dir "$id.reply"

# Write then rename, so the extension never sees a half-written file.
[IO.File]::WriteAllText($tmp, (ConvertTo-Json -InputObject $request -Compress), (New-Object Text.UTF8Encoding $false))
Move-Item -LiteralPath $tmp -Destination $file

$deadline = (Get-Date).AddSeconds(10)
while ((Get-Date) -lt $deadline) {
    if (Test-Path -LiteralPath $reply) {
        $answer = [IO.File]::ReadAllText($reply)
        Remove-Item -LiteralPath $reply -Force
        Write-Output $answer
        exit 0
    }
    Start-Sleep -Milliseconds 100
}

if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
Write-Output "The Claude Voice extension in VS Code did not answer. Make sure VS Code is open and the extension is installed (run install.ps1), then reload VS Code with 'Developer: Reload Window'."
exit 1
