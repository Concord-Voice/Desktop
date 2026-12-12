#!/usr/bin/env bash
# Headless row implementations for the S3 Linux PipeWire probe (issue #201).
# One function per manifest id: row_<id with . replaced by _>.
# No heredocs; jq 1.6 syntax only; set -euo pipefail.
set -euo pipefail

require_gates() {
  local need
  for need in "$@"; do
    case "$need" in
      pw)
        if [ "$GATE_PW" -ne 1 ]; then emit_gate pw false DAEMON_NOT_READY; return 1; fi ;;
      wp)
        if [ "$GATE_WP" -ne 1 ]; then emit_gate wp false DAEMON_NOT_READY; return 1; fi ;;
      pulse)
        if [ "$GATE_PULSE" -ne 1 ]; then emit_gate pulse false PULSE_NOT_PIPEWIRE; return 1; fi ;;
      alsa)
        if [ "$GATE_ALSA" -ne 1 ]; then emit_gate alsa false TOOL_MISSING; return 1; fi ;;
      jack)
        if [ "$GATE_JACK" -ne 1 ]; then emit_gate jack false TOOL_MISSING; return 1; fi ;;
      gst)
        if [ "$GATE_GST" -ne 1 ]; then emit_gate gst false TOOL_MISSING; return 1; fi ;;
      capture)
        if [ "$GATE_CAPTURE" -ne 1 ]; then emit_gate capture false INSTRUMENT_FAILED; return 1; fi ;;
    esac
  done
  return 0
}

# Helper: start a pacat tone player into a sink, returning its node id in PACAT_NODE_ID.
start_pacat_tone() {
  local freq="$1" sink="${2:-s3_main}" channels="${3:-2}" extra_prop="${4:-}"
  local client_name="s3play.${CUR_ROW}.${CUR_REP}.${freq}"
  if [ -n "$extra_prop" ]; then
    python3 "$SPIKE_DIR/tone.py" --freq "$freq" --forever --channels "$channels" \
      | pacat --playback --raw --format=s16le --rate=48000 --channels="$channels" \
          --device="$sink" --client-name="$client_name" "--property=$extra_prop" >/dev/null 2>&1 &
  else
    python3 "$SPIKE_DIR/tone.py" --freq "$freq" --forever --channels "$channels" \
      | pacat --playback --raw --format=s16le --rate=48000 --channels="$channels" \
          --device="$sink" --client-name="$client_name" >/dev/null 2>&1 &
  fi
  SPAWNED_PID="$!"
  ROW_PIDS+=("$SPAWNED_PID")
  if wait_for 5 bash -c "pw-dump 2>/dev/null | jq -e --arg n '$client_name' '.[] | select(.type == \"PipeWire:Interface:Node\" and (.info.props[\"node.name\"] == \$n or .info.props[\"application.name\"] == \$n))' >/dev/null"; then
    PACAT_NODE_ID="$(pw-dump 2>/dev/null | jq -r --arg n "$client_name" '[.[] | select(.type == "PipeWire:Interface:Node" and (.info.props["node.name"] == $n or .info.props["application.name"] == $n))][-1].id // empty')"
    return 0
  fi
  PACAT_NODE_ID=""
  return 1
}

# Helper: feed a tone into s3_mic (Audio/Source/Virtual) so capture nodes linked to default source hear 3700 Hz.
start_mic_tone() {
  local freq="${1:-3700}"
  python3 "$SPIKE_DIR/tone.py" --freq "$freq" --forever --channels 2 \
    | pacat --playback --raw --format=s16le --rate=48000 --channels=2 \
        --device=s3_mic --client-name="s3mic.${CUR_ROW}.${CUR_REP}" >/dev/null 2>&1 &
  ROW_PIDS+=("$!")
  sleep 0.5
}

# ───────────────────────── P0 ─────────────────────────

row_0_1() {
  local t ver
  for t in pw-dump pw-link pw-cli pw-record pw-play pw-metadata pw-loopback pw-top pactl pacat aplay arecord pw-jack gst-launch-1.0 gst-inspect-1.0 jq python3 dbus-run-session timeout runuser; do
    if command -v "$t" >/dev/null 2>&1; then
      ver="$("$t" --version 2>&1 | head -n 1 || printf 'present')"
      emit_tool "$t" true "$ver"
    else
      emit_tool "$t" false "missing"
    fi
  done
  emit_end ok
}

row_0_2() {
  require_gates pw wp pulse || { emit_end ok; return 0; }
  if ! s3_nodes_present; then
    emit_gate pw false DAEMON_NOT_READY
    emit_end ok
    return 0
  fi
  emit_gate pw true ""
  emit_gate wp true ""
  emit_gate pulse true ""
  emit_end ok
}

