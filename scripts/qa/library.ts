import assert from 'node:assert/strict';
import { catalogueFromLibrary } from '../../music-player/src/lib/discover.js';

type Row = Parameters<typeof catalogueFromLibrary>[0][number];
for (const size of [10_000, 100_000, 1_000_000]) {
  const start = performance.now();
  const seen = new Set<string>();
  let matches = 0;
  for (let offset = 0; offset < size; offset += 5000) {
    const tracks = Array.from({ length: 5000 }, (_, i) => ({
      id: String(i + offset), title: (i + offset) % 101 === 0 ? 'Café' : 'Song ' + (i % 16),
      artistName: 'Artist ' + i % 11, genres: [], tags: [], identity: {}, durationMs: 180000,
    } as unknown as Row));
    const catalog = catalogueFromLibrary(tracks);
    assert.equal(catalog.length, tracks.length);
    catalog.forEach((row, i) => {
      assert.equal(row.id, String(offset + i));
      seen.add(row.id);
      if (row.normalizedTitle.startsWith('caf')) matches++;
    });
  }
  assert.equal(matches, Math.ceil(size / 101));
  assert.equal(seen.size, size);
  console.info({ size, matches, elapsedMs: Math.round(performance.now() - start), peakRSSKiB: process.resourceUsage().maxRSS });
}
