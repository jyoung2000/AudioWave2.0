import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PitchShifterCore } from '../../packages/audio-core/src/worklets/pitch-shifter-core.js';
import { makeSine } from '../../packages/audio-core/src/offline-render.js';

// Render through the actual processor, independent of the analysis implementation.
for (const rate of [44100, 48000]) {
  for (const ratio of [1, 432 / 440, 2 ** (1 / 12), 1.5]) {
    const core = new PitchShifterCore(rate, 2);
    const signals = [makeSine(440, rate, 3), makeSine(330, rate, 3)];
    const block = [new Float32Array(128), new Float32Array(128)];
    const pcm = new Float32Array(6 * rate);
    for (let i = 0; i < 3 * rate; i += 128) {
      core.process(signals.map(s => s.subarray(i, i + 128)), block, ratio, false);
      for (let j = 0; j < Math.min(128, 3 * rate - i); j++) {
        for (let ch = 0; ch < 2; ch++) pcm[2 * (i + j) + ch] = block[ch]![j]!;
      }
    }
    writeFileSync(join(process.argv[2]!, rate + '-' + ratio + '.f32'), pcm);
  }
}
