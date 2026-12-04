'use strict';
// Claude Voice: reads Claude Code's latest response aloud with the built-in Windows voices.
// Everything stays on this computer: Windows PowerShell + System.Speech (SAPI), no network.

const vscode = require('vscode');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { latestResponse, cleanForSpeech, splitSentences } = require('./transcript');
const { VoicePanel } = require('./panel');
const VERSION = require('./package.json').version;

const REQUEST_DIR = path.join(os.homedir(), '.claude-voice', 'requests');
const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

let ctx;
let log;
let host;
let watcher;
let pollTimer;
const ui = {};
let speech = { state: 'idle', index: 0, total: 0 };
let activeVoice = ''; // voice the speech host is actually using
let voicesCache = []; // installed Windows voices, as reported by the speech host
let panel;            // the Claude Voice side panel

// ---------------------------------------------------------------- settings

function settings() {
  const c = vscode.workspace.getConfiguration('claudeVoice');
  return {
    voice: c.get('voice', ''),
    rate: Math.max(-10, Math.min(10, Math.round(c.get('rate', 0)))),
    announceCode: c.get('announceCodeBlocks', true),
  };
}

const shortVoice = name => (name ? name.replace(/^Microsoft\s+/, '').replace(/\s+(Desktop|- .*)$/, '') : 'Default');
// SAPI speed runs from -10 (about 1/3 speed) to +10 (about 3x).
const speedLabel = rate => `${Math.pow(3, rate / 10).toFixed(2).replace(/0$/, '')}x`;

// ---------------------------------------------------------------- speech host

class SpeechHost {
  constructor(script) {
    this.script = script;
    this.proc = null;
    this.buffer = '';
    this.waiters = [];
  }

  get running() { return !!this.proc; }

  start() {
    if (this.proc) return;
    log.appendLine('Starting Windows speech host.');
    const proc = cp.spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.script], { windowsHide: true });
    this.proc = proc;
    proc.stdin.on('error', () => {});
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', chunk => {
      this.buffer += chunk;
      let nl;
      while ((nl = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line) continue;
        try { this.onEvent(JSON.parse(line)); } catch { log.appendLine('host: ' + line); }
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', d => log.appendLine('[speech host] ' + d.trim()));
    proc.on('error', err => {
      log.appendLine('Could not start PowerShell: ' + err.message);
      vscode.window.showErrorMessage('Claude Voice could not start Windows PowerShell: ' + err.message);
    });
    proc.on('exit', code => {
      log.appendLine(`Speech host exited (code ${code}).`);
      if (this.proc === proc) this.proc = null;
      setSpeech({ state: 'idle', index: 0, total: 0 });
    });
    const s = settings();
    this.write({ cmd: 'config', rate: s.rate, voice: s.voice });
  }

  write(msg) {
    if (this.proc) this.proc.stdin.write(JSON.stringify(msg) + '\n');
  }

  send(msg) {
    this.start();
    this.write(msg);
  }

  onEvent(ev) {
    if (ev.event === 'state') setSpeech(ev);
    else if (ev.event === 'config') { activeVoice = ev.voice || ''; render(); }
    else if (ev.event === 'error') {
      log.appendLine('Speech host: ' + ev.message);
      vscode.window.showWarningMessage('Claude Voice: ' + ev.message);
    }
    this.waiters = this.waiters.filter(w => !w(ev));
  }

  /** Resolves with the next event of this kind (or null after a timeout). */
  waitFor(kind, ms = 8000) {
    return new Promise(resolve => {
      let done = false;
      const fn = ev => {
        if (done || ev.event !== kind) return false;
        done = true;
        clearTimeout(timer);
        resolve(ev);
        return true;
      };
      const timer = setTimeout(() => {
        done = true;
        this.waiters = this.waiters.filter(w => w !== fn);
        resolve(null);
      }, ms);
      this.waiters.push(fn);
    });
  }

  dispose() {
    if (!this.proc) return;
    try { this.proc.stdin.end(); } catch { /* already closed */ }
    try { this.proc.kill(); } catch { /* already gone */ }
    this.proc = null;
  }
}

// ---------------------------------------------------------------- status bar

function setSpeech(ev) {
  speech = { state: ev.state || 'idle', index: ev.index || 0, total: ev.total || 0 };
  render();
}