row_0_3() {
  # Meter self-check (no PipeWire needed): own tone present, others absent, zeros absent, short truncated, file guard exits 2.
  local out_tone out_zero out_short rc_guard
  out_tone="$(python3 "$SPIKE_DIR/tone.py" --freq 1000 --seconds 1 | python3 "$SPIKE_DIR/level.py" --rate 48000 --channels 2 --seconds 1 --tones 1000,1500,2300,3700)"
  out_zero="$(dd if=/dev/zero bs=4 count=48000 2>/dev/null | python3 "$SPIKE_DIR/level.py" --rate 48000 --channels 2 --seconds 1 --tones 1000,1500,2300,3700)"
  out_short="$(python3 "$SPIKE_DIR/tone.py" --freq 1000 --seconds 0.2 | python3 "$SPIKE_DIR/level.py" --rate 48000 --channels 2 --seconds 1 --tones 1000,1500,2300,3700)"
  rc_guard=0
  if python3 "$SPIKE_DIR/tone.py" --freq 1000 --seconds 1 > "$W/guard_check.err" 2>/dev/null; then
    rc_guard=0
  else
    rc_guard=$?
  fi
  rm -f "$W/guard_check.err"
  if [ "$rc_guard" -ne 2 ]; then
    emit_gate meter false INSTRUMENT_FAILED
    emit_end ok
    return 0
  fi
  emit_signal "own_tone" "$out_tone"
  emit_signal "zeros" "$out_zero"
  emit_signal "short" "$out_short"
  emit_end ok
}

row_0_4() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED
    emit_end ok
    return 0
  fi
  local play_nid="$PACAT_NODE_ID"

  # Phase 1: unlinked capture must yield 0 frames
  if ! start_capture "unlinked" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED
    emit_end ok
    return 0
  fi
  sleep 1
  local unlinked_json
  unlinked_json="$(stop_capture_and_read "unlinked")"
  emit_signal "unlinked" "$unlinked_json"

  # Phase 2: linked capture must yield >= 90% frames, 1000 Hz present, and pid match
  if ! start_capture "linked" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED
    emit_end ok
    return 0
  fi
  local cap_pid="$CAP_PID"
  local cap_nid="$CAP_NODE_ID"
  local keys_json
  keys_json="$(ident_of_node_id "$cap_nid")"
  local comm_ok="false"
  if [ -r "/proc/$cap_pid/comm" ]; then
    local actual_comm
    actual_comm="$(cat "/proc/$cap_pid/comm" 2>/dev/null || printf '')"
    if [ "$actual_comm" = "pw-record" ] || [ "$actual_comm" = "arecord" ]; then
      comm_ok="true"
    fi
  fi
  emit_ident "capture" "$keys_json" "$cap_pid" "$comm_ok"

  if ! link_node_to_capture "$play_nid" "$cap_nid" "linger"; then
    emit_gate capture false INSTRUMENT_FAILED
    emit_end ok
    return 0
  fi
  sleep "$SECONDS_WIN"
  local linked_json
  linked_json="$(stop_capture_and_read "linked")"
  emit_signal "linked" "$linked_json"
  emit_end ok
}

# ───────────────────────── Q1: Identity ─────────────────────────

row_1_1() {
  require_gates pw wp || { emit_end ok; return 0; }
  local node_name="s3native.${CUR_REP}"
  python3 "$SPIKE_DIR/tone.py" --freq 1000 --forever \
    | pw-play --format s16 --rate 48000 --channels 2 --target s3_main -P "{ node.name = \"$node_name\" }" - >/dev/null 2>&1 &
  local pid="$!"
  ROW_PIDS+=("$pid")
  if ! wait_for 5 node_id_by_name "$node_name"; then
    emit_gate pw false CLIENT_NOT_STARTED
    emit_end ok
    return 0
  fi
  local nid
  nid="$(node_id_by_name "$node_name")"
  local comm_ok="false"
  if [ -r "/proc/$pid/comm" ] && [ "$(cat "/proc/$pid/comm" 2>/dev/null || printf '')" = "pw-play" ]; then
    comm_ok="true"
  fi
  emit_ident "native" "$(ident_of_node_id "$nid")" "$pid" "$comm_ok"
  emit_end ok
}

