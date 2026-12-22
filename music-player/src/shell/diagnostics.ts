import { downloadText } from './live-log.js';
import type { PlayerDatabase } from '../lib/db.js';
import type { PlaybackEngine } from '../lib/playback.js';

type Monitor = NonNullable<ReturnType<PlaybackEngine['monitor']>>;
const round = (v: number) => Math.round(v * 10) / 10;
const dbfs = (v: number) => v > 1e-7 ? round(20 * Math.log10(v)) : null;
const unit = (value: number | null, suffix: string) => value === null ? '—' : value + ' ' + suffix;

/** Side branches only. The speakers keep their original route and gain. */
function meters({ context, graph }: Monitor) {
  const input = context.createAnalyser();
  const output = context.createAnalyser();
  const splitter = context.createChannelSplitter(2);
  const channels = [context.createAnalyser(), context.createAnalyser()];
  output.connect(splitter);
  // K weighting for a 400 ms estimate on the stereo output, using the browser's filters.
  const shelf = context.createBiquadFilter();
  shelf.type = 'highshelf';
  shelf.frequency.value = 1682;
  shelf.gain.value = 4;
  const highpass = context.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = 38;
  highpass.Q.value = -6;
  const weighted = context.createChannelSplitter(2);
  output.connect(shelf).connect(highpass).connect(weighted);
  const loudness = channels.map((channel, i) => {
    splitter.connect(channel, i);
    const analyser = context.createAnalyser();
    analyser.fftSize = 32768;
    weighted.connect(analyser, i);
    return analyser;
  });
  const detach = graph.monitor(input, output);
  const wave = new Float32Array(2048);
  const bins = new Uint8Array(output.frequencyBinCount);
  const samples = new Float32Array(32768);
  const count = Math.round(context.sampleRate * 0.4);
  const peak = (node: AnalyserNode) => {
    node.getFloatTimeDomainData(wave);
    let max = 0;
    for (const v of wave) max = Math.max(max, Math.abs(v));
    return max;
  };
  return {
    read() {
      output.getByteFrequencyData(bins);
      let energy = 0;
      if (count <= samples.length) for (const channel of loudness) {
        channel.getFloatTimeDomainData(samples);
        for (let i = samples.length - count; i < samples.length; i++) energy += samples[i]! ** 2;
      }
      const out = Math.max(...channels.map(peak));
      return { bins, inputDb: dbfs(peak(input)), outputDb: dbfs(out), overload: out >= 1,
        lufsEstimate: energy > 1e-14 * count ? round(-0.691 + 10 * Math.log10(energy / count)) : null };
    },
    close() {
      detach();
      for (const node of [input, output, splitter, ...channels, shelf, highpass, weighted, ...loudness]) node.disconnect();
    },
  };
}

