# Claude Voice

Listen to [Claude Code](https://docs.claude.com/en/docs/claude-code)'s responses in VS Code,
read aloud by the voices built into Windows.

- **Local only.** Uses Windows' own speech engine (SAPI, through Windows PowerShell).
  No cloud service, no API key, no account, nothing sent anywhere.
- **No dependencies.** No Node.js, Python or npm packages. Just PowerShell, which ships with Windows.
- **Reads only the answer.** Claude's final message of a finished turn, or the question Claude is
  waiting for you to answer (its question box, with every option). Tool output, logs,
  intermediate steps and code blocks are skipped; Markdown is turned into natural sentences.

## Requirements

- Windows 10 or 11 (with Windows PowerShell 5.1, included in Windows)
- [VS Code](https://code.visualstudio.com/) with the `code` command available
- Claude Code (the VS Code extension or the CLI)

## Install

```powershell
git clone https://github.com/sphesbu/claude-voice.git
cd claude-voice
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

`install.ps1` does two things:

1. Adds the `/voice` command to Claude Code (`%USERPROFILE%\.claude\commands\voice.md`).
2. Packages the VS Code extension into a `.vsix` and installs it with `code --install-extension`.

Then reload VS Code (**Ctrl+Shift+P → Developer: Reload Window**). The Claude Voice panel opens once
by itself; afterwards it's under the speaker icon in the Activity Bar.

Keep the cloned folder: `/voice` runs `voice.ps1` from it.

## Use it

**Claude Voice panel** (speaker icon in the Activity Bar)

- Status light: idle, speaking (with "sentence 3 of 12"), or paused
- **Read Claude's latest response**, **Pause**, **Resume**, **Stop**, **Read it again**
- **Voice** dropdown listing the voices installed on your PC
- **Speed** slider

If there's nothing new since the last response it read, it says so instead of repeating itself
(use **Read it again** to replay).

When Claude asks you something in its question box, **Read** reads the questions and all the options.
You can't type `/voice` while that box is open, so use the panel or the status bar button.

**Status bar** (bottom right): **Voice** reads the latest response; while reading, the same button
pauses and resumes, and a stop button appears. The gear button opens the panel.

**In Claude Code:**

```
/voice                 read Claude's latest response aloud
/voice pause | resume | stop
/voice voices          list installed Windows voices
/voice voice zira      switch voice (any part of the name)
/voice speed 2         -10 (slowest) to 10 (fastest), or faster / slower / normal
/voice status
```

`/voice` reads the response *before* the `/voice` command. Its own short reply is never treated as
"the latest response".

Every action is also in the Command Palette under **Claude Voice:**.

## Settings

VS Code Settings → search **Claude Voice**:

| Setting | Default | |
|---|---|---|
| `claudeVoice.voice` | Windows default | Voice name, e.g. `Microsoft Zira Desktop` |
| `claudeVoice.rate` | `0` | Speed, -10 (about 1/3 speed) to 10 (about 3x) |
| `claudeVoice.announceCodeBlocks` | `true` | Say "Code block skipped" where code was left out |

## How it works

```
Claude Code ──writes──> ~/.claude/projects/<folder>/<session>.jsonl   (its normal chat history)
                                   │
          VS Code extension ◄──────┘ reads the newest finished reply (stop_reason "end_turn"),
                │                    strips Markdown, splits it into sentences
                ▼
        speech-host.ps1  ──  hidden PowerShell process using System.Speech (SAPI)
                             speaks sentence by sentence; pause, resume, stop, speed and voice
                             changes take effect immediately

/voice ──> voice.ps1 ──> request file in ~/.claude-voice/requests ──> the VS Code window
           open on that folder handles it and writes back a one-line reply
```

| File | Role |
|---|---|
| `extension/extension.js` | Status bar, commands, `/voice` requests, talks to the speech host |
| `extension/panel.js` | The side panel |
| `extension/transcript.js` | Finds the latest complete response and converts Markdown to speech-friendly text |
| `extension/speech-host.ps1` | Speaks with System.Speech; JSON lines over stdin/stdout |
| `voice.ps1` | What `/voice` runs |
| `claude-command/voice.md` | Template for the `/voice` command |
| `install.ps1` | Installs the command and the extension (rerun after changing the extension) |

Claude Code's chat-history format isn't a documented API. If a Claude Code update changes it,
reading may stop working until `transcript.js` is updated.

## Voices

Only voices registered with SAPI appear, typically **Microsoft David Desktop** and
**Microsoft Zira Desktop** on English Windows, plus voices from installed language packs.
Windows 11's "natural" Narrator voices aren't available to SAPI.

Logs: **Output** panel → **Claude Voice**.

## Uninstall

```powershell
code --uninstall-extension local.claude-voice
Remove-Item "$env:USERPROFILE\.claude\commands\voice.md", "$env:USERPROFILE\.claude-voice" -Recurse
```

Then delete the cloned folder.

## License

[MIT](LICENSE)
