# Claude Voice speech host: speaks text with the built-in Windows voices (SAPI via System.Speech).
# Runs hidden, started by the VS Code extension. One JSON object per line:
#   stdin  (commands): {"cmd":"speak","sentences":[...]}  {"cmd":"pause"}  {"cmd":"resume"}  {"cmd":"stop"}
#                      {"cmd":"config","rate":0,"voice":"Microsoft Zira Desktop"}  {"cmd":"voices"}
#   stdout (events):   {"event":"state","state":"idle|speaking|paused","index":2,"total":9}
#                      {"event":"config","rate":0,"voice":"..."}  {"event":"voices","voices":[...],"current":"..."}
#                      {"event":"error","message":"..."}
# Exits when stdin closes (VS Code closed or the extension stopped).
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech

$utf8 = New-Object System.Text.UTF8Encoding $false
$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$stdout = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$stdout.AutoFlush = $true

function Send($obj) { $stdout.WriteLine((ConvertTo-Json -InputObject $obj -Compress -Depth 4)) }

$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.SetOutputToDefaultAudioDevice()
$defaultVoice = $synth.Voice.Name

$queue = New-Object 'System.Collections.Generic.Queue[string]'
$prompt = $null     # sentence currently being spoken (System.Speech.Synthesis.Prompt)
$current = $null    # its text, kept so a speed/voice change can restart it
$restart = $false
$paused = $false
$index = 0
$total = 0
$rate = 0
$voice = $defaultVoice
$lastSent = ''

function Test-Busy { $null -ne $script:prompt -and -not $script:prompt.IsCompleted }

function Get-Voices {
    $synth.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object {
        @{ name = $_.VoiceInfo.Name; culture = $_.VoiceInfo.Culture.Name; gender = "$($_.VoiceInfo.Gender)" }
    }
}

function Set-SpeechSettings {
    if ($synth.Rate -ne $script:rate) { $synth.Rate = $script:rate }
    if ($synth.Voice.Name -ne $script:voice) {
        try { $synth.SelectVoice($script:voice) }
        catch {
            Send @{ event = 'error'; message = "The voice '$($script:voice)' is not installed. Using $($synth.Voice.Name)." }
            $script:voice = $synth.Voice.Name
            Send @{ event = 'config'; rate = $script:rate; voice = $script:voice }
        }
    }
}

function Stop-Speech {
    $queue.Clear()
    $script:current = $null
    $script:restart = $false
    $synth.SpeakAsyncCancelAll()
    if ($synth.State -eq 'Paused') { $synth.Resume() }
    $script:paused = $false
    $script:index = 0
    $script:total = 0
}

function Invoke-VoiceCommand($msg) {
    switch ($msg.cmd) {
        'speak' {
            Stop-Speech
            foreach ($s in @($msg.sentences)) { if ("$s".Trim()) { $queue.Enqueue("$s") } }
            $script:total = $queue.Count
        }
        'pause' {
            if (-not $script:paused -and ((Test-Busy) -or $queue.Count -gt 0)) {
                if (Test-Busy) { $synth.Pause() }
                $script:paused = $true
            }
        }
        'resume' {
            if ($synth.State -eq 'Paused') { $synth.Resume() }
            $script:paused = $false
        }
        'stop' { Stop-Speech }
        'config' {
            if ($null -ne $msg.rate) { $script:rate = [Math]::Max(-10, [Math]::Min(10, [int]$msg.rate)) }
            if ($null -ne $msg.voice) { $script:voice = if ("$($msg.voice)".Trim()) { "$($msg.voice)" } else { $defaultVoice } }
            if ((Test-Busy) -and -not $script:paused) {
                # Restart the current sentence so the change is heard straight away.
                $script:restart = $true
                $synth.SpeakAsyncCancelAll()
            }
            elseif (-not (Test-Busy)) { Set-SpeechSettings }
            Send @{ event = 'config'; rate = $script:rate; voice = $script:voice }
        }
        'voices' { Send @{ event = 'voices'; voices = @(Get-Voices); current = $script:voice } }
    }
}

$read = $stdin.ReadLineAsync()
while ($true) {
    if ($read.Wait(60)) {
        $line = $read.Result
        if ($null -eq $line) { break }
        $read = $stdin.ReadLineAsync()
        if ($line.Trim()) {
            try { Invoke-VoiceCommand (ConvertFrom-Json $line) }
            catch { Send @{ event = 'error'; message = "$($_.Exception.Message)" } }
        }
    }

    if (-not $paused -and -not (Test-Busy)) {
        if ($restart -and $current) {
            $restart = $false
            Set-SpeechSettings
            $prompt = $synth.SpeakAsync($current)
        }
        elseif ($queue.Count -gt 0) {
            Set-SpeechSettings
            $current = $queue.Dequeue()
            $index++
            $prompt = $synth.SpeakAsync($current)
        }
        elseif ($null -ne $prompt) {
            $prompt = $null
            $current = $null
        }
    }

    $state = if ($paused) { 'paused' } elseif ((Test-Busy) -or $queue.Count -gt 0) { 'speaking' } else { 'idle' }
    $key = "$state/$index/$total"
    if ($key -ne $lastSent) {
        $lastSent = $key
        Send @{ event = 'state'; state = $state; index = $index; total = $total }
    }
}
$synth.Dispose()
