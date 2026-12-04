'use strict';
// Finds Claude Code's latest *complete* response in its local chat history and turns
// Markdown into plain sentences for text-to-speech. No VS Code dependency, so it can be tested alone.
//
// Claude Code stores each session as JSON lines in ~/.claude/projects/<folder>/<session>.jsonl.
// A finished reply is an assistant message whose stop_reason is "end_turn". Text written between
// tool calls (stop_reason "tool_use"), tool output, thinking and metadata are never read.

const fs = require('fs');
const os = require('os');
const path = require('path');

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');

/** Claude Code's folder name for a working directory, e.g. c:\AI\Setting -> c--AI-Setting */
function projectDirFor(cwd) {
  return path.join(PROJECTS_DIR, cwd.replace(/[^a-zA-Z0-9]/g, '-'));
}

/** Session transcripts, newest first: from the given folders, or from every project if none match. */
function transcriptsFor(folders) {
  const list = [];
  const collect = dir => {
    let names;
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const file = path.join(dir, name);
      try { list.push({ file, mtime: fs.statSync(file).mtimeMs }); } catch { /* deleted meanwhile */ }
    }
  };
  for (const folder of folders) collect(projectDirFor(folder));
  if (!list.length) {
    let dirs = [];
    try { dirs = fs.readdirSync(PROJECTS_DIR); } catch { /* no history yet */ }
    for (const d of dirs) collect(path.join(PROJECTS_DIR, d));
  }
  return list.sort((a, b) => b.mtime - a.mtime).map(t => t.file);
}

function blocks(content) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content : [];
}

/** A message you typed (not a tool result or an injected/meta message). */
function isPrompt(entry) {
  if (entry.type !== 'user' || entry.isMeta || entry.isCompactSummary) return false;
  const b = blocks((entry.message || {}).content);
  return b.some(x => x.type === 'text') && !b.some(x => x.type === 'tool_result');
}

function promptText(entry) {
  return blocks((entry.message || {}).content).filter(x => x.type === 'text').map(x => x.text).join('\n');
}

/** Turns started by /voice are skipped, so asking to hear a response never replaces it. */
function isVoiceCommand(entry) {
  return /<command-name>\/voice<\/command-name>/.test(promptText(entry));
}

/**
 * Scan lines from the end. Returns {found} when the latest readable item is identified,
 * or {needMore:true} when the window may have cut the relevant turn off.
 * A readable item is either a finished reply (kind "reply") or a question Claude is
 * still waiting for you to answer in the AskUserQuestion box (kind "question").
 */
function scanLines(lines, atFileStart) {
  let pending = null;          // newest readable item whose surroundings we're still checking
  const answered = new Set();  // tool calls that already have a result (seen later in the file)
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || !(line.includes('"type":"assistant"') || line.includes('"type":"user"'))) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; } // e.g. a line still being written
    if (e.isSidechain) continue; // subagent work

    if (e.type === 'user') {
      for (const b of blocks((e.message || {}).content)) if (b.type === 'tool_result') answered.add(b.tool_use_id);
    }

    if (pending && pending.kind === 'question') {
      // Pick up any text Claude wrote right before the question, then stop.
      const b = blocks((e.message || {}).content);
      if (e.type !== 'assistant' || b.some(x => x.type === 'tool_use')) return { found: pending };
      const text = b.filter(x => x.type === 'text').map(x => x.text).join('');
      if (text.trim()) pending.parts.unshift(text);
      continue;
    }

    if (e.type === 'assistant') {
      const m = e.message || {};
      if (!pending) {
        const q = blocks(m.content).find(b => b.type === 'tool_use' && b.name === 'AskUserQuestion' && !answered.has(b.id));
        if (q) {
          pending = { kind: 'question', id: q.id, questions: (q.input || {}).questions || [], parts: [], timestamp: e.timestamp, sessionId: e.sessionId };
          continue;
        }
      }
      if (m.stop_reason !== 'end_turn') continue;
      const text = blocks(m.content).filter(b => b.type === 'text').map(b => b.text).join('');
      const id = m.id || e.uuid;
      if (!pending) {
        if (text.trim()) pending = { kind: 'reply', id, parts: [text], timestamp: e.timestamp, sessionId: e.sessionId };
      } else if (pending.id === id && text) {
        pending.parts.unshift(text);
      }
    } else if (isPrompt(e) && pending) {
      if (isVoiceCommand(e)) pending = null; // keep looking further back
      else return { found: pending };
    }
  }
  if (pending && atFileStart) return { found: pending };
  return atFileStart ? { found: null } : { needMore: true };
}

function readTail(file, bytes) {
  const size = fs.statSync(file).size;
  const start = Math.max(0, size - bytes);
  const buf = Buffer.alloc(size - start);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, buf.length, start); } finally { fs.closeSync(fd); }
  const lines = buf.toString('utf8').split('\n');
  if (start > 0) lines.shift(); // first line is probably cut in half
  return { lines, atFileStart: start === 0 };
}

/** Turn the AskUserQuestion box into something that reads well aloud. */
function questionsToText(questions) {
  const qs = Array.isArray(questions) ? questions : [];
  const lines = [qs.length === 1 ? 'Claude is asking you a question.' : `Claude is asking you ${qs.length} questions.`];
  qs.forEach((q, i) => {
    const header = q.header ? String(q.header) : '';
    if (qs.length > 1) lines.push(`Question ${i + 1}${header ? ', ' + header : ''}.`);
    else if (header) lines.push(header + '.');
    lines.push(String(q.question || ''));
    if (q.multiSelect) lines.push('You can choose more than one.');
    lines.push('The options are:');
    (q.options || []).forEach((o, j) => {
      const label = String(o.label || '').replace(/\s*\(recommended\)\s*$/i, ', recommended');
      lines.push(`Option ${j + 1}: ${label}.${o.description ? ' ' + o.description : ''}`);
    });
    lines.push('Or choose Other to type your own answer.');
  });
  return lines.filter(Boolean).join('\n');
}