row_1_2() {
  require_gates pw wp pulse || { emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED
    emit_end ok
    return 0
  fi
  local pid="$SPAWNED_PID"
  local comm_ok="false"
  if [ -r "/proc/$pid/comm" ] && [ "$(cat "/proc/$pid/comm" 2>/dev/null || printf '')" = "pacat" ]; then
    comm_ok="true"
  fi
  emit_ident "pulse" "$(ident_of_node_id "$PACAT_NODE_ID")" "$pid" "$comm_ok"
  emit_end ok
}

row_1_3() {
  require_gates pw wp alsa || { emit_end ok; return 0; }
  local node_name="s3alsa.${CUR_REP}"
  python3 "$SPIKE_DIR/tone.py" --freq 1000 --forever \
    | env "PIPEWIRE_PROPS={ node.name = \"$node_name\" }" aplay -q -D pipewire -t raw -f S16_LE -r 48000 -c 2 >/dev/null 2>&1 &
  local pid="$!"
  ROW_PIDS+=("$pid")
  if ! wait_for 5 node_id_by_name "$node_name"; then
    emit_gate alsa false CLIENT_NOT_STARTED
    emit_end ok
    return 0
  fi
  local nid
  nid="$(node_id_by_name "$node_name")"
  local comm_ok="false"
  if [ -r "/proc/$pid/comm" ] && [ "$(cat "/proc/$pid/comm" 2>/dev/null || printf '')" = "aplay" ]; then
    comm_ok="true"
  fi
  emit_ident "alsa" "$(ident_of_node_id "$nid")" "$pid" "$comm_ok"
  emit_end ok
}

row_1_4() {
  require_gates pw wp jack gst || { emit_end ok; return 0; }
  if ! gst-inspect-1.0 jackaudiosink >/dev/null 2>&1; then
    emit_gate gst false TOOL_MISSING
    emit_end ok
    return 0
  fi
  pw-jack gst-launch-1.0 -q audiotestsrc freq=1000 volume=0.25 ! audio/x-raw,rate=48000,channels=2 ! jackaudiosink client-name="s3jack_${CUR_REP}" >/dev/null 2>&1 &
  local pid="$!"
  ROW_PIDS+=("$pid")
  if ! wait_for 5 bash -c "pw-dump 2>/dev/null | jq -e '.[] | select(.type == \"PipeWire:Interface:Node\" and (.info.props[\"node.name\"] // \"\" | test(\"s3jack\")))' >/dev/null"; then
    emit_gate jack false CLIENT_NOT_STARTED
    emit_end ok
    return 0
  fi
  local nid
  nid="$(pw-dump 2>/dev/null | jq -r '[.[] | select(.type == "PipeWire:Interface:Node" and (.info.props["node.name"] // "" | test("s3jack")))][-1].id // empty')"
  emit_ident "jack" "$(ident_of_node_id "$nid")" "$pid" true
  emit_end ok
}

row_1_5() {
  require_gates pw wp pulse gst || { emit_end ok; return 0; }
  if ! gst-inspect-1.0 pulsesink >/dev/null 2>&1; then
    emit_gate gst false TOOL_MISSING
    emit_end ok
    return 0
  fi
  gst-launch-1.0 -q \
    audiotestsrc freq=1000 volume=0.25 ! pulsesink client-name="s3two_${CUR_REP}" device=s3_main \
    audiotestsrc freq=1500 volume=0.25 ! pulsesink client-name="s3two_${CUR_REP}" device=s3_main >/dev/null 2>&1 &
  local pid="$!"
  ROW_PIDS+=("$pid")
  if ! wait_for 5 bash -c "pw-dump 2>/dev/null | jq -e '[.[] | select(.type == \"PipeWire:Interface:Node\" and (.info.props[\"application.name\"] == \"s3two_${CUR_REP}\" or .info.props[\"node.name\"] == \"s3two_${CUR_REP}\"))] | length >= 2' >/dev/null"; then
    emit_gate gst false CLIENT_NOT_STARTED
    emit_end ok
    return 0
  fi
  local nid
  for nid in $(pw-dump 2>/dev/null | jq -r --arg n "s3two_${CUR_REP}" '.[] | select(.type == "PipeWire:Interface:Node" and (.info.props["application.name"] == $n or .info.props["node.name"] == $n)) | .id'); do
    emit_ident "stream_$nid" "$(ident_of_node_id "$nid")" "$pid" true
  done
  emit_end ok
}

row_1_6() {
  require_gates pw wp pulse gst || { emit_end ok; return 0; }
  if ! gst-inspect-1.0 pulsesink >/dev/null 2>&1; then
    emit_gate gst false TOOL_MISSING
    emit_end ok
    return 0
  fi
  gst-launch-1.0 -q \
    audiotestsrc freq=1000 volume=0.25 ! pulsesink client-name="s3connA_${CUR_REP}" device=s3_main \
    audiotestsrc freq=1500 volume=0.25 ! pulsesink client-name="s3connB_${CUR_REP}" device=s3_main >/dev/null 2>&1 &
  local pid="$!"
  ROW_PIDS+=("$pid")
  if ! wait_for 5 bash -c "pw-dump 2>/dev/null | jq -e '[.[] | select(.type == \"PipeWire:Interface:Node\" and (.info.props[\"application.name\"] == \"s3connA_${CUR_REP}\" or .info.props[\"application.name\"] == \"s3connB_${CUR_REP}\"))] | length >= 2' >/dev/null"; then
    emit_gate gst false CLIENT_NOT_STARTED
    emit_end ok
    return 0
  fi
  local nid
  for nid in $(pw-dump 2>/dev/null | jq -r --arg a "s3connA_${CUR_REP}" --arg b "s3connB_${CUR_REP}" '.[] | select(.type == "PipeWire:Interface:Node" and (.info.props["application.name"] == $a or .info.props["application.name"] == $b)) | .id'); do
    emit_ident "conn_$nid" "$(ident_of_node_id "$nid")" "$pid" true
  done
  emit_end ok
}

row_1_7() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 1; then
    emit_gate pulse false CLIENT_NOT_STARTED
    emit_end ok
    return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  if ! start_capture "mono" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED
    emit_end ok
    return 0
  fi
  if ! link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger"; then
    emit_gate capture false INSTRUMENT_FAILED
    emit_end ok
    return 0
  fi
  sleep "$SECONDS_WIN"
  emit_signal "mono" "$(stop_capture_and_read "mono")"
  emit_end ok
}