function render() {
  const { main, stop, controls } = ui;
  if (!main) return;
  if (speech.state === 'speaking') {
    main.text = speech.total ? `$(debug-pause) Speaking ${Math.max(1, speech.index)}/${speech.total}` : '$(debug-pause) Speaking';
    main.tooltip = 'Claude Voice is speaking. Click to pause.';
    main.command = 'claudeVoice.pause';
  } else if (speech.state === 'paused') {
    main.text = '$(debug-continue) Paused';
    main.tooltip = 'Claude Voice is paused. Click to resume.';
    main.command = 'claudeVoice.resume';
  } else {
    main.text = '$(unmute) Voice';
    main.tooltip = "Claude Voice is idle. Click to read Claude's latest response aloud.";
    main.command = 'claudeVoice.read';
  }
  if (speech.state === 'idle') stop.hide(); else stop.show();

  const s = settings();
  const voice = activeVoice || s.voice;
  controls.text = `$(settings-gear) ${shortVoice(voice)} ${speedLabel(s.rate)}`;
  controls.tooltip = `Voice: ${voice || 'Windows default'}\nSpeed: ${speedLabel(s.rate)} (${s.rate >= 0 ? '+' : ''}${s.rate})\nClick to open the Claude Voice panel.`;
  if (panel) panel.refresh();
}

function snapshot() {
  const s = settings();
  return { ...speech, voice: activeVoice || s.voice, rate: s.rate, voices: voicesCache };
}

function createStatusBar() {
  ui.main = vscode.window.createStatusBarItem('claudeVoice.main', vscode.StatusBarAlignment.Right, 1000);
  ui.main.name = 'Claude Voice';
  ui.stop = vscode.window.createStatusBarItem('claudeVoice.stop', vscode.StatusBarAlignment.Right, 999);
  ui.stop.name = 'Claude Voice: Stop';
  ui.stop.text = '$(debug-stop)';
  ui.stop.tooltip = 'Stop reading';
  ui.stop.command = 'claudeVoice.stop';
  ui.controls = vscode.window.createStatusBarItem('claudeVoice.controls', vscode.StatusBarAlignment.Right, 998);
  ui.controls.name = 'Claude Voice: Controls';
  ui.controls.command = 'claudeVoice.showPanel';
  render();
  ui.main.show();
  ui.controls.show();
  ctx.subscriptions.push(ui.main, ui.stop, ui.controls);
}

// ---------------------------------------------------------------- actions

/**
 * Read Claude's latest complete response.
 * force: read even if it was already read. interactive: show VS Code messages (button / palette).
 * Returns a one-line summary (used to answer /voice).
 */
async function readLatest({ force = false, interactive = true, cwd } = {}) {
  const tell = msg => {
    if (interactive) vscode.window.showInformationMessage(msg);
    return msg;
  };
  const folders = cwd ? [cwd] : (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath);
  let latest;
  try {
    latest = latestResponse(folders);
  } catch (err) {
    log.appendLine('Reading chat history failed: ' + (err.stack || err));
    return tell("Claude Voice couldn't read Claude Code's chat history: " + err.message);
  }
  if (!latest) return tell('There is no Claude response to read yet.');

  if (!force && latest.id === ctx.globalState.get('lastReadId')) {
    const msg = 'No new response from Claude since the last one I read.';
    if (!interactive) return msg;
    const choice = await vscode.window.showInformationMessage(msg, 'Read it again');
    return choice ? readLatest({ force: true, interactive, cwd }) : msg;
  }

  const text = cleanForSpeech(latest.text, { announceCode: settings().announceCode });
  if (!text) return tell("Claude's latest response has nothing to read aloud (it was only code).");

  host.send({ cmd: 'speak', sentences: splitSentences(text) });
  await ctx.globalState.update('lastReadId', latest.id);
  log.appendLine(`Reading response ${latest.id} from ${latest.file}`);
  const words = text.split(/\s+/).length;
  const what = latest.kind === 'question' ? "Claude's question" : "Claude's latest response";
  return `Reading ${what} aloud (${words} words).`;
}

function pause() {
  if (speech.state === 'speaking') host.send({ cmd: 'pause' });
  return speech.state === 'idle' ? 'Nothing is being read.' : 'Paused.';
}

function resume() {
  if (speech.state === 'paused') host.send({ cmd: 'resume' });
  return speech.state === 'idle' ? 'Nothing is being read.' : 'Resumed.';
}

function stop() {
  if (host.running) host.send({ cmd: 'stop' });
  return 'Stopped.';
}

async function listVoices() {
  const reply = host.waitFor('voices');
  host.send({ cmd: 'voices' });
  const ev = await reply;
  if (!ev || !Array.isArray(ev.voices)) return null;
  voicesCache = ev.voices;
  return ev;
}

async function setVoice(name) {
  await vscode.workspace.getConfiguration('claudeVoice').update('voice', name, vscode.ConfigurationTarget.Global);
}

async function setRate(rate) {
  const r = Math.max(-10, Math.min(10, Math.round(rate)));
  await vscode.workspace.getConfiguration('claudeVoice').update('rate', r, vscode.ConfigurationTarget.Global);
  return r;
}