export function installDiagnostics(panel: HTMLDetailsElement, engine: PlaybackEngine, db: PlayerDatabase) {
  const list = panel.querySelector('dl')!;
  const canvas = panel.querySelector('canvas')!;
  const ctx = canvas.getContext('2d');
  const values = new Map<string, HTMLElement>();
  const events: { kind: string; elapsedMs: number }[] = [];
  let snapshot = {};
  let started = 0;
  let timer: number | undefined;
  let off: (() => void) | undefined;
  let meter: ReturnType<typeof meters> | undefined;
  let track: string | null = null;
  let format = '';
  let waits = 0;
  let clips = 0;
  let waitingAt: number | null = null;
  let lastWaitMs: number | null = null;
  let lastStatus = '';
  function record(kind: string) {
    events.push({ kind, elapsedMs: Math.round(performance.now() - started) });
    if (events.length > 32) events.shift();
    panel.querySelector('#labEvents')!.textContent = events.slice(-5).map(e => e.kind).join(' · ');
  }
  function render(rows: Record<string, string>) {
    for (const [label, text] of Object.entries(rows)) {
      let cell = values.get(label);
      if (!cell) {
        const term = document.createElement('dt');
        term.textContent = label;
        cell = document.createElement('dd');
        cell.style.cssText = 'text-align:right;margin:0';
        list.append(term, cell);
        values.set(label, cell);
      }
      if (cell.textContent !== text) cell.textContent = text;
    }
  }
  function tick() {
    const state = engine.getState();
    const monitor = engine.monitor();
    if (monitor && !meter) meter = meters(monitor);
    if (!monitor && meter) { meter.close(); meter = undefined; }
    if (state.trackId !== track) {
      const id = track = state.trackId;
      format = '';
      if (id) void db.get('tracks', id).then(row => {
        if (id !== track || !row?.format) return;
        const f = row.format;
        // Strict codec vocabulary. Never interpolate arbitrary file tags into a report.
        const codec = ['PCM','FLAC','ALAC','AAC','Opus','Vorbis','MP3','MPEG 1 Layer 3'].find(c => c.toLowerCase() === f.codec?.toLowerCase());
        const bits = codec === 'PCM' && f.sampleRateHz && f.channels && f.bitrateKbps
          ? Math.round(f.bitrateKbps * 1000 / (f.sampleRateHz * f.channels)) : 0;
        format = [codec, f.sampleRateHz && f.sampleRateHz + ' Hz', f.bitrateKbps && f.bitrateKbps + ' kbps',
          bits && '~' + bits + ' bit'].filter(Boolean).join(' · ');
      }).catch(() => { /* Unindexed streams can still be metered. */ });
    }
    const signal = state.status === 'playing' ? meter?.read() : null;
    if (signal?.overload) clips++;
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = getComputedStyle(panel).getPropertyValue('--prefs-sel') || '#397cd0';
      const bins = signal?.bins;
      if (bins) for (let x = 0; x < 60; x++) {
        const edge = (i: number) => Math.floor(bins.length ** (i / 60));
        const low = edge(x);
        const h = Math.max(...bins.subarray(low, Math.max(low + 1, edge(x + 1)))) * 70 / 255;
        ctx.fillRect(x * 10 + 1, 74 - h, 8, h);
      }
    }
    const graph = monitor?.graph.getState();
    const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    const metrics = {
      status: state.status, format: format || null, contextHz: monitor?.context.sampleRate ?? null,
      latencyMs: monitor ? round(monitor.graph.getLatency().totalMs) : null,
      inputDb: signal?.inputDb ?? null, outputDb: signal?.outputDb ?? null, lufsEstimate: signal?.lufsEstimate ?? null,
      overloadWindows: clips, waits, lastWaitMs, bufferedPercent: Math.round(state.buffered * 100),
      retuneCents: graph?.retune.active ? round(graph.retune.totalCents) : null,
      trimDb: graph ? round(graph.headroomTrimDb) : null, limiter: graph?.limiterEnabled ?? null,
      heapMiB: memory ? round(memory.usedJSHeapSize / 1048576) : null,
    };
    snapshot = { schema: 1, ...metrics, events };
    render({
      Playback: metrics.status, Source: format || '—',
      'Output / latency': unit(metrics.contextHz, 'Hz') + ' / ' + unit(metrics.latencyMs, 'ms'),
      'EQ input / output': unit(metrics.inputDb, 'dBFS') + ' / ' + unit(metrics.outputDb, 'dBFS'),
      'Loudness (est.)': unit(metrics.lufsEstimate, 'LUFS-M'), 'Overload windows': String(clips),
      'Trim / limiter': graph ? unit(metrics.trimDb, 'dB') + (graph.limiterEnabled ? ' / On' : ' / Off') : '—',
      'Pitch request': unit(metrics.retuneCents, 'cents'),
      'Buffered': metrics.bufferedPercent + '%', 'Waits / last': waits + ' / ' + unit(lastWaitMs, 'ms'),
      'JS heap': unit(metrics.heapMiB, 'MiB'),
    });
  }
  function reconcile() {
    const visible = panel.open && !document.hidden && panel.getClientRects().length > 0;
    if (visible && timer === undefined) {
      events.length = 0;
      lastStatus = '';
      waits = clips = 0;
      waitingAt = lastWaitMs = null;
      started = performance.now();
      const unsubscribe = engine.subscribe(({ status }) => {
        if (status === lastStatus) return;
        if (status === 'loading' && lastStatus === 'playing') { waits++; waitingAt = performance.now(); }
        if (waitingAt !== null && status !== 'loading') {
          lastWaitMs = Math.round(performance.now() - waitingAt);
          waitingAt = null;
        }
        lastStatus = status;
        record(status);
      });
      const unlisten = engine.onEvent(event => record(event.type));
      off = () => { unsubscribe(); unlisten(); };
      tick();
      timer = window.setInterval(tick, 125);
    } else if (!visible && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
      off?.();
      meter?.close();
      meter = undefined;
      track = null;
    }
  }
  panel.querySelector('button')!.addEventListener('click', () => {
    tick();
    downloadText(JSON.stringify(snapshot, null, 2), 'application/json', 'airwave-diagnostics.json');
  });
  panel.addEventListener('toggle', reconcile);
  document.addEventListener('visibilitychange', reconcile);
  new ResizeObserver(reconcile).observe(panel);
  reconcile();
}
