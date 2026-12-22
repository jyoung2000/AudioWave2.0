import type { PlaybackEngine } from '../lib/playback.js';

/** Bounded, in-memory event log. Never forward raw exceptions, console arguments or source URLs. */
export function sessionLog(engine: PlaybackEngine) {
  const lines: string[] = [];
  let notify = () => { /* The log starts before its view opens. */ };
  function add(scope: string, event: string) {
    lines.push(`${new Date().toISOString().slice(11, 23)}  ${scope}  ${event}`);
    if (lines.length > 250) lines.shift();
    notify();
  }
  let last = '';
  let loadingSince: number | undefined;
  engine.subscribe(({ status }) => {
    if (status === last) return;
    const now = performance.now();
    const ms = loadingSince === undefined ? '' : ' after ' + Math.round(now - loadingSince) + ' ms loading';
    loadingSince = status === 'loading' ? now : undefined;
    last = status;
    add('Player', status + ms);
  });
  engine.onEvent(e => {
    const code = e.type === 'error' ? engine.element.error?.code : null;
    const extra = e.type === 'crossfade-due' ? ' · ' + e.remainingMs + ' ms left' : code ? ' · media error ' + code : '';
    add('Audio', e.type + ' at ' + Math.round(e.positionMs) + ' ms' + extra);
  });
  window.addEventListener('online', () => add('Network', 'online'));
  window.addEventListener('offline', () => add('Network', 'offline'));
  document.addEventListener('visibilitychange', () => add('Page', document.hidden ? 'hidden' : 'visible'));
  window.addEventListener('error', () => add('Error', 'script error'));
  window.addEventListener('unhandledrejection', () => add('Error', 'unhandled promise rejection'));
  return {
    lines,
    listen(fn: () => void) { notify = fn; },
    note(line: string) {
      // Match fixed categories only. The remainder may include paths, names or tokens.
      const label = ['bridge ready', 'folder', 'kept', 'fetched', 'preview', 'streaming from a PC is unavailable',
        'hub credential not saved', 'search is unavailable', 'a new version is ready', 'replayed'].find(s => line.startsWith(s));
      if (label) add('App', label);
    },
  };
}

export function installLogView(panel: HTMLElement, log: ReturnType<typeof sessionLog>) {
  const section = document.createElement('section');
  section.setAttribute('aria-label', 'Live logs');
  section.innerHTML = `
    <h3 style="margin:16px 0 4px;font-size:inherit">Live Logs</h3>
    <p class="prefs__hint">Last 250 events in this tab, in UTC. Copy or export the same text shown below.</p>
    <textarea id="labLog" readonly aria-label="Live log entries" rows="7" spellcheck="false"
      style="box-sizing:border-box;display:block;width:100%;font-family:monospace;line-height:1.5;resize:vertical;color:var(--prefs-ink);background:var(--prefs-well-bg);border:1px solid var(--prefs-well-edge);border-radius:5px;padding:8px"></textarea>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0">
      <button class="prefs__btn" type="button" id="labCopy">Copy Logs</button>
      <button class="prefs__btn" type="button" id="labSave">Export Logs</button>
      <button class="prefs__btn" type="button" id="labClear">Clear Logs</button>
    </div>
    <p class="prefs__hint" role="status" id="labNotice"></p>`;
  panel.append(section);
  panel.querySelector<HTMLButtonElement>('#labExport')!.style.marginBlock = '8px';
  const box = section.querySelector('textarea')!;
  const notice = section.querySelector('#labNotice')!;
  const copy = section.querySelector<HTMLButtonElement>('#labCopy')!;
  const save = section.querySelector<HTMLButtonElement>('#labSave')!;
  const clear = section.querySelector<HTMLButtonElement>('#labClear')!;
  function refresh() {
    const follow = box.scrollHeight - box.clientHeight - box.scrollTop < 8;
    const top = box.scrollTop;
    box.value = log.lines.join('\n');
    box.scrollTop = follow ? box.scrollHeight : top;
    copy.disabled = save.disabled = clear.disabled = !box.value;
  }
  log.listen(refresh);
  refresh();
  clear.onclick = () => {
    log.lines.length = 0;
    refresh();
    notice.textContent = 'Logs cleared.';
  };
  copy.onclick = async () => {
    const text = box.value;
    try {
      await navigator.clipboard.writeText(text);
      notice.textContent = 'Logs copied.';
    } catch {
      // Clipboard API requires a secure context. Support local files and LAN HTTP.
      box.focus();
      box.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } catch { /* Leave the text selected. */ }
      notice.textContent = copied ? 'Logs copied.' : 'Logs selected. Use Copy on your device or choose Export Logs.';
    }
  };
  save.onclick = () => {
    downloadText(box.value, 'text/plain;charset=utf-8', 'airwave-logs-' + new Date().toISOString().replace(/[:.]/g, '-') + '.txt');
    notice.textContent = 'Log download requested.';
  };
}

export function downloadText(text: string, type: string, filename: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