async function chooseVoice() {
  const result = await listVoices();
  if (!result || !result.voices.length) {
    vscode.window.showWarningMessage('Claude Voice found no Windows voices. Check Settings > Time & language > Speech.');
    return;
  }
  const items = result.voices.map(v => ({
    label: v.name,
    description: [v.culture, v.gender, v.name === result.current ? 'current' : ''].filter(Boolean).join(' · '),
    name: v.name,
  }));
  const pick = await vscode.window.showQuickPick(items, {
    title: 'Claude Voice: choose a Windows voice',
    placeHolder: 'Installed Windows voices',
  });
  if (!pick) return;
  await setVoice(pick.name);
  if (speech.state === 'idle') host.send({ cmd: 'speak', sentences: [`Hello, I'm ${shortVoice(pick.name)}.`] });
}

async function chooseSpeed() {
  const current = settings().rate;
  const items = [];
  for (let r = -10; r <= 10; r++) {
    items.push({
      label: `${speedLabel(r)}${r === 0 ? '  (normal)' : ''}`,
      description: `${r > 0 ? '+' : ''}${r}${r === current ? ' · current' : ''}`,
      rate: r,
    });
  }
  const pick = await vscode.window.showQuickPick(items, {
    title: 'Claude Voice: speaking speed',
    placeHolder: 'Pick a speed (-10 slowest, 0 normal, +10 fastest)',
    activeItems: [items[current + 10]],
  });
  if (pick) await setRate(pick.rate);
}

async function menu() {
  const s = settings();
  const items = [{ label: "$(unmute) Read Claude's latest response", run: () => readLatest() },
    { label: '$(history) Read the latest response again', run: () => readLatest({ force: true }) }];
  if (speech.state === 'speaking') items.push({ label: '$(debug-pause) Pause', run: pause });
  if (speech.state === 'paused') items.push({ label: '$(debug-continue) Resume', run: resume });
  if (speech.state !== 'idle') items.push({ label: '$(debug-stop) Stop', run: stop });
  items.push(
    { label: '$(person) Choose voice…', description: activeVoice || s.voice || 'Windows default', run: chooseVoice },
    { label: '$(dashboard) Speed…', description: speedLabel(s.rate), run: chooseSpeed },
    { label: '$(add) Faster', run: () => setRate(s.rate + 1) },
    { label: '$(remove) Slower', run: () => setRate(s.rate - 1) },
  );
  const pick = await vscode.window.showQuickPick(items, { title: 'Claude Voice' });
  if (pick) await pick.run();
}

// ---------------------------------------------------------------- /voice requests
// The /voice command in Claude Code runs voice.ps1, which drops a small JSON file in
// ~/.claude-voice/requests. The VS Code window open on that folder picks it up and replies.

function belongsToThisWindow(cwd) {
  if (!cwd) return false;
  const norm = p => path.resolve(p).toLowerCase().replace(/[\\/]+$/, '');
  const c = norm(cwd);
  return (vscode.workspace.workspaceFolders || []).some(f => {
    const w = norm(f.uri.fsPath);
    return c === w || c.startsWith(w + path.sep);
  });
}

async function runRequest(req) {
  const cmd = String(req.cmd || 'read').toLowerCase();
  const arg = String(req.arg || '').trim();
  switch (cmd) {
    case 'read':
    case 'play':
      return readLatest({ force: true, interactive: false, cwd: req.cwd });
    case 'pause': return pause();
    case 'resume': return resume();
    case 'stop': return stop();
    case 'voices': {
      const r = await listVoices();
      if (!r) return 'Could not list the Windows voices.';
      return `Installed voices: ${r.voices.map(v => `${v.name} (${v.culture}, ${v.gender})`).join('; ')}. Current: ${r.current}.`;
    }
    case 'voice': {
      const r = await listVoices();
      if (!r) return 'Could not list the Windows voices.';
      if (!arg) return `Current voice: ${r.current}. Installed: ${r.voices.map(v => v.name).join(', ')}.`;
      const match = r.voices.find(v => v.name.toLowerCase() === arg.toLowerCase())
        || r.voices.find(v => v.name.toLowerCase().includes(arg.toLowerCase()));
      if (!match) return `No installed voice matches "${arg}". Installed: ${r.voices.map(v => v.name).join(', ')}.`;
      await setVoice(match.name);
      return `Voice set to ${match.name}.`;
    }
    case 'speed':
    case 'rate': {
      const cur = settings().rate;
      let r;
      if (/^(faster|up|\+)$/i.test(arg)) r = cur + 1;
      else if (/^(slower|down|-)$/i.test(arg)) r = cur - 1;
      else if (/^normal$/i.test(arg)) r = 0;
      else if (/^[+-]?\d+$/.test(arg)) r = parseInt(arg, 10);
      else return `Current speed: ${speedLabel(cur)} (${cur}). Use a number from -10 to 10, or faster, slower, normal.`;
      r = await setRate(r);
      return `Speed set to ${speedLabel(r)} (${r}).`;
    }
    case 'status': {
      const s = settings();
      return `Claude Voice ${VERSION} is ${speech.state}. Voice: ${activeVoice || s.voice || 'Windows default'}. Speed: ${speedLabel(s.rate)} (${s.rate}).`;
    }
    default:
      return 'Usage: /voice [read | pause | resume | stop | voices | voice <name> | speed <-10..10|faster|slower|normal> | status]';
  }
}