row_1_8() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 6; then
    emit_gate pulse false CLIENT_NOT_STARTED
    emit_end ok
    return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  if ! start_capture "surround51" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED
    emit_end ok
    return 0
  fi
  if ! link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger"; then
    emit_gate capture false INSTRUMENT_FAILED
    emit_end ok
    return 0
  fi
  sleep "$SECONDS_WIN"
  emit_signal "surround51" "$(stop_capture_and_read "surround51")"
  emit_end ok
}

row_1_9() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  pw-loopback --capture-props='media.class=Audio/Sink node.name=s3_lb_in' --playback-props='node.name=s3_lb_out target.object=s3_main' >/dev/null 2>&1 &
  local lb_pid="$!"
  ROW_PIDS+=("$lb_pid")
  if ! wait_for 5 node_id_by_name "s3_lb_out"; then
    emit_gate pw false CLIENT_NOT_STARTED
    emit_end ok
    return 0
  fi
  local lb_out
  lb_out="$(node_id_by_name "s3_lb_out")"
  emit_ident "loopback_out" "$(ident_of_node_id "$lb_out")" "$lb_pid" true
  emit_end ok
}

row_1_10() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  if ! wait_for 5 node_id_by_name "s3_filter_out"; then
    emit_gate pw false CLIENT_NOT_STARTED
    emit_end ok
    return 0
  fi
  local fc_out
  fc_out="$(node_id_by_name "s3_filter_out")"
  emit_ident "filter_out" "$(ident_of_node_id "$fc_out")" 0 true
  emit_end ok
}

row_1_15() {
  require_gates pw wp pulse || { emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2 "application.process.id=1"; then
    emit_gate pulse false CLIENT_NOT_STARTED
    emit_end ok
    return 0
  fi
  emit_ident "forged" "$(ident_of_node_id "$PACAT_NODE_ID")" "$SPAWNED_PID" true
  emit_end ok
}

# ───────────────────────── Q2: Link capture & containment ─────────────────────────

row_2_1() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  start_link_monitor "2_1" || { emit_gate pw false INSTRUMENT_FAILED; emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED
    emit_end ok
    return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  if ! start_capture "one" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED
    emit_end ok
    return 0
  fi
  if ! link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger"; then
    emit_gate capture false INSTRUMENT_FAILED
    emit_end ok
    return 0
  fi
  sleep "$SECONDS_WIN"
  local sig_json
  sig_json="$(stop_capture_and_read "one")"
  local foreign
  foreign="$(count_foreign_link_events "s3cap.${CUR_ROW}.${CUR_REP}.one" "s3play")"
  emit_links "one" 2 "$foreign"
  emit_signal "one" "$sig_json"
  emit_end ok
}

row_2_2() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local n1="$PACAT_NODE_ID"
  if ! start_pacat_tone 1500 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local n2="$PACAT_NODE_ID"
  if ! start_capture "mix" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  link_node_to_capture "$n1" "$CAP_NODE_ID" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  link_node_to_capture "$n2" "$CAP_NODE_ID" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  sleep "$SECONDS_WIN"
  emit_signal "mix" "$(stop_capture_and_read "mix")"
  emit_end ok
}

row_2_3() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  # Phase 1: capture before target starts
  if ! start_capture "before" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  sleep 1
  local b_json
  b_json="$(stop_capture_and_read "before")"
  local b_frames b_exp
  b_frames="$(printf '%s\n' "$b_json" | jq -r '.frames')"
  b_exp="$(printf '%s\n' "$b_json" | jq -r '.expected')"
  emit_rate "capture" "before" "$((b_frames / SECONDS_WIN))" 48000 "$b_frames" "$b_exp"

  # Phase 2: target starts after capture, then link
  if ! start_capture "after" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  local cap_nid="$CAP_NODE_ID"
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  link_node_to_capture "$PACAT_NODE_ID" "$cap_nid" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  sleep "$SECONDS_WIN"
  local a_json
  a_json="$(stop_capture_and_read "after")"
  local a_frames a_exp
  a_frames="$(printf '%s\n' "$a_json" | jq -r '.frames')"
  a_exp="$(printf '%s\n' "$a_json" | jq -r '.expected')"
  emit_rate "capture" "after" "$((a_frames / SECONDS_WIN))" 48000 "$a_frames" "$a_exp"
  emit_end ok
}

