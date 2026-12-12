"""Stdlib unittest suite for desktop/spikes/s3-linux-pipewire/verdict.py."""

import itertools
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest

_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

import verdict  # noqa: E402

VERDICT_SCRIPT = os.path.join(_HERE, "verdict.py")
DEFAULT_IMAGE = "debian:12"
EXPECTED_MANUAL_IDS = [
    "1.11",
    "1.12",
    "1.13",
    "1.14",
    "1.16",
    "2.13",
    "2.14",
    "4.1",
    "5.1",
    "5.2",
    "7.3",
]
EXPECTED_NOT_OBSERVED = frozenset(
    {
        "TOOL_MISSING",
        "DAEMON_NOT_READY",
        "PULSE_NOT_PIPEWIRE",
        "INSTRUMENT_FAILED",
        "CLIENT_NOT_STARTED",
        "CAPTURE_NOT_STARTED",
        "NO_FRAMES",
        "TRUNCATED",
        "AMBIGUOUS_LEVEL",
        "UNSTABLE",
        "ROW_CRASHED",
        "TIMED_OUT",
        "DESKTOP_ONLY",
        "NOT_RUN",
        "CAPTURE_PATH_DEAD",
        "NOTHING_PLAYING",
    }
)
EXPECTED_CONCLUSIVE = frozenset(
    {
        "TONE_PRESENT",
        "TONE_ABSENT",
        "ISOLATED",
        "LEAK",
        "WRONG_NODE_SET",
        "MEASURED",
    }
)


def _rows_by_id():
    return {row["id"]: row for row in verdict.ROWS}


def _rec(kind, row_id, rep=1, image=DEFAULT_IMAGE, **fields):
    record = {
        "v": verdict.SCHEMA,
        "kind": kind,
        "image": image,
        "row": row_id,
        "rep": rep,
    }
    record.update(fields)
    return record


def _signal_body(
    tag="main",
    frames=144000,
    expected=144000,
    t1000=-90.0,
    t1500=-90.0,
    t2300=-90.0,
    t3700=-90.0,
    offtone_dbfs=-90.0,
):
    return {
        "tag": tag,
        "frames": frames,
        "expected": expected,
        "tones": {
            "1000": t1000,
            "1500": t1500,
            "2300": t2300,
            "3700": t3700,
        },
        "offtone_dbfs": offtone_dbfs,
    }


def _valid_0_4_records(rep=1, image=DEFAULT_IMAGE):
    return [
        _rec(
            "ident",
            "0.4",
            rep=rep,
            image=image,
            tag="capture",
            keys={"pipewire.sec.pid": 4242, "object.serial": 101},
            spawned_pid=4242,
            comm_ok=True,
        ),
        _rec(
            "signal",
            "0.4",
            rep=rep,
            image=image,
            **_signal_body(
                tag="unlinked",
                frames=0,
                expected=144000,
                t1000=-999.0,
                t1500=-999.0,
                t2300=-999.0,
                t3700=-999.0,
                offtone_dbfs=-999.0,
            ),
        ),
        _rec(
            "signal",
            "0.4",
            rep=rep,
            image=image,
            **_signal_body(
                tag="linked",
                frames=144000,
                expected=144000,
                t1000=-12.0,
                offtone_dbfs=-90.0,
            ),
        ),
        _rec("end", "0.4", rep=rep, image=image, status="ok"),
    ]


def _isolated_control_records(row_id="3.1", rep=1, image=DEFAULT_IMAGE):
    return [
        _rec(
            "control",
            row_id,
            rep=rep,
            image=image,
            include=_signal_body(tag="include", t1000=-12.0, t2300=-90.0),
            exclude=_signal_body(tag="exclude", t1000=-90.0, t2300=-12.0),
            reference=_signal_body(tag="reference", t1000=-12.0, t2300=-12.0),
        ),
        _rec("end", row_id, rep=rep, image=image, status="ok"),
    ]


def _nothing_playing_control_records(row_id="3.2", rep=1, image=DEFAULT_IMAGE):
    silent = {
        "frames": 0,
        "expected": 144000,
        "t1000": -999.0,
        "t1500": -999.0,
        "t2300": -999.0,
        "t3700": -999.0,
        "offtone_dbfs": -999.0,
    }
    return [
        _rec(
            "control",
            row_id,
            rep=rep,
            image=image,
            include=_signal_body(tag="include", **silent),
            exclude=_signal_body(tag="exclude", **silent),
            reference=_signal_body(tag="reference", **silent),
        ),
        _rec("end", row_id, rep=rep, image=image, status="ok"),
    ]


