#!/usr/bin/env bash
# Shared library for the S3 Linux PipeWire probe (issue #201).
# No heredocs; jq 1.6 syntax only; set -euo pipefail; no bare `|| true`.
set -euo pipefail

SPIKE_DIR="${SPIKE_DIR:-/spike}"
S3_IMAGE="${S3_IMAGE:-unknown}"
S3_IMAGE_DIGEST="${S3_IMAGE_DIGEST:-unknown}"
S3_HARNESS_REV="${S3_HARNESS_REV:-unknown}"
S3_CI="${S3_CI:-0}"

CUR_ROW=""
CUR_REP=1
CUR_GROUP=""
W=""
CAPTURE_FORM=""
SPAWNED_PID=""
CAP_PID=""
CAP_NODE_ID=""
CAP_NODE_SERIAL=""
MON_PID=""
MON_FILE=""

DAEMON_PIDS=()
ROW_PIDS=()

GATE_PW=1
GATE_WP=1
GATE_PULSE=1
GATE_ALSA=1
GATE_JACK=1
GATE_GST=1
GATE_METER=1
GATE_CAPTURE=1

# Single JSON line writer. All stdout passes through here.
emit_json() {
  local line="$1"
  printf '%s\n' "$line"
}

emit_end() {
  local status="${1:-ok}"
  local line
  line="$(jq -cn \
    --argjson v 1 \
    --arg kind "end" \
    --arg image "$S3_IMAGE" \
    --arg row "$CUR_ROW" \
    --argjson rep "$CUR_REP" \
    --arg status "$status" \
    '{v:$v, kind:$kind, image:$image, row:$row, rep:$rep, status:$status}')"
  emit_json "$line"
}

emit_gate() {
  local need="$1" ok_bool="$2" code="${3:-}"
  local line
  line="$(jq -cn \
    --argjson v 1 \
    --arg kind "gate" \
    --arg image "$S3_IMAGE" \
    --arg row "$CUR_ROW" \
    --argjson rep "$CUR_REP" \
    --arg need "$need" \
    --argjson ok "$ok_bool" \
    --arg code "$code" \
    '{v:$v, kind:$kind, image:$image, row:$row, rep:$rep, need:$need, ok:$ok, code:$code}')"
  emit_json "$line"
}

emit_tool() {
  local name="$1" present_bool="$2" version="$3"
  local line
  line="$(jq -cn \
    --argjson v 1 \
    --arg kind "tool" \
    --arg image "$S3_IMAGE" \
    --arg row "$CUR_ROW" \
    --argjson rep "$CUR_REP" \
    --arg name "$name" \
    --argjson present "$present_bool" \
    --arg version "$version" \
    '{v:$v, kind:$kind, image:$image, row:$row, rep:$rep, name:$name, present:$present, version:$version}')"
  emit_json "$line"
}

emit_ident() {
  local tag="$1" keys_json="$2" spawned_pid="$3" comm_ok="$4"
  local line
  line="$(jq -cn \
    --argjson v 1 \
    --arg kind "ident" \
    --arg image "$S3_IMAGE" \
    --arg row "$CUR_ROW" \
    --argjson rep "$CUR_REP" \
    --arg tag "$tag" \
    --argjson keys "$keys_json" \
    --argjson spawned_pid "$spawned_pid" \
    --argjson comm_ok "$comm_ok" \
    '{v:$v, kind:$kind, image:$image, row:$row, rep:$rep, tag:$tag, keys:$keys, spawned_pid:$spawned_pid, comm_ok:$comm_ok}')"
  emit_json "$line"
}

emit_signal() {
  local tag="$1" lvl_json="$2"
  local line
  line="$(jq -cn \
    --argjson v 1 \
    --arg kind "signal" \
    --arg image "$S3_IMAGE" \
    --arg row "$CUR_ROW" \
    --argjson rep "$CUR_REP" \
    --arg tag "$tag" \
    --argjson lvl "$lvl_json" \
    '{v:$v, kind:$kind, image:$image, row:$row, rep:$rep, tag:$tag, frames:$lvl.frames, expected:$lvl.expected, tones:$lvl.tones, offtone_dbfs:$lvl.offtone_dbfs}')"
  emit_json "$line"
}