row_2_4() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local p1_pid="$SPAWNED_PID" p1_nid="$PACAT_NODE_ID"
  if ! start_capture "relink" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  local cap_nid="$CAP_NODE_ID"
  link_node_to_capture "$p1_nid" "$cap_nid" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  sleep 0.5
  kill_pid_list "$p1_pid"
  sleep 0.5
  local left_links
  left_links="$(count_links_to_node "$cap_nid")"
  emit_links "after_exit" "$left_links" 0

  # Restart target and re-link
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  link_node_to_capture "$PACAT_NODE_ID" "$cap_nid" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  sleep "$SECONDS_WIN"
  emit_signal "relinked" "$(stop_capture_and_read "relink")"
  emit_end ok
}

row_2_5() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_alt 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  if ! start_capture "alt" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  sleep "$SECONDS_WIN"
  emit_signal "alt" "$(stop_capture_and_read "alt")"
  emit_end ok
}

row_2_6() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  if ! start_capture "base" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  sleep "$SECONDS_WIN"
  local base_json base_db
  base_json="$(stop_capture_and_read "base")"
  base_db="$(printf '%s\n' "$base_json" | jq -r '.tones["1000"]')"

  local si_id
  si_id="$(pactl list short sink-inputs 2>/dev/null | head -n 1 | awk '{print $1}' || printf '')"
  if [ -n "$si_id" ]; then
    restore_si() {
      if ! pactl set-sink-input-volume "$si_id" 100% >/dev/null 2>&1; then :; fi
      if ! pactl set-sink-input-mute "$si_id" 0 >/dev/null 2>&1; then :; fi
    }
    if ! pactl set-sink-input-volume "$si_id" 20% >/dev/null 2>&1; then
      emit_gate pulse false INSTRUMENT_FAILED; emit_end ok; return 0
    fi
    if ! start_capture "vol20" "$SECONDS_WIN"; then
      restore_si; emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
    fi
    if ! link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger"; then
      restore_si; emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0
    fi
    sleep "$SECONDS_WIN"
    local v20_db
    v20_db="$(stop_capture_and_read "vol20" | jq -r '.tones["1000"]')"
    emit_ratio "stream_20" "$base_db" "$v20_db"

    if ! pactl set-sink-input-volume "$si_id" 100% >/dev/null 2>&1 || ! pactl set-sink-input-mute "$si_id" 1 >/dev/null 2>&1; then
      restore_si; emit_gate pulse false INSTRUMENT_FAILED; emit_end ok; return 0
    fi
    if ! start_capture "mute" "$SECONDS_WIN"; then
      restore_si; emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
    fi
    if ! link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger"; then
      restore_si; emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0
    fi
    sleep "$SECONDS_WIN"
    local mute_db
    mute_db="$(stop_capture_and_read "mute" | jq -r '.tones["1000"]')"
    emit_ratio "stream_mute" "$base_db" "$mute_db"
    restore_si
  else
    emit_gate pulse false INSTRUMENT_FAILED
  fi
  emit_end ok
}

row_2_7b() {
  require_gates pw wp capture || { emit_end ok; return 0; }
  local node_name="s3stop.${CUR_REP}"
  python3 "$SPIKE_DIR/tone.py" --freq 1000 --forever \
    | pw-play --format s16 --rate 48000 --channels 2 --target s3_main -P "{ node.name = \"$node_name\" }" - >/dev/null 2>&1 &
  local play_pid="$!"
  ROW_PIDS+=("$play_pid")
  if ! wait_for 5 node_id_by_name "$node_name"; then
    emit_gate pw false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local play_nid
  play_nid="$(node_id_by_name "$node_name")"
  if ! start_capture "running" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  sleep "$SECONDS_WIN"
  local r_json r_f r_e
  r_json="$(stop_capture_and_read "running")"
  r_f="$(printf '%s\n' "$r_json" | jq -r '.frames')"
  r_e="$(printf '%s\n' "$r_json" | jq -r '.expected')"
  emit_rate "sigstop" "running" "$((r_f / SECONDS_WIN))" 48000 "$r_f" "$r_e"

  if ! kill -STOP "$play_pid" 2>/dev/null; then
    emit_gate pw false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  if ! start_capture "stopped" "$SECONDS_WIN"; then
    if ! kill -CONT "$play_pid" 2>/dev/null; then :; fi
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  if ! link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger"; then
    if ! kill -CONT "$play_pid" 2>/dev/null; then :; fi
    emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0
  fi
  sleep "$SECONDS_WIN"
  local s_json s_f s_e
  s_json="$(stop_capture_and_read "stopped")"
  s_f="$(printf '%s\n' "$s_json" | jq -r '.frames')"
  s_e="$(printf '%s\n' "$s_json" | jq -r '.expected')"
  emit_rate "sigstop" "stopped" "$((s_f / SECONDS_WIN))" 48000 "$s_f" "$s_e"
  if ! kill -CONT "$play_pid" 2>/dev/null; then :; fi
  emit_end ok
}

