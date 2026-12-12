#!/usr/bin/env bash
# Install PipeWire and probe dependencies inside a container or on the hosted runner.
# Usage: bash install-deps.sh [--no-run] [run.sh args...]
set -euo pipefail

NO_RUN=0
if [ "${1:-}" = "--no-run" ]; then
  NO_RUN=1
  shift
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >&2
apt-get install -y -qq --no-install-recommends \
  pipewire pipewire-bin pipewire-pulse wireplumber pipewire-alsa pipewire-jack \
  pulseaudio-utils alsa-utils jq python3 dbus procps \
  gstreamer1.0-tools gstreamer1.0-plugins-base gstreamer1.0-plugins-good \
  gstreamer1.0-pulseaudio gstreamer1.0-pipewire >&2

if ! id -u s3 >/dev/null 2>&1; then
  useradd -m s3 >&2
fi

if [ "$NO_RUN" -eq 1 ]; then
  mkdir -p /work
  if ! mountpoint -q /work 2>/dev/null; then
    mount -t tmpfs -o rw,exec,size=64m,mode=1777 tmpfs /work
  fi
  exit 0
fi

S3_IMAGE="${S3_IMAGE:-unknown}"
S3_IMAGE_DIGEST="${S3_IMAGE_DIGEST:-unknown}"
S3_HARNESS_REV="${S3_HARNESS_REV:-unknown}"
S3_CI="${S3_CI:-0}"

if [ "$#" -gt 0 ]; then
  exec runuser -u s3 -- env -i HOME=/home/s3 PATH=/usr/sbin:/usr/bin:/sbin:/bin \
    S3_IMAGE="$S3_IMAGE" S3_IMAGE_DIGEST="$S3_IMAGE_DIGEST" \
    S3_HARNESS_REV="$S3_HARNESS_REV" S3_CI="$S3_CI" \
    timeout -k 10 1800 dbus-run-session -- bash /spike/run.sh --repeat 3 --seconds 3 "$@"
else
  exec runuser -u s3 -- env -i HOME=/home/s3 PATH=/usr/sbin:/usr/bin:/sbin:/bin \
    S3_IMAGE="$S3_IMAGE" S3_IMAGE_DIGEST="$S3_IMAGE_DIGEST" \
    S3_HARNESS_REV="$S3_HARNESS_REV" S3_CI="$S3_CI" \
    timeout -k 10 1800 dbus-run-session -- bash /spike/run.sh --repeat 3 --seconds 3
fi
