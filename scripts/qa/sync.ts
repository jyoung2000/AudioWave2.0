import assert from 'node:assert/strict';
import { decideDriftCorrection, estimateClock, expectedPosition } from '../../packages/domain/src/clock.js';

const residuals: number[] = [];
const counts = { none: 0, seek: 0, nudge: 0 };
for (let trial = 0; trial < 200; trial++) {
  const positions = [-180, 310].map((offset, client) => {
    const samples = Array.from({ length: 9 }, (_, i) => {
      const t0 = i * 500;
      const t1 = t0 + offset + 4 + ((trial + i * 7 + client) % 9);
      const t2 = t1 + 2;
      const t3 = t2 - offset + 4 + (i === 5 ? 600 : (i * 3 + trial) % 8);
      return { t0, t1, t2, t3 };
    });
    const estimate = estimateClock(samples)!;
    const latency = client ? 40 : 12;
    const expected = expectedPosition(1000, 11000 - offset + estimate.offsetMs, null, latency);
    let pos = 10000 - latency + ((trial * 41 + client * 79) % 1100 - 550);
    for (let i = 0; i < 5; i++) {
      const action = decideDriftCorrection(pos - expected, expected, { softMs: 10, hardMs: 400 });
      counts[action.kind]++;
      if (action.kind === 'seek') pos = action.toPositionMs;
      if (action.kind === 'nudge') pos += (action.playbackRate - 1) * action.forMs;
      if (action.kind === 'none') break;
    }
    assert.ok(Math.abs(pos + latency - 10000) < 15);
    return pos + latency;
  });
  residuals.push(Math.abs(positions[0]! - positions[1]!));
}
residuals.sort((a, b) => a - b);
assert.ok(Object.values(counts).every(n => n > 0));
assert.ok(residuals.at(-1)! < 30);
console.info({ simulatedPairs: residuals.length, p95Ms: residuals[189], maxMs: residuals.at(-1), counts });
