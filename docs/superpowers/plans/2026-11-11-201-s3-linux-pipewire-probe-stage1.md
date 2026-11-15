# Issue 201, stage 1: S3 Linux PipeWire probe — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A throwaway harness in `desktop/spikes/s3-linux-pipewire/` that turns the headless subset of issue 201's questions into recorded numbers on three PipeWire versions, where a row that did not run or ran on a broken instrument always reads as "not observed".

**Architecture:** bash drives PipeWire's stock tools inside a fresh `dbus-run-session` per question group and prints JSON lines on stdout. Three pure Python files make the tone, measure it and classify the records. The only committed results are the README tables.

**Tech Stack:** bash 4+ (`container.sh` bash 3.2), Python 3 standard library, `jq` 1.6 syntax, PipeWire / WirePlumber / pipewire-pulse stock tools, Docker on the Mac (aarch64), one GitHub-hosted `ubuntu-24.04` runner (x86-64).

**Spec:** `docs/superpowers/specs/2026-11-11-201-s3-linux-pipewire-probe-stage1-design.md`. Read it with this plan: the row table (section 4), the recipe (section 5) and decisions A to I are not repeated here.

**Lead decisions (spec section 10), taken as recommended under the `/dev-lifecycle --epic` automated contract:** 1 option A (workflow file as the last commit, pushed with the keyring login); 2 CODEOWNERS requests the workflow owner's review; 3 `debian:sid` is "current", aarch64 results count and are labelled; 4 the ALSA-plugin capture form is accepted; 5 ADR-0043 untouched; 6 Q4 moves to stage 2; 7 the desktop rows go to the lead's hands-on sheet.

## Global Constraints

- Everything under `desktop/spikes/s3-linux-pipewire/`; exactly the 13 files of spec section 6, plus `.github/workflows/s3-linux-pipewire-probe.yml`. Nothing else changes.
- No heredoc in any spike script. Files mode 644, run as `bash file` / `python3 file`.
- `set -euo pipefail` in every bash file. No bare `|| true`: every discarded failure emits a record.
- stdout carries only JSON lines built by `emit()` with `jq -n`. Human text goes to stderr.
- No audio on disk, ever: capture only through `capture()` (process substitution), working directory inside tmpfs `$W`, sweep after every row, `git status --porcelain --ignored` check before commit.
- `ident` keys are only: `object.serial`, `client.id`, `pipewire.sec.pid`, `application.process.id`, `client.api`, `node.link-group`, `media.class`, `audio.channel`, binary base name. Never `media.name`, user, host or machine id.
- Tones: 1000 target, 1500 second stream, 2300 other application, 3700 microphone stand-in; played at -12 dBFS, 48000 Hz, s16le, stereo unless the row says otherwise.
- Public repository: no competing product names, no private issue or pull-request numbers.
- Pull request says `Refs #201`; issue 201 stays open.

## Review Focus

1. A row function that dies mid-row under `set -e` must classify `ROW_CRASHED`, never vanish: no `end` record means crashed (Task 1 test `test_missing_end_is_row_crashed`).
2. Three repeats that disagree must classify `UNSTABLE`, never a majority vote (Task 1 test `test_disagreeing_repeats_are_unstable`).
3. A `jq` filter that uses a 1.7-only builtin (`pick`, `abs`, `toarray`, `ltrimstr` on non-strings) breaks every row on `debian:12` (jq 1.6): Task 3 verifies on `debian:12` first, not last.
4. An image pulled with no repo digest must stop `container.sh` (exit 2), never record an empty digest (Task 3 step 5).
5. Daemons that survive teardown poison the next group: the group's closing record carries `survivors`, and `verdict.py` prints a warning line and marks that image's run suspect when any count is above 0 (Task 1 test `test_survivors_mark_run_suspect`).

---

### Task 0: T0, hand-run in containers (orchestrator, inline, nothing committed)

**Files:** none committed. Findings go to a scratch file, then into the README T0 table in Task 4.

- [ ] **Step 1:** For each of `debian:12`, `ubuntu:24.04`, `debian:sid`: `docker pull`, record `{{index .RepoDigests 0}}`, start a throwaway container with the spec section 5 tmpfs, install the section 5 package list, start `pipewire`, `wireplumber`, `pipewire-pulse` under `dbus-run-session` as user `s3`.
- [ ] **Step 2:** Record per image: the three versions; whether the `s3-nodes.conf` drop-in produced `s3_main`, `s3_alt`, `s3_mic`; whether `pactl info` names PipeWire.
- [ ] **Step 3:** Try the four capture forms of spec section 5 in order with a 1000 Hz `pacat` into `s3_main`, output through `level.py` (a scratch copy is fine). Record which form delivers frames and whether the capture node's owning client `pipewire.sec.pid` equals the recorder's pid.
- [ ] **Step 4:** Record whether `pw-link -m OUT IN` creates a link that disappears when that `pw-link` is killed, and whether `pw-link -m -l -I` prints link events (and their line format).
- [ ] **Step 5:** Write the findings as a table (claim, image, confirmed / refuted / not reached). Only the forms confirmed here are implemented in Task 3.

