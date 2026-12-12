#!/usr/bin/env python3
"""Read s16le PCM (raw or wav) from stdin and report Goertzel tone levels as JSON."""
import argparse
import json
import math
import struct
import sys

SILENCE_DBFS = -999.0
OFFTONE_HZ = 700.0


def goertzel_dbfs(samples: list[float], rate: int, freq: float) -> float:
    n = len(samples)
    if n == 0:
        return SILENCE_DBFS
    k = round(n * freq / rate)
    omega = (2.0 * math.pi * k) / n
    coeff = 2.0 * math.cos(omega)
    s0 = 0.0
    s1 = 0.0
    s2 = 0.0
    for x in samples:
        s0 = x + coeff * s1 - s2
        s2 = s1
        s1 = s0
    power = s1 * s1 + s2 * s2 - coeff * s1 * s2
    if power <= 0.0:
        return SILENCE_DBFS
    # For a full-scale sine wave (peak amplitude 1.0), Goertzel magnitude is N/2,
    # so mag = sqrt(power) * (2 / N) equals the peak amplitude directly, matching
    # tone.py's --dbfs peak-amplitude convention without a -3 dB offset.
    mag = math.sqrt(power) * (2.0 / n)
    if mag <= 1e-12:
        return SILENCE_DBFS
    return round(20.0 * math.log10(mag), 2)


def read_wav_pcm(stream) -> bytes:
    header = stream.read(12)
    if len(header) < 12 or header[:4] != b"RIFF" or header[8:12] != b"WAVE":
        return b""
    while True:
        chunk_hdr = stream.read(8)
        if len(chunk_hdr) < 8:
            return b""
        chunk_id = chunk_hdr[:4]
        chunk_size = struct.unpack("<I", chunk_hdr[4:8])[0]
        if chunk_id == b"data":
            return stream.read()
        if chunk_size > 0:
            stream.read(chunk_size + (chunk_size & 1))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--rate", type=int, default=48000)
    parser.add_argument("--channels", type=int, default=2)
    parser.add_argument("--seconds", type=float, required=True)
    parser.add_argument("--tones", type=str, required=True)
    parser.add_argument("--format", choices=("raw", "wav"), default="raw")
    args = parser.parse_args()

    tone_freqs = [float(x.strip()) for x in args.tones.split(",") if x.strip()]
    expected = int(round(args.rate * args.seconds))
    raw = read_wav_pcm(sys.stdin.buffer) if args.format == "wav" else sys.stdin.buffer.read()

    frame_bytes = 2 * args.channels
    usable_bytes = (len(raw) // frame_bytes) * frame_bytes
    frames = usable_bytes // frame_bytes

    mono = []
    if frames > 0:
        total_samples = frames * args.channels
        vals = struct.unpack(f"<{total_samples}h", raw[:usable_bytes])
        inv = 1.0 / (32768.0 * args.channels)
        ch = args.channels
        if ch == 1:
            mono = [v * inv for v in vals]
        elif ch == 2:
            mono = [(vals[i] + vals[i + 1]) * inv for i in range(0, total_samples, 2)]
        else:
            mono = [sum(vals[i : i + ch]) * inv for i in range(0, total_samples, ch)]

    if frames > 0:
        rms = math.sqrt(sum(x * x for x in mono) / frames)
        rms_dbfs = round(20.0 * math.log10(rms), 2) if rms > 1e-12 else SILENCE_DBFS
    else:
        rms_dbfs = SILENCE_DBFS

    tones_out = {}
    for f in tone_freqs:
        key = str(int(f)) if f.is_integer() else str(f)
        tones_out[key] = goertzel_dbfs(mono, args.rate, f)

    offtone_dbfs = goertzel_dbfs(mono, args.rate, OFFTONE_HZ)
    print(
        json.dumps(
            {
                "frames": frames,
                "expected": expected,
                "tones": tones_out,
                "offtone_dbfs": offtone_dbfs,
                "rms_dbfs": rms_dbfs,
            }
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