emit_ratio() {
  local tag="$1" base_db="$2" db="$3"
  local line
  line="$(jq -cn \
    --argjson v 1 \
    --arg kind "ratio" \
    --arg image "$S3_IMAGE" \
    --arg row "$CUR_ROW" \
    --argjson rep "$CUR_REP" \
    --arg tag "$tag" \
    --argjson base_db "$base_db" \
    --argjson db "$db" \
    '{v:$v, kind:$kind, image:$image, row:$row, rep:$rep, tag:$tag, base_db:$base_db, db:$db}')"
  emit_json "$line"
}

emit_rate() {
  local tag="$1" phase="$2" fps="$3" expected_fps="$4" frames="$5" expected="$6"
  local line
  line="$(jq -cn \
    --argjson v 1 \
    --arg kind "rate" \
    --arg image "$S3_IMAGE" \
    --arg row "$CUR_ROW" \
    --argjson rep "$CUR_REP" \
    --arg tag "$tag" \
    --arg phase "$phase" \
    --argjson fps "$fps" \
    --argjson expected_fps "$expected_fps" \
    --argjson frames "$frames" \
    --argjson expected "$expected" \
    '{v:$v, kind:$kind, image:$image, row:$row, rep:$rep, tag:$tag, phase:$phase, fps:$fps, expected_fps:$expected_fps, frames:$frames, expected:$expected}')"
  emit_json "$line"
}

emit_links() {
  local tag="$1" count="$2" foreign_events="$3"
  local line
  line="$(jq -cn \
    --argjson v 1 \
    --arg kind "links" \
    --arg image "$S3_IMAGE" \
    --arg row "$CUR_ROW" \
    --argjson rep "$CUR_REP" \
    --arg tag "$tag" \
    --argjson count "$count" \
    --argjson foreign_events "$foreign_events" \
    '{v:$v, kind:$kind, image:$image, row:$row, rep:$rep, tag:$tag, count:$count, foreign_events:$foreign_events}')"
  emit_json "$line"
}

emit_control() {
  local inc_json="$1" exc_json="$2" ref_json="$3"
  local line
  line="$(jq -cn \
    --argjson v 1 \
    --arg kind "control" \
    --arg image "$S3_IMAGE" \
    --arg row "$CUR_ROW" \
    --argjson rep "$CUR_REP" \
    --argjson inc "$inc_json" \
    --argjson exc "$exc_json" \
    --argjson ref "$ref_json" \
    '{v:$v, kind:$kind, image:$image, row:$row, rep:$rep, include:$inc, exclude:$exc, reference:$ref}')"
  emit_json "$line"
}

wait_for() {
  local secs="$1"
  shift
  local tries=$((secs * 5))
  local i=0
  while [ "$i" -lt "$tries" ]; do
    if "$@" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.2
    i=$((i + 1))
  done
  return 1
}

tool_run() {
  timeout 10 "$@"
}

# Spawn a long-lived client without wrapper, track PID, and verify /proc/<pid>/comm.
spawn_client() {
  local expected_comm="$1"
  shift
  "$@" >/dev/null 2>&1 &
  SPAWNED_PID="$!"
  ROW_PIDS+=("$SPAWNED_PID")
  sleep 0.15
  if [ -r "/proc/$SPAWNED_PID/comm" ]; then
    local actual_comm
    actual_comm="$(cat "/proc/$SPAWNED_PID/comm" 2>/dev/null || printf '')"
    if [ "$actual_comm" = "$expected_comm" ]; then
      return 0
    fi
  fi
  return 1
}

