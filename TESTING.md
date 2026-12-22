# Testing

What is tested automatically, where, and what still needs a person with a device.

## Automated

| What | Where | Runs in |
|---|---|---|
| Unit, DOM, contract, integration, security | `pnpm test:*` (vitest projects) | `pnpm verify` |
| Player end to end (the shell, 21 ported airwave-np suites, PWA, helper) | `music-player/tests/e2e` | `pnpm verify` → test:e2e |
| Single-file build from `file://` | `music-player/tests/e2e/local-file.spec.ts` | `pnpm verify` → test:local |
| Hub admin GUI | `docker-container/tests/e2e` | `pnpm verify` → test:e2e |
| AWSP server: exact ranges, 24/96 FLAC bit identity, relay-only 3 s outage with zero underruns, allowlist and pairing | `windows-companion/awsp-server/tests/awsp.rs` | `pnpm verify` → test:awsp (SKIPPED without cargo) |
| AWSP supervisor against the real sidecar | `windows-companion/tests/integration/awsp-supervisor.test.ts` | `pnpm verify` → test:integration |
| AWSP PWA: pair, stream, seek, resume after a dropped relay, bit identity | `music-player/tests/e2e/awsp.spec.ts` | `pnpm verify` → test:e2e |
| AWSP across two simulated NATs with a 3 s blackhole | `windows-companion/awsp-server/tests/netsim.rs` + `tests/netsim/run.sh` | **CI only** (`.github/workflows/awsp-netsim.yml`, Linux). Not run on a Windows development machine. |

## Manual matrix — AWSP

Record the date, build and result beside each row when it is run. "Deferred" rows are not built.

| Scenario | PWA · Chrome, Android | PWA · Safari, iOS | Android app | iOS app |
|---|---|---|---|---|
| Pair with the QR code, then with a pasted ticket | | | | Deferred |
| Wi-Fi → mobile data mid-song: no audible gap (20 s buffer) | | | | Deferred |
| Screen off for 30 minutes while playing: plays throughout | | | | Deferred |
| Pause 15 minutes, then resume from the lock screen | | (expect a reconnect; Safari suspends a paused PWA) | | Deferred |
| Relay-only forced (`AWSP_RELAY_ONLY=1` on the companion): plays, indicator says relay-carried | | | | Deferred |
| Direct connection on the same network: indicator says direct | n/a (a browser is always relay-carried) | n/a | | Deferred |
| Seek repeatedly in a long FLAC: each seek is a new range, no stall | | | | Deferred |
| Revoke the device on the companion: playback stops, re-pairing is required | | | | Deferred |
| Companion asleep and woken: the client reconnects by itself | | | | Deferred |
| Lock-screen controls and artwork (Media Session / MediaSession) | | | | Deferred |
| Data saver tier on a slow link (Android ABR drops to Opus, returns after 60 s headroom) | n/a (the PWA is lossless-only) | n/a | | Deferred |

**iOS native is deferred by decision**: there is no Swift in this repository. The iOS Safari PWA
rows stay — the PWA is the client that must work everywhere, relay-carried.

## Audio and playback

Open **Settings → Player → Developer Mode**. Start a local song for the live spectrum, peak,
loudness estimate and latency. Meters stop when hidden. Peak readings sample short windows.
The input meter is a mono mix before EQ. Output peak uses both channels. LUFS-M is a 400 ms
estimate using browser filters, available through 81.92 kHz. Use FFmpeg for full-file true peak
and integrated loudness. Dashes mean unavailable or silent. A wait is a transition from playing
to loading, including a seek. It does not prove a hardware underrun.

**Live Logs** retains 250 timestamped events in this tab. **Copy Logs** and **Export Logs** use
the same plain text. **Clear Logs** clears that history. **Export Diagnostics** saves a separate
JSON snapshot. The reports omit media, paths, titles, credentials, identifiers and exception
messages. Clipboard refusal leaves selectable text. Review test traces before sharing them.
Use synthetic tracks and a disposable profile with Jam or other external recording tools.

From a checkout with the pinned pnpm version, run the following commands with FFmpeg installed.

```sh
pnpm install --frozen-lockfile
python3 -m pip install -r scripts/qa/requirements.txt
pnpm exec playwright install chromium
pnpm build:player
pnpm qa
```

| Command | Coverage |
|---|---|
| `pnpm qa:audio` | Eight stereo renders through the worklet core, independent SciPy spectrum and FFmpeg silence, loudness and peak checks |
| `pnpm qa:library` | 10k, 100k and 1M metadata rows through the catalogue mapper in 5k batches, with ID and normalization checks |
| `pnpm qa:sync` | 200 simulated client pairs with clock skew, asymmetric delays and outliers. Uses a 10 ms soft threshold for this test |
| `pnpm qa:playback` | Browser EQ response, worklet loading, real WAV imports, pause, seek, skip, diagnostics, clipboard and file export |
| `pnpm test:local` | Standalone file after `pnpm build:local` |
| `pnpm verify` | Full cross-product release checks with platform skips listed |

The Airwave audio workflow runs on pushes, pull requests and manual dispatch. The short local
test uses 12 switches. CI uses 1,000 and a 30-second playback check. To run an overnight local
test on a machine that stays awake, run the following after building.

```sh
AIRWAVE_SKIPS=1000 AIRWAVE_SOAK_SECONDS=86400 pnpm qa:playback --trace off --retries=0
```

The soak seeks back near the end of the synthetic track and checks that playback advances.
It cannot establish acoustic gaplessness. Compare two physical outputs using simultaneous
loopback recordings for group drift. For memory testing take heap snapshots before and after
equal intervals, collect garbage first and inspect retained audio nodes and object URLs.
Check the WebAudio panel for render load. Use Android USB debugging with a test phone and
inspect the player through Chrome's devices view for lock-screen and Bluetooth checks.

### Development tools

The project Codex configuration declares Chrome DevTools MCP and Playwright MCP with isolated
headless browsers. A trusted local checkout, Node, Chrome and the matching Playwright browser
are needed. The servers start on demand in clients that load project configuration.
They do not attach to your personal browsing session. The Playwright CLI instructions under
`.agents/skills/playwright-cli` come from Microsoft @playwright/cli 0.1.27, Apache-2.0.
Use `pnpm qa:tools` to refresh that integration and provision its browser.
