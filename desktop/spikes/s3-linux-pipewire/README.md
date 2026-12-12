# S3 Linux PipeWire Capture Probe (Issue #201, Stage 1)

> **Throwaway spike.** This directory is a temporary measurement harness for `Concord-Voice/Desktop#201` (Epic `#71`). Nothing here ships inside `app.asar`, no product or native code is modified, and no audio is ever written to disk. Remove this directory once the S3 results are recorded in ADR-0043 and `#201` closes.

## Questions Covered (Q1–Q7)

- **P0 (Instrument & controls):** Tool availability (`0.1`), headless daemon session + drop-in nodes (`0.2`), tone/meter self-check (`0.3`), capture path control (`0.4`).
- **Q1 (Identity):** Allow-listed node/client keys across native PipeWire (`1.1`), Pulse API (`1.2`), ALSA plugin (`1.3`), JACK API (`1.4`), multi-stream single process (`1.5`), multi-connection single process (`1.6`), mono (`1.7`) and 5.1 (`1.8`) channel layouts, pass-through nodes (`1.9` `pw-loopback`, `1.10` filter-chain sink), spoofed `application.process.id` (`1.15`), and desktop applications (`1.11`–`1.14`, `1.16`).
- **Q2 (Link capture & containment):** Explicit link capture (`2.1`), multi-stream mixing (`2.2`), late stream (`2.3`), target exit/restart (`2.4`), non-default sink (`2.5`), mixer volume/mute ratios (`2.6`), stopped-target proxies (`2.7b`, `2.7c`), `kill -9` link cleanup (`2.8`), WirePlumber restart (`2.9`), PipeWire daemon restart (`2.10`), containment against default-source mic routing (`2.11a`–`2.11f`), graph side effects (`2.12`), and desktop mixer/true-pause checks (`2.13`, `2.14`).
- **Q3 (Positive control triple):** Concurrent include/exclude/sink-monitor reference triple (`3.1`) and nothing-playing self-check (`3.2`).
- **Q4 (Starved track):** Moved to stage 2 / manual sheet (`4.1`).
- **Q5 (Desktop portal & Electron picker):** Manual sheet (`5.1`, `5.2`).
- **Q6 (Version floor):** Headless matrix compared across PipeWire `0.3.65` (`debian:12`), `1.0.5` (`ubuntu:24.04`), and `1.6.12` (`debian:sid`).
- **Q7 (Runner & library resolution):** Hosted `ubuntu-24.04` x86-64 runner (`7.1`), `libpipewire-0.3.so.0` `dlopen` + `pw-cli info 0` (`7.2`), and desktop client environment (`7.3`).

## How to Run

From the repository root (requires Docker):

```bash
bash desktop/spikes/s3-linux-pipewire/container.sh debian:12 | python3 desktop/spikes/s3-linux-pipewire/verdict.py
bash desktop/spikes/s3-linux-pipewire/container.sh ubuntu:24.04 | python3 desktop/spikes/s3-linux-pipewire/verdict.py
bash desktop/spikes/s3-linux-pipewire/container.sh debian:sid | python3 desktop/spikes/s3-linux-pipewire/verdict.py
```

Classifier self-test (any host, Python 3 stdlib `unittest`):

```bash
cd desktop/spikes/s3-linux-pipewire && python3 verdict_test.py -v
```

## Headless Recipe

`container.sh` pulls the target image, verifies a non-empty repo digest (exiting `2` if absent), mounts this spike read-only at `/spike`, mounts a 64 MiB `tmpfs` at `/work`, and runs `install-deps.sh`. Inside the container (and on the hosted runner), `install-deps.sh` installs PipeWire, WirePlumber, `pipewire-pulse`, `pipewire-alsa`, `pipewire-jack`, `pulseaudio-utils`, `alsa-utils`, `jq`, `python3`, `dbus`, `procps`, and GStreamer plugins, creates unprivileged user `s3`, and runs `run.sh` under `env -i ... timeout -k 10 1800 dbus-run-session`. Each question group starts a fresh `pipewire` + `wireplumber` + `pipewire-pulse` session inside a `tmpfs` working directory with `s3-nodes.conf` (`s3_main`, `s3_alt`, `s3_mic`), captures exclusively through an anonymous pipe into `level.py`, sweeps the working directory for unexpected or non-text files after every row, and records daemon survivors at group teardown.

