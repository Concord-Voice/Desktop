#!/usr/bin/env bash
# Entry point for the S3 Linux PipeWire probe (issue #201).
# Usage: bash run.sh --repeat N --seconds S [--only ID[,ID]]
set -euo pipefail

SPIKE_DIR="$(cd "$(dirname "$0")" && pwd -P)"
export SPIKE_DIR

REPEAT=3
SECONDS_WIN=3
ONLY_FILTER=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --repeat)
      REPEAT="$2"; shift 2 ;;
    --seconds)
      SECONDS_WIN="$2"; shift 2 ;;
    --only)
      ONLY_FILTER="$2"; shift 2 ;;
    *)
      printf 'run.sh: unknown argument %s\n' "$1" >&2
      exit 2 ;;
  esac
done

export REPEAT SECONDS_WIN

# shellcheck source=lib.sh
source "$SPIKE_DIR/lib.sh"
# shellcheck source=rows.sh
source "$SPIKE_DIR/rows.sh"

row_selected() {
  local rid="$1"
  [ -z "$ONLY_FILTER" ] && return 0
  case ",$ONLY_FILTER," in
    *",$rid,"*) return 0 ;;
    *) return 1 ;;
  esac
}

run_one_row() {
  local rid="$1"
  local fn="row_${rid//./_}"
  if ! declare -F "$fn" >/dev/null 2>&1; then
    return 0
  fi
  local rep=1
  while [ "$rep" -le "$REPEAT" ]; do
    CUR_ROW="$rid"
    CUR_REP="$rep"
    if ! "$fn"; then
      cleanup_row_pids
    fi
    cleanup_row_pids
    if ! sweep_work_dir; then :; fi
    rep=$((rep + 1))
  done
  CUR_ROW=""
}

run_group() {
  local group="$1"
  local extra_conf="$2"
  shift 2
  local selected=()
  local rid
  for rid in "$@"; do
    if row_selected "$rid"; then
      selected+=("$rid")
    fi
  done
  [ "${#selected[@]}" -eq 0 ] && return 0

  session_start "$group" "$extra_conf"
  for rid in "${selected[@]}"; do
    run_one_row "$rid"
  done
  session_stop "$group"
}

# Row 0.3 runs with no daemons (any host).
if row_selected "0.3"; then
  W="$(mktemp -d /work/s3.meter.XXXXXX 2>/dev/null || mktemp -d)"
  cd "$W"
  run_one_row "0.3"
  cd /work 2>/dev/null || cd /
  rm -rf "$W"
  W=""
fi

# Question groups: fresh dbus-run-session / daemon set per group.
# P0 (tools, session, capture path control)
run_group "P0" "" 0.1 0.2 0.4

# Q3 (positive control triple & nothing-playing self-check)
run_group "Q3" "" 3.1 3.2

# Q1 (identity — standard nodes)
run_group "Q1" "" 1.1 1.2 1.3 1.4 1.5 1.6 1.7 1.8 1.9 1.15

# Q1 filter-chain sink (needs filter-chain-sink.conf drop-in)
run_group "Q1_filter" "filter-chain-sink.conf" 1.10

# Q2 normal rows
run_group "Q2" "" 2.1 2.2 2.3 2.4 2.5 2.6 2.7b 2.7c 2.12

# Q2 containment (2.11a-f in its own group)
run_group "Q2_contain" "" 2.11a 2.11b 2.11c 2.11d 2.11e 2.11f

# Q2 destructive rows last (kill -9, wireplumber restart, pipewire restart)
run_group "Q2_destruct" "" 2.8 2.9 2.10

# Q7 (library resolution & runner session check)
if [ "${S3_CI:-0}" = "1" ] || [ "${S3_CI:-0}" = "true" ]; then
  run_group "Q7" "" 7.1 7.2
else
  run_group "Q7" "" 7.2
fi