def _run_cli(args, stdin_text=None):
    return subprocess.run(
        [sys.executable, VERDICT_SCRIPT, *args],
        input=stdin_text,
        text=True,
        capture_output=True,
        check=False,
    )


def _to_jsonl(records):
    return "\n".join(json.dumps(r) for r in records) + "\n"


class VerdictConstantsAndManifestTest(unittest.TestCase):
    def test_schema_and_thresholds(self):
        self.assertEqual(verdict.SCHEMA, 1)
        self.assertEqual(verdict.TONE_DBFS, -12.0)
        self.assertEqual(verdict.PRESENT_DBFS, -40.0)
        self.assertEqual(verdict.PRESENT_OVER_REF_DB, 20.0)
        self.assertEqual(verdict.ABSENT_DBFS, -70.0)
        self.assertEqual(verdict.TRUNCATED_FRACTION, 0.5)
        self.assertEqual(verdict.RATE_MIN_FRACTION, 0.9)

    def test_outcome_sets_are_complete_and_disjoint(self):
        self.assertEqual(len(verdict.NOT_OBSERVED), 16)
        self.assertEqual(set(verdict.NOT_OBSERVED), EXPECTED_NOT_OBSERVED)
        self.assertEqual(set(verdict.CONCLUSIVE), EXPECTED_CONCLUSIVE)
        self.assertTrue(set(verdict.NOT_OBSERVED).isdisjoint(set(verdict.CONCLUSIVE)))
        for code in verdict.NOT_OBSERVED:
            self.assertFalse(verdict.conclusive(code), msg=code)
        for code in verdict.CONCLUSIVE:
            self.assertTrue(verdict.conclusive(code), msg=code)

    def test_manifest_structure_and_special_modes(self):
        by_id = _rows_by_id()
        self.assertEqual(len(by_id), len(verdict.ROWS))
        valid_modes = {"headless", "any", "desktop", "manual", "runner"}
        gates = set(verdict.GATES)
        for row in verdict.ROWS:
            self.assertIn("id", row)
            self.assertIn("kind", row)
            self.assertIn("needs", row)
            self.assertIn("mode", row)
            self.assertIn("predicted", row)
            self.assertIn(row["mode"], valid_modes, msg=row["id"])
            self.assertTrue(set(row["needs"]).issubset(gates), msg=row["id"])

        for split_id in ("1.7", "1.8", "1.9", "1.10", "2.11a", "2.11b", "2.11c", "2.11d", "2.11e", "2.11f"):
            self.assertIn(split_id, by_id)
        self.assertEqual(by_id["7.1"]["mode"], "runner")
        manual_ids = [r["id"] for r in verdict.ROWS if r["mode"] in {"desktop", "manual"}]
        self.assertEqual(manual_ids, EXPECTED_MANUAL_IDS)


class VerdictToneStateTest(unittest.TestCase):
    def test_tone_state_present_absent_boundaries(self):
        # -40.0 vs -40.1 at a quiet (-70.0 dBFS) off-tone reference
        self.assertEqual(verdict.tone_state(-40.0, -70.0), "present")
        self.assertEqual(verdict.tone_state(-40.1, -70.0), "ambiguous")

        # -70.0 vs -69.9
        self.assertEqual(verdict.tone_state(-70.0, -90.0), "absent")
        self.assertEqual(verdict.tone_state(-69.9, -90.0), "ambiguous")

        # 19.9 vs 20.0 dB over off-tone reference
        self.assertEqual(verdict.tone_state(-30.0, -49.9), "ambiguous")
        self.assertEqual(verdict.tone_state(-30.0, -50.0), "present")
        self.assertEqual(verdict.tone_state(-40.0, -59.9), "ambiguous")
        self.assertEqual(verdict.tone_state(-40.0, -60.0), "present")


