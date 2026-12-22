"""Check local stereo renders. No recordings, network or user library required."""
import json
from pathlib import Path
import re
import subprocess
import tempfile

import numpy as np
from scipy.signal import periodogram


def analyze(path):
    rate, ratio = path.stem.split('-')
    rate, ratio = int(rate), float(ratio)
    data = np.fromfile(path, dtype='<f4').reshape(-1, 2)
    if len(data) != 3 * rate or not np.isfinite(data).all():
        raise ValueError("Invalid samples or duration")
    steady = data[rate:]
    rms = np.sqrt(np.mean(steady**2, axis=0))
    balance = 20 * np.log10(rms[0] / rms[1])
    peak = np.max(np.abs(data))
    slope = np.max(np.abs(np.diff(steady, axis=0)))
    # A full-strength discontinuity is larger than the steepest legitimate sine slope.
    if peak >= 1 or slope > 2 * np.pi * 440 / rate or abs(balance) > 0.5 or min(rms) < 0.2:
        raise ValueError(f"{path.name} level, click or stereo failure: {peak=} {slope=} {balance=}")
    hz, power = periodogram(steady, fs=rate, axis=0, window='hann', nfft=4 * rate)
    tones = hz[np.argmax(power, axis=0)]
    cents = 1200 * np.log2(tones / (np.array([440, 330]) * ratio))
    result = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-f', 'f32le', '-ar', str(rate),
                             '-ac', '2', '-i', str(path), '-af', 'silencedetect=n=-60dB:d=0.1,ebur128=peak=true',
                             '-f', 'null', '-'], capture_output=True, text=True, check=True)
    log = result.stderr
    lufs = float(re.findall(r'I:\s+([-\d.]+) LUFS', log)[-1])
    true_peak = float(re.findall(r'Peak:\s+([-\d.]+) dBFS', log)[-1])
    row = dict(sampleRate=rate, ratio=ratio, hz=tones.tolist(), cents=cents.round(2).tolist(),
               balanceDb=round(float(balance), 2), lufs=lufs, truePeakDb=true_peak)
    print(json.dumps(row), flush=True)
    if 'silence_start:' in log or true_peak >= 0 or not -15 < lufs < -4:
        raise ValueError("Unexpected silence, loudness or true peak")
    if max(abs(cents)) > 3:
        raise ValueError("Dominant pitch outside the sweep shifter budget")


with tempfile.TemporaryDirectory() as out:
    subprocess.run(['node', '--import', 'tsx', 'scripts/qa/render.ts', out], check=True)
    paths = sorted(Path(out).glob('*.f32'))
    if len(paths) != 8:
        raise ValueError("Incomplete render matrix")
    for item in paths:
        analyze(item)