row_2_7c() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  if ! start_capture "active" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  sleep "$SECONDS_WIN"
  local a_json a_f a_e
  a_json="$(stop_capture_and_read "active")"
  a_f="$(printf '%s\n' "$a_json" | jq -r '.frames')"
  a_e="$(printf '%s\n' "$a_json" | jq -r '.expected')"
  emit_rate "suspend" "active" "$((a_f / SECONDS_WIN))" 48000 "$a_f" "$a_e"

  if ! pactl suspend-sink s3_main 1 >/dev/null 2>&1; then
    emit_gate pulse false INSTRUMENT_FAILED; emit_end ok; return 0
  fi
  if ! start_capture "suspended" "$SECONDS_WIN" "node.always-process = true"; then
    if ! pactl suspend-sink s3_main 0 >/dev/null 2>&1; then :; fi
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  if ! link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger"; then
    if ! pactl suspend-sink s3_main 0 >/dev/null 2>&1; then :; fi
    emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0
  fi
  sleep "$SECONDS_WIN"
  local s_json s_f s_e
  s_json="$(stop_capture_and_read "suspended")"
  s_f="$(printf '%s\n' "$s_json" | jq -r '.frames')"
  s_e="$(printf '%s\n' "$s_json" | jq -r '.expected')"
  emit_rate "suspend" "suspended_always_process" "$((s_f / SECONDS_WIN))" 48000 "$s_f" "$s_e"
  if ! pactl suspend-sink s3_main 0 >/dev/null 2>&1; then :; fi
  emit_end ok
}

row_2_8() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  if ! start_capture "kill9" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  local cap_pid="$CAP_PID" cap_nid="$CAP_NODE_ID"
  if ! link_node_to_capture "$play_nid" "$cap_nid" "linger"; then
    emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0
  fi
  if ! kill -KILL "$cap_pid" 2>/dev/null; then
    emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0
  fi
  if ! wait "$cap_pid" 2>/dev/null; then :; fi
  CAP_PID=""
  sleep 0.5
  local left_after_cap
  left_after_cap="$(count_links_to_node "$cap_nid")"
  emit_links "kill9_capture" "$left_after_cap" 0
  emit_end ok
}

row_2_9() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  start_link_monitor "2_9" || { emit_gate pw false INSTRUMENT_FAILED; emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  if ! start_capture "wprestart" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  local cap_nid="$CAP_NODE_ID"
  link_node_to_capture "$play_nid" "$cap_nid" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  # Restart wireplumber mid-capture
  if ! pkill -u s3 -x wireplumber 2>/dev/null; then
    emit_gate wp false DAEMON_NOT_READY; emit_end ok; return 0
  fi
  sleep 0.5
  wireplumber > >(head -c 262144 >> "$W/wp.log"; cat >/dev/null) 2>&1 &
  DAEMON_PIDS+=("$!")
  if ! wait_for 10 default_metadata_present; then
    emit_gate wp false DAEMON_NOT_READY; emit_end ok; return 0
  fi
  sleep 1
  local links_now foreign
  links_now="$(count_links_to_node "$cap_nid")"
  foreign="$(count_foreign_link_events "s3cap.${CUR_ROW}.${CUR_REP}.wprestart" "s3play")"
  stop_capture_and_read "wprestart" >/dev/null
  emit_links "wp_restart" "$links_now" "$foreign"
  emit_end ok
}

row_2_10() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  if ! start_capture "pwrestart" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  local cap_pid="$CAP_PID" cap_nid="$CAP_NODE_ID"
  link_node_to_capture "$play_nid" "$cap_nid" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  # Restart pipewire daemon mid-capture
  if ! pkill -u s3 -x pipewire 2>/dev/null; then
    emit_gate pw false DAEMON_NOT_READY; emit_end ok; return 0
  fi
  sleep 0.5
  local alive=0
  if kill -0 "$cap_pid" 2>/dev/null; then alive=1; else alive=0; fi
  pipewire > >(head -c 262144 >> "$W/pw.log"; cat >/dev/null) 2>&1 &
  DAEMON_PIDS+=("$!")
  if ! wait_for 10 pw-cli info 0; then
    emit_gate pw false DAEMON_NOT_READY
  fi
  emit_links "pw_restart" "$alive" 0
  emit_end ok
}

