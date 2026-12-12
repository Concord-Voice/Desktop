#!/usr/bin/env bash
set -euo pipefail

# Headless PipeWire E2E capture + SIGKILL link-cleanup verification (Desktop #202).
# Must be run under dbus-run-session with a compiled linux_pipewire_e2e_test binary.
E2E_BIN="${1:?usage: run_linux_pipewire_e2e.sh <path-to-e2e-binary>}"

export XDG_RUNTIME_DIR="/tmp/pw-e2e-run"
export XDG_CONFIG_HOME="/tmp/pw-e2e-cfg"
export XDG_STATE_HOME="/tmp/pw-e2e-state"
mkdir -p "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME/pipewire/pipewire.conf.d" "$XDG_STATE_HOME"
chmod 700 "$XDG_RUNTIME_DIR"

cat >"$XDG_CONFIG_HOME/pipewire/pipewire.conf.d/99-s3.conf" <<'EOF'
context.objects = [
  { factory = adapter
    args = { factory.name = support.null-audio-sink node.name = s3_main media.class = Audio/Sink object.linger = true audio.position = [ FL FR ] } }
]
EOF

pipewire >/tmp/pw.log 2>&1 &
PW=$!
sleep 1
wireplumber >/tmp/wp.log 2>&1 &
WP=$!
sleep 1
pipewire-pulse >/tmp/pwp.log 2>&1 &
PWP=$!
sleep 2

TONE=""
cleanup() {
  kill "$TONE" "$PWP" "$WP" "$PW" 2>/dev/null || true
}
trap cleanup EXIT

cat >/tmp/gen_tone.py <<'PY'
import math, struct, sys
sr = 48000
amp = int(32767 * 0.25)
buf = b"".join(
    struct.pack("<hh", int(amp * math.sin(2 * math.pi * 440 * i / sr)),
                int(amp * math.sin(2 * math.pi * 440 * i / sr)))
    for i in range(sr)
)
for _ in range(15):
    try:
        sys.stdout.buffer.write(buf)
    except BrokenPipeError:
        break
PY
python3 /tmp/gen_tone.py | pacat --format=s16le --rate=48000 --channels=2 --client-name=TargetTone >/dev/null 2>&1 &
TONE=$!
sleep 1.5

"$E2E_BIN" "" TargetTone

rm -f /tmp/hold.log
"$E2E_BIN" --hold TargetTone >/tmp/hold.log 2>&1 &
HOLD=$!
STARTED=0
for _ in $(seq 1 30); do
  if ! kill -0 "$HOLD" 2>/dev/null; then
    echo "FAIL: --hold process exited prematurely"
    cat /tmp/hold.log || true
    exit 1
  fi
  if grep -q "CAPTURED_STARTED" /tmp/hold.log 2>/dev/null; then
    STARTED=1
    break
  fi
  sleep 0.2
done
if [ "$STARTED" -ne 1 ]; then
  echo "FAIL: --hold process never reported CAPTURED_STARTED"
  cat /tmp/hold.log || true
  kill -9 "$HOLD" 2>/dev/null || true
  exit 1
fi
sleep 0.5
ACTIVE_LINKS=$(pw-link -l -I | grep -c concord-audiocap || true)
echo "ACTIVE_LINKS_BEFORE_SIGKILL=$ACTIVE_LINKS"
test "$ACTIVE_LINKS" -ge 2
kill -9 "$HOLD" 2>/dev/null || true
wait "$HOLD" 2>/dev/null || true
sleep 1
DANGLING=$(pw-link -l -I | grep -c concord-audiocap || true)
echo "DANGLING_LINKS_AFTER_SIGKILL=$DANGLING"
test "$DANGLING" -eq 0