/** Latest readable item in one transcript, reading only as much of the file's end as needed. */
function latestInTranscript(file) {
  for (let bytes = 2 * 1024 * 1024; ; bytes *= 4) {
    const { lines, atFileStart } = readTail(file, bytes);
    const r = scanLines(lines, atFileStart);
    if (!r.needMore) {
      const f = r.found;
      if (!f) return null;
      const text = f.kind === 'question'
        ? [...f.parts, questionsToText(f.questions)].filter(t => t.trim()).join('\n\n')
        : f.parts.join('\n\n');
      return { kind: f.kind, id: f.id, text, timestamp: f.timestamp, sessionId: f.sessionId, file };
    }
  }
}

/**
 * {kind, id, text, timestamp, sessionId, file} for what Claude last said: an unanswered
 * question if Claude is waiting on one, otherwise its latest complete response. Null if none.
 */
function latestResponse(folders) {
  for (const file of transcriptsFor(folders).slice(0, 5)) {
    const found = latestInTranscript(file);
    if (found) return found;
  }
  return null;
}

// ------------------------------------------------------------------ Markdown -> speech

function cleanForSpeech(markdown, { announceCode = true } = {}) {
  const codeNote = announceCode ? '\nCode block skipped.\n' : '\n';
  let t = String(markdown).replace(/\r\n?/g, '\n');

  t = t.replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g, '');            // ANSI colour / cursor codes
  t = t.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');    // ANSI OSC sequences
  t = t.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ');            // other control characters

  t = t.replace(/```[\s\S]*?```/g, codeNote);                 // fenced code / terminal output
  t = t.replace(/```[\s\S]*$/g, codeNote);                    // unterminated fence
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');             // images -> alt text
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');              // links -> link text
  t = t.replace(/<https?:\/\/[^>\s]+>/g, ' a link ');
  t = t.replace(/https?:\/\/[^\s)]+/g, ' a link ');
  t = t.replace(/`([^`\n]*)`/g, '$1');                        // inline code -> its text
  t = t.replace(/<\/?[a-zA-Z][^>\n]*>/g, ' ');                // HTML tags

  const lines = [];
  for (const raw of t.split('\n')) {
    let s = raw.trim();
    if (!s) continue;
    if (/^\|?[\s:|-]+\|[\s:|-]*$/.test(s) && s.includes('-')) continue; // table separator row
    if (/^([-*_]\s*){3,}$/.test(s)) continue;                           // horizontal rule
    if (s.startsWith('|')) s = s.replace(/^\||\|$/g, '').split('|').map(c => c.trim()).filter(Boolean).join(', ');
    s = s.replace(/^#{1,6}\s+/, '');           // headings
    s = s.replace(/^(>\s?)+/, '');             // block quotes
    s = s.replace(/^([-*+]|\d+[.)])\s+/, '');  // list markers
    s = s.replace(/^\[[ xX]\]\s+/, '');        // task-list boxes
    if (s && !/[.!?:;,]$/.test(s)) s += '.';   // pause at the end of each line
    lines.push(s);
  }
  t = lines.join(' ');

  t = t.replace(/(\*\*|__|\*|~~)(?=\S)([\s\S]*?\S)\1/g, '$2'); // bold, italic, strike-through
  t = t.replace(/(?<=\w)_(?=\w)/g, ' ');                       // snake_case -> words
  t = t.replace(/(?<=\S)\\(?=\S)/g, ' ');                       // C:\path\to -> spaced words
  t = t.replace(/(\d)\s*–\s*(\d)/g, '$1 to $2');
  t = t.replace(/\s*(?:->|=>|→)\s*/g, ' to ');
  t = t.replace(/\s*[—–]\s*/g, ', ');
  t = t.replace(/&/g, ' and ').replace(/≈/g, ' about ').replace(/×/g, ' times ');
  t = t.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu, ''); // emoji
  t = t.replace(/[*#|<>{}\[\]^~`]/g, ' ');                      // leftover symbols

  t = t.replace(/\s+/g, ' ').trim();
  t = t.replace(/\s+([.,!?;:])/g, '$1');
  t = t.replace(/([.!?;:,])(?:\s*[.,;:])+/g, '$1');            // ". ." left after removals
  return t;
}

/** Sentences for the speaker; long ones are split at commas so pause/speed changes stay responsive. */
function splitSentences(text, maxLen = 300) {
  const out = [];
  for (let s of text.split(/(?<=[.!?])\s+/)) {
    while (s.length > maxLen) {
      let cut = s.lastIndexOf(', ', maxLen);
      if (cut < maxLen / 3) cut = s.lastIndexOf(' ', maxLen);
      if (cut <= 0) cut = maxLen;
      out.push(s.slice(0, cut + 1).trim());
      s = s.slice(cut + 1).trim();
    }
    if (s.trim()) out.push(s.trim());
  }
  return out;
}

module.exports = { latestResponse, latestInTranscript, cleanForSpeech, splitSentences, projectDirFor, PROJECTS_DIR };