row_2_11a() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  start_mic_tone 3700
  start_link_monitor "2_11a" || { emit_gate pw false INSTRUMENT_FAILED; emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  if ! start_capture "c_off" "$SECONDS_WIN" "" "false"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  sleep "$SECONDS_WIN"
  local sig_json foreign
  sig_json="$(stop_capture_and_read "c_off")"
  foreign="$(count_foreign_link_events "s3cap.${CUR_ROW}.${CUR_REP}.c_off" "s3play")"
  emit_links "2_11a" 2 "$foreign"
  emit_signal "2_11a" "$sig_json"
  emit_end ok
}

row_2_11b() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  start_mic_tone 3700
  if ! start_capture "c_on" "$SECONDS_WIN" "" "true"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  sleep "$SECONDS_WIN"
  emit_signal "2_11b" "$(stop_capture_and_read "c_on")"
  emit_end ok
}

row_2_11c() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  start_mic_tone 3700
  start_link_monitor "2_11c" || { emit_gate pw false INSTRUMENT_FAILED; emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  if ! start_capture "meta" "$SECONDS_WIN" "" "false"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  local cap_nid="$CAP_NODE_ID"
  local mic_nid
  mic_nid="$(node_id_by_name "s3_mic")"
  link_node_to_capture "$play_nid" "$cap_nid" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  if ! pw-metadata 0 "$cap_nid" target.object "s3_mic" >/dev/null 2>&1; then
    emit_gate wp false INSTRUMENT_FAILED; emit_end ok; return 0
  fi
  if [ -n "$mic_nid" ]; then
    if ! pw-metadata 0 "$cap_nid" target.node "$mic_nid" >/dev/null 2>&1; then
      emit_gate wp false INSTRUMENT_FAILED; emit_end ok; return 0
    fi
  fi
  sleep "$SECONDS_WIN"
  local sig_json foreign
  sig_json="$(stop_capture_and_read "meta")"
  foreign="$(count_foreign_link_events "s3cap.${CUR_ROW}.${CUR_REP}.meta" "s3play")"
  emit_links "2_11c" 2 "$foreign"
  emit_signal "2_11c" "$sig_json"
  emit_end ok
}

row_2_11d() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  start_mic_tone 3700
  start_link_monitor "2_11d" || { emit_gate pw false INSTRUMENT_FAILED; emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  if ! start_capture "pactl_move" "$SECONDS_WIN" "" "false"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  local so_id
  so_id="$(pactl list short source-outputs 2>/dev/null | head -n 1 | awk '{print $1}' || printf '')"
  if [ -n "$so_id" ]; then
    if ! pactl move-source-output "$so_id" s3_mic >/dev/null 2>&1; then :; fi
  fi
  sleep "$SECONDS_WIN"
  local sig_json foreign
  sig_json="$(stop_capture_and_read "pactl_move")"
  foreign="$(count_foreign_link_events "s3cap.${CUR_ROW}.${CUR_REP}.pactl_move" "s3play")"
  emit_links "2_11d" 2 "$foreign"
  emit_signal "2_11d" "$sig_json"
  emit_end ok
}

row_2_11e() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  start_mic_tone 3700
  start_link_monitor "2_11e" || { emit_gate pw false INSTRUMENT_FAILED; emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  if ! start_capture "wpr" "$SECONDS_WIN" "" "false"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  if ! pkill -u s3 -x wireplumber 2>/dev/null; then
    emit_gate wp false DAEMON_NOT_READY; emit_end ok; return 0
  fi
  sleep 0.5
  wireplumber > >(head -c 262144 >> "$W/wp.log"; cat >/dev/null) 2>&1 &
  DAEMON_PIDS+=("$!")
  if ! wait_for 10 default_metadata_present; then
    emit_gate wp false DAEMON_NOT_READY; emit_end ok; return 0
  fi
  sleep "$SECONDS_WIN"
  local sig_json foreign
  sig_json="$(stop_capture_and_read "wpr")"
  foreign="$(count_foreign_link_events "s3cap.${CUR_ROW}.${CUR_REP}.wpr" "s3play")"
  emit_links "2_11e" 2 "$foreign"
  emit_signal "2_11e" "$sig_json"
  emit_end ok
}

row_2_11f() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  start_mic_tone 3700
  # Seed saved restore state with an autoconnect-on twin sharing the node name, then start autoconnect-off capture
  if start_capture "restore" 1 "" "true"; then
    local twin_nid="$CAP_NODE_ID"
    if ! pw-metadata 0 "$twin_nid" target.object "s3_mic" >/dev/null 2>&1; then :; fi
    sleep 1
    stop_capture_and_read "restore" >/dev/null
  fi
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  if ! start_capture "restore" "$SECONDS_WIN" "" "false"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  sleep "$SECONDS_WIN"
  emit_signal "2_11f" "$(stop_capture_and_read "restore")"
  emit_end ok
}