class VerdictControlOutcomeTest(unittest.TestCase):
    def test_all_729_tone_state_combinations_yield_isolated_exactly_once(self):
        states = ("present", "absent", "ambiguous")
        isolated_cases = []
        for i1000, i2300, e1000, e2300, r1000, r2300 in itertools.product(states, repeat=6):
            inc = {"1000": i1000, "2300": i2300}
            exc = {"1000": e1000, "2300": e2300}
            ref = {"1000": r1000, "2300": r2300}
            outcome = verdict.control_outcome(inc, exc, ref)
            if outcome == "ISOLATED":
                isolated_cases.append((inc, exc, ref))

        self.assertEqual(len(isolated_cases), 1)
        self.assertEqual(
            isolated_cases[0],
            (
                {"1000": "present", "2300": "absent"},
                {"1000": "absent", "2300": "present"},
                {"1000": "present", "2300": "present"},
            ),
        )


class VerdictGatesTest(unittest.TestCase):
    def test_all_gate_boolean_combinations(self):
        self.assertGreater(len(verdict.GATES), 0)
        row = dict(_rows_by_id()["2.5"])
        row["needs"] = tuple(verdict.GATES)

        for combo in itertools.product((True, False), repeat=len(verdict.GATES)):
            records = [
                _rec(
                    "gate",
                    row["id"],
                    need=gate_name,
                    ok=held,
                    code="" if held else "INSTRUMENT_FAILED",
                )
                for gate_name, held in zip(verdict.GATES, combo)
            ]
            records.append(_rec("signal", row["id"], **_signal_body(t1000=-12.0)))
            records.append(_rec("end", row["id"], status="ok"))

            outcome = verdict.classify(row, records)
            self.assertEqual(
                verdict.conclusive(outcome),
                all(combo),
                msg=f"combo={dict(zip(verdict.GATES, combo))} outcome={outcome}",
            )


