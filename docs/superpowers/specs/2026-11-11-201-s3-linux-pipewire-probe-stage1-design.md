# Issue 201, stage 1: S3 Linux PipeWire probe
**Status:** Approved for build under the `/dev-lifecycle --epic` automated contract (2026-11-15; the project lead directed the epic to run to completion). Section 10 decisions are taken as recommended; the plan lists them.
**Date:** 2026-11-11
**Inputs:** design panel (architect, system engineer), an adversarial check against the checkout (9 claims confirmed, 1 unverifiable until the first run, 5 cuts, 5 gaps).

Tags: **[V]** read in the checkout. **[D]** documented upstream for PipeWire 1.6; older versions are still inferred. **[I->x]** inferred, and checked by row x or by T0. Paths are relative to the repository root. A path that starts with `/` exists only inside the container or on the runner.

**Unproven until T0.** The platform behaviour this harness is built on has not been observed. Nothing in the checkout bears on it. Three forms matter most: the client-owned link (`pw-link -m OUT IN` creates and holds a link); raw capture to stdout on the two older versions (`pw-record --target 0 --raw -P ... -`); and the ALSA plugin honouring `PIPEWIRE_AUTOCONNECT=false`. The null-sink drop-in is in the same state. T0 is the hand-run first step. Only the forms T0 proves are implemented. If the client-owned link form fails on an image, there is no second form: rows that need an owned link report `INSTRUMENT_FAILED` there, and the README states it as a finding.

## 1. Goal
Build a throwaway shell harness in `desktop/spikes/s3-linux-pipewire/`. It turns the headless subset of the issue's questions Q1 to Q7 into recorded numbers, on three PipeWire versions, in containers. A row that did not run, or ran on a broken instrument, must always read as "not observed". Desktop-session rows are written manual steps for a human to run later. No product code, no native code, no audio on disk. Issue 201 stays open after this stage.

## 2. Choices the panel settled
| Choice | Winner | Reason |
|---|---|---|
| `timeout` on every tool call, or verified-pid rows | System engineer | `timeout` forks, so `$!` would be its pid. One-shot commands go through `tool` (under `timeout 10`). Long-lived clients go through `spawn` with no wrapper |
| Capture as `pw-record ... - \| level.py` | System engineer | A pipe loses the recorder's pid, and a FIFO could become a file of PCM. Process substitution keeps PCM in an anonymous pipe. The node's owning client pid must equal `CAP_PID` |
| Client-owned link through a held-open `pw-cli` | System engineer | `pw-link` lingers unless `-m` is given, and `-m` keeps it running [D]. That `pw-link -m OUT IN` creates and holds the link is [I->2.8] |
| Tones 1000, 3000, 5000, 1500 Hz | System engineer | 3000 Hz is a harmonic of 1000 Hz. Now: 1000 target, 1500 second stream, 2300 other application, 3700 microphone stand-in |
| Volume row under present and absent thresholds | System engineer | 20% may be about -42 dB [I->2.6], inside the ambiguous band. Row 2.6 is a `ratio` kind: dB change against baseline |
| Foreign links counted from snapshots | System engineer, amended | The issue asks whether anything is "ever" linked. A background `pw-link -m -l -I` counts link events for the whole row [D flags; I->T0 output format]. There is no poll fallback: no monitor means `INSTRUMENT_FAILED` |
| SIGSTOP on `pacat` as the paused-target proxy | System engineer, amended | It measures the Pulse server's buffering, so that row is cut. Rows 2.7b and 2.7c stay as proxies. A true pause is desktop row 2.14. The exact callback count is native work in stage 2 |
| 64 kB sweep against daemon logs | System engineer, amended | Logs are capped and allow-listed. The cap must keep draining (`head -c 262144 > log; cat > /dev/null`), or a chatty daemon dies of SIGPIPE mid-run [I] |
| Null sinks by `pactl load-module` | System engineer | A daemon drop-in (`s3-nodes.conf`) removes the Pulse dependency from native rows and survives the daemon restart in 2.10 [I->0.2]. The `pactl` form is written only if T0 shows an image rejects the drop-in |
| Added rows 1.15, 2.7b, 2.7c, 2.11f | Accepted | The issue asks for spoofability and restore rules to be reported plainly |
| Runner workflow runs P0 only, or the full headless set | Full set | Same `run.sh`, no selection logic. Job limit 30 minutes: about 50 row variants x 3 repeats x 6 s |
| The 80% coverage bar, or the issue's "Quality gate: n/a" | The issue | See section 8 |