### Task 1: The classifier (`verdict.py`, `verdict_test.py`, `.gitignore`)

**Files:**
- Create: `desktop/spikes/s3-linux-pipewire/verdict.py`, `desktop/spikes/s3-linux-pipewire/.gitignore`
- Test: `desktop/spikes/s3-linux-pipewire/verdict_test.py` (written by `test-writer` from this block, before the implementation)

**Interfaces:**
- Produces, in `verdict.py`:
  - `SCHEMA = 1`; `GATES = ("pw", "wp", "pulse", "alsa", "jack", "gst", "meter", "capture")`.
  - Thresholds: `TONE_DBFS = -12.0`, `PRESENT_DBFS = -40.0`, `PRESENT_OVER_REF_DB = 20.0`, `ABSENT_DBFS = -70.0`, `TRUNCATED_FRACTION = 0.5`, `RATE_MIN_FRACTION = 0.9`.
  - `NOT_OBSERVED` (frozenset of the 16 codes in spec decision B) and `CONCLUSIVE` (`TONE_PRESENT`, `TONE_ABSENT`, `ISOLATED`, `LEAK`, `WRONG_NODE_SET`, plus `MEASURED` for identity, link, rate and ratio rows).
  - `ROWS`: list of dicts `{"id": str, "kind": str, "needs": tuple[str, ...], "mode": "headless"|"any"|"desktop"|"manual"|"runner", "predicted": str}`, one per row of spec section 4 (2.11 as 2.11a to 2.11f; 1.7/1.8 and 1.9/1.10 as separate ids). Manual-sheet ids, `mode` desktop or manual: exactly `1.11 1.12 1.13 1.14 1.16 2.13 2.14 4.1 5.1 5.2 7.3`. Row 7.1 is `mode="runner"`.
  - `tone_state(dbfs: float, offtone_ref_dbfs: float) -> "present"|"absent"|"ambiguous"`.
  - `control_outcome(include: dict, exclude: dict, reference: dict) -> str` over tone states keyed `"1000"`, `"2300"`: `ISOLATED` only when include has 1000 not 2300, exclude has 2300 not 1000, reference has both; `CAPTURE_PATH_DEAD` when the reference has neither; `NOTHING_PLAYING` when no leg has frames; `LEAK` when include has 2300; else `WRONG_NODE_SET`.
  - `classify(row: dict, records: list[dict]) -> str` and `conclusive(outcome: str) -> bool`.
  - CLI: `python3 verdict.py --list-rows` prints `id<TAB>mode` per row. `python3 verdict.py FILE...` (or stdin) reads JSON lines and prints, per image, each row's outcome and per question "conclusive / headless" counts. Exits 0, 3 (unparseable line, unknown row, `v` != 1) or 4 (rows 0.4 or 3.1 not conclusive on an image: that image counts no row).
- Record schema (Task 3 emits exactly this; every record carries `v`, `kind`, `image`, and `row`/`rep` where a row applies):
  - `env`: `group, digest, arch, os_id, os_version, pipewire, core, wireplumber, packages{}, harness_rev, ci (bool)`.
  - `gate`: `need, ok, code` (`code` from `NOT_OBSERVED` when `ok` is false).
  - `tool`: `name, present, version`. `ident`: `tag, keys{}, spawned_pid, comm_ok`.
  - `signal`: `tag, frames, expected, tones{"1000": dbfs, ...}, offtone_dbfs`. `ratio`: `tag, base_db, db`. `rate`: `tag, phase, fps, expected_fps, frames, expected`. `links`: `tag, count, foreign_events`. `control`: `include, exclude, reference` (each a `signal` body).
  - `end`: `status` (`ok`|`crashed`|`timeout`). A group's closing record: `row: "_group", survivors: int`.
- Classification order, first match wins: no records -> `NOT_RUN`; mode desktop/manual -> `DESKTOP_ONLY`; a failed `gate` -> its `code`; no `end` -> `ROW_CRASHED`; `end.status` timeout -> `TIMED_OUT`; then by kind; then repeats disagree -> `UNSTABLE`.