const seen = new Set();

function writeReply(id, message) {
  const tmp = path.join(REQUEST_DIR, `${id}.reply.tmp`);
  fs.writeFileSync(tmp, message, 'utf8');
  fs.renameSync(tmp, path.join(REQUEST_DIR, `${id}.reply`));
}

function considerRequest(file) {
  if (seen.has(file)) return;
  let req;
  try { req = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return; }
  seen.add(file);
  const claim = async () => {
    const claimed = `${file}.${process.pid}`;
    try { fs.renameSync(file, claimed); } catch { seen.delete(file); return; } // another window took it
    seen.delete(file);
    try { fs.unlinkSync(claimed); } catch { /* ignore */ }
    let message;
    try { message = await runRequest(req); } catch (err) { message = 'Claude Voice error: ' + err.message; }
    try { writeReply(req.id, String(message)); } catch (err) { log.appendLine('Reply failed: ' + err.message); }
  };
  // The window open on the request's folder answers at once; any other window only if nobody does.
  if (belongsToThisWindow(req.cwd)) claim();
  else setTimeout(claim, 1500);
}

function scanRequests() {
  let names;
  try { names = fs.readdirSync(REQUEST_DIR); } catch { return; }
  const now = Date.now();
  for (const name of names) {
    const file = path.join(REQUEST_DIR, name);
    if (name.endsWith('.json')) considerRequest(file);
    else {
      // Tidy up replies nobody collected.
      try { if (now - fs.statSync(file).mtimeMs > 60000) fs.unlinkSync(file); } catch { /* ignore */ }
    }
  }
}

function watchRequests() {
  fs.mkdirSync(REQUEST_DIR, { recursive: true });
  try {
    watcher = fs.watch(REQUEST_DIR, () => scanRequests());
  } catch (err) {
    log.appendLine('File watching unavailable, polling instead: ' + err.message);
  }
  pollTimer = setInterval(scanRequests, 2000); // backup in case a watch event is missed
  scanRequests();
}

// ---------------------------------------------------------------- activation

function activate(context) {
  ctx = context;
  log = vscode.window.createOutputChannel('Claude Voice');
  host = new SpeechHost(context.asAbsolutePath('speech-host.ps1'));
  context.subscriptions.push(log, { dispose: () => host.dispose() });

  createStatusBar();

  panel = new VoicePanel({
    read: () => readLatest({ interactive: false }),
    readAgain: () => readLatest({ force: true, interactive: false }),
    pause, resume, stop, setVoice, setRate,
    loadVoices: listVoices,
    snapshot,
  });
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('claudeVoice.panel', panel, {
    webviewOptions: { retainContextWhenHidden: true },
  }));

  // Open the panel once after install so it's easy to find.
  if (!context.globalState.get('panelIntroduced')) {
    context.globalState.update('panelIntroduced', true);
    setTimeout(() => vscode.commands.executeCommand('claudeVoice.panel.focus'), 1500);
  }

  const commands = {
    'claudeVoice.showPanel': () => vscode.commands.executeCommand('claudeVoice.panel.focus'),
    'claudeVoice.read': () => readLatest(),
    'claudeVoice.readAgain': () => readLatest({ force: true }),
    'claudeVoice.pause': pause,
    'claudeVoice.resume': resume,
    'claudeVoice.togglePause': () => (speech.state === 'paused' ? resume() : pause()),
    'claudeVoice.stop': stop,
    'claudeVoice.chooseVoice': chooseVoice,
    'claudeVoice.setSpeed': chooseSpeed,
    'claudeVoice.faster': () => setRate(settings().rate + 1),
    'claudeVoice.slower': () => setRate(settings().rate - 1),
    'claudeVoice.menu': menu,
  };
  for (const [id, fn] of Object.entries(commands)) {
    context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  }

  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
    if (!e.affectsConfiguration('claudeVoice')) return;
    const s = settings();
    if (host.running) host.write({ cmd: 'config', rate: s.rate, voice: s.voice });
    render();
  }));

  try {
    watchRequests();
  } catch (err) {
    log.appendLine('Could not watch for /voice requests: ' + err.message);
  }
  context.subscriptions.push({
    dispose: () => {
      if (watcher) watcher.close();
      clearInterval(pollTimer);
    },
  });
  log.appendLine('Claude Voice is ready.');
}

function deactivate() {
  if (host) host.dispose();
}

module.exports = { activate, deactivate };