## T0 Pre-Build Verification Table

Run 2026-12-11 on Apple Silicon (`aarch64`, Docker `29.10.1`) before implementing the harness:

| Inferred Claim (Spec §5) | `debian:12` (PW `0.3.65`) | `ubuntu:24.04` (PW `1.0.5`) | `debian:sid` (PW `1.6.12`) |
| --- | --- | --- | --- |
| Pinned image digest | `debian@sha256:1d04200c2ece1d4d75a2a6f8e11ebce7d86a2ae28b34bb2c9cbb3ee9f4953e75` | `ubuntu@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391` | `debian@sha256:06889db0e48042b40d026b4505858812e4cb29f5cf7822189bb5be6522b4bee0` |
| Daemons start headless under `dbus-run-session` (`pw`, `wp`, `pulse`) | Confirmed | Confirmed | Confirmed |
| `s3-nodes.conf` drop-in creates `s3_main`, `s3_alt`, `s3_mic` | Confirmed | Confirmed | Confirmed |
| `pactl info` names PipeWire | Confirmed (`PipeWire 0.3.65`) | Confirmed (`PipeWire 1.0.5`) | Confirmed (`PipeWire 1.6.12`) |
| Capture Form 1: `pw-record --target 0 --raw ... -` | Refuted (`unrecognized option '--raw'`) | Refuted (`unrecognized option '--raw'`) | Confirmed (`145408/144000`, `-13.73 dBFS`, `pid_match=yes`) |
| Capture Form 2: `pw-record --target 0 --raw ... /dev/stdout` | Refuted (`unrecognized option '--raw'`) | Refuted (`unrecognized option '--raw'`) | Confirmed (`145408/144000`, `-13.76 dBFS`, `pid_match=yes`) |
| Capture Form 3: `pw-record --target 0 ... -` (WAV) | Refuted (`0` frames) | Refuted (`0` frames) | Refuted (`0` frames) |
| Capture Form 4: `PIPEWIRE_AUTOCONNECT=false arecord -D pipewire -t raw` | Confirmed (`141312/144000`, `-12.0 dBFS`, `pid_match=yes`) | Confirmed (`141312/144000`, `-12.0 dBFS`, `pid_match=yes`) | Confirmed (`141312/144000`, `-12.0 dBFS`, `pid_match=yes`) |
| Client-owned link (`pw-link -m OUT IN` disappears on kill) | Not confirmed (`--help` documents `-m`, not used as primary link form) | Refuted in T0 (`during=0` under `arecord` probe) | Confirmed (`during=1`, `after_kill=0`) |
| Link event monitor (`pw-link -m -l -I`) | Confirmed (`= ID \|<- ID` / `+ ID`) | Confirmed (`= ID \|<- ID` / `+ ID`) | Confirmed (`+ ID \|<- ID` / `* ID`) |

## Headless Results Table (Harness Revision `e4cf919e`)

All three container runs exited `0`, had `0` daemon survivors across all groups, passed both controls (`0.4 = TONE_PRESENT`, `3.1 = ISOLATED`), and matched the `3.2` self-check (`NOTHING_PLAYING`).

| Field / Question | `debian:12` (`aarch64`) | `ubuntu:24.04` (`aarch64`) | `debian:sid` (`aarch64`) | Hosted Runner (`ubuntu-24.04`, `x86_64`) |
| --- | --- | --- | --- | --- |
| Image digest | `debian@sha256:1d04200c...` | `ubuntu@sha256:168a88cc...` | `debian@sha256:06889db0...` | `github-hosted-ubuntu-24.04` (run `48927719910`) |
| PipeWire / WirePlumber / `jq` | `0.3.65` / `0.4.13` / `1.6` | `1.0.5` / `0.4.17` / `1.7` | `1.6.12` / `0.5.21` / `1.8.2` | `1.0.5-1ubuntu3.3` / `0.4.17-1ubuntu4.1` / `1.7.1-3ubuntu0.24.04.3` |
| Capture form used | `arecord-pipewire` | `arecord-pipewire` | `pw-record-raw` | `arecord-pipewire` |
| Survivors (`_group`) | `0` | `0` | `0` | `0` |
| **P0** (conclusive / headless) | `4 / 4` | `4 / 4` | `4 / 4` | `4 / 4` |
| **Q1** (conclusive / headless) | `11 / 11` | `10 / 11` | `9 / 11` | `10 / 11` |
| **Q2** (conclusive / headless) | `11 / 18` | `11 / 18` | `11 / 18` | `11 / 18` |
| **Q3** (conclusive / headless; `3.2` self-check) | `1 / 1` (`ISOLATED`; `3.2` matched) | `1 / 1` (`ISOLATED`; `3.2` matched) | `1 / 1` (`ISOLATED`; `3.2` matched) | `1 / 1` (`ISOLATED`; `3.2` matched) |
| **Q7** (conclusive / headless) | `1 / 1` (`7.2` `MEASURED`) | `1 / 1` (`7.2` `MEASURED`) | `1 / 1` (`7.2` `MEASURED`) | `1 / 1` (`7.1` `MEASURED`, `7.2` `MEASURED`) |