row_2_12() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  if ! start_pacat_tone 1000 s3_main 2; then
    emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0
  fi
  local play_nid="$PACAT_NODE_ID"
  emit_ident "before_link" "$(ident_of_node_id "$play_nid")" "$SPAWNED_PID" true
  if ! start_capture "sidefx" "$SECONDS_WIN"; then
    emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0
  fi
  link_node_to_capture "$play_nid" "$CAP_NODE_ID" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  sleep 1
  emit_ident "after_link" "$(ident_of_node_id "$play_nid")" "$SPAWNED_PID" true
  stop_capture_and_read "sidefx" >/dev/null
  emit_end ok
}

# ───────────────────────── Q3: Positive control triple ─────────────────────────

run_control_triple() {
  local with_tones="$1"
  local t1_nid="" t2_nid=""
  if [ "$with_tones" -eq 1 ]; then
    start_pacat_tone 1000 s3_main 2 || { emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0; }
    t1_nid="$PACAT_NODE_ID"
    start_pacat_tone 2300 s3_main 2 || { emit_gate pulse false CLIENT_NOT_STARTED; emit_end ok; return 0; }
    t2_nid="$PACAT_NODE_ID"
  fi

  local main_nid
  main_nid="$(node_id_by_name "s3_main")"

  # Start three concurrent captures: inc, exc, ref
  start_capture "inc" "$SECONDS_WIN" || { emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0; }
  local inc_pid="$CAP_PID" inc_nid="$CAP_NODE_ID"

  start_capture "exc" "$SECONDS_WIN" || { emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0; }
  local exc_pid="$CAP_PID" exc_nid="$CAP_NODE_ID"

  start_capture "ref" "$SECONDS_WIN" || { emit_gate capture false CAPTURE_NOT_STARTED; emit_end ok; return 0; }
  local ref_pid="$CAP_PID" ref_nid="$CAP_NODE_ID"

  if [ "$with_tones" -eq 1 ]; then
    link_node_to_capture "$t1_nid" "$inc_nid" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
    link_node_to_capture "$t2_nid" "$exc_nid" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
    # Reference: link s3_main monitor (output) ports to ref_nid
    link_node_to_capture "$main_nid" "$ref_nid" "linger" || { emit_gate capture false INSTRUMENT_FAILED; emit_end ok; return 0; }
  fi

  sleep "$SECONDS_WIN"
  kill_pid_list "$inc_pid" "$exc_pid" "$ref_pid"
  CAP_PID=""
  if ! wait_for 3 test -s "$W/lvl.inc.json"; then emit_gate capture false INSTRUMENT_FAILED; fi
  if ! wait_for 3 test -s "$W/lvl.exc.json"; then emit_gate capture false INSTRUMENT_FAILED; fi
  if ! wait_for 3 test -s "$W/lvl.ref.json"; then emit_gate capture false INSTRUMENT_FAILED; fi

  local empty_lvl='{"frames":0,"expected":144000,"tones":{"1000":-999.0,"1500":-999.0,"2300":-999.0,"3700":-999.0},"offtone_dbfs":-999.0,"rms_dbfs":-999.0}'
  local inc_j exc_j ref_j
  inc_j="$( [ -s "$W/lvl.inc.json" ] && cat "$W/lvl.inc.json" || printf '%s' "$empty_lvl" )"
  exc_j="$( [ -s "$W/lvl.exc.json" ] && cat "$W/lvl.exc.json" || printf '%s' "$empty_lvl" )"
  ref_j="$( [ -s "$W/lvl.ref.json" ] && cat "$W/lvl.ref.json" || printf '%s' "$empty_lvl" )"
  emit_control "$inc_j" "$exc_j" "$ref_j"
  emit_end ok
}

row_3_1() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  run_control_triple 1
}

row_3_2() {
  require_gates pw wp pulse capture || { emit_end ok; return 0; }
  run_control_triple 0
}

# ───────────────────────── Q7: Runner & Library ─────────────────────────

row_7_1() {
  require_gates pw wp pulse || { emit_end ok; return 0; }
  emit_end ok
}

row_7_2() {
  require_gates pw || { emit_end ok; return 0; }
  if ! python3 -c 'import ctypes; ctypes.CDLL("libpipewire-0.3.so.0")' >/dev/null 2>&1; then
    emit_gate pw false INSTRUMENT_FAILED
    emit_end ok
    return 0
  fi
  if ! tool_run pw-cli info 0 >/dev/null 2>&1; then
    emit_gate pw false DAEMON_NOT_READY
    emit_end ok
    return 0
  fi
  emit_end ok
}
