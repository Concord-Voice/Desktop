#!/usr/bin/env python3
"""Generate s16le sine wave PCM to stdout. Refuses to write to a regular file."""
import argparse
import math
import os
import stat
import struct
import sys


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--freq", type=float, required=True)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--seconds", type=float)
    group.add_argument("--forever", action="store_true")
    parser.add_argument("--dbfs", type=float, default=-12.0)
    parser.add_argument("--rate", type=int, default=48000)
    parser.add_argument("--channels", type=int, default=2)
    args = parser.parse_args()

    # Audio guard: refuse before writing if stdout is a regular file.
    if stat.S_ISREG(os.fstat(1).st_mode):
        sys.stderr.write("tone.py: refusing to write audio to a regular file\n")
        return 2

    amplitude = 32767.0 * (10.0 ** (args.dbfs / 20.0))
    chunk_frames = 1024
    omega = 2.0 * math.pi * args.freq / args.rate
    out = sys.stdout.buffer
    total_frames = None if args.forever else int(round(args.seconds * args.rate))
    sent = 0
    phase_idx = 0

    try:
        while total_frames is None or sent < total_frames:
            n = chunk_frames if total_frames is None else min(chunk_frames, total_frames - sent)
            samples = []
            for i in range(n):
                val = int(round(amplitude * math.sin(omega * (phase_idx + i))))
                if val > 32767:
                    val = 32767
                elif val < -32768:
                    val = -32768
                for _ in range(args.channels):
                    samples.append(val)
            out.write(struct.pack(f"<{len(samples)}h", *samples))
            out.flush()
            sent += n
            phase_idx = (phase_idx + n) % args.rate
    except BrokenPipeError:
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