### Key Measured Findings (Q1, Q2, Q3, Q7)

- **Q1 Identity (confirmed across all 3 versions):**
  - Native (`1.1`), ALSA (`1.3`), and JACK (`1.4` on `0.3.65`) report `pipewire.sec.pid == spawned_pid`.
  - PulseAudio-API clients (`1.2`, `1.5`, `1.6`) report `pipewire.sec.pid == pipewire-pulse` PID; separate connections from one process (`1.6`) get distinct `client.id` values and are linked only by `application.process.id`.
  - **Spoofability (`1.15`, confirmed):** `pacat --property=application.process.id=1` forged `application.process.id = 1` while `pipewire.sec.pid` stayed `pipewire-pulse`'s PID. `application.process.id` is client-claimed and spoofable on `pipewire-pulse`.
  - **Pass-through exclusion rule (`1.9`, `1.10`, confirmed):** Both `pw-loopback` (`node.link-group: loopback-<pid>-...`) and `filter-chain` (`node.link-group: filter-chain-<pid>-...`) carry `media.class: Stream/Output/Audio` with a non-null `node.link-group`, whereas normal application streams have `node.link-group: null`.
  - **Channel layouts (`1.7`, `1.8`, confirmed):** Mono and 5.1 streams both delivered `TONE_PRESENT` when linked into the stereo capture node.
- **Q2 Link capture & containment (partial until desktop rows `2.13`/`2.14`):**
  - Single stream (`2.1`), two-stream mix (`2.2`), late stream (`2.3`), exit/restart re-link (`2.4`), non-default sink (`2.5`), and graph side-effects (`2.12`) all passed across all 3 versions with `0` foreign link events.
  - Volume/mute (`2.6`): 20% stream volume measured `-54.2 dBFS` vs `-12.27 dBFS` baseline (`-41.93 dB` delta); mute dropped to `-999 dBFS`.
  - `kill -9` on capture client (`2.8`): left `0` dangling links on all 3 versions.
  - Containment (`2.11a`–`2.11f`): `2.11b` (autoconnect-on positive control) returned `TONE_ABSENT` on all 3 images because headless `s3_mic` (`Audio/Source/Virtual`) did not receive automatic loopback routing from `pacat`. Per Spec §7, `verdict.py` gates `2.11a`, `2.11c`, `2.11d`, `2.11e`, and `2.11f` on `2.11b == TONE_PRESENT` and marks all five `INSTRUMENT_FAILED` (not counted as conclusive). Desktop row `2.13` remains required to close containment.
- **Q3 Positive control (`3.1`, `3.2`):** `ISOLATED` on all 3 versions (`3.2` matched `NOTHING_PLAYING`).
- **Q7 Library resolution (`7.2`):** `ctypes.CDLL("libpipewire-0.3.so.0")` and `pw-cli info 0` succeeded on all 3 versions.

## Not-Observed Outcomes & Reasons