Also settled:
- T0 is hand-run and uncommitted. It pins image digests in the README before row work. Its findings become a README table.
- `gst-launch-1.0` is accepted for rows 1.4 to 1.6. A missing element reports `TOOL_MISSING`.
- `spawn` checks `/proc/<pid>/comm` against the expected binary before any pid comparison. A wrapper that forks (possible for `pw-jack` [I->1.4]) then reads as not observed, not as a contrary identity result.
- A fourth capture form for T0: `PIPEWIRE_AUTOCONNECT=false arecord -D pipewire -t raw`. The variable is documented [D]. That the ALSA plugin honours it is [I->T0]. It is still a stream node, so it keeps the product's node kind.
- Code is never shaped to avoid review. Row 7.2's library check stays a one-line command. The panel's reason for keeping it out of the Python files is withdrawn.
- Branch and pull request: cut the stage-1 branch from a clean `origin/main`, never from another issue's branch. This checkout is on another issue's branch with uncommitted work [V]. Name the branch `chore/s3-linux-pipewire-probe`; a name that starts with the issue number is read as a closing reference. The pull request says `Refs`, not `Closes`.

## 3. Decisions A to I
- **A. Layout and language.** Options: POSIX sh; bash; a Python orchestrator. Decision: bash 4 or later with `set -euo pipefail`, as `scripts/` does [V]. Python 3 standard library only, for tone, meter and verdict. Stock tools: `pw-dump`, `pw-link`, `pw-cli`, `pw-record`, `pw-play`, `pw-metadata`, `pw-loopback`, `pw-top`, `pactl`, `pacat`, `aplay`, `arecord`, `pw-jack`, `gst-launch-1.0`, `gst-inspect-1.0`, `jq` (1.6 syntax), `dbus-run-session`, `timeout`, `runuser`. Consequences: no heredoc in any spike script, because `container.sh` runs on macOS ([V] `scripts/check-bash-heredoc-hang.sh`; stricter than the evidence needs for the Linux-only scripts, kept as one rule). `container.sh` stays bash 3.2-safe. JSON lines are built only by `emit()` with `jq -n`. Files run as `bash file` and `python3 file`, mode 644, as S2 [V].
- **B. Classifier.** Options: jq; shell and awk; Python. Decision: `verdict.py` holds a pure `classify()`, `conclusive()` and the row manifest (id, kind, needs, mode, predicted outcome). This is the same split as S2's `verdict.h` [V]. `run.sh` iterates `python3 verdict.py --list-rows`. Classification walks the manifest, so a row with no records is `NOT_RUN`.
  - Not observed, never conclusive: `TOOL_MISSING`, `DAEMON_NOT_READY`, `PULSE_NOT_PIPEWIRE`, `INSTRUMENT_FAILED`, `CLIENT_NOT_STARTED`, `CAPTURE_NOT_STARTED`, `NO_FRAMES`, `TRUNCATED`, `AMBIGUOUS_LEVEL`, `UNSTABLE`, `ROW_CRASHED`, `TIMED_OUT`, `DESKTOP_ONLY`, `NOT_RUN`, and the control outcomes `CAPTURE_PATH_DEAD` and `NOTHING_PLAYING`.
  - Conclusive: `TONE_PRESENT`, `TONE_ABSENT`, identity booleans, link counts, frames per second, dB ratio, and the control outcomes `ISOLATED`, `LEAK`, `WRONG_NODE_SET`.
  - Thresholds live only here. Tones play at -12 dBFS. Present is at least -40 dBFS and 20 dB over the off-tone reference. Absent is at most -70 dBFS. Between the two is ambiguous. Under half the expected frames is `TRUNCATED` (S2's bar [V]).
  - Control rule: the control rows (0.4 and 3.1) must be conclusive on every image. If they are not, that image's run is invalid: the harness exits 4 and no row from that image counts.
  - Exit codes: a contrary result exits 0. An unparseable line, unknown row or wrong schema version exits 3. An invalid run exits 4.
  - The results table shows, per image and per question, conclusive rows out of headless rows. The per-question verdict (confirmed, disconfirmed, partial) stays a human judgement in the README.
- **C. Headless session.** Options: `systemctl --user`; start the daemons directly. Decision: direct start under `dbus-run-session`, as an unprivileged user, behind `env -i`, so no inherited `PULSE_SERVER` or `PIPEWIRE_REMOTE` can reach a real session. The same commands run in the container and on the runner (section 5). Flakiness is contained by: a fresh session per question group; bounded readiness polls, not sleeps; three repeats, with disagreement reported as `UNSTABLE` (never a vote); destructive rows last in their group; 2.11 in its own group; and a `trap` teardown whose survivor count is itself a record. Consequence: gates are per need (`pw`, `wp`, `pulse`, `alsa`, `jack`, `gst`, `meter`, `capture`), so one failed daemon blanks only the rows that need it.
- **D. Rows.** Section 4. Options for the control: S2's two sequential passes; a concurrent triple. Decision: the triple (include, exclude, sink-monitor reference) over one set of running tones. The target cannot stop between passes, and a dead capture path is told apart from nothing playing. Distinct tones replace listening. Consequences: every created link is re-read and verified by node `object.serial` (ids are reused [I]). A `rate` row is conclusive only if the same capture delivered at least 90% of expected frames in one of its phases (this spec's own bar; S2 has none).
- **E. Evidence and the audio guard.** Options: a file per row; JSON lines on stdout. Decision: stdout carries only JSON lines (schema `v` 1; kinds `env`, `gate`, `ident`, `signal`, `ratio`, `rate`, `links`, `control`, `tool`, `end`). A human summary goes to stderr. Committed: the README table only (outcome, counters, versions, image digest, architecture, harness revision). JSON lines and logs are never committed or uploaded. `ident` is a jq projection onto an allow-list (`object.serial`, `client.id`, `pipewire.sec.pid`, `application.process.id`, `client.api`, `node.link-group`, `media.class`, `audio.channel`, binary base name). It never holds `media.name`, user, host or machine id. The guard has four layers:
  1. Capture goes only through an anonymous pipe (process substitution), in the one capture path `capture()` in `lib.sh`. No FIFO, no file argument. `-` and `/dev/stdout` name the tool's own stdout, which is that pipe. No other destination is ever passed. `level.py` opens no path.
  2. Every capture runs with its working directory inside the tmpfs work directory. If an old `pw-record` treats `-` as a file name, the file lands in tmpfs. The work directory is tmpfs on the runner too (section 5); the panel's runner location was a real disk.
  3. The sweep after every row checks every regular file under the work directory. The file must be on a path allow-list AND pass a text check (`grep -Iq .`). The allow-list: daemon logs, the monitor output, the meter's `lvl.*.json` results, and the session manager's state and config files. Sockets and lock files are exempt: sockets by file type, lock files by path because they are empty regular files. An empty file passes the text check, since it holds nothing (a quiet monitor is empty). Any other file, or any non-text file, is deleted and the row reports `INSTRUMENT_FAILED`.
  4. Before a commit and on the runner: `git status --porcelain --ignored` on the spike directory must list nothing but the allow-listed outputs. The `--ignored` flag is required because the spike's `.gitignore` ignores everything by default.
  - Kept from the panel: `tone.py` exits 2 if its stdout is a regular file (row 0.3). `container.sh` mounts the spike read-only. Daemon logs are capped at 256 kB. The spike's `.gitignore` is `*` plus each source file by name, because the root file ignores only `*.mp3`, `*.wav`, `*.mp4`, `*.avi` among media types [V]. A Pulse recorder is not offered as a capture form; it is a different node kind from the product's.
