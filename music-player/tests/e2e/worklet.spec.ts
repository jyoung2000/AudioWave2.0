/**
 * The pitch-shifter worklet, as the deployed app actually ships it.
 *
 * This exists because preserve-tempo retuning was dead in the served build for some time while every
 * test stayed green. The DSP has thorough unit tests, but they import `PitchShifterCore` directly —
 * they never ask whether a browser can load the file the app points the audio thread at. It could
 * not: `new URL('…/pitch-shifter.ts', import.meta.url)` made Vite inline the *TypeScript source* as
 * a `data:video/mp2t` URL, and `addModule()` cannot compile TypeScript, so retune silently fell back
 * to changing playback speed.
 *
 * So the check here is deliberately end-of-pipeline: take the asset the build emitted, hand it to a
 * real `AudioContext` in a real browser, and construct the node by the name the graph looks for.
 */
import type * as Graph from '../../../packages/audio-core/src/graph.js';
import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ASSETS = fileURLToPath(new URL('../../dist/assets/', import.meta.url));
const PROCESSOR_NAME = 'np-pitch-shifter';

/** The one emitted worklet script. More than one would mean the build is emitting it twice. */
function workletAssetName(): string {
  const matches = readdirSync(ASSETS).filter((name) => /^pitch-shifter-.*\.js$/.test(name));
  expect(matches, 'the build emitted no compiled pitch-shifter asset').toHaveLength(1);
  return matches[0]!;
}

test('the built worklet is compiled JavaScript a browser can load', async ({ page }) => {
  const name = workletAssetName();

  // The app must point at that file, not at something else it happens to have emitted.
  const chunks = readdirSync(ASSETS)
    .filter((f) => f.endsWith('.js') && f !== name)
    .map((f) => readFileSync(`${ASSETS}${f}`, 'utf8'));
  expect(chunks.some((source) => source.includes(name)), `no built chunk references ${name}`).toBe(true);

  await page.goto('/');
  const result = await page.evaluate(
    async ([url, processor]) => {
      const context = new AudioContext();
      try {
        await context.audioWorklet.addModule(url!);
        const node = new AudioWorkletNode(context, processor!);
        return { loaded: true, ratio: node.parameters.get('ratio')?.value ?? null, error: null as string | null };
      } catch (error) {
        return { loaded: false, ratio: null, error: error instanceof Error ? error.message : String(error) };
      } finally {
        await context.close();
      }
    },
    [`/assets/${name}`, PROCESSOR_NAME],
  );

  expect(result.error).toBeNull();
  expect(result.loaded).toBe(true);
  // Constructing by name only succeeds if `registerProcessor` ran, and `ratio` is the parameter the
  // graph ramps — bypass deliberately is not one, it travels over the port.
  expect(result.ratio).toBe(1);
});

test('the real Web Audio EQ follows cut, boost and automatic headroom within 0.5 dB', async ({ page }) => {
  const { build } = await import('esbuild');
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../../../packages/audio-core/src/graph.ts', import.meta.url))],
    format: 'iife', globalName: 'AudioQA', bundle: true, write: false, platform: 'browser',
  });
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
  const readings = await page.evaluate(async () => {
    const { createAudioEngine } = (window as unknown as { AudioQA: typeof Graph }).AudioQA;
    const readings = [];
    for (const rate of [44100, 48000]) {
      for (const db of [-6, 0, 6]) {
        const ctx = new OfflineAudioContext(1, rate, rate);
        const graph = createAudioEngine(ctx as unknown as Parameters<typeof createAudioEngine>[0]);
        const tone = ctx.createBuffer(1, rate, rate);
        const samples = tone.getChannelData(0);
        const i = graph.getState().bands.findIndex(b => b.frequencyHz === 1000);
        for (let n = 0; n < rate; n++) samples[n] = 0.05 * Math.sin(2 * Math.PI * n * 1000 / rate);
        const source = ctx.createBufferSource();
        source.buffer = tone;
        graph.attachBufferSource(source as unknown as Parameters<typeof graph.attachBufferSource>[0]);
        graph.setLimiter(false);
        graph.setBandGain(i, db);
        source.start();
        const result = (await ctx.startRendering()).getChannelData(0).slice(rate / 2);
        const rms = Math.sqrt(result.reduce((sum, x) => sum + x * x, 0) / result.length);
        readings.push({ db, rate, measured: 20 * Math.log10(rms * Math.SQRT2 / 0.05) });
        graph.dispose();
      }
    }
    return readings;
  });
  for (const { db, rate, measured } of readings) {
    expect(Math.abs(measured - Math.min(db, 0)), db + ' dB at ' + rate + ' Hz').toBeLessThan(0.5);
  }
});