| Row | Image(s) | Outcome | Reason |
| --- | --- | --- | --- |
| `1.1` | `debian:sid` | `INSTRUMENT_FAILED` | On PipeWire `1.6.12`, `pw-play` is a symlink to `pw-cat`, so `/proc/<pid>/comm` reads `pw-cat` rather than `pw-play` (`comm_ok=false`). Passed on `debian:12` and `ubuntu:24.04`. |
| `1.4` | `ubuntu:24.04`, `debian:sid` | `TOOL_MISSING` | `gst-inspect-1.0 jackaudiosink` is absent from `gstreamer1.0-plugins-good` on those two images (packaged separately). Passed on `debian:12`. |
| `2.7b` | `debian:sid` | `INSTRUMENT_FAILED` | `pw-play` SIGSTOP proxy failed capture link under `pw-record-raw` on `1.6.12`. Passed on `debian:12` and `ubuntu:24.04`. |
| `2.9` | `debian:12`, `ubuntu:24.04` | `UNSTABLE` | Rep 1 measured `links=2, foreign_events=0` after WirePlumber restart; reps 2–3 failed capture gate in the shared destructive group after restart. Passed (`MEASURED`) on `debian:sid`. |
| `2.10` | `debian:12`, `ubuntu:24.04`, `debian:sid` | `INSTRUMENT_FAILED` / `UNSTABLE` | Killing `pipewire` mid-capture terminates clients and invalidates the active group session across repeats. |
| `2.11a`, `2.11c`, `2.11d`, `2.11e`, `2.11f` | All images & runner | `INSTRUMENT_FAILED` | Positive control `2.11b` (autoconnect-on) returned `TONE_ABSENT` (headless `s3_mic` did not auto-route the `3700 Hz` tone), so `verdict.py` gates `2.11a`/`c`/`d`/`e`/`f` to `INSTRUMENT_FAILED` per Spec §7. Containment stays open for desktop row `2.13`. |
| `7.1` | Containers | `NOT_RUN` | Runner-only row (`mode=runner`); executed on GitHub-hosted `ubuntu-24.04` (`x86_64`) via `.github/workflows/s3-linux-pipewire-probe.yml`. |

## Manual Desktop Verification Sheet

Every manual/desktop row id from `python3 verdict.py --list-rows` (`1.11`, `1.12`, `1.13`, `1.14`, `1.16`, `2.13`, `2.14`, `4.1`, `5.1`, `5.2`, `7.3`) has an entry below. Use this allow-listed `jq` projection for every `pw-dump` snapshot (never record `media.name`, usernames, hostnames, or machine IDs):

```bash
pw-dump | jq '[. as $all | .[] | select(.type == "PipeWire:Interface:Node" and .info.props["media.class"] == "Stream/Output/Audio") | (.info.props["client.id"] // null) as $cid | ([$all[] | select(.id == $cid)][0]) as $c | {"object.serial": .info.props["object.serial"], "client.id": $cid, "pipewire.sec.pid": ($c.info.props["pipewire.sec.pid"] // null), "application.process.id": (.info.props["application.process.id"] // $c.info.props["application.process.id"] // null), "client.api": (.info.props["client.api"] // $c.info.props["client.api"] // null), "node.link-group": (.info.props["node.link-group"] // null), "media.class": .info.props["media.class"], "binary": (.info.props["application.process.binary"] // $c.info.props["application.process.binary"] // null)}]'
```

### Row `1.11` — Browser (GNOME / KDE Wayland)
- **Precondition:** Chromium-family browser playing audio on a real Linux Wayland desktop.
- **Steps:** Run the allow-listed `pw-dump | jq` snapshot above and compare `pipewire.sec.pid` / `application.process.id` against the browser's Audio Service PID (`pgrep -a chrome`).
- **Record:** `client.api`, `pipewire.sec.pid` vs Audio Service PID, `application.process.id`, `node.link-group`, `media.class`.
- **Verdict:** `[ ]`

### Row `1.12` — Electron app (GNOME / KDE Wayland)
- **Precondition:** An Electron desktop application playing audio.
- **Steps:** Run the allow-listed `pw-dump | jq` snapshot and compare reported PIDs against the Electron Audio Service child PID.
- **Record:** `client.api`, `pipewire.sec.pid`, `application.process.id`, `node.link-group`, `media.class`.
- **Verdict:** `[ ]`

### Row `1.13` — Flatpak app (GNOME / KDE Wayland)
- **Precondition:** A sandboxed Flatpak audio application playing audio.
- **Steps:** Run the allow-listed `pw-dump | jq` snapshot and check whether `pipewire.sec.pid` resolves to a host PID or container-namespaced PID.
- **Record:** `client.api`, `pipewire.sec.pid`, `application.process.id`, `node.link-group`, `media.class`.
- **Verdict:** `[ ]`