- **F. CI and hosted-runner evidence.** The issue asks that the probe works in a container and on a hosted CI runner. All container runs on the developer machine are aarch64 and are recorded with their architecture. The lead chooses (section 10, item 1):
  - **Option A (recommended).** A standalone workflow file for the spike, committed as the LAST commit of the stage-1 branch and pushed by the project lead (the automation's token cannot push workflow files). It triggers only on pull requests that touch the spike directory and on manual dispatch. It is not a required check and runs the same `run.sh`. Row 7.1 is then observed on an x86-64 hosted runner inside the stage-1 pull request. It records the package versions it installed, because its `apt-get install` is not version-locked, unlike the one existing CI apt install (`scripts/ci/install-docker-engine.sh` with `.github/ci/docker-engine-packages.lock` [V]). The security team reviews it as the workflow owner ([V] `CODEOWNERS` line 19).
  - **Option B.** Merge stage 1 with row 7.1 not observed and add the workflow in a follow-up. Then stage 1 does NOT meet the "works on a hosted runner" item, and the pull request must say so.
  - **Option C (rejected).** A job in the existing native capture workflow, `.github/workflows/native-audiocap.yml`. It would run nightly, where a flaky PipeWire start reddens an unrelated gate. Also, the `native` filter in `.github/ci/scan-relevance.yml` has no spikes entry [V]; adding one would start the addon builds on every spike edit.
  - Workflow shape for A or B, modelled on `.github/workflows/desktop-engine-probes.yml` [V]: `pull_request` on the spike path and the workflow file, manual dispatch, `permissions: contents: read`, an `ioc` job, the probe with `needs: [ioc]`, `runs-on: ubuntu-24.04`, a 30-minute limit, no secrets, no artifacts, summary to the step summary, deleted with the spike. The model uses `ubuntu-latest` and 20 minutes [V]; those two values are this spec's own. Manual dispatch works only once the file is on the default branch; inside the pull request the path trigger gives the evidence.
- **G. Version floor.** Options for "current": `fedora:latest`; `debian:sid`. Decision: `debian:12`, `ubuntu:24.04` and `debian:sid`, so one apt package list serves all three (`debian:13` if sid cannot install that day). Expected PipeWire 0.3.65, 1.0.5 and a 1.x release, all [I->`env` record]. The harness never trusts the mapping. Each group's first record holds `pipewire --version`, the core version from `pw-dump`, `wireplumber --version`, package versions, the `/etc/os-release` id and version, `uname -m`, and the digest `container.sh` read with `docker image inspect`. Consequences: digests are pinned in the README at T0. Results from an older harness revision are re-run, not carried forward. Mac containers are aarch64; the runner adds x86-64.
- **H. Manual sheet.** A README section with one entry per manual row id: precondition, steps, what to write down (numbers and enumerations only), a blank verdict cell. The harness has no attach mode. Manual rows are in the manifest and always classify `DESKTOP_ONLY`. Desktop steps are plain `pw-dump | jq` commands printed in the README; the `jq` filter is the allow-list projection of decision E. Nothing reads another process's environment.
  - Manual row ids, eleven in all: 1.11, 1.12, 1.13, 1.14, 1.16, 2.13, 2.14, 4.1, 5.1, 5.2, 7.3.
  - Check: one manual-sheet entry per desktop row id, verified by `verdict.py --list-rows`. The manual ids it prints must equal the ids in the sheet.
  - Row 4.1 (Q4, starved track) is not a PipeWire harness row. It needs the application, a media server and a remote listener. Its entry has these steps: (1) start a development build with the synthetic source; (2) put two clients in a call; (3) stop feeding the track for several minutes; (4) resume with a timestamp jump; (5) record what the track, the producer and the listener do. The README names the control used for steps 3 and 4 [I->4.1].
  - Q4 placement is a lead decision (section 10, item 6): Q4 moves to stage 2, or a track-only starve pass is added to the existing three-process transport probe under `desktop/scripts/audiocap-transport-probe/`. That directory is not on this checkout's `origin/main`; it is on another issue's branch [V]. The second option waits for that merge and is not stage-1 work.
- **I. Non-goals.** Section 12.

## 4. Stage-1 row table
| Q | Row | Client that makes the audio | Observation that answers it | Where |
|---|---|---|---|---|
| P0 | 0.1 tools | none | each tool present, with version | headless |
| P0 | 0.2 session | none | three daemons ready within the deadline; `pactl info` names PipeWire; three `s3_` nodes present | headless |
| P0 | 0.3 meter | `tone.py` into `level.py`, no PipeWire | own tone present, others absent; zeros give all absent; a short input gives `TRUNCATED`; `tone.py > file` exits 2 | any host |
| P0 | 0.4 capture path (control) | `pacat`, 1000 Hz, into `s3_main` | unlinked: 0 frames; linked: at least 90% of frames and tone present; `capture_form`; node's client pid equals `CAP_PID` | headless |
| Q1 | 1.1 native | `pw-play` from stdin | allow-listed keys of the node and its owning client; verified pid equals spawned pid; claimed pid equals spawned pid | headless |
| Q1 | 1.2 Pulse API | `pacat` | same keys; verified pid equals the pid of `pipewire-pulse` | headless |
| Q1 | 1.3 ALSA plugin | `aplay -D pipewire` from stdin | same keys; verified pid equals spawned pid | headless |
| Q1 | 1.4 JACK API | `pw-jack gst-launch-1.0 audiotestsrc ! jackaudiosink` | same keys; media class | headless |
| Q1 | 1.5 two streams, one process | `gst-launch-1.0`, two `pulsesink` branches, one client name | client objects and nodes tied to the one pid | headless |
| Q1 | 1.6 several connections | `gst-launch-1.0`, two `pulsesink` with different client names | client objects for one pid; which key ties them | headless |
| Q1 | 1.7 mono, 1.8 5.1 | `pacat`, 1 and 6 channels | port count and channel list; links made into a stereo capture; tone present | headless |
| Q1 | 1.9 `pw-loopback`, 1.10 filter-chain sink | the tool itself, fed 1000 and 2300 Hz | media class and `node.link-group`; whether the candidate rule excludes it; its output carries both tones | headless |
| Q1 | 1.15 forged claim | `pacat --property=application.process.id=1` | claimed pid follows the forgery; verified pid does not | headless |
| Q1 | 1.11 browser, 1.12 Electron app, 1.13 Flatpak app, 1.14 EasyEffects, 1.16 a later stream from a running application | real applications | same keys, from a hand-run `pw-dump \| jq` snapshot | desktop |
| Q2 | 2.1 one stream | `pacat` | target tone present; foreign link events 0 | headless |
| Q2 | 2.2 two streams, one port | two `pacat`, 1000 and 1500 Hz | both present; level against the single-stream level | headless |
| Q2 | 2.3 late stream | `pacat` started after the capture | frames per second before and after linking | headless |
| Q2 | 2.4 exit and restart | `pacat` | links left after exit; frames per second after exit; new serial; re-link works | headless |
| Q2 | 2.5 non-default sink | `pacat` into `s3_alt` | target tone present | headless |
| Q2 | 2.6 volume 20% and mute | `pacat`; `pactl` on the stream, then on the sink | dB change against baseline, four cases; mute with no frames is `NO_FRAMES` | headless |
| Q2 | 2.7b, 2.7c stopped target | SIGSTOP `pw-play`; sink suspended | frames per second before and after, with and without `node.always-process` | headless proxy only |
| Q2 | 2.8 `kill -9` | `pacat` | links left after killing the capture client, and after killing the link owner; for a lingering and an owned link | headless |
| Q2 | 2.9 session-manager restart, 2.10 daemon restart | `pacat` | capture client alive; frames after; links; foreign link events | headless |
| Q2 | 2.11a to f containment | `pacat`, plus 3700 Hz fed into `s3_mic` (the default source) | foreign link events and 3700 Hz level for: a autoconnect off; b autoconnect on (control, must hear 3700); c `pw-metadata` `target.object` and `target.node` set to the microphone; d `pactl move-source-output`; e after a session-manager restart; f restore-state replay. Also whether `pactl list source-outputs` shows the node | headless |
| Q2 | 2.12 graph side effects | `pacat` | target quantum, rate and latency before and after linking | headless |
| Q2 | 2.13 mixer applet and desktop sound settings | real desktop | how the node appears; move it to the microphone there | desktop |
| Q2 | 2.14 true pause | a real player, paused with its own controls | target node state and links before and during the pause, by `pw-dump \| jq` | desktop |
| Q3 | 3.1 control triple (control) | two `pacat`, 1000 and 2300 Hz | `ISOLATED` only if include has 1000 and not 2300, exclude has 2300 and not 1000, and the reference has both | headless |
| Q3 | 3.2 nothing playing | none | must classify `NOTHING_PLAYING` | headless |
| Q4 | 4.1 starved track | the application, a media server, a remote listener | what the track, the producer and the listener do (decision H) | manual |
| Q5 | 5.1 picker re-open, 5.2 id string | Electron on GNOME and on KDE | per the manual sheet, once on each desktop | desktop |
| Q6 | every headless row above | as above | the same rows per image, beside the recorded versions | headless, three images |
| Q7 | 7.1 hosted runner | none | P0 passes on `ubuntu-24.04`, x86-64; the workflow runs the full headless set | runner (decision F) |
| Q7 | 7.2 library resolves | none | `python3 -c 'import ctypes; ctypes.CDLL("libpipewire-0.3.so.0")'` and `pw-cli info 0` both succeed | headless |
| Q7 | 7.3 client environment | dev build, AppImage | the two checks of row 7.2, run by hand in the client's environment; two booleans | desktop |

- Candidate pass-through rule under test in 1.9 and 1.10: an application stream has media class `Stream/Output/Audio` and no `node.link-group` [I].
- Row 2.11f moves an autoconnect-on twin with the same node name to the microphone, to seed the session manager's saved state [I]. Then it starts the autoconnect-off capture.
- Every client column is [I] until that row's own record shows the node. An unexpected shape reports not observed.
- Row 3.2 is the one row whose expected outcome is a not-observed code. It is reported as a self-check (matched or not matched) and is left out of the conclusive counts. `NOTHING_PLAYING` on row 3.1 still makes the run invalid.
- A headless question is one with at least one headless row: Q1, Q2, Q3 and Q7. Q6 is the same rows compared across images.

## 5. Headless recipe (every line inferred; none has been run)
```
# Host (macOS). No heredoc. One image per call: debian:12, ubuntu:24.04, debian:sid
bash desktop/spikes/s3-linux-pipewire/container.sh debian:12
#   docker pull IMG; DIGEST=$(docker image inspect --format '{{index .RepoDigests 0}}' IMG)
#   docker run --rm --init -v "$SPIKE:/spike:ro" --tmpfs /work:rw,exec,size=64m,mode=1777 \
#     -e S3_IMAGE -e S3_IMAGE_DIGEST -e S3_HARNESS_REV IMG bash /spike/install-deps.sh

# install-deps.sh, as root in the container (on the runner: sudo bash install-deps.sh --no-run)
# On the runner it first mounts the same tmpfs: mount -t tmpfs -o rw,exec,size=64m,mode=1777 tmpfs /work
apt-get update && apt-get install -y --no-install-recommends pipewire pipewire-bin pipewire-pulse \
  wireplumber pipewire-alsa pipewire-jack pulseaudio-utils alsa-utils jq python3 dbus procps \
  gstreamer1.0-tools gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-pulseaudio gstreamer1.0-pipewire
useradd -m s3
exec runuser -u s3 -- env -i HOME=/home/s3 PATH=/usr/sbin:/usr/bin:/sbin:/bin S3_IMAGE="$S3_IMAGE" \
  S3_IMAGE_DIGEST="$S3_IMAGE_DIGEST" S3_HARNESS_REV="$S3_HARNESS_REV" \
  timeout -k 10 1800 dbus-run-session -- bash /spike/run.sh --repeat 3 --seconds 3

# run.sh, once per question group. Every later command runs with its working directory in $W
W=$(mktemp -d /work/s3.XXXXXX); cd "$W"                    # /work is tmpfs in the container and on the runner
export XDG_RUNTIME_DIR="$W/run" XDG_CONFIG_HOME="$W/config" XDG_STATE_HOME="$W/state"
mkdir -m 700 "$XDG_RUNTIME_DIR"
mkdir -p "$XDG_CONFIG_HOME/pipewire/pipewire.conf.d" "$XDG_CONFIG_HOME/pulse" "$XDG_STATE_HOME"
cp /spike/s3-nodes.conf "$XDG_CONFIG_HOME/pipewire/pipewire.conf.d/"   # three support.null-audio-sink adapters
printf 'autospawn = no\n' > "$XDG_CONFIG_HOME/pulse/client.conf"
export PIPEWIRE_REMOTE=pipewire-0 PULSE_SERVER="unix:$XDG_RUNTIME_DIR/pulse/native"
pipewire       > >(head -c 262144 > "$W/pw.log";    cat > /dev/null) 2>&1 &
wait_for 10 pw-cli info 0
wireplumber    > >(head -c 262144 > "$W/wp.log";    cat > /dev/null) 2>&1 &
wait_for 10 default_metadata_present     # pw-dump | jq -e: a Metadata object named "default"
pipewire-pulse > >(head -c 262144 > "$W/pulse.log"; cat > /dev/null) 2>&1 &
wait_for 10 pulse_is_pipewire            # pactl info names PipeWire
wait_for 10 s3_nodes_present             # s3_main, s3_alt, s3_mic (Audio/Source/Virtual)
pw-metadata 0 default.configured.audio.sink   '{ "name": "s3_main" }'
pw-metadata 0 default.configured.audio.source '{ "name": "s3_mic" }'

# A client ($! is the last pipeline element, the client) and the one capture path
python3 /spike/tone.py --freq 1000 | pacat --playback --raw --format=s16le --rate=48000 --channels=2 --device=s3_main &
pw-record --target 0 --raw --format s16 --rate 48000 --channels 2 -P '{ node.name = "s3cap.ROW.REP.TAG" }' - \
  > >(exec python3 /spike/level.py --rate 48000 --channels 2 --seconds 3 --tones 1000,1500,2300,3700 > "$W/lvl.TAG.json") &
pw-link OUT_PORT_ID IN_PORT_ID           # lingering link; ids from pw-dump, matched by audio.channel
pw-link -m OUT_PORT_ID IN_PORT_ID &      # client-owned link: gone when this process dies
pw-link -m -l -I > "$W/mon.ROW" &        # link-event monitor for the whole row; no poll fallback

# Teardown (trap EXIT INT TERM): clients, captures, monitors, link owners; then pipewire-pulse,
# wireplumber, pipewire. Each gets TERM, a 2 s wait, KILL, wait. Emit the survivor count
# (pgrep -u s3). Sweep $W. Remove $W.
```
- Documented for 1.6 only: `--target 0` means "don't try to link this node" [D]; the `pw-link` flags `-m`, `-l`, `-I` and the linger default [D]; `PIPEWIRE_AUTOCONNECT` and `PIPEWIRE_PROPS` exist [D]. Not confirmed by any fetch: `-` as stdout, `--raw` and `-P` on the two older versions.
- How the first run checks the rest. Daemon start with no seat, sound card or systemd, and the drop-in being honoured: row 0.2 per image. `pactl` reaching `pipewire-pulse` and not another server: row 0.2. The capture form and the pid claim: row 0.4 per image. Package names and versions: the `env` record. The runner, and the tmpfs mount there: row 7.1.
- T0 tries the capture forms in this order and records which works per image: `-` with `--raw`; `/dev/stdout` with `--raw`; `-` as WAV with `level.py --format wav`; `PIPEWIRE_AUTOCONNECT=false arecord -D pipewire -t raw -f S16_LE -r 48000 -c 2`.
- If no accepted form works on an image, its signal rows report `INSTRUMENT_FAILED`. Row 0.4 is then not conclusive, so that image's run is invalid under the control rule, and the README records each question as not answered on that version.

## 6. File list
All under `desktop/spikes/s3-linux-pipewire/`: `README.md`, `run.sh` (entry, arguments, manifest loop), `lib.sh` (session, readiness, teardown, `tool`, `spawn`, `capture`, `link`, `emit`, allow-list, sweep), `rows.sh` (one function per row), `tone.py`, `level.py`, `verdict.py`, `verdict_test.py`, `install-deps.sh`, `container.sh`, `s3-nodes.conf`, `filter-chain-sink.conf`, `.gitignore`. Thirteen files. Nothing outside the directory changes in stage 1, except the one workflow file under option A.

## 7. Test strategy
- `python3 verdict_test.py` (standard `unittest`, any host, output pasted into the pull request as S2 does [V]). One case per outcome. Every combination of the gate booleans that `conclusive()` reads, true only when every gate held. Every combination of tone states (present, absent, ambiguous) across include, exclude and reference, with `ISOLATED` in exactly one. A manifest row with no records is `NOT_RUN`. An unparseable line exits 3.
- Gate count: the panel wrote ten gates (1024 combinations), but decision C names eight needs (256). The test takes the gate list from `verdict.py`, not a fixed number.
- Control rule cases: a run whose row 0.4 or row 3.1 is not conclusive exits 4 and counts no row. A run with every instrument failed never reads as done.
- Row 0.3 runs on any host, including the Mac.
- Controls on every image: rows 0.4 and 3.1 are the instrument's self-check. Row 2.11b is the containment control: without 3700 Hz there, 2.11 proves nothing.
- Manual sheet: the ids from `verdict.py --list-rows` match the README entries one to one.
- No vitest, no coverage, no other unit tests, on the issue's own authority.

## 8. Acceptance criteria
| Criterion | Target | Evidence |
|---|---|---|
| Classifier self-test | passes | output pasted in the pull request |
| Controls | rows 0.4 and 3.1 conclusive on all three images; otherwise exit 4 and no row from that image counts | README table |
| Newest image | every headless row is conclusive or has a written reason | README table |
| Each older image | every headless question has at least one conclusive row, or the README states in words "Qn was not answered on PipeWire <version>" as a finding | README table |
| Results table | per image and per question: conclusive rows out of headless rows; with versions, digests, architecture | README |
| Hosted runner | row 7.1 observed on x86-64 (option A); under option B the pull request says the item is not met | workflow run; pull request text |
| Audio guard | sweep clean; `git status --porcelain --ignored` on the spike directory lists nothing but allow-listed outputs; the diff holds only the 13 listed files, plus the workflow file under option A | run summary; diff |
| Inferred claims | each one in section 5 marked confirmed or refuted per image | README T0 table |
| Manual sheet | one entry per desktop row id | `verdict.py --list-rows` against the README |
| Docs to update | section 9 done | diff |
| Issue 201 | still open after merge | `Refs`, no closing keyword |

Stage 1 is done only when three things hold. The controls are conclusive on all three images. On the newest image every headless row is conclusive or has a written reason. On each older image every headless question has at least one conclusive row, or the README states the "not answered" finding. "Every row has an outcome" is not enough: it can pass with every instrument failed.

Quality gate: the issue sets the quality gate to not applicable, and the spike directory is outside the analysed sources (`sonar-project.properties` [V]).

## 9. Docs to update
- Stage 1: `desktop/spikes/s3-linux-pipewire/README.md` (new). It holds the questions, run steps, recipe, T0 table, results table, not-observed outcome table, manual sheet and a throwaway note. It names no competing product and cites no private pull-request or issue numbers (the S2 files cite one [V]; do not copy that).
- Deliberately not in stage 1: `docs/adr/0043-per-process-screen-share-audio-capture.md` (the result section lands once, with the desktop rows, which keeps the issue's own docs criterion open); `.claude/rules/domains/native-audio.md` (only if a result changes a rule); `desktop/native/concord-audiocap/README.md` (its line 182 is a single pointer to S2, not a list [V]).
- The runner column of the README table: in stage 1 under option A, in the follow-up under option B.

## 10. Decisions for the project lead
1. Hosted-runner evidence: option A (recommended), B or C in decision F.
2. Who requests the security team's review of the workflow file.
3. The "current" image (`debian:sid` recommended, or `fedora:latest`), and whether aarch64 results count toward the version floor.
4. If no `pw-record` form works on an older image: accept the ALSA-plugin capture form (recommended), or leave those rows not observed.
5. ADR-0043 untouched in stage 1 (recommended), or a short "in progress" pointer.
6. Q4: move to stage 2, or add a track-only starve pass to the transport probe after that probe reaches `main`.
7. Hardware or a VM for the GNOME and KDE rows, and when.

## 11. Risks
| Risk | Likelihood | Mitigation |
|---|---|---|
| No stdout capture form on 0.3.65 or 1.0.5 | Medium | T0 first; four forms; `INSTRUMENT_FAILED` is explicit; lead decision 4; the older-image rule in section 8 |
| The client-owned link form fails on an image | Unknown until T0 | no second form; those rows report `INSTRUMENT_FAILED`; stated as a finding |
| Every instrument fails and the stage still looks done | Medium | the control rule (exit 4) and the done rule in section 8 |
| Daemons do not start headless in a container or on the runner | Medium | T0; bounded readiness; `DAEMON_NOT_READY`; capped logs for diagnosis |
| A suppressed shell error reads as silence | High without discipline | no bare `\|\| true`; every discarded failure emits a record; each row needs its `end` record |
| A tool writes audio to a file | Low | the four guard layers in decision E |
| Headless answers are over-read as desktop answers | Medium | the table says where each row ran; containment stays "partial" until 2.13 runs |
| A wrapper or fork makes a pid comparison false | Medium | `spawn` without wrappers; the `comm` check |
| Timing flake without real-time priority | Medium | three repeats, `UNSTABLE`, thresholds in one place |
| Personal data reaches a public repository | Low | allow-list projection in the harness and in the manual `jq` filter; JSON lines never committed |
| The runner's `apt-get install` is not version-locked | Medium | versions recorded on every run; security team review; not a required check |
| Run time exceeds the limit | Medium | 3 s windows; 1800 s outer limit; `TIMED_OUT` is explicit |
| The spike grows into a framework | Medium | 13 files; T0 prunes forms before code is written; non-goals |

## 12. Non-goals
No native code. No product or `desktop/src` change. No new dependency in `desktop/package.json`. No Q4 harness row and no Q5 tooling. No desktop automation and no attach mode. No change to `native-audiocap.yml`, `pr-ci.yml` or `scan-relevance.yml`, and no standing or required CI gate. No ADR-0043 result section and no update to issue 202. No audio written anywhere. No shellcheck or lint setup for spikes. No Pulse-recorder capture path. No Python orchestrator. No poll fallback for link events. No code shaped to avoid review.