- [ ] **Step 1: `test-writer` writes `verdict_test.py` (stdlib `unittest`).** Cases: one per outcome code; every combination of `GATES` booleans (taken from `verdict.GATES`, not a literal count) where `conclusive()` is true only when every gate held; every include/exclude/reference tone-state combination with `ISOLATED` in exactly one; `tone_state` at -40.0/-40.1/-70.0/-69.9 and at 19.9/20.0 dB over the reference; frames at 49%/50% of expected (`TRUNCATED`); a rate phase at 89%/90%; `test_missing_end_is_row_crashed`; `test_disagreeing_repeats_are_unstable`; `test_survivors_mark_run_suspect`; a manifest row with no records is `NOT_RUN`; an unparseable line exits 3; an unknown row exits 3; `v: 2` exits 3; 0.4 not conclusive exits 4; 3.1 `NOTHING_PLAYING` exits 4; every instrument failed exits 4 and never prints a done line; `--list-rows` manual ids equal the 11 listed above; row 3.2 `NOTHING_PLAYING` is reported as a matched self-check and left out of the counts.
- [ ] **Step 2:** `cd desktop/spikes/s3-linux-pipewire && python3 verdict_test.py` -> fails (module missing).
- [ ] **Step 3:** Implement `verdict.py` to the interface. `.gitignore`: `*`, then `!` each of the 13 source files by name.
- [ ] **Step 4:** `python3 verdict_test.py` -> `OK`. Keep the output for the pull request.
- [ ] **Step 5:** Commit `chore: add the S3 probe classifier and its self-test`.

### Task 2: Tone and meter (`tone.py`, `level.py`)

**Files:** Create `desktop/spikes/s3-linux-pipewire/tone.py`, `desktop/spikes/s3-linux-pipewire/level.py`.

**Interfaces:**
- `tone.py --freq HZ [--seconds S|--forever] [--dbfs -12] [--rate 48000] [--channels 2]`: s16le sine to stdout; exits 2 before writing if `os.fstat(1)` is a regular file.
- `level.py --rate R --channels C --seconds S --tones 1000,1500,2300,3700 [--format raw|wav]`: reads stdin only (opens no path), prints one JSON object `{"frames", "expected", "tones": {"1000": dbfs, ...}, "offtone_dbfs", "rms_dbfs"}` to stdout. Goertzel per tone on the channel mean; `offtone_dbfs` at 700 Hz. Silence reads -inf, written as `-999.0`.
- Row 0.3 (Task 3) is their test: own tone present, the other three absent; zeros give all absent; half the input gives `TRUNCATED`; `tone.py > file` exits 2.

- [ ] **Step 1:** Implement both.
- [ ] **Step 2:** On the Mac: `python3 tone.py --freq 1000 --seconds 3 | python3 level.py --rate 48000 --channels 2 --seconds 3 --tones 1000,1500,2300,3700` -> 1000 at about -12 dBFS (the -3 dB stereo-mean correction stated in a comment if needed), others at or below -70. `python3 tone.py --freq 1000 --seconds 1 > /tmp/x; echo $?` -> 2 and `/tmp/x` empty.
- [ ] **Step 3:** Commit `chore: add the S3 probe tone and meter`.

### Task 3: The harness

**Files:** Create in `desktop/spikes/s3-linux-pipewire/`: `lib.sh`, `run.sh`, `rows.sh`, `install-deps.sh`, `container.sh`, `s3-nodes.conf`, `filter-chain-sink.conf`.

**Interfaces:**
- Consumes: Task 1 record schema and `--list-rows`; Task 2 CLIs; Task 0's confirmed forms.
- `lib.sh`: `emit KIND key=value...` (only JSON writer, `jq -n`, adds `v`, `image`, `row`, `rep`); `session_start` / `session_stop` (spec section 5; `trap` teardown TERM, 2 s, KILL, wait; emits the `_group` record with `pgrep -u s3` survivors); `wait_for SECONDS CMD...` (bounded poll, 0.2 s steps); `tool NAME ARGS...` (under `timeout 10`, emits `tool`); `spawn EXPECTED_COMM CMD...` (no wrapper; sets `SPAWNED_PID`; checks `/proc/$!/comm`); `capture TAG SECONDS` (the one capture path; the form chosen per image at row 0.4 and stored in `CAPTURE_FORM`; result read from `$W/lvl.TAG.json`); `link OUT IN owned|linger` (re-reads and verifies by `object.serial`); `ident_of NODE_SERIAL` (the allow-list `jq` projection, jq 1.6 syntax); `sweep` (spec decision E layer 3; a bad file -> delete, gate `capture` false with `INSTRUMENT_FAILED`).
- `rows.sh`: one function per manifest id, `row_<id with . replaced by _>`, each ending with exactly one `emit end`.
- `run.sh --repeat N --seconds S [--only ID[,ID]]`: iterates `python3 verdict.py --list-rows`, skips non-headless modes (row 0.3 also runs with no daemons), one session per question group (P0, Q1, Q2 with 2.11 alone and destructive rows last, Q3, Q7).
- `install-deps.sh [--no-run]`: the spec section 5 package list, `useradd -m s3`, the `exec runuser ... dbus-run-session -- bash /spike/run.sh --repeat 3 --seconds 3` line; `--no-run` stops after install (runner). Emits the `env` record fields through `run.sh`.
- `container.sh IMG` (bash 3.2): `docker pull`, digest or exit 2, the spec's `docker run` line with the spike mounted read-only.
- `s3-nodes.conf`: three `support.null-audio-sink` adapters `s3_main`, `s3_alt` (both `Audio/Sink`), `s3_mic` (`Audio/Source/Virtual`). `filter-chain-sink.conf`: one filter-chain sink for row 1.10.