### Row `1.14` — EasyEffects pass-through (GNOME / KDE Wayland)
- **Precondition:** EasyEffects running with an active output pipeline while an app plays audio.
- **Steps:** Run the allow-listed `pw-dump | jq` snapshot and check whether EasyEffects' output node carries a non-null `node.link-group` or distinct `media.class`.
- **Record:** `media.class`, `node.link-group`, whether the candidate rule (`Stream/Output/Audio` + `node.link-group == null`) excludes EasyEffects.
- **Verdict:** `[ ]`

### Row `1.16` — Later stream from a running application
- **Precondition:** A running browser or Electron app that opens a second audio stream (e.g., second tab) after the first snapshot.
- **Steps:** Run the allow-listed `pw-dump | jq` snapshot before and after opening the second stream.
- **Record:** Whether the new node shares `client.id` and/or `application.process.id` with the first stream.
- **Verdict:** `[ ]`

### Row `2.13` — Mixer applet and desktop sound settings containment
- **Precondition:** Capture node running with autoconnect off while GNOME Sound Settings, KDE Audio Volume, and `pavucontrol` are open.
- **Steps:** Inspect how the capture node appears in each UI; attempt to move the capture node's input to the system microphone; run `pw-link -l -I` to check if any foreign link was created.
- **Record:** Visible in mixer (`yes`/`no`), movable to microphone (`yes`/`no`), foreign link count.
- **Verdict:** `[ ]`

### Row `2.14` — True pause (real media player)
- **Precondition:** A real desktop media player linked to the capture node and actively playing.
- **Steps:** Run `pw-dump | jq` on the target node and `pw-link -l -I` before pausing, then pause playback using the player's own pause control and re-run both commands.
- **Record:** Target node state (`running`/`idle`/`suspended`) and link count before and during pause.
- **Verdict:** `[ ]`

### Row `4.1` — Q4 starved track (deferred to stage 2)
- **Precondition:** Development build using the synthetic capture source (`npm run build:native -- --synthetic`) in a two-client voice call with a remote listener.
- **Steps:** (1) Start the dev build with the synthetic source; (2) put two clients in a call; (3) stop feeding the track via the synthetic source pause/starve control for several minutes; (4) resume with a timestamp jump; (5) record what the `MediaStreamTrackGenerator`, mediasoup producer, and remote listener do. *(Q4 is moved to stage 2 per Spec §10 decision 6.)*
- **Record:** Starve duration (s), track state, producer recovery (`yes`/`no`), remote audio recovery (`yes`/`no`).
- **Verdict:** `[ ]`

### Row `5.1` — Electron picker re-open behavior (GNOME & KDE Wayland)
- **Precondition:** Electron desktop client running on GNOME Wayland, then repeated on KDE Wayland.
- **Steps:** Trigger `desktopCapturer.getSources` twice in one session and observe whether the xdg-desktop-portal ScreenCast picker re-opens on the second call.
- **Record:** Desktop environment (`GNOME`/`KDE`), portal re-opened (`yes`/`no`).
- **Verdict:** `[ ]`

### Row `5.2` — Electron `desktopCapturer` source id string (GNOME & KDE Wayland)
- **Precondition:** Same as `5.1` on GNOME Wayland and KDE Wayland.
- **Steps:** Log the source id format returned by `desktopCapturer.getSources` (pattern only, never window titles) and note whether multiple sources or a single portal source is returned.
- **Record:** Desktop environment (`GNOME`/`KDE`), source count, id format pattern.
- **Verdict:** `[ ]`

### Row `7.3` — Client runtime environment (dev build & AppImage)
- **Precondition:** Linux desktop with the dev build and packaged AppImage.
- **Steps:** Inside each client environment, run:
  ```bash
  python3 -c 'import ctypes; ctypes.CDLL("libpipewire-0.3.so.0")' && pw-cli info 0 >/dev/null
  ```
- **Record:** Dev build (`dlopen` bool, `pw-cli` bool); AppImage (`dlopen` bool, `pw-cli` bool).
- **Verdict:** `[ ]`
