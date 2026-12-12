#!/usr/bin/env bash
# Host wrapper for the S3 Linux PipeWire probe (bash 3.2 compatible, no heredocs).
# Usage: bash desktop/spikes/s3-linux-pipewire/container.sh <image> [run.sh args...]
set -euo pipefail

if [ "$#" -lt 1 ]; then
  printf 'usage: bash container.sh <image> [run.sh args...]\n' >&2
  exit 2
fi

IMG="$1"
shift

SPIKE_DIR="$(cd "$(dirname "$0")" && pwd -P)"
REPO_ROOT="$(cd "$SPIKE_DIR/../../.." && pwd -P)"

if ! docker pull -q "$IMG" >/dev/null 2>&1; then
  printf 'container.sh: docker pull failed for %s; refusing to run without a pulled repo digest\n' "$IMG" >&2
  exit 2
fi

DIGEST="$(docker image inspect --format '{{if .RepoDigests}}{{index .RepoDigests 0}}{{end}}' "$IMG" 2>/dev/null || printf '')"
if [ -z "$DIGEST" ]; then
  printf 'container.sh: image %s has no repo digest; refusing to run without a pinned digest\n' "$IMG" >&2
  exit 2
fi

HARNESS_REV="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || printf 'unknown')"

exec docker run --rm --init \
  -v "$SPIKE_DIR:/spike:ro" \
  --tmpfs /work:rw,exec,size=64m,mode=1777 \
  -e "S3_IMAGE=$IMG" \
  -e "S3_IMAGE_DIGEST=$DIGEST" \
  -e "S3_HARNESS_REV=$HARNESS_REV" \
  "$DIGEST" \
  bash /spike/install-deps.sh "$@"
