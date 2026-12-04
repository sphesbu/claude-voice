'use strict';
// The Claude Voice side panel: status light, Read / Pause / Resume / Stop buttons,
// voice dropdown and speed slider. Plain HTML styled with VS Code's theme colours.

const crypto = require('crypto');

class VoicePanel {
  /** actions: { read, readAgain, pause, resume, stop, setVoice, setRate, loadVoices, snapshot } */
  constructor(actions) {
    this.actions = actions;
    this.view = null;
    this.message = '';
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = html();
    view.webview.onDidReceiveMessage(msg => this.onMessage(msg).catch(err => this.say('Error: ' + err.message)));
    view.onDidChangeVisibility(() => { if (view.visible) this.refresh(); });
    view.onDidDispose(() => { this.view = null; });
  }

  async onMessage(msg) {
    const a = this.actions;
    switch (msg.type) {
      case 'ready': this.refresh(); await a.loadVoices(); this.refresh(); break;
      case 'read': this.say(await a.read()); break;
      case 'again': this.say(await a.readAgain()); break;
      case 'pause': a.pause(); break;
      case 'resume': a.resume(); break;
      case 'stop': a.stop(); break;
      case 'voice': await a.setVoice(msg.name); this.say(`Voice set to ${msg.name}.`); break;
      case 'rate': await a.setRate(msg.value); break;
    }
  }

  say(message) {
    this.message = message || '';
    this.refresh();
  }

  refresh() {
    if (this.view) this.view.webview.postMessage({ type: 'state', ...this.actions.snapshot(), message: this.message });
  }
}

function html() {
  const nonce = crypto.randomBytes(16).toString('hex');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 10px 14px; }
  .status { display: flex; align-items: center; gap: 8px; font-weight: 600; margin: 2px 0 14px; }
  .dot { width: 10px; height: 10px; border-radius: 50%; background: var(--vscode-disabledForeground, #888); flex: none; }
  .speaking .dot { background: var(--vscode-testing-iconPassed, #3fb950); animation: pulse 1s ease-in-out infinite; }
  .paused .dot { background: var(--vscode-editorWarning-foreground, #d29922); }
  @keyframes pulse { 50% { opacity: .35; } }
  button { width: 100%; padding: 6px 8px; margin: 3px 0; border: 1px solid var(--vscode-button-border, transparent); border-radius: 2px;
           cursor: pointer; font: inherit; background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  button:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  button.secondary:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground); }
  button:disabled { opacity: .4; cursor: default; }
  .row { display: flex; gap: 6px; }
  .row button { flex: 1; }
  label { display: block; margin: 16px 0 5px; color: var(--vscode-descriptionForeground); }
  select { width: 100%; padding: 4px; font: inherit; background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground);
           border: 1px solid var(--vscode-dropdown-border, transparent); }
  input[type=range] { width: 100%; accent-color: var(--vscode-button-background); }
  .scale { display: flex; justify-content: space-between; font-size: .85em; color: var(--vscode-descriptionForeground); }
  .msg { margin-top: 16px; line-height: 1.4; color: var(--vscode-descriptionForeground); min-height: 1.4em; }
</style>
</head>
<body>
  <div id="status" class="status idle"><span class="dot"></span><span id="statusText">Idle</span></div>

  <button id="read">Read Claude's latest response</button>
  <div class="row">
    <button id="pause" class="secondary">Pause</button>
    <button id="resume" class="secondary">Resume</button>
    <button id="stop" class="secondary">Stop</button>
  </div>
  <button id="again" class="secondary">Read it again</button>

  <label for="voice">Voice</label>
  <select id="voice"><option>Loading voices…</option></select>

  <label for="rate">Speed: <span id="rateLabel">1.0x</span></label>
  <input id="rate" type="range" min="-10" max="10" step="1" value="0">
  <div class="scale"><span>Slower</span><span>Normal</span><span>Faster</span></div>

  <div id="msg" class="msg"></div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const send = (type, extra = {}) => vscode.postMessage({ type, ...extra });
  const speed = r => Math.pow(3, r / 10).toFixed(2).replace(/0$/, '') + 'x';
  let dragging = false;

  for (const id of ['read', 'again', 'pause', 'resume', 'stop']) $(id).addEventListener('click', () => send(id));
  $('voice').addEventListener('change', e => send('voice', { name: e.target.value }));
  $('rate').addEventListener('input', e => { dragging = true; $('rateLabel').textContent = speed(+e.target.value); });
  $('rate').addEventListener('change', e => { dragging = false; send('rate', { value: +e.target.value }); });

  window.addEventListener('message', ({ data }) => {
    if (data.type !== 'state') return;
    const st = data.state;
    $('status').className = 'status ' + st;
    $('statusText').textContent = st === 'speaking'
      ? (data.total ? 'Speaking: sentence ' + Math.max(1, data.index) + ' of ' + data.total : 'Speaking')
      : st === 'paused' ? 'Paused' : 'Idle';
    $('pause').disabled = st !== 'speaking';
    $('resume').disabled = st !== 'paused';
    $('stop').disabled = st === 'idle';

    const sel = $('voice');
    if (data.voices && data.voices.length) {
      const names = data.voices.map(v => v.name).join('|');
      if (sel.dataset.names !== names) {
        sel.innerHTML = '';
        for (const v of data.voices) {
          const o = document.createElement('option');
          o.value = v.name;
          o.textContent = v.name.replace(/^Microsoft /, '') + ' (' + v.culture + ', ' + v.gender + ')';
          sel.appendChild(o);
        }
        sel.dataset.names = names;
      }
      if (data.voice) sel.value = data.voice;
    }
    if (!dragging) {
      $('rate').value = data.rate;
      $('rateLabel').textContent = speed(data.rate);
    }
    $('msg').textContent = data.message || '';
  });

  send('ready');
</script>
</body>
</html>`;
}

module.exports = { VoicePanel };