- [ ] **Step 1:** Implement `lib.sh`, `run.sh`, `install-deps.sh`, `container.sh`, the two conf files, and rows 0.1 to 0.4 and 3.1, 3.2.
- [ ] **Step 2:** `bash container.sh debian:12 | python3 verdict.py` with `--only 0.1,0.2,0.3,0.4,3.1,3.2` -> 0.4 and 3.1 conclusive, exit 0. Then the same on `debian:sid`.
- [ ] **Step 3:** Implement the remaining headless rows from spec section 4, verifying each group on `debian:sid` as it lands.
- [ ] **Step 4:** Full run on `debian:12`, `ubuntu:24.04`, `debian:sid`, JSON lines to scratch only. Each image: exit 0, controls conclusive, `_group` survivors 0.
- [ ] **Step 5:** `docker image rm` a tag, `docker tag` a local build with no repo digest, `bash container.sh <it>` -> exit 2 with a stderr reason.
- [ ] **Step 6:** `git status --porcelain --ignored desktop/spikes/s3-linux-pipewire` -> only the 13 sources. Commit `chore: add the S3 PipeWire probe harness`.

### Task 4: README and the recorded results (`docs-writer`)

**Files:** Create `desktop/spikes/s3-linux-pipewire/README.md`.

- [ ] **Step 1:** Write the sections spec section 9 lists: questions Q1 to Q7; run steps (`bash container.sh IMG | python3 verdict.py`); the headless recipe; the T0 table from Task 0 with each section 5 inferred claim marked confirmed or refuted per image; the results table per image (digest, architecture, versions, harness revision, per question conclusive / headless); the not-observed outcome table; the manual sheet, one entry per id from `--list-rows` (precondition, exact `pw-dump | jq` commands using the allow-list filter, what to write down, a blank verdict cell; 2.14 is the true-pause row; 4.1 names its control and notes Q4 moved to stage 2); a throwaway note.
- [ ] **Step 2:** `python3 verdict.py --list-rows | awk -F'\t' '$2=="desktop"||$2=="manual"{print $1}'` equals the README's manual-sheet ids, one to one.
- [ ] **Step 3:** Check the stage-1 done rule (spec section 8) against the table, and write any "Qn was not answered on PipeWire <version>" finding in words. Commit `docs: record the S3 probe results and manual sheet`.

### Task 5: The runner workflow (last commit, keyring push)

**Files:** Create `.github/workflows/s3-linux-pipewire-probe.yml`.

- [ ] **Step 1:** Shape per spec decision F: `pull_request` on `desktop/spikes/s3-linux-pipewire/**` and the workflow file, `workflow_dispatch`, `permissions: contents: read`, an `ioc` job copied from `.github/workflows/desktop-engine-probes.yml`, the probe job `needs: [ioc]`, `runs-on: ubuntu-24.04`, `timeout-minutes: 30`, no secrets, no artifacts; it mounts the tmpfs, runs `sudo bash install-deps.sh --no-run`, then the same `run.sh` under `dbus-run-session` as `s3`, pipes to `verdict.py`, writes the summary to `$GITHUB_STEP_SUMMARY`, and records installed package versions.
- [ ] **Step 2:** Commit `ci: run the S3 probe on a hosted runner`, push with the keyring login (the PAT lacks workflow scope).
- [ ] **Step 3:** Read the run: row 7.1 observed on x86-64. Fill the README runner column, commit `docs: record the S3 runner result`, push.

### Task 6: Pull request

- [ ] Draft PR, body `Refs #201`, the `verdict_test.py` output pasted, the lead decisions above, the audio-guard evidence, and the open items for the lead (desktop rows, GNOME/KDE hardware). Then the `/dev-lifecycle` Phases 6 to 9.