# Kill a list of PIDs gently then forcibly.
kill_pid_list() {
  local p
  for p in "$@"; do
    if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then
      if ! kill -TERM "$p" 2>/dev/null; then :; fi
    fi
  done
  local waited=0
  while [ "$waited" -lt 10 ]; do
    local alive=0
    for p in "$@"; do
      if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then
        alive=1
        break
      fi
    done
    [ "$alive" -eq 0 ] && break
    sleep 0.2
    waited=$((waited + 1))
  done
  for p in "$@"; do
    if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then
      if ! kill -KILL "$p" 2>/dev/null; then :; fi
    fi
    if [ -n "$p" ]; then
      if ! wait "$p" 2>/dev/null; then :; fi
    fi
  done
}

cleanup_row_pids() {
  if [ "${#ROW_PIDS[@]}" -gt 0 ]; then
    kill_pid_list "${ROW_PIDS[@]}"
    ROW_PIDS=()
  fi
  CAP_PID=""
  CAP_NODE_ID=""
  CAP_NODE_SERIAL=""
  MON_PID=""
  MON_FILE=""
}

# Audio guard layer 3: sweep $W for any non-allow-listed or non-text regular file.
sweep_work_dir() {
  [ -n "$W" ] && [ -d "$W" ] || return 0
  local bad=0
  local f rel
  while IFS= read -r -d '' f; do
    rel="${f#"$W"/}"
    local allowed=0 binary_ok=0
    case "$rel" in
      pw.log|wp.log|pulse.log|mon.*|lvl.*.json|*.err|config/*|state/*)
        allowed=1
        ;;
      run/*.lock|run/pulse/*)
        allowed=1
        binary_ok=1
        ;;
    esac
    case "$rel" in
      config/pulse/cookie|state/wireplumber/*)
        binary_ok=1
        ;;
    esac
    if [ "$allowed" -eq 0 ]; then
      printf 'sweep_work_dir: unexpected file %s\n' "$rel" >&2
      rm -f "$f"
      bad=1
      continue
    fi
    if [ "$binary_ok" -eq 0 ] && [ -s "$f" ]; then
      if ! grep -Iq . "$f" 2>/dev/null; then
        printf 'sweep_work_dir: non-text file %s\n' "$rel" >&2
        rm -f "$f"
        bad=1
      fi
    fi
  done < <(find "$W" -type f -print0 2>/dev/null)
  if [ "$bad" -ne 0 ]; then
    GATE_CAPTURE=0
    if [ -n "$CUR_ROW" ]; then
      emit_gate "capture" false "INSTRUMENT_FAILED"
    fi
    return 1
  fi
  return 0
}

default_metadata_present() {
  pw-dump 2>/dev/null | jq -e '.[] | select(.type == "PipeWire:Interface:Metadata" and .props["metadata.name"] == "default")' >/dev/null 2>&1
}

pulse_is_pipewire() {
  pactl info 2>/dev/null | grep -qi pipewire
}

s3_nodes_present() {
  pw-dump 2>/dev/null | jq -e '[.[] | select(.type == "PipeWire:Interface:Node") | .info.props["node.name"]] | (index("s3_main") and index("s3_alt") and index("s3_mic"))' >/dev/null 2>&1
}

emit_env_record() {
  local group="$1"
  local os_id os_ver arch pw_ver wp_ver core_ver ci_bool
  os_id="$(grep -E '^ID=' /etc/os-release 2>/dev/null | head -n 1 | cut -d= -f2 | tr -d '"' || printf 'unknown')"
  os_ver="$(grep -E '^VERSION_ID=' /etc/os-release 2>/dev/null | head -n 1 | cut -d= -f2 | tr -d '"' || printf 'unknown')"
  arch="$(uname -m 2>/dev/null || printf 'unknown')"
  pw_ver="$(pipewire --version 2>/dev/null | tail -n 1 || printf 'unknown')"
  wp_ver="$(wireplumber --version 2>/dev/null | tail -n 1 || printf 'unknown')"
  core_ver="$(pw-dump 2>/dev/null | jq -r '[.[] | select(.type == "PipeWire:Interface:Core")][0].info.version // "unknown"' 2>/dev/null || printf 'unknown')"
  if [ "$S3_CI" = "1" ] || [ "$S3_CI" = "true" ]; then
    ci_bool="true"
  else
    ci_bool="false"
  fi
  local pkgs_json
  pkgs_json="$(dpkg-query -W -f='${Package}\t${Version}\n' pipewire wireplumber pipewire-pulse pipewire-alsa pipewire-jack jq 2>/dev/null | jq -Rn '[inputs | split("\t") | select(length == 2) | {key:.[0], value:.[1]}] | from_entries' 2>/dev/null || printf '{}')"
  local line
  line="$(jq -cn \
    --argjson v 1 \
    --arg kind "env" \
    --arg image "$S3_IMAGE" \
    --arg group "$group" \
    --arg digest "$S3_IMAGE_DIGEST" \
    --arg arch "$arch" \
    --arg os_id "$os_id" \
    --arg os_version "$os_ver" \
    --arg pipewire "$pw_ver" \
    --arg core "$core_ver" \
    --arg wireplumber "$wp_ver" \
    --argjson packages "$pkgs_json" \
    --arg harness_rev "$S3_HARNESS_REV" \
    --argjson ci "$ci_bool" \
    '{v:$v, kind:$kind, image:$image, group:$group, digest:$digest, arch:$arch, os_id:$os_id, os_version:$os_version, pipewire:$pipewire, core:$core, wireplumber:$wireplumber, packages:$packages, harness_rev:$harness_rev, ci:$ci}')"
  emit_json "$line"
}

session_start() {
  local group="$1"
  local extra_conf="${2:-}"
  CUR_GROUP="$group"
  W="$(mktemp -d /work/s3.XXXXXX)"
  cd "$W"
  export XDG_RUNTIME_DIR="$W/run"
  export XDG_CONFIG_HOME="$W/config"
  export XDG_STATE_HOME="$W/state"
  mkdir -m 700 "$XDG_RUNTIME_DIR"
  mkdir -p "$XDG_CONFIG_HOME/pipewire/pipewire.conf.d" "$XDG_CONFIG_HOME/pulse" "$XDG_STATE_HOME"
  cp "$SPIKE_DIR/s3-nodes.conf" "$XDG_CONFIG_HOME/pipewire/pipewire.conf.d/"
  if [ -n "$extra_conf" ] && [ -f "$SPIKE_DIR/$extra_conf" ]; then
    cp "$SPIKE_DIR/$extra_conf" "$XDG_CONFIG_HOME/pipewire/pipewire.conf.d/"
  fi
  printf 'autospawn = no\n' > "$XDG_CONFIG_HOME/pulse/client.conf"
  export PIPEWIRE_REMOTE=pipewire-0
  export PULSE_SERVER="unix:$XDG_RUNTIME_DIR/pulse/native"

  DAEMON_PIDS=()
  GATE_PW=0; GATE_WP=0; GATE_PULSE=0
  GATE_ALSA=1; GATE_JACK=1; GATE_GST=1; GATE_METER=1; GATE_CAPTURE=1

  pipewire > >(head -c 262144 > "$W/pw.log"; cat >/dev/null) 2>&1 &
  DAEMON_PIDS+=("$!")
  if wait_for 10 pw-cli info 0; then
    GATE_PW=1
  fi

  if [ "$GATE_PW" -eq 1 ]; then
    wireplumber > >(head -c 262144 > "$W/wp.log"; cat >/dev/null) 2>&1 &
    DAEMON_PIDS+=("$!")
    if wait_for 10 default_metadata_present; then
      GATE_WP=1
    fi

    pipewire-pulse > >(head -c 262144 > "$W/pulse.log"; cat >/dev/null) 2>&1 &
    DAEMON_PIDS+=("$!")
    if wait_for 10 pulse_is_pipewire; then
      GATE_PULSE=1
    fi

    if wait_for 10 s3_nodes_present; then
      if ! pw-metadata 0 default.configured.audio.sink '{ "name": "s3_main" }' >/dev/null 2>&1; then :; fi
      if ! pw-metadata 0 default.configured.audio.source '{ "name": "s3_mic" }' >/dev/null 2>&1; then :; fi
    fi
  fi

  command -v aplay >/dev/null 2>&1 || GATE_ALSA=0
  command -v pw-jack >/dev/null 2>&1 || GATE_JACK=0
  command -v gst-launch-1.0 >/dev/null 2>&1 || GATE_GST=0

  emit_env_record "$group"
}

session_stop() {
  local group="${1:-$CUR_GROUP}"
  cleanup_row_pids
  if [ "${#DAEMON_PIDS[@]}" -gt 0 ]; then
    # Teardown in reverse order: pulse, wireplumber, pipewire
    local idx=$(( ${#DAEMON_PIDS[@]} - 1 ))
    while [ "$idx" -ge 0 ]; do
      kill_pid_list "${DAEMON_PIDS[$idx]}"
      idx=$((idx - 1))
    done
    DAEMON_PIDS=()
  fi

  # Count surviving PipeWire/client daemons owned by s3
  local surv=0
  local p pgrep_out c
  for p in pipewire wireplumber pipewire-pulse pacat pw-play pw-record arecord aplay gst-launch-1.0 pw-loopback pw-link; do
    if pgrep_out="$(pgrep -u s3 -x "$p" 2>/dev/null)"; then
      c="$(printf '%s\n' "$pgrep_out" | wc -l | tr -d ' ')"
      surv=$((surv + c))
    fi
  done

  local line
  line="$(jq -cn \
    --argjson v 1 \
    --arg kind "end" \
    --arg image "$S3_IMAGE" \
    --arg row "_group" \
    --arg group "$group" \
    --argjson survivors "$surv" \
    '{v:$v, kind:$kind, image:$image, row:$row, group:$group, survivors:$survivors}')"
  emit_json "$line"

  CUR_ROW=""
  if ! sweep_work_dir; then :; fi
  cd /work 2>/dev/null || cd /
  if [ -n "$W" ] && [ -d "$W" ]; then
    rm -rf "$W"
  fi
  W=""
}

# Allow-listed ident projection (jq 1.6 syntax only).
ident_of_node_id() {
  local node_id="$1"
  pw-dump 2>/dev/null | jq -c --argjson nid "$node_id" '
    . as $all |
    ([.[] | select(.id == $nid)][0]) as $node |
    if $node == null then {} else
      ($node.info.props["client.id"] // null) as $cid |
      ([ $all[] | select(.id == $cid) ][0]) as $client |
      {
        "object.serial": ($node.info.props["object.serial"] // null),
        "client.id": $cid,
        "pipewire.sec.pid": ($client.info.props["pipewire.sec.pid"] // null),
        "application.process.id": ($node.info.props["application.process.id"] // $client.info.props["application.process.id"] // null),
        "client.api": ($node.info.props["client.api"] // $client.info.props["client.api"] // null),
        "node.link-group": ($node.info.props["node.link-group"] // null),
        "media.class": ($node.info.props["media.class"] // null),
        "binary": ($node.info.props["application.process.binary"] // $client.info.props["application.process.binary"] // null)
      }
    end'
}

node_id_by_name() {
  local name="$1"
  local nid
  nid="$(pw-dump 2>/dev/null | jq -r --arg name "$name" '[.[] | select(.type == "PipeWire:Interface:Node" and .info.props["node.name"] == $name)][-1].id // empty')"
  [ -n "$nid" ] || return 1
  printf '%s\n' "$nid"
}

node_serial_by_id() {
  local nid="$1"
  pw-dump 2>/dev/null | jq -r --argjson nid "$nid" '[.[] | select(.id == $nid)][0].info.props["object.serial"] // empty'
}

port_id_of() {
  local nid="$1" dir="$2" ch="$3"
  pw-dump 2>/dev/null | jq -r --argjson nid "$nid" --arg dir "$dir" --arg ch "$ch" \
    '[.[] | select(.type == "PipeWire:Interface:Port" and .info.props["node.id"] == $nid and .info.direction == $dir and .info.props["audio.channel"] == $ch)][0].id // empty'
}

all_output_ports_of() {
  local nid="$1"
  pw-dump 2>/dev/null | jq -r --argjson nid "$nid" \
    '.[] | select(.type == "PipeWire:Interface:Port" and .info.props["node.id"] == $nid and .info.direction == "output") | "\(.id)\t\(.info.props["audio.channel"] // "MONO")"'
}

# Link two ports (linger or owned) and verify link presence in pw-dump.
link_ports() {
  local out_port="$1" in_port="$2" mode="${3:-linger}"
  if [ "$mode" = "owned" ]; then
    pw-link -m "$out_port" "$in_port" >/dev/null 2>&1 &
    local lp="$!"
    ROW_PIDS+=("$lp")
    OWNED_LINK_PID="$lp"
    sleep 0.4
  else
    if ! tool_run pw-link "$out_port" "$in_port" >/dev/null 2>&1; then
      return 1
    fi
    sleep 0.2
  fi
  local cnt
  cnt="$(pw-dump 2>/dev/null | jq -r --argjson op "$out_port" --argjson ip "$in_port" \
    '[.[] | select(.type == "PipeWire:Interface:Link" and .info["output-port-id"] == $op and .info["input-port-id"] == $ip)] | length')"
  [ "${cnt:-0}" -ge 1 ]
}

link_node_to_capture() {
  local src_nid="$1" cap_nid="$2" mode="${3:-linger}"
  local out_fl out_fr in_fl in_fr linked=0
  in_fl="$(port_id_of "$cap_nid" "input" "FL")"
  in_fr="$(port_id_of "$cap_nid" "input" "FR")"
  out_fl="$(port_id_of "$src_nid" "output" "FL")"
  out_fr="$(port_id_of "$src_nid" "output" "FR")"
  if [ -n "$out_fl" ] && [ -n "$in_fl" ]; then
    link_ports "$out_fl" "$in_fl" "$mode" && linked=1
  fi
  if [ -n "$out_fr" ] && [ -n "$in_fr" ]; then
    link_ports "$out_fr" "$in_fr" "$mode" && linked=1
  fi
  if [ "$linked" -eq 0 ]; then
    # Mono or non-FL/FR fallback: map first output port to FL (and FR if mono)
    local first_out
    first_out="$(pw-dump 2>/dev/null | jq -r --argjson nid "$src_nid" '[.[] | select(.type == "PipeWire:Interface:Port" and .info.props["node.id"] == $nid and .info.direction == "output")][0].id // empty')"
    if [ -n "$first_out" ] && [ -n "$in_fl" ]; then
      link_ports "$first_out" "$in_fl" "$mode" && linked=1
    fi
  fi
  [ "$linked" -eq 1 ]
}

start_link_monitor() {
  local tag="$1"
  MON_FILE="$W/mon.${CUR_ROW}.${CUR_REP}.${tag}"
  : > "$MON_FILE"
  pw-link -m -l -I > "$MON_FILE" 2>/dev/null &
  MON_PID="$!"
  ROW_PIDS+=("$MON_PID")
  sleep 0.25
  kill -0 "$MON_PID" 2>/dev/null
}

count_foreign_link_events() {
  local cap_node_name="$1"
  local allowed_src_pattern="$2"
  [ -f "$MON_FILE" ] || { printf '0'; return 0; }
  # Count lines showing a link into cap_node_name from something not matching allowed_src_pattern
  local cnt
  cnt="$(awk -v cap="$cap_node_name" -v allow="$allowed_src_pattern" '
    $0 ~ cap && $0 ~ /\|<-/ {
      if (allow == "" || $0 !~ allow) c++
    }
    END { print c + 0 }
  ' "$MON_FILE" 2>/dev/null || printf '0')"
  printf '%s' "$cnt"
}

# Start capture using the T0-confirmed form (pw-record-raw on 1.6+, arecord-pipewire on 0.3.65/1.0.5).
# Output is piped via process substitution into level.py -> $W/lvl.$tag.json.
start_capture() {
  local tag="$1" seconds="$2" extra_props="${3:-}" autoconnect="${4:-false}"
  local node_name="s3cap.${CUR_ROW}.${CUR_REP}.${tag}"
  local lvl_file="$W/lvl.${tag}.json"
  rm -f "$lvl_file"

  local form="${CAPTURE_FORM:-}"
  if [ -z "$form" ]; then
    if pw-record --help 2>&1 | grep -q -- '--raw'; then
      form="pw-record-raw"
    else
      form="arecord-pipewire"
    fi
    CAPTURE_FORM="$form"
  fi

  local props
  if [ -n "$extra_props" ]; then
    props="{ node.name = \"$node_name\" $extra_props }"
  else
    props="{ node.name = \"$node_name\" }"
  fi

  if [ "$form" = "pw-record-raw" ]; then
    if [ "$autoconnect" = "true" ]; then
      pw-record --raw --format s16 --rate 48000 --channels 2 -P "$props" - \
        > >(exec python3 "$SPIKE_DIR/level.py" --rate 48000 --channels 2 --seconds "$seconds" --tones 1000,1500,2300,3700 --format raw > "$lvl_file") 2>"$W/cap.${tag}.err" &
    else
      pw-record --target 0 --raw --format s16 --rate 48000 --channels 2 -P "$props" - \
        > >(exec python3 "$SPIKE_DIR/level.py" --rate 48000 --channels 2 --seconds "$seconds" --tones 1000,1500,2300,3700 --format raw > "$lvl_file") 2>"$W/cap.${tag}.err" &
    fi
  else
    env "PIPEWIRE_AUTOCONNECT=$autoconnect" "PIPEWIRE_PROPS=$props" \
      arecord -q -D pipewire -t raw -f S16_LE -r 48000 -c 2 \
      > >(exec python3 "$SPIKE_DIR/level.py" --rate 48000 --channels 2 --seconds "$seconds" --tones 1000,1500,2300,3700 --format raw > "$lvl_file") 2>"$W/cap.${tag}.err" &
  fi
  CAP_PID="$!"
  ROW_PIDS+=("$CAP_PID")

  if wait_for 5 node_id_by_name "$node_name"; then
    CAP_NODE_ID="$(node_id_by_name "$node_name")"
    CAP_NODE_SERIAL="$(node_serial_by_id "$CAP_NODE_ID")"
    return 0
  fi
  CAP_NODE_ID=""
  CAP_NODE_SERIAL=""
  return 1
}

stop_capture_and_read() {
  local tag="$1"
  local lvl_file="$W/lvl.${tag}.json"
  if [ -n "$CAP_PID" ]; then
    kill_pid_list "$CAP_PID"
    CAP_PID=""
  fi
  if ! wait_for 3 test -s "$lvl_file"; then
    emit_gate capture false INSTRUMENT_FAILED
  fi
  if [ -s "$lvl_file" ]; then
    cat "$lvl_file"
  else
    printf '{"frames":0,"expected":144000,"tones":{"1000":-999.0,"1500":-999.0,"2300":-999.0,"3700":-999.0},"offtone_dbfs":-999.0,"rms_dbfs":-999.0}'
  fi
}

count_links_to_node() {
  local nid="$1"
  pw-dump 2>/dev/null | jq -r --argjson nid "$nid" \
    '[.[] | select(.type == "PipeWire:Interface:Link" and (.info["input-node-id"] == $nid or .info["output-node-id"] == $nid))] | length'
}
