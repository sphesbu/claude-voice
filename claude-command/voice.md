---
description: Read Claude's latest response aloud with Windows voices (also pause, resume, stop, voices, voice <name>, speed <n>)
argument-hint: [read | pause | resume | stop | voices | voice <name> | speed <-10..10|faster|slower|normal> | status]
---
Run exactly this with the PowerShell tool:

& "{{VOICE_PS1}}" $ARGUMENTS

Then reply with one short sentence that repeats what it printed. Do nothing else: don't read, summarize or repeat any earlier response yourself.