class VerdictOutcomeClassificationTest(unittest.TestCase):
    def test_every_not_observed_outcome_code(self):
        by_id = _rows_by_id()
        observed_codes = set()

        # 6 gate failure codes
        for gate_code in (
            "TOOL_MISSING",
            "DAEMON_NOT_READY",
            "PULSE_NOT_PIPEWIRE",
            "INSTRUMENT_FAILED",
            "CLIENT_NOT_STARTED",
            "CAPTURE_NOT_STARTED",
        ):
            row = by_id["2.5"]
            records = [
                _rec("gate", "2.5", need=row["needs"][0], ok=False, code=gate_code),
                _rec("end", "2.5", status="ok"),
            ]
            outcome = verdict.classify(row, records)
            self.assertEqual(outcome, gate_code)
            self.assertFalse(verdict.conclusive(outcome))
            observed_codes.add(outcome)

        # NO_FRAMES
        outcome = verdict.classify(
            by_id["2.5"],
            [
                _rec("signal", "2.5", **_signal_body(frames=0, expected=144000, t1000=-999.0, offtone_dbfs=-999.0)),
                _rec("end", "2.5", status="ok"),
            ],
        )
        self.assertEqual(outcome, "NO_FRAMES")
        observed_codes.add(outcome)

        # TRUNCATED
        outcome = verdict.classify(
            by_id["2.5"],
            [
                _rec("signal", "2.5", **_signal_body(frames=490, expected=1000, t1000=-12.0)),
                _rec("end", "2.5", status="ok"),
            ],
        )
        self.assertEqual(outcome, "TRUNCATED")
        observed_codes.add(outcome)

        # AMBIGUOUS_LEVEL
        outcome = verdict.classify(
            by_id["2.5"],
            [
                _rec("signal", "2.5", **_signal_body(frames=144000, expected=144000, t1000=-55.0)),
                _rec("end", "2.5", status="ok"),
            ],
        )
        self.assertEqual(outcome, "AMBIGUOUS_LEVEL")
        observed_codes.add(outcome)

        # UNSTABLE
        outcome = verdict.classify(
            by_id["2.5"],
            [
                _rec("signal", "2.5", rep=1, **_signal_body(t1000=-12.0)),
                _rec("end", "2.5", rep=1, status="ok"),
                _rec("signal", "2.5", rep=2, **_signal_body(t1000=-90.0)),
                _rec("end", "2.5", rep=2, status="ok"),
                _rec("signal", "2.5", rep=3, **_signal_body(t1000=-12.0)),
                _rec("end", "2.5", rep=3, status="ok"),
            ],
        )
        self.assertEqual(outcome, "UNSTABLE")
        observed_codes.add(outcome)

        # ROW_CRASHED
        outcome = verdict.classify(
            by_id["2.5"],
            [_rec("signal", "2.5", **_signal_body(t1000=-12.0))],
        )
        self.assertEqual(outcome, "ROW_CRASHED")
        observed_codes.add(outcome)

        # TIMED_OUT
        outcome = verdict.classify(
            by_id["2.5"],
            [
                _rec("signal", "2.5", **_signal_body(t1000=-12.0)),
                _rec("end", "2.5", status="timeout"),
            ],
        )
        self.assertEqual(outcome, "TIMED_OUT")
        observed_codes.add(outcome)

        # DESKTOP_ONLY
        outcome = verdict.classify(
            by_id["1.11"],
            [_rec("end", "1.11", status="ok")],
        )
        self.assertEqual(outcome, "DESKTOP_ONLY")
        observed_codes.add(outcome)

        # NOT_RUN
        outcome = verdict.classify(by_id["2.5"], [])
        self.assertEqual(outcome, "NOT_RUN")
        observed_codes.add(outcome)

        # CAPTURE_PATH_DEAD
        outcome = verdict.classify(
            by_id["3.1"],
            [
                _rec(
                    "control",
                    "3.1",
                    include=_signal_body(tag="include", t1000=-12.0, t2300=-90.0),
                    exclude=_signal_body(tag="exclude", t1000=-90.0, t2300=-12.0),
                    reference=_signal_body(tag="reference", t1000=-90.0, t2300=-90.0),
                ),
                _rec("end", "3.1", status="ok"),
            ],
        )
        self.assertEqual(outcome, "CAPTURE_PATH_DEAD")
        observed_codes.add(outcome)

        # NOTHING_PLAYING
        outcome = verdict.classify(
            by_id["3.1"],
            _nothing_playing_control_records(row_id="3.1"),
        )
        self.assertEqual(outcome, "NOTHING_PLAYING")
        observed_codes.add(outcome)

        self.assertEqual(observed_codes, EXPECTED_NOT_OBSERVED)

    def test_every_conclusive_outcome_code(self):
        by_id = _rows_by_id()
        observed_conclusive = set()

        # TONE_PRESENT
        outcome = verdict.classify(
            by_id["2.5"],
            [
                _rec("signal", "2.5", **_signal_body(t1000=-12.0)),
                _rec("end", "2.5", status="ok"),
            ],
        )
        self.assertEqual(outcome, "TONE_PRESENT")
        self.assertTrue(verdict.conclusive(outcome))
        observed_conclusive.add(outcome)

        # TONE_ABSENT
        outcome = verdict.classify(
            by_id["2.5"],
            [
                _rec("signal", "2.5", **_signal_body(t1000=-90.0)),
                _rec("end", "2.5", status="ok"),
            ],
        )
        self.assertEqual(outcome, "TONE_ABSENT")
        self.assertTrue(verdict.conclusive(outcome))
        observed_conclusive.add(outcome)

        # ISOLATED
        outcome = verdict.classify(by_id["3.1"], _isolated_control_records("3.1"))
        self.assertEqual(outcome, "ISOLATED")
        self.assertTrue(verdict.conclusive(outcome))
        observed_conclusive.add(outcome)

        # LEAK
        outcome = verdict.classify(
            by_id["3.1"],
            [
                _rec(
                    "control",
                    "3.1",
                    include=_signal_body(tag="include", t1000=-12.0, t2300=-12.0),
                    exclude=_signal_body(tag="exclude", t1000=-90.0, t2300=-12.0),
                    reference=_signal_body(tag="reference", t1000=-12.0, t2300=-12.0),
                ),
                _rec("end", "3.1", status="ok"),
            ],
        )
        self.assertEqual(outcome, "LEAK")
        self.assertTrue(verdict.conclusive(outcome))
        observed_conclusive.add(outcome)

        # WRONG_NODE_SET
        outcome = verdict.classify(
            by_id["3.1"],
            [
                _rec(
                    "control",
                    "3.1",
                    include=_signal_body(tag="include", t1000=-90.0, t2300=-90.0),
                    exclude=_signal_body(tag="exclude", t1000=-12.0, t2300=-12.0),
                    reference=_signal_body(tag="reference", t1000=-12.0, t2300=-12.0),
                ),
                _rec("end", "3.1", status="ok"),
            ],
        )
        self.assertEqual(outcome, "WRONG_NODE_SET")
        self.assertTrue(verdict.conclusive(outcome))
        observed_conclusive.add(outcome)

        # MEASURED across ident, links, rate, ratio rows
        ident_outcome = verdict.classify(
            by_id["1.1"],
            [
                _rec(
                    "ident",
                    "1.1",
                    tag="client",
                    keys={"pipewire.sec.pid": 555, "application.process.id": "555", "object.serial": 11},
                    spawned_pid=555,
                    comm_ok=True,
                ),
                _rec("end", "1.1", status="ok"),
            ],
        )
        self.assertEqual(ident_outcome, "MEASURED")
        observed_conclusive.add(ident_outcome)

        links_outcome = verdict.classify(
            by_id["2.8"],
            [
                _rec("links", "2.8", tag="after_kill", count=0, foreign_events=0),
                _rec("end", "2.8", status="ok"),
            ],
        )
        self.assertEqual(links_outcome, "MEASURED")
        observed_conclusive.add(links_outcome)

        rate_outcome = verdict.classify(
            by_id["2.3"],
            [
                _rec("rate", "2.3", tag="capture", phase="before", fps=0.0, expected_fps=48000.0, frames=0, expected=144000),
                _rec("rate", "2.3", tag="capture", phase="after", fps=48000.0, expected_fps=48000.0, frames=144000, expected=144000),
                _rec("end", "2.3", status="ok"),
            ],
        )
        self.assertEqual(rate_outcome, "MEASURED")
        observed_conclusive.add(rate_outcome)

        ratio_outcome = verdict.classify(
            by_id["2.6"],
            [
                _rec("ratio", "2.6", tag="stream_20", base_db=-12.0, db=-54.0),
                _rec("end", "2.6", status="ok"),
            ],
        )
        self.assertEqual(ratio_outcome, "MEASURED")
        observed_conclusive.add(ratio_outcome)

        self.assertEqual(observed_conclusive, EXPECTED_CONCLUSIVE)

    def test_frame_truncation_and_rate_phase_boundaries(self):
        by_id = _rows_by_id()

        # 49% -> TRUNCATED; 50% -> not truncated (TONE_PRESENT)
        self.assertEqual(
            verdict.classify(
                by_id["2.5"],
                [
                    _rec("signal", "2.5", **_signal_body(frames=490, expected=1000, t1000=-12.0)),
                    _rec("end", "2.5", status="ok"),
                ],
            ),
            "TRUNCATED",
        )
        self.assertEqual(
            verdict.classify(
                by_id["2.5"],
                [
                    _rec("signal", "2.5", **_signal_body(frames=500, expected=1000, t1000=-12.0)),
                    _rec("end", "2.5", status="ok"),
                ],
            ),
            "TONE_PRESENT",
        )

        # Rate phase at 89% vs 90% of expected
        outcome_89 = verdict.classify(
            by_id["2.3"],
            [
                _rec("rate", "2.3", tag="capture", phase="linked", fps=42720.0, expected_fps=48000.0, frames=890, expected=1000),
                _rec("end", "2.3", status="ok"),
            ],
        )
        self.assertEqual(outcome_89, "TRUNCATED")
        self.assertFalse(verdict.conclusive(outcome_89))

        outcome_90 = verdict.classify(
            by_id["2.3"],
            [
                _rec("rate", "2.3", tag="capture", phase="linked", fps=43200.0, expected_fps=48000.0, frames=900, expected=1000),
                _rec("end", "2.3", status="ok"),
            ],
        )
        self.assertEqual(outcome_90, "MEASURED")
        self.assertTrue(verdict.conclusive(outcome_90))

    def test_missing_end_is_row_crashed(self):
        by_id = _rows_by_id()
        records = [
            _rec("signal", "2.5", rep=1, **_signal_body(t1000=-12.0)),
        ]
        self.assertEqual(verdict.classify(by_id["2.5"], records), "ROW_CRASHED")

    def test_disagreeing_repeats_are_unstable(self):
        by_id = _rows_by_id()
        records = [
            _rec("signal", "2.5", rep=1, **_signal_body(t1000=-12.0)),
            _rec("end", "2.5", rep=1, status="ok"),
            _rec("signal", "2.5", rep=2, **_signal_body(t1000=-90.0)),
            _rec("end", "2.5", rep=2, status="ok"),
            _rec("signal", "2.5", rep=3, **_signal_body(t1000=-12.0)),
            _rec("end", "2.5", rep=3, status="ok"),
        ]
        self.assertEqual(verdict.classify(by_id["2.5"], records), "UNSTABLE")

    def test_manifest_row_with_no_records_is_not_run(self):
        by_id = _rows_by_id()
        self.assertEqual(verdict.classify(by_id["2.5"], []), "NOT_RUN")


class VerdictCliTest(unittest.TestCase):
    def test_list_rows_manual_ids(self):
        res = _run_cli(["--list-rows"])
        self.assertEqual(res.returncode, 0, msg=res.stderr)
        lines = [line for line in res.stdout.splitlines() if line.strip()]
        manual_ids = []
        for line in lines:
            parts = line.split("\t")
            self.assertEqual(len(parts), 2, msg=line)
            row_id, mode = parts
            if mode in {"desktop", "manual"}:
                manual_ids.append(row_id)
        self.assertEqual(manual_ids, EXPECTED_MANUAL_IDS)

    def test_cli_exit_3_on_unparseable_json_line(self):
        res = _run_cli([], stdin_text="not valid json\n")
        self.assertEqual(res.returncode, 3)

    def test_cli_exit_3_on_unknown_row_id(self):
        records = [_rec("end", "99.9", status="ok")]
        res = _run_cli([], stdin_text=_to_jsonl(records))
        self.assertEqual(res.returncode, 3)

    def test_cli_exit_3_on_schema_v2(self):
        bad_record = _rec("end", "0.1", status="ok")
        bad_record["v"] = 2
        res = _run_cli([], stdin_text=_to_jsonl([bad_record]))
        self.assertEqual(res.returncode, 3)

    def test_cli_exit_4_when_row_0_4_not_conclusive(self):
        records = [
            _rec("signal", "0.4", **_signal_body(frames=0, expected=144000, t1000=-999.0, offtone_dbfs=-999.0)),
            _rec("end", "0.4", status="ok"),
            _rec("signal", "2.5", **_signal_body(t1000=-12.0)),
            _rec("end", "2.5", status="ok"),
            *_isolated_control_records("3.1"),
        ]
        res = _run_cli([], stdin_text=_to_jsonl(records))
        combined = res.stdout + "\n" + res.stderr
        self.assertEqual(res.returncode, 4)
        self.assertNotIn("done", combined.lower())
        self.assertIsNone(re.search(r"Q2[^\n]*\b[1-9]\d*\s*/\s*\d+", combined))

    def test_cli_exit_4_when_row_3_1_nothing_playing(self):
        records = [
            *_valid_0_4_records(),
            _rec("signal", "2.5", **_signal_body(t1000=-12.0)),
            _rec("end", "2.5", status="ok"),
            *_nothing_playing_control_records("3.1"),
        ]
        res = _run_cli([], stdin_text=_to_jsonl(records))
        combined = res.stdout + "\n" + res.stderr
        self.assertEqual(res.returncode, 4)
        self.assertNotIn("done", combined.lower())
        self.assertIsNone(re.search(r"Q2[^\n]*\b[1-9]\d*\s*/\s*\d+", combined))

    def test_cli_exit_4_when_every_instrument_failed_never_prints_done(self):
        records = []
        for row in verdict.ROWS:
            if row["mode"] in {"desktop", "manual", "runner"}:
                continue
            need = row["needs"][0] if row["needs"] else "capture"
            records.append(_rec("gate", row["id"], need=need, ok=False, code="INSTRUMENT_FAILED"))
            records.append(_rec("end", row["id"], status="ok"))

        with tempfile.TemporaryDirectory() as tmpdir:
            jsonl_path = os.path.join(tmpdir, "all-failed.jsonl")
            with open(jsonl_path, "w", encoding="utf-8") as handle:
                handle.write(_to_jsonl(records))
            res = _run_cli([jsonl_path])

        combined = res.stdout + "\n" + res.stderr
        self.assertEqual(res.returncode, 4)
        self.assertNotIn("done", combined.lower())

    def test_survivors_mark_run_suspect(self):
        records = [
            *_valid_0_4_records(),
            *_isolated_control_records("3.1"),
            {
                "v": verdict.SCHEMA,
                "kind": "end",
                "image": DEFAULT_IMAGE,
                "row": "_group",
                "group": "Q3",
                "survivors": 2,
            },
        ]
        res = _run_cli([], stdin_text=_to_jsonl(records))
        combined = res.stdout + "\n" + res.stderr
        self.assertEqual(res.returncode, 0, msg=combined)
        self.assertIn("suspect", combined.lower())
        self.assertTrue(
            "warning" in combined.lower() or "survivor" in combined.lower(),
            msg=combined,
        )

    def test_row_3_2_nothing_playing_is_matched_self_check_and_excluded_from_counts(self):
        records = [
            *_valid_0_4_records(),
            *_isolated_control_records("3.1"),
            *_nothing_playing_control_records("3.2"),
        ]
        res = _run_cli([], stdin_text=_to_jsonl(records))
        combined = res.stdout + "\n" + res.stderr
        self.assertEqual(res.returncode, 0, msg=combined)
        self.assertIn("3.2", res.stdout)
        self.assertIn("matched", res.stdout.lower())
        self.assertTrue(
            "self-check" in res.stdout.lower()
            or "self_check" in res.stdout.lower()
            or "self check" in res.stdout.lower(),
            msg=res.stdout,
        )
        self.assertIsNotNone(re.search(r"Q3[^\n]*\b1\s*/\s*1\b", res.stdout), msg=res.stdout)
        self.assertIsNone(re.search(r"Q3[^\n]*\b\d+\s*/\s*2\b", res.stdout), msg=res.stdout)

    def test_containment_rows_gated_on_2_11b_control(self):
        records = [
            *_valid_0_4_records(),
            *_isolated_control_records("3.1"),
            _rec("signal", "2.11b", **_signal_body(t3700=-90.0)),
            _rec("end", "2.11b", status="ok"),
            _rec("signal", "2.11a", **_signal_body(t3700=-90.0)),
            _rec("end", "2.11a", status="ok"),
        ]
        res = _run_cli([], stdin_text=_to_jsonl(records))
        self.assertEqual(res.returncode, 0, msg=res.stderr)
        self.assertIsNotNone(re.search(r"2\.11a\s+INSTRUMENT_FAILED", res.stdout), msg=res.stdout)
        # 2.11b is TONE_ABSENT (conclusive), while 2.11a is downgraded to INSTRUMENT_FAILED (not counted)
        self.assertIsNotNone(re.search(r"Q2[^\n]*\b1\s*/\s*18\b", res.stdout), msg=res.stdout)

    def test_containment_gate_preserves_positive_leak(self):
        records = [
            *_valid_0_4_records(),
            *_isolated_control_records("3.1"),
            _rec("signal", "2.11b", **_signal_body(t3700=-90.0)),
            _rec("end", "2.11b", status="ok"),
            _rec("signal", "2.11a", **_signal_body(t3700=-12.0)),
            _rec("end", "2.11a", status="ok"),
        ]
        res = _run_cli([], stdin_text=_to_jsonl(records))
        self.assertEqual(res.returncode, 0, msg=res.stderr)
        self.assertIsNotNone(re.search(r"2\.11a\s+TONE_PRESENT", res.stdout), msg=res.stdout)

    def test_row_0_4_rejects_unlinked_frames(self):
        by_id = _rows_by_id()
        recs = _valid_0_4_records()
        recs[1]["frames"] = 48000
        self.assertEqual(verdict.classify(by_id["0.4"], recs), "INSTRUMENT_FAILED")

    def test_row_2_2_requires_both_tones(self):
        by_id = _rows_by_id()
        only_1000 = [
            _rec("signal", "2.2", **_signal_body(t1000=-12.0, t1500=-999.0)),
            _rec("end", "2.2", status="ok"),
        ]
        self.assertEqual(verdict.classify(by_id["2.2"], only_1000), "TONE_ABSENT")
        both = [
            _rec("signal", "2.2", **_signal_body(t1000=-12.0, t1500=-12.0)),
            _rec("end", "2.2", status="ok"),
        ]
        self.assertEqual(verdict.classify(by_id["2.2"], both), "TONE_PRESENT")

    def test_row_0_3_rejects_silent_own_tone(self):
        by_id = _rows_by_id()
        bad = [
            _rec("signal", "0.3", **_signal_body(tag="own_tone", t1000=-999.0)),
            _rec("end", "0.3", status="ok"),
        ]
        self.assertEqual(verdict.classify(by_id["0.3"], bad), "INSTRUMENT_FAILED")


if __name__ == "__main__":
    unittest.main()
